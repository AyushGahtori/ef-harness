import type { GlobalBrokerDb } from "@ef-harness/db";
import type { ThreePoolCapacityScheduler } from "@ef-harness/governor";
import { AllowancePacingController, pacing } from "@ef-harness/providers";

export interface PacingAdmissionResult {
  readonly allowed: boolean;
  readonly grantId?: string;
  readonly reason?: string;
  readonly pacingState: string;
  readonly cwnd: number;
}

function parseRetryAfterSeconds(headers: Readonly<Record<string, string>>): number | null {
  const raw = headers["retry-after"];
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds);
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.round((dateMs - Date.now()) / 1_000));
  }
  return null;
}

function parseUsedPpmFromHeaders(headers: Readonly<Record<string, string>>): number | null {
  const primaryUsed = headers["x-codex-primary-used-percent"] ?? headers["x-codex-secondary-used-percent"];
  if (primaryUsed !== undefined) {
    const pct = Number(primaryUsed);
    if (Number.isFinite(pct)) {
      return Math.max(0, Math.min(1_000_000, Math.round(pct * 10_000)));
    }
  }

  const pairs: Array<[string, string]> = [
    ["x-ratelimit-remaining-requests", "x-ratelimit-limit-requests"],
    ["x-ratelimit-remaining-tokens", "x-ratelimit-limit-tokens"],
    ["anthropic-ratelimit-requests-remaining", "anthropic-ratelimit-requests-limit"],
    ["anthropic-ratelimit-tokens-remaining", "anthropic-ratelimit-tokens-limit"],
  ];
  let maxUsedPpm: number | null = null;
  for (const [remKey, limitKey] of pairs) {
    const remRaw = headers[remKey];
    const limRaw = headers[limitKey];
    if (remRaw === undefined || limRaw === undefined) continue;
    const rem = Number(remRaw);
    const lim = Number(limRaw);
    if (!Number.isFinite(rem) || !Number.isFinite(lim) || lim <= 0) continue;
    const usedPpm = Math.max(0, Math.min(1_000_000, Math.round(((lim - rem) / lim) * 1_000_000)));
    if (maxUsedPpm === null || usedPpm > maxUsedPpm) {
      maxUsedPpm = usedPpm;
    }
  }
  return maxUsedPpm;
}

/** The connections this process has already cleared of a dead process's holds, per shared record. */
const clearedConnections = new WeakMap<GlobalBrokerDb, Set<string>>();

/**
 * Bridges `AllowancePacingController` (`@ef-harness/providers`) with `ProviderRelay`
 * response headers and `ThreePoolCapacityScheduler` (`@ef-harness/governor`) task admissions.
 */
export class DaemonAllowancePacingBridge {
  readonly controller: AllowancePacingController;
  private readonly registered = new Set<string>();
  private readonly lastRemainingPercent = new Map<string, number>();

  constructor(
    projectId: string,
    private readonly getBroker: () => GlobalBrokerDb | null,
    private readonly now: () => number = () => Date.now(),
    diskFreeBytes: () => number = () => 64 * 1024 * 1024 * 1024,
  ) {
    const broker = getBroker();
    const repo = broker
      ? new pacing.BrokerGlobalConnectionWindowRepo("", broker)
      : new pacing.InMemoryGlobalConnectionWindowRepo();
    this.controller = new AllowancePacingController({
      projectId,
      repo,
      windDown: new pacing.RecordingWindDown(),
      board: new pacing.RecordingBoardHealth(),
      ledger: new pacing.RecordingBudgetLedger(),
      preflight: {
        connectionHealthy: () => true,
        pendingConflicts: () => 0,
        pendingHolds: () => 0,
        diskFreeBytes,
      },
      weightSink: new pacing.RecordingAllowanceWeightSink(),
      now,
    });
  }

  async ensureConnection(connectionId: string, provider: string): Promise<void> {
    if (this.registered.has(connectionId)) return;
    const startMs = this.now();
    await this.controller.registerConnection({
      connectionId,
      provider,
      reserveFraction: 0.25,
      connectionMaxCap: 8,
      hardwareCap: 4,
      windows: [
        {
          kind: "5h",
          windowStartMs: startMs,
          windowEndMs: startMs + pacing.FIVE_HOUR_MS,
        },
      ],
      priors: [],
    });
    const broker = this.getBroker();
    if (broker) {
      const cleared = clearedConnections.get(broker) ?? new Set<string>();
      if (!cleared.has(connectionId)) {
        cleared.add(connectionId);
        clearedConnections.set(broker, cleared);
        await this.controller.releaseAbandoned(connectionId);
      }
    }
    this.registered.add(connectionId);
  }

  async observeProviderResponse(input: {
    readonly connectionId: string;
    readonly provider: string;
    readonly modelId: string;
    readonly status: number;
    readonly headers?: Readonly<Record<string, string>>;
    readonly effectiveTokens?: number;
  }): Promise<void> {
    await this.ensureConnection(input.connectionId, input.provider);
    const headers = input.headers ?? {};
    const retryAfterSeconds = parseRetryAfterSeconds(headers);
    const usedPpm = parseUsedPpmFromHeaders(headers);
    const remainingPct = usedPpm !== null ? Math.max(0, Math.min(100, 100 - usedPpm / 10_000)) : null;

    if (input.status === 429 || input.status === 503) {
      await this.controller.observeProviderSignal({
        connectionId: input.connectionId,
        signal: {
          httpStatus: input.status,
          bodyText: `HTTP ${String(input.status)} from ${input.provider}`,
          retryAfterSeconds,
          remainingPercent: remainingPct,
          copilotRemaining: null,
          openRouterCredit: null,
          nowMs: this.now(),
          resetAtMs: null,
        },
      });
    }

    if (usedPpm !== null && remainingPct !== null) {
      const prevPct = this.lastRemainingPercent.get(input.connectionId) ?? null;
      this.lastRemainingPercent.set(input.connectionId, remainingPct);

      await this.controller.observeSiwcHeaders({
        connectionId: input.connectionId,
        modelId: input.modelId,
        effectiveTokens: input.effectiveTokens ?? 1_000,
        windowKind: "5h",
        previous: prevPct !== null ? { remainingPercent: prevPct, retryAfterSeconds: null, resetAtMs: null } : null,
        next: { remainingPercent: remainingPct, retryAfterSeconds, resetAtMs: null },
      });

      await this.controller.observeAuthoritativeUsage({
        connectionId: input.connectionId,
        windowKind: "5h",
        usedPpm,
        source: "header_remaining_percent",
      });
    }
  }

  async gateSchedulerAdmission(input: {
    readonly governor: ThreePoolCapacityScheduler;
    readonly connectionId: string;
    readonly provider: string;
    readonly modelId: string;
    readonly taskId: string;
  }): Promise<PacingAdmissionResult> {
    await this.ensureConnection(input.connectionId, input.provider);
    const telemetry = await this.controller.telemetry(input.connectionId);

    if (
      telemetry.pacingState !== "normal" ||
      telemetry.cwnd <= 0 ||
      telemetry.windowUsedPpm >= telemetry.reserveCeilingPpm
    ) {
      input.governor.setThinkingBounds({ providerPacingCap: 0 });
      return {
        allowed: false,
        reason: `allowance_${telemetry.pacingState}`,
        pacingState: telemetry.pacingState,
        cwnd: 0,
      };
    }

    const decision = await this.controller.requestSlot({
      connectionId: input.connectionId,
      taskId: input.taskId,
      modelId: input.modelId,
      effectiveTokens: 4_000,
      role: "worker",
      priority: "background",
    });

    if (!decision.ok) {
      input.governor.setThinkingBounds({ providerPacingCap: 0 });
      return {
        allowed: false,
        reason: decision.reason,
        pacingState: decision.pacingState,
        cwnd: 0,
      };
    }

    input.governor.setThinkingBounds({ providerPacingCap: Math.max(1, telemetry.cwnd) });
    return {
      allowed: true,
      grantId: decision.grantId,
      pacingState: decision.pacingState,
      cwnd: telemetry.cwnd,
    };
  }

  async completeGrant(input: {
    readonly connectionId: string;
    readonly grantId: string;
    readonly modelId: string;
    readonly tokensIn: number;
    readonly tokensOut: number;
  }): Promise<void> {
    await this.controller.completeTurn({
      connectionId: input.connectionId,
      grantId: input.grantId,
      actualPpm: 0,
      effectiveTokens: Math.max(1, input.tokensIn + input.tokensOut),
      modelId: input.modelId,
      deltaPpm: null,
      quotaSource: null,
    });
  }
}
