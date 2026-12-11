import { describeIsolation, type HardeningTier, type IsolationDescription, type IsolationGuard } from "../worktree-isolation/policy.js";
import { createHostSandboxSelector } from "./host-selector.js";
import { TIER_PREFERENCE, type SandboxTierId } from "./types.js";

/** One tier's answer from a probe. `reason` is what diagnostics show. */
export interface TierAvailability {
  readonly available: boolean;
  readonly reason?: string;
}

/** Answers for the tiers that were probed. A tier without an answer counts as unavailable. */
export type TierAvailabilityProbe = () => Promise<Partial<Record<SandboxTierId, TierAvailability>>>;

export interface TierOutcome {
  readonly tier: SandboxTierId;
  readonly available: boolean;
  readonly reason: string;
  readonly timedOut: boolean;
}

/**
 * The one verdict for how commands run. Derived by `enforcingVerdictOf`; nothing else chooses it.
 * Isolation is always the worktree (one per agent). A hardening tier (A, B, or D) is used when present, and the Tier C
 * low-integrity guard is used best-effort when the broker is available. The verdict is never held.
 */
export interface EnforcingVerdict extends IsolationDescription {
  /** The optional hardening tier that runs commands, or "none". */
  readonly tier: HardeningTier;
}

export interface SandboxTierDetection {
  readonly probedAt: number;
  readonly durationMs: number;
  /** True when the whole probe did not finish within the timeout; every tier then counts as unavailable. */
  readonly timedOut: boolean;
  /** Raw per-tier outcomes in preference order (A, B, D, then C). Detail only: the verdict is `enforcing`. */
  readonly outcomes: readonly TierOutcome[];
  readonly enforcing: EnforcingVerdict;
}

export interface DetectSandboxTiersInput {
  readonly probe: TierAvailabilityProbe;
  readonly timeoutMs: number;
  readonly now?: () => number;
}

export interface TierVerdictRow {
  readonly tier: SandboxTierId;
  readonly available: boolean;
  readonly reason?: string;
}

/**
 * The single verdict rule: isolation is the worktree. The first available hardening tier (A, B, or D, in TIER_PREFERENCE
 * order) is reported as hardening; the Tier C guard is reported when available. Nothing here holds a build.
 * `openEnforcingSelector` and the daemon's `sandbox.status` both derive their verdict here.
 */
export function enforcingVerdictOf(rows: readonly TierVerdictRow[]): EnforcingVerdict {
  const byTier = new Map<SandboxTierId, TierVerdictRow>(rows.map((row) => [row.tier, row]));
  let hardening: HardeningTier = "none";
  for (const tier of TIER_PREFERENCE) {
    if (tier === "C") continue;
    if (byTier.get(tier)?.available === true) {
      hardening = tier;
      break;
    }
  }
  const guard: IsolationGuard = byTier.get("C")?.available === true ? "C" : "none";
  return { tier: hardening, ...describeIsolation({ hardening, guard }) };
}

type Settled =
  | { readonly kind: "answers"; readonly answers: Partial<Record<SandboxTierId, TierAvailability>> }
  | { readonly kind: "timeout" }
  | { readonly kind: "failed"; readonly message: string };

/**
 * Probes every tier once, within a timeout, records each tier's outcome, and derives the enforcing verdict from them.
 *
 * A probe that does not finish in time cannot be cancelled. Its answer is ignored and every tier reads as timed out.
 */
export async function detectSandboxTiers(input: DetectSandboxTiersInput): Promise<SandboxTierDetection> {
  const now = input.now ?? Date.now;
  const started = now();
  const settled = await settle(input.probe, input.timeoutMs);
  const outcomes = TIER_PREFERENCE.map((tier): TierOutcome => {
    if (settled.kind === "timeout") {
      return { tier, available: false, reason: `probe did not finish within ${input.timeoutMs} ms`, timedOut: true };
    }
    if (settled.kind === "failed") {
      return { tier, available: false, reason: `probe failed: ${settled.message}`, timedOut: false };
    }
    const answer = settled.answers[tier];
    if (answer === undefined) return { tier, available: false, reason: "not probed", timedOut: false };
    return {
      tier,
      available: answer.available,
      reason: answer.reason ?? (answer.available ? "available" : "not available"),
      timedOut: false,
    };
  });
  return {
    probedAt: started,
    durationMs: Math.max(0, now() - started),
    timedOut: settled.kind === "timeout",
    outcomes,
    enforcing: enforcingVerdictOf(outcomes),
  };
}

async function settle(probe: TierAvailabilityProbe, timeoutMs: number): Promise<Settled> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<Settled>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
  });
  const answered = (async (): Promise<Settled> => {
    try {
      return { kind: "answers", answers: await probe() };
    } catch (error) {
      return { kind: "failed", message: error instanceof Error ? error.message : String(error) };
    }
  })();
  try {
    return await Promise.race([answered, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The host probe: one selector, probed once, read through its diagnostic matrix. The same rows feed both the raw outcomes
 * and the enforcing verdict, so they cannot disagree.
 */
export function hostTierAvailabilityProbe(): TierAvailabilityProbe {
  return async () => {
    const selector = createHostSandboxSelector({ settings: { pinTierDForLinuxParity: false } });
    const matrix = await selector.diagnosticMatrix();
    const answers: Partial<Record<SandboxTierId, TierAvailability>> = {};
    for (const row of matrix.tiers) {
      answers[row.tier] = row.reason === undefined ? { available: row.available } : { available: row.available, reason: row.reason };
    }
    return answers;
  };
}

/**
 * Holds the last detection. The first `detect()` probes once; `reprobe()` probes again on demand. A probe already in
 * flight is shared, so concurrent callers do not start two probes.
 */
export class SandboxTierDetector {
  private current: SandboxTierDetection | null = null;
  private inFlight: Promise<SandboxTierDetection> | null = null;

  constructor(
    private readonly options: {
      readonly probe: TierAvailabilityProbe;
      readonly timeoutMs: number;
      readonly onDetected?: (detection: SandboxTierDetection) => void;
      readonly now?: () => number;
    },
  ) {}

  /** The cached detection, or null before the first probe. */
  get cached(): SandboxTierDetection | null {
    return this.current;
  }

  detect(): Promise<SandboxTierDetection> {
    if (this.current !== null) return Promise.resolve(this.current);
    return this.run();
  }

  reprobe(): Promise<SandboxTierDetection> {
    return this.run();
  }

  private run(): Promise<SandboxTierDetection> {
    if (this.inFlight !== null) return this.inFlight;
    const pending = detectSandboxTiers({
      probe: this.options.probe,
      timeoutMs: this.options.timeoutMs,
      ...(this.options.now === undefined ? {} : { now: this.options.now }),
    }).then((detection) => {
      this.current = detection;
      this.options.onDetected?.(detection);
      return detection;
    });
    this.inFlight = pending;
    pending.then(
      () => {
        if (this.inFlight === pending) this.inFlight = null;
      },
      () => {
        if (this.inFlight === pending) this.inFlight = null;
      },
    );
    return pending;
  }
}
