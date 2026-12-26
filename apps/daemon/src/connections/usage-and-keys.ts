import path from "node:path";
import type { GlobalBrokerDb, ProjectStateDb, TelemetryDb } from "@ef-harness/db";
import { WindowsDpapiSecretsVault } from "@ef-harness/governor";
import {
  ApiConnectionManager,
  ApiKeyGlobalDbConnections,
  CompliancePolicyLocks,
  LocalBudgetLedger,
  ZeroTokenApiKeyValidator,
  normalizePastedApiKey,
  type ApiKeyProviderId,
} from "@ef-harness/providers";
import {
  USAGE_RECEIPT_SCHEMA,
  UsageReceiptLedger,
  publicUsageReceipt,
  type UsageReceiptInput,
  type UsageReceiptRow,
} from "@ef-harness/shared-contracts";

export interface ConnectionKeyContext {
  readonly broker: GlobalBrokerDb;
  readonly project: ProjectStateDb;
  readonly profileDir: string;
}

export interface ConnectionKeyParams {
  readonly projectId: string;
  readonly label: string;
  readonly rawKey: string;
  readonly provider: string;
  readonly customBaseUrl?: string | undefined;
}

export interface SafeConnectionMetadata {
  readonly id: string;
  readonly provider: string;
  readonly label: string | null;
  readonly enabled: boolean;
  readonly createdAt: number;
  readonly expiresAt: number | null;
  readonly authKind: string;
}

export function listConnections(ctx: ConnectionKeyContext): readonly SafeConnectionMetadata[] {
  const profiles = new Map<string, { readonly kind: string; readonly profile: Record<string, unknown> }>();
  const rows = ctx.broker.writer.all("SELECT connection_id, kind, profile_json FROM connection_profiles");
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    if (typeof record.connection_id !== "string" || typeof record.kind !== "string") continue;
    let parsed: Record<string, unknown> = {};
    if (typeof record.profile_json === "string") {
      try {
        const candidate: unknown = JSON.parse(record.profile_json);
        if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
          parsed = candidate as Record<string, unknown>;
        }
      } catch {
        parsed = {};
      }
    }
    profiles.set(record.connection_id, { kind: record.kind, profile: parsed });
  }

  return ctx.broker.listConnections().map((row) => {
    const entry = profiles.get(row.id);
    const profile = entry?.profile;
    const label =
      typeof profile?.label === "string"
        ? profile.label
        : typeof profile?.accountLabel === "string"
          ? profile.accountLabel
          : null;
    const expiresAt =
      typeof profile?.expiresAt === "number"
        ? profile.expiresAt
        : typeof profile?.expiresAtMs === "number"
          ? profile.expiresAtMs
          : null;
    const authKind = entry?.kind ?? row.route;
    return {
      id: row.id,
      provider: row.provider,
      label,
      enabled: row.enabled,
      createdAt: row.createdAt,
      expiresAt,
      authKind,
    };
  });
}

const CONNECTION_PROVIDERS = new Set<ApiKeyProviderId>([
  "anthropic",
  "openai",
  "openrouter",
  "gemini",
  "deepseek",
  "custom",
]);

export function rejectPastedConnectionKey(rawKey: string): { readonly outcome: "rejected"; readonly message: string } | null {
  const decision = new CompliancePolicyLocks().inspectCredential({ secret: rawKey });
  if (decision.allowed) return null;
  if (decision.code === "anthropic_console_api_key" || decision.code === "unrelated") return null;
  return { outcome: "rejected", message: decision.message };
}

/**
 * The saved key exists but could not be read (vault or database failure). Distinct from "no key saved", which is a
 * `null` result, so chat can say why it has no reply instead of reporting that no key is configured.
 */
export class SavedProviderKeyUnavailableError extends Error {
  constructor(reason: string) {
    super(`Could not read your saved provider key: ${reason}`);
    this.name = "SavedProviderKeyUnavailableError";
  }
}

function describeReadFailure(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 240);
}

export async function readNewestEnabledProviderKey(
  ctx: ConnectionKeyContext,
  preferredProvider?: ApiKeyProviderId,
): Promise<{ readonly provider: ApiKeyProviderId; readonly apiKey: string } | null> {
  let latest: { readonly provider: string } | undefined;
  try {
    const connections = new ApiKeyGlobalDbConnections(ctx.profileDir, ctx.broker);
    const enabled = connections.list().filter((row) => row.enabled);
    const matching = preferredProvider ? enabled.filter((row) => row.provider === preferredProvider) : enabled;
    latest = matching.sort((left, right) => right.createdAt - left.createdAt)[0];
  } catch (error) {
    throw new SavedProviderKeyUnavailableError(describeReadFailure(error));
  }
  if (!latest || !CONNECTION_PROVIDERS.has(latest.provider as ApiKeyProviderId)) return null;
  const provider = latest.provider as ApiKeyProviderId;
  let apiKey: string | null;
  try {
    const connections = new ApiKeyGlobalDbConnections(ctx.profileDir, ctx.broker);
    const vault = new WindowsDpapiSecretsVault({
      global: ctx.broker,
      state: ctx.project,
      vaultDir: path.join(ctx.profileDir, "vault"),
    });
    const manager = new ApiConnectionManager({
      vault: new BrokerKeyVault(vault, "m1"),
      connections,
      ledger: new LocalBudgetLedger(),
      validator: new ZeroTokenApiKeyValidator({
        transport: {
          async request() {
            throw new Error("chat reads a saved key without probing the provider");
          },
        },
      }),
    });
    apiKey = await manager.readEnabledKey(provider);
  } catch (error) {
    throw new SavedProviderKeyUnavailableError(describeReadFailure(error));
  }
  if (!apiKey || apiKey.trim().length === 0) return null;
  return { provider, apiKey };
}

export async function saveConnectionKey(
  ctx: ConnectionKeyContext,
  params: ConnectionKeyParams,
): Promise<unknown> {
  const rawKey = params.rawKey.trim();
  if (rawKey.length === 0) return { outcome: "rejected", message: "Enter an API key." };
  if (!CONNECTION_PROVIDERS.has(params.provider as ApiKeyProviderId)) {
    return { outcome: "rejected", message: "Select a provider." };
  }
  const rejected = rejectPastedConnectionKey(rawKey);
  if (rejected) return rejected;
  const vault = new WindowsDpapiSecretsVault({
    global: ctx.broker,
    state: ctx.project,
    vaultDir: path.join(ctx.profileDir, "vault"),
  });
  const connections = new ApiKeyGlobalDbConnections(ctx.profileDir, ctx.broker);
  const manager = new ApiConnectionManager({
    vault: new BrokerKeyVault(vault, params.projectId),
    connections,
    ledger: new LocalBudgetLedger(),
    validator: new ZeroTokenApiKeyValidator({
      transport: {
        async request() {
          throw new Error("connections.saveKey lists models only after an explicit probe");
        },
      },
    }),
  });
  const provider = params.provider as ApiKeyProviderId;
  const matching = manager
    .list()
    .filter((row) => row.provider === provider)
    .sort((a, b) => b.createdAt - a.createdAt);
  const enabledExisting = matching.find((row) => row.enabled);
  // A new address is a new connection: rotating would keep the old address.
  const address = params.customBaseUrl?.trim();
  const existing = address ? undefined : (enabledExisting ?? matching[0]);

  const saved = existing
    ? await (async () => {
        const rotated = await manager.rotateKey(existing.connectionId, {
          rawKey,
          offline: true,
        });
        if (rotated.outcome === "saved" && !existing.enabled) {
          const enabled = manager.enable(existing.connectionId);
          return { ...rotated, connection: enabled };
        }
        return rotated;
      })()
    : await manager.savePastedKey({
        rawKey,
        label: params.label,
        providerOverride: provider,
        ...(address ? { customBaseUrl: address } : {}),
        offline: true,
      });
  if (saved.outcome !== "saved") return saved;
  for (const extra of matching) {
    if (extra.connectionId !== saved.connection.connectionId) {
      await manager.delete(extra.connectionId);
    }
  }
  const used = await manager.readEnabledKey(saved.connection.provider);
  if (used !== normalizePastedApiKey(rawKey)) {
    return { outcome: "rejected", message: "Saved key is not the key this provider will use." };
  }
  return {
    outcome: "saved",
    provider: saved.connection.provider,
    masked: saved.connection.maskedKeyPreview,
    message: saved.message,
  };
}

export function insertUsageReceipts(
  telemetry: TelemetryDb,
  receipts: readonly UsageReceiptInput[],
): { readonly written: number } {
  let written = 0;
  for (const receipt of receipts) {
    const row = publicUsageReceipt(receipt);
    telemetry.enqueue({
      attempt: row.taskId,
      ts: row.timestamp,
      kind: "metric",
      data: { schema: USAGE_RECEIPT_SCHEMA, receipt: row },
    });
    written += 1;
  }
  telemetry.flush();
  return { written };
}

export function loadUsageLedger(telemetry: TelemetryDb): UsageReceiptLedger {
  const ledger = new UsageReceiptLedger();
  let afterId = 0;
  for (;;) {
    const page = telemetry.readPage({ limit: 500, afterId });
    if (page.length === 0) break;
    const batch: UsageReceiptInput[] = [];
    for (const record of page) {
      const row = receiptFromMetric(record.data);
      if (row) batch.push(row);
    }
    if (batch.length > 0) ledger.insert(batch);
    const last = page[page.length - 1];
    if (!last || page.length < 500) break;
    afterId = last.id;
  }
  return ledger;
}

/**
 * Reads receipts written since the last call: the first call reads all of them, later calls only the new rows.
 * A running total built on this costs one small query per status call instead of a scan of the whole table.
 */
export class UsageReceiptTail {
  private afterId = 0;
  constructor(readonly telemetry: TelemetryDb) {}

  readNew(): UsageReceiptRow[] {
    const rows: UsageReceiptRow[] = [];
    for (;;) {
      const page = this.telemetry.readPage({ limit: 500, afterId: this.afterId });
      if (page.length === 0) break;
      for (const record of page) {
        const row = receiptFromMetric(record.data);
        if (row) rows.push(row);
      }
      const last = page[page.length - 1];
      if (!last) break;
      this.afterId = last.id;
      if (page.length < 500) break;
    }
    return rows;
  }
}

/** Every persisted usage receipt in write order, optionally for one project. Older receipts lack the cache fields. */
export function readUsageReceiptRows(
  telemetry: TelemetryDb,
  filter?: { readonly project?: string },
): UsageReceiptRow[] {
  const rows: UsageReceiptRow[] = [];
  let afterId = 0;
  for (;;) {
    const page = telemetry.readPage({ limit: 500, afterId });
    if (page.length === 0) break;
    for (const record of page) {
      const row = receiptFromMetric(record.data);
      if (row && (filter?.project === undefined || row.project === filter.project)) rows.push(row);
    }
    const last = page[page.length - 1];
    if (!last || page.length < 500) break;
    afterId = last.id;
  }
  return rows;
}

function receiptFromMetric(data: unknown): UsageReceiptRow | null {
  if (!data || typeof data !== "object") return null;
  const record = data as { schema?: unknown; receipt?: unknown };
  if (record.schema !== USAGE_RECEIPT_SCHEMA || !record.receipt || typeof record.receipt !== "object") {
    return null;
  }
  return record.receipt as UsageReceiptRow;
}

class BrokerKeyVault {
  constructor(
    private readonly vault: WindowsDpapiSecretsVault,
    private readonly projectId: string,
  ) {}

  async storeSecret(input: {
    readonly secretId: string;
    readonly plaintext: string;
    readonly providerHint: string;
    readonly envScope: "test" | "dev" | "staging" | "prod";
  }): Promise<{
    readonly secretId: string;
    readonly name: string;
    readonly providerHint: string;
    readonly envScope: "test" | "dev" | "staging" | "prod";
    readonly lastFourMasked: string;
    readonly createdAt: number;
    readonly rotatedAt: number;
  }> {
    const saved = await this.vault.storeSecret({
      projectId: this.projectId,
      envScope: input.envScope,
      name: envName(input.secretId),
      value: input.plaintext,
      providerHint: input.providerHint,
      secretId: input.secretId,
    });
    return {
      secretId: saved.secretId,
      name: saved.name,
      providerHint: saved.providerHint ?? input.providerHint,
      envScope: saved.envScope,
      lastFourMasked: saved.lastFourMasked,
      createdAt: saved.createdAt,
      rotatedAt: saved.rotatedAt ?? saved.createdAt,
    };
  }

  async rotate(secretId: string, plaintext: string): Promise<{
    readonly secretId: string;
    readonly name: string;
    readonly providerHint: string;
    readonly envScope: "test" | "dev" | "staging" | "prod";
    readonly lastFourMasked: string;
    readonly createdAt: number;
    readonly rotatedAt: number;
  }> {
    const saved = await this.vault.rotate(secretId, plaintext);
    return {
      secretId: saved.metadata.secretId,
      name: saved.metadata.name,
      providerHint: saved.metadata.providerHint ?? "",
      envScope: saved.metadata.envScope,
      lastFourMasked: saved.metadata.lastFourMasked,
      createdAt: saved.metadata.createdAt,
      rotatedAt: saved.metadata.rotatedAt ?? saved.metadata.createdAt,
    };
  }

  async readPlaintextForKernel(secretId: string): Promise<string> {
    return this.vault.readPlaintextForKernel(secretId);
  }

  async deleteSecret(secretId: string): Promise<void> {
    await this.vault.deleteSecret(secretId);
  }

  async has(secretId: string): Promise<boolean> {
    const secret = await this.vault.readSecret(secretId);
    return secret !== null;
  }

  readAtRestBytes(): Uint8Array {
    return new Uint8Array();
  }
}

function envName(secretId: string): string {
  const cleaned = secretId.replace(/[^A-Za-z0-9_]/g, "_");
  return `API_KEY_${cleaned}`;
}
