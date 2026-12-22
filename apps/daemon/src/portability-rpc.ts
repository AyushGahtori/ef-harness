import { deleteOwnedFolder } from "@ef-harness/db";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GlobalBrokerDb, openProjectStateDb } from "@ef-harness/db";
import { bundledMinGitPath } from "@ef-harness/git-engine";
import { HiddenCheckPoolStore } from "@ef-harness/planner";
import { AllowancePacingController } from "@ef-harness/providers";
import { SecretRedactor } from "@ef-harness/shared-contracts";
import { effects } from "@ef-harness/ship-deploy";
import { reentry } from "@ef-harness/steering";
import {
  PressureHysteresisStateMachine,
  ThreePoolCapacityScheduler,
  WindowsDpapiSecretsVault,
} from "@ef-harness/governor";
import {
  broker,
  exporter,
  portabilityDependencySeams,
  portabilityModules,
  rehydration,
} from "@ef-harness/portability";

export type PortabilityDispatch =
  | { readonly handled: false }
  | { readonly handled: true; readonly result: unknown };

const LIMITS = { pool2WarmSlots: 2, heavyLanePermits: 1, sessionProcessCap: 4 };

const ASYNC_PORTABILITY_METHODS = new Set([
  "portability.export",
  "portability.import",
  "portability.sync",
]);

export function handlePortabilityMethod(
  method: string,
  params: Record<string, unknown>,
  ctx: { readonly profileDir: string },
): PortabilityDispatch {
  if (method === "portability.modules") {
    return {
      handled: true,
      result: {
        modules: [...portabilityModules],
        seams: portabilityDependencySeams(),
        ports: [
          HiddenCheckPoolStore.name,
          bundledMinGitPath.name,
          PressureHysteresisStateMachine.name,
          ThreePoolCapacityScheduler.name,
          WindowsDpapiSecretsVault.name,
          reentry.ColdOpenReconciler.name,
          AllowancePacingController.name,
          effects.ExternalEffectLedger.name,
          effects.LeaseEpochFencingGuard.name,
        ],
        vault: process.platform === "win32" ? "win32" : "unavailable",
      },
    };
  }
  if (method === "portability.orangeSlots") {
    return { handled: true, result: orangeSlots(ctx.profileDir) };
  }
  if (method === "portability.grant") {
    return { handled: true, result: durableGrant(ctx.profileDir, params) };
  }
  if (method === "portability.rehydrate") {
    return { handled: true, result: rehydrateProbe() };
  }
  if (ASYNC_PORTABILITY_METHODS.has(method)) {
    return { handled: true, result: dispatchAsyncPortability(method, params, ctx) };
  }
  return { handled: false };
}

export async function handlePortabilityMethodAsync(
  method: string,
  params: Record<string, unknown>,
  ctx: { readonly profileDir: string },
): Promise<PortabilityDispatch> {
  if (!ASYNC_PORTABILITY_METHODS.has(method)) {
    return handlePortabilityMethod(method, params, ctx);
  }
  const result = await dispatchAsyncPortability(method, params, ctx);
  return { handled: true, result };
}

async function dispatchAsyncPortability(
  method: string,
  params: Record<string, unknown>,
  ctx: { readonly profileDir: string },
): Promise<unknown> {
  if (method === "portability.export") return handleExportBundle(params, ctx.profileDir);
  if (method === "portability.import") return handleImportBundle(params);
  if (method === "portability.sync") return handleSyncBundle(params);
  return { ok: false, error: `unknown_portability_method:${method}` };
}

async function handleExportBundle(
  params: Record<string, unknown>,
  profileDir: string,
): Promise<unknown> {
  const projectId = readText(params.projectId) ?? "proj-default";
  const deviceId = readText(params.deviceId) ?? "device-local";
  const writerEpoch = typeof params.writerEpoch === "number" ? params.writerEpoch : 1;
  const bundlePath = readText(params.bundlePath);
  const rawEntities = readEntities(params.entities);
  const rawHistory = readHistory(params.history);
  const sealedChecksByPath = readStringRecord(params.sealedChecksByPath);

  const secretRedactor = new SecretRedactor();
  const canaries: string[] = [];
  if (Array.isArray(params.vaultCanaries)) {
    for (const item of params.vaultCanaries) {
      if (typeof item === "string" && item.length > 0) {
        canaries.push(item);
        secretRedactor.register("VAULT_SECRET", item);
      }
    }
  }
  if (process.platform === "win32") {
    await collectWindowsVaultCanaries(profileDir, projectId, canaries, secretRedactor);
  }

  let redactedCount = 0;
  const redactText = (value: string): string => {
    const stream = secretRedactor.openStream();
    let out = stream.push(value) + stream.flush();
    for (const canary of canaries) {
      if (canary.length > 0 && out.includes(canary)) {
        out = out.split(canary).join("[REDACTED:VAULT_SECRET]");
      }
    }
    if (out !== value) redactedCount += 1;
    return out;
  };

  const redactRecord = (record: Readonly<Record<string, unknown>>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      if (typeof v === "string") {
        out[k] = redactText(v);
      } else if (v && typeof v === "object" && !Array.isArray(v)) {
        out[k] = redactRecord(v as Record<string, unknown>);
      } else {
        out[k] = v;
      }
    }
    return out;
  };

  const entities: rehydration.ExportEntity[] = rawEntities.map((entity) => ({
    id: entity.id,
    kind: entity.kind,
    revision: entity.revision,
    ...(entity.title !== undefined ? { title: redactText(entity.title) } : {}),
    ...(entity.text !== undefined ? { text: redactText(entity.text) } : {}),
    fields: redactRecord(entity.fields),
  }));

  const history: rehydration.HistoryRecord[] = rawHistory.map((item) => ({
    ...item,
    summary: redactText(item.summary),
  }));

  const canonicalGraphSha256 = rehydration.computeCanonicalGraphSha256(entities, history);
  const historyPath = history.length > 0 ? "history/0001.jsonl" : "";
  const filesByPath: Record<string, string> = {};
  if (historyPath) {
    filesByPath[historyPath] = history.map((item) => JSON.stringify(item)).join("\n") + "\n";
  }

  const tree: rehydration.HarnessStateTree = {
    manifest: {
      schemaVersion: 1,
      projectId,
      exportedAt: new Date().toISOString(),
      canonicalGraphSha256,
      deviceId,
      writerEpoch,
    },
    lease: {
      deviceId,
      holder: "daemon",
      epoch: writerEpoch,
      heartbeat: new Date().toISOString(),
      revision: 1,
      buildActive: false,
    },
    entities,
    history,
    sealedChecksByPath,
    filesByPath,
  };

  const archiveManager = new rehydration.PortableZipArchiveManager();
  const { zip, manifest } = archiveManager.exportFromHarnessState(tree, historyPath);

  // Secret-redaction proof: re-read all archive entries and verify zero secret patterns or vault canaries remain.
  const importedFiles = archiveManager.importToFileMap(zip);
  const gate = new exporter.ExportSecretGate(new exporter.PacketSecurityRedactor());
  const buffers = Object.entries(importedFiles).map(([filePath, content]) => ({
    path: filePath,
    content,
  }));
  gate.assertClean(buffers);
  for (const [filePath, content] of Object.entries(importedFiles)) {
    if (filePath.includes(".env") || filePath.startsWith("secrets/")) {
      throw new Error(`Secret path leaked into bundle: ${filePath}`);
    }
    for (const canary of canaries) {
      if (canary.length > 0 && content.includes(canary)) {
        throw new Error(`Vault secret leaked into bundle entry: ${filePath}`);
      }
    }
  }

  if (bundlePath) {
    fs.mkdirSync(path.dirname(bundlePath), { recursive: true });
    fs.writeFileSync(bundlePath, zip);
  }

  return {
    ok: true,
    manifest,
    ...(bundlePath ? { bundlePath } : {}),
    bundleBase64: Buffer.from(zip).toString("base64"),
    secretRedactionProof: {
      clean: true,
      scannedEntries: buffers.length,
      redactedCount,
      canariesChecked: canaries.length,
    },
  };
}

async function handleImportBundle(params: Record<string, unknown>): Promise<unknown> {
  const zipBytes = readBundleBytes(params);
  if (!zipBytes) {
    return {
      ok: false,
      rejected: true,
      code: "invalid_params",
      message: "bundlePath or bundleBase64 is required",
    };
  }
  const archiveManager = new rehydration.PortableZipArchiveManager();
  try {
    const files = archiveManager.importToFileMap(zipBytes);
    const manifest = rehydration.parseManifest(files["manifest.yaml"] ?? "");
    const entities = parseEntitiesFromFileMap(files);
    const history = parseHistoryFromFileMap(files);
    return {
      ok: true,
      projectId: manifest.projectId,
      canonicalGraphSha256: manifest.canonicalGraphSha256,
      writerEpoch: manifest.writerEpoch,
      deviceId: manifest.deviceId,
      entryCount: Object.keys(files).length,
      files: Object.keys(files).sort(),
      entities,
      historyCount: history.length,
    };
  } catch (error) {
    if (error instanceof rehydration.ZipImportError) {
      return {
        ok: false,
        rejected: true,
        code: error.code,
        message: error.message,
      };
    }
    throw error;
  }
}

async function handleSyncBundle(params: Record<string, unknown>): Promise<unknown> {
  const zipBytes = readBundleBytes(params);
  if (!zipBytes) {
    return {
      ok: false,
      rejected: true,
      code: "invalid_params",
      message: "bundlePath or bundleBase64 is required",
    };
  }

  const archiveManager = new rehydration.PortableZipArchiveManager();
  const files = archiveManager.importToFileMap(zipBytes);
  const manifest = rehydration.parseManifest(files["manifest.yaml"] ?? "");
  const entities = parseEntitiesFromFileMap(files);
  const history = parseHistoryFromFileMap(files);

  const decryptor = new rehydration.AgeSealedChecksDecryptor(readText(params.ageIdentity));
  const decryptedChecks: Record<string, string> = {};
  const undecryptableCheckPaths: string[] = [];
  for (const [filePath, content] of Object.entries(files)) {
    if (!filePath.startsWith("checks/")) continue;
    try {
      decryptedChecks[filePath] = await decryptor.decryptFile(content, filePath);
    } catch (error) {
      if (error instanceof rehydration.RehydrationError && error.code === "sealed_decrypt_failed") {
        undecryptableCheckPaths.push(filePath);
        continue;
      }
      throw error;
    }
  }
  const checks = Object.values(decryptedChecks).flatMap((plaintext) => [
    ...rehydration.parseSealedCheckBundle(plaintext),
  ]);

  const database = rehydration.rebuildStateDatabase({
    projectId: manifest.projectId,
    writerEpoch: manifest.writerEpoch,
    deviceId: manifest.deviceId,
    canonicalGraphSha256: manifest.canonicalGraphSha256,
    entities,
    history,
    checks,
  });

  try {
    const searchQuery = readText(params.searchQuery);
    const searchHits = searchQuery ? database.search(searchQuery).map((hit) => hit.id) : [];
    const targetDbPath = readText(params.targetDbPath);
    const onDisk = fs.existsSync(database.path);
    if (targetDbPath) {
      fs.mkdirSync(path.dirname(targetDbPath), { recursive: true });
      fs.copyFileSync(database.path, targetDbPath);
    }
    return {
      ok: true,
      projectId: manifest.projectId,
      canonicalGraphSha256: manifest.canonicalGraphSha256,
      writerEpoch: database.writerEpoch(),
      entityCount: entities.length,
      historyCount: history.length,
      checkCount: checks.length,
      undecryptableCheckPaths,
      onDisk,
      ...(targetDbPath ? { targetDbPath } : {}),
      ...(searchQuery ? { searchHits } : {}),
    };
  } finally {
    database.close();
    deleteOwnedFolder(path.dirname(database.path), path.dirname(path.dirname(database.path)));
  }
}

async function collectWindowsVaultCanaries(
  profileDir: string,
  projectId: string,
  canaries: string[],
  redactor: SecretRedactor,
): Promise<void> {
  const vaultDir = path.join(profileDir, "vault");
  if (!fs.existsSync(vaultDir)) return;
  const state = openProjectStateDb({ projectId, rootDir: profileDir });
  const global = GlobalBrokerDb.open({ root: profileDir });
  const vault = new WindowsDpapiSecretsVault({
    global,
    state,
    vaultDir,
  });
  try {
    for (const envScope of ["dev", "staging", "prod"] as const) {
      const listed = vault.listSecretNamesAndHashes(projectId, envScope);
      for (const item of listed) {
        const secretId = `${projectId}:${envScope}:${item.name}`;
        try {
          const stored = await vault.readSecret(secretId);
          if (stored && stored.value.length > 0) {
            canaries.push(stored.value);
            redactor.register(item.name, stored.value);
          }
        } catch {
          // Skip undecryptable entries from other DPAPI contexts
        }
      }
    }
  } finally {
    state.close();
    global.close();
  }
}

function parseEntitiesFromFileMap(files: Readonly<Record<string, string>>): rehydration.ExportEntity[] {
  const entities: rehydration.ExportEntity[] = [];
  const allowedPrefixes = new Set(["features", "tasks", "specs", "decisions", "learnings", "artifacts"]);
  for (const [filePath, content] of Object.entries(files)) {
    if (!filePath.endsWith(".yaml") || filePath === "manifest.yaml" || filePath === "lease.yaml") continue;
    const prefix = filePath.split("/")[0] ?? "";
    if (!allowedPrefixes.has(prefix)) continue;
    entities.push(rehydration.parseEntity(content, filePath));
  }
  return entities;
}

function parseHistoryFromFileMap(files: Readonly<Record<string, string>>): rehydration.HistoryRecord[] {
  const history: rehydration.HistoryRecord[] = [];
  for (const [filePath, content] of Object.entries(files)) {
    if (!filePath.startsWith("history/") || !filePath.endsWith(".jsonl")) continue;
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      history.push(JSON.parse(trimmed) as rehydration.HistoryRecord);
    }
  }
  return history;
}

function readBundleBytes(params: Record<string, unknown>): Uint8Array | null {
  const bundlePath = readText(params.bundlePath);
  if (bundlePath && fs.existsSync(bundlePath)) {
    return new Uint8Array(fs.readFileSync(bundlePath));
  }
  const bundleBase64 = readText(params.bundleBase64);
  if (bundleBase64) {
    return new Uint8Array(Buffer.from(bundleBase64, "base64"));
  }
  return null;
}

function readEntities(raw: unknown): rehydration.ExportEntity[] {
  if (!Array.isArray(raw)) return [];
  const out: rehydration.ExportEntity[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = readText(rec.id);
    const kind = readText(rec.kind) as rehydration.EntityKind | null;
    const title = typeof rec.title === "string" ? rec.title : "";
    const text = typeof rec.text === "string" ? rec.text : "";
    const revision = typeof rec.revision === "number" ? rec.revision : 1;
    const fields =
      rec.fields && typeof rec.fields === "object" && !Array.isArray(rec.fields)
        ? (rec.fields as Record<string, unknown>)
        : {};
    if (id && kind) {
      out.push({ id, kind, revision, title, text, fields });
    }
  }
  return out;
}

function readHistory(raw: unknown): rehydration.HistoryRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: rehydration.HistoryRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const changeId = readText(rec.changeId) ?? readText(rec.id);
    const entityId = readText(rec.entityId) ?? "unknown";
    const revision = typeof rec.revision === "number" ? rec.revision : 1;
    const at = readText(rec.at) ?? readText(rec.timestamp) ?? new Date().toISOString();
    const summary = typeof rec.summary === "string" ? rec.summary : "";
    if (changeId) {
      out.push({ changeId, entityId, revision, at, summary });
    }
  }
  return out;
}

function readStringRecord(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

function orangeSlots(profileDir: string): unknown {
  const global = GlobalBrokerDb.open({ root: profileDir });
  try {
    const store = new broker.SqliteGlobalGrantStore(global);
    const ports = new broker.GlobalPortLeaseAdapter(global);
    const coordinator = new broker.MachineWideSlotCoordinator(LIMITS, ports);
    coordinator.setGovernorOrange(true);
    const orange = coordinator.snapshot().pool2WarmSlots;
    coordinator.setGovernorOrange(false);
    const restored = coordinator.snapshot().pool2WarmSlots;
    return { orange, restored, store: store.databasePath.length > 0 };
  } finally {
    global.close();
  }
}

function durableGrant(profileDir: string, params: Record<string, unknown>): unknown {
  const projectId = readText(params.projectId) ?? "proj-cafe";
  const connectionId = readText(params.connectionId) ?? "openrouter-key-1";
  const grantId = readText(params.grantId) ?? "grant-cafe";
  const root = path.join(profileDir, "broker");
  fs.mkdirSync(root, { recursive: true });
  const first = GlobalBrokerDb.open({ root });
  try {
    const store = new broker.SqliteGlobalGrantStore(first);
    store.seedPool(connectionId, "micro_usd", 2_500_000);
    store.insertGrant({
      grantId,
      projectId,
      connectionId,
      currency: "micro_usd",
      grantedAmount: 2_000_000,
      consumedAmount: 0,
      issuedAtMs: 1_000,
      expiresAtMs: 1_000 + broker.GRANT_TTL_MS,
      state: "issued",
    });
  } finally {
    first.close();
  }
  const second = GlobalBrokerDb.open({ root });
  try {
    const store = new broker.SqliteGlobalGrantStore(second);
    const row = store.getGrant(grantId);
    const ports = new broker.GlobalPortLeaseAdapter(second);
    const coordinator = new broker.MachineWideSlotCoordinator(LIMITS, ports);
    coordinator.leasePort(41_010, projectId, "preview", 1_000, null);
    const listed = coordinator.snapshot().portLeases;
    return {
      ok: row?.grantedAmount === 2_000_000 && row.projectId === projectId,
      remaining: store.getPoolRemaining(connectionId, "micro_usd"),
      ports: listed,
    };
  } finally {
    second.close();
  }
}

function rehydrateProbe(): unknown {
  const database = rehydration.rebuildStateDatabase({
    projectId: "proj-cafe",
    writerEpoch: 4,
    deviceId: "device-a",
    canonicalGraphSha256: "abc",
    entities: [
      {
        id: "F-12",
        kind: "feature",
        revision: 2,
        title: "Print dialog",
        text: "Print kitchen tickets",
        fields: { priority: "high" },
      },
      {
        id: "T-03",
        kind: "task",
        revision: 1,
        title: "Wire printer",
        text: "Connect ESC/POS",
        fields: { feature: "F-12" },
      },
    ],
    history: [],
    checks: [{ id: "CHK-07", featureId: "F-12", requirementId: "REQ-1" }],
  });
  try {
    const node = database.node("F-12");
    const check = database.node("CHK-07");
    const hits = database.search("print");
    const hash = node?.contentHash ?? "";
    return {
      path: database.path,
      onDisk: fs.existsSync(database.path),
      writerEpoch: database.writerEpoch(),
      title: node?.title ?? "",
      hashOk: /^sha256:[0-9a-f]{64}$/.test(hash),
      found: hits.some((hit) => hit.id === "F-12"),
      rollup: database.taskRollup("F-12"),
      check: check?.kind ?? "",
      memory: database.path === ":memory:",
    };
  } finally {
    database.close();
    deleteOwnedFolder(path.dirname(database.path), path.dirname(path.dirname(database.path)));
  }
}

function readText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function portabilityTempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ef-daemon-portability-"));
}
