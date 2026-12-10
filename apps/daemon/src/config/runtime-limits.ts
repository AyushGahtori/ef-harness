/**
 * Limits that used to be literals scattered through the daemon. The defaults are exactly the old values.
 * `EF_HARNESS_LIMITS_JSON` may override any of them; unknown keys and wrong types are rejected with a clear error.
 */
export interface RuntimeLimits {
  /** Budget scope of a project's final audit, in cost units. */
  readonly finalAuditProjectLimitUnits: bigint;
  /** Cost reserved for one audit shard, in cost units. */
  readonly finalAuditCostPerShardUnits: bigint;
  readonly planningParallelism: {
    readonly hardwareSlots: number;
    readonly providerSlots: number;
    readonly developerMax: number;
  };
  /** Waits before the first and later retries of a transient gateway failure. */
  readonly gatewayRetryDelaysMs: readonly number[];
  /** Share of a model's context a session may fill before it is compacted. */
  readonly compactionThresholdShare: number;
  /** `planning.secondModelReview` in EF_HARNESS_LIMITS_JSON: a second model reviews the plan before it is shown. Off by default. */
  readonly planningSecondModelReview: boolean;
}

export const DEFAULT_RUNTIME_LIMITS: RuntimeLimits = Object.freeze({
  finalAuditProjectLimitUnits: 1_000_000n,
  finalAuditCostPerShardUnits: 100n,
  // The provider limit is 6; the effective parallelism is still capped by hardwareSlots (4), as before.
  planningParallelism: Object.freeze({ hardwareSlots: 4, providerSlots: 6, developerMax: 4 }),
  gatewayRetryDelaysMs: Object.freeze([2000, 5000]),
  compactionThresholdShare: 0.6,
  planningSecondModelReview: false,
});

export const LIMITS_ENV_VAR = "EF_HARNESS_LIMITS_JSON";

const TOP_KEYS = ["finalAuditProjectLimitUnits", "finalAuditCostPerShardUnits", "planningParallelism", "gatewayRetryDelaysMs", "compactionThresholdShare", "planning"] as const;
const PARALLELISM_KEYS = ["hardwareSlots", "providerSlots", "developerMax"] as const;

export class RuntimeLimitsError extends Error {
  constructor(message: string) {
    super(`${LIMITS_ENV_VAR}: ${message}`);
    this.name = "RuntimeLimitsError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function units(value: unknown, key: string): bigint {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return BigInt(value);
  if (typeof value === "string" && /^[1-9][0-9]*$/.test(value)) return BigInt(value);
  throw new RuntimeLimitsError(`${key} must be a positive integer (a number or a digit string)`);
}

function positiveInt(value: unknown, key: string): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  throw new RuntimeLimitsError(`${key} must be a positive integer`);
}

/** Merges a JSON override onto the defaults. Throws a RuntimeLimitsError on unknown keys or wrong types. */
export function resolveRuntimeLimits(raw: string | undefined): RuntimeLimits {
  if (raw === undefined || raw.trim() === "") return DEFAULT_RUNTIME_LIMITS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new RuntimeLimitsError(`not valid JSON (${error instanceof Error ? error.message : String(error)})`);
  }
  if (!isRecord(parsed)) throw new RuntimeLimitsError("must be a JSON object");
  for (const key of Object.keys(parsed)) {
    if (!(TOP_KEYS as readonly string[]).includes(key)) throw new RuntimeLimitsError(`unknown key ${key}; allowed: ${TOP_KEYS.join(", ")}`);
  }
  let parallelism = DEFAULT_RUNTIME_LIMITS.planningParallelism;
  if (parsed.planningParallelism !== undefined) {
    const value = parsed.planningParallelism;
    if (!isRecord(value)) throw new RuntimeLimitsError("planningParallelism must be an object");
    for (const key of Object.keys(value)) {
      if (!(PARALLELISM_KEYS as readonly string[]).includes(key)) throw new RuntimeLimitsError(`unknown key planningParallelism.${key}`);
    }
    parallelism = Object.freeze({
      hardwareSlots: value.hardwareSlots === undefined ? parallelism.hardwareSlots : positiveInt(value.hardwareSlots, "planningParallelism.hardwareSlots"),
      providerSlots: value.providerSlots === undefined ? parallelism.providerSlots : positiveInt(value.providerSlots, "planningParallelism.providerSlots"),
      developerMax: value.developerMax === undefined ? parallelism.developerMax : positiveInt(value.developerMax, "planningParallelism.developerMax"),
    });
  }
  let delays = DEFAULT_RUNTIME_LIMITS.gatewayRetryDelaysMs;
  if (parsed.gatewayRetryDelaysMs !== undefined) {
    const value = parsed.gatewayRetryDelaysMs;
    if (!Array.isArray(value) || !value.every((item) => typeof item === "number" && Number.isFinite(item) && item >= 0)) {
      throw new RuntimeLimitsError("gatewayRetryDelaysMs must be an array of non-negative numbers");
    }
    delays = Object.freeze([...(value as number[])]);
  }
  let share = DEFAULT_RUNTIME_LIMITS.compactionThresholdShare;
  if (parsed.compactionThresholdShare !== undefined) {
    const value = parsed.compactionThresholdShare;
    if (typeof value !== "number" || !(value > 0 && value <= 1)) throw new RuntimeLimitsError("compactionThresholdShare must be a number above 0 and at most 1");
    share = value;
  }
  let secondModelReview = DEFAULT_RUNTIME_LIMITS.planningSecondModelReview;
  if (parsed.planning !== undefined) {
    const value = parsed.planning;
    if (!isRecord(value)) throw new RuntimeLimitsError("planning must be an object");
    for (const key of Object.keys(value)) {
      if (key !== "secondModelReview") throw new RuntimeLimitsError(`unknown key planning.${key}`);
    }
    if (value.secondModelReview !== undefined) {
      if (typeof value.secondModelReview !== "boolean") throw new RuntimeLimitsError("planning.secondModelReview must be true or false");
      secondModelReview = value.secondModelReview;
    }
  }
  return Object.freeze({
    finalAuditProjectLimitUnits:
      parsed.finalAuditProjectLimitUnits === undefined ? DEFAULT_RUNTIME_LIMITS.finalAuditProjectLimitUnits : units(parsed.finalAuditProjectLimitUnits, "finalAuditProjectLimitUnits"),
    finalAuditCostPerShardUnits:
      parsed.finalAuditCostPerShardUnits === undefined ? DEFAULT_RUNTIME_LIMITS.finalAuditCostPerShardUnits : units(parsed.finalAuditCostPerShardUnits, "finalAuditCostPerShardUnits"),
    planningParallelism: parallelism,
    gatewayRetryDelaysMs: delays,
    compactionThresholdShare: share,
    planningSecondModelReview: secondModelReview,
  });
}

/** The limits of this process: the defaults plus the environment override, read once. */
export const RUNTIME_LIMITS: RuntimeLimits = resolveRuntimeLimits(process.env[LIMITS_ENV_VAR]);
