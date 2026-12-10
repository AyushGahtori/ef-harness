import type { SettingsStore } from "./role-model-settings.js";

/**
 * Project budget state for the EF plugin (`budget.status`, `budget.setCap`). The cap is one micro-USD number per
 * daemon profile, stored in global.db settings so a raised budget survives a restart. A cap of zero or less is
 * never stored: the plugin reads "no limit" from a missing cap, and the gateway refuses every call at zero.
 */
export const BUDGET_CAP_SETTING = "budget_cap_micro_usd";

/** The largest cap a person can set through the plugin: $1,000,000. Guards against a mistyped number. */
export const MAX_BUDGET_CAP_MICRO_USD = 1_000_000_000_000;

export interface DailySpendReading {
  readonly allowed: boolean;
  readonly spentMicroUsd: number;
  readonly capMicroUsd: number;
}

export interface BudgetStatusInput {
  readonly spentMicroUsd: number;
  readonly reservedMicroUsd: number;
  readonly capMicroUsd: number;
  /** Null when the build coordinator is not running for this project. */
  readonly daily: DailySpendReading | null;
  readonly nowMs: number;
}

export interface BudgetStatusBody {
  readonly spentMicroUsd: number;
  readonly reservedMicroUsd: number;
  /** Zero means the project has no limit. */
  readonly capMicroUsd: number;
  readonly parked: boolean;
  readonly parkedReason: "project_budget" | "daily_spend" | null;
  readonly dailySpentMicroUsd: number | null;
  readonly dailyCapMicroUsd: number | null;
  /** The next UTC midnight when the daily cap resets; null when no daily cap applies. */
  readonly resetsAt: string | null;
  /** Subscription allowance pacing; null because this status path has no pacing reading for the connection. */
  readonly allowancePct: null;
}

/** The daily spend cap, stored like the project cap. Absent means no daily cap, which is the default. */
export const BUDGET_DAILY_CAP_SETTING = "budget_daily_cap_micro_usd";

export function readBudgetCap(store: SettingsStore): number | undefined {
  return readCapSetting(store, BUDGET_CAP_SETTING);
}

export function readDailyCap(store: SettingsStore): number | undefined {
  return readCapSetting(store, BUDGET_DAILY_CAP_SETTING);
}

function readCapSetting(store: SettingsStore, key: string): number | undefined {
  const raw = store.getSetting(key);
  const value = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
  return Number.isFinite(value) && value > 0 && value <= MAX_BUDGET_CAP_MICRO_USD ? Math.floor(value) : undefined;
}

/** `budget.setCap {capMicroUsd}`: a positive whole number of micro-USD within the guard. Throws with a reason. */
export function parseBudgetCapRequest(input: unknown): number {
  const record = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const cap = record.capMicroUsd;
  if (typeof cap !== "number" || !Number.isFinite(cap) || cap <= 0) {
    throw new Error("capMicroUsd must be a positive number of micro-USD");
  }
  if (cap > MAX_BUDGET_CAP_MICRO_USD) throw new Error("capMicroUsd is above the $1,000,000 guard");
  return Math.floor(cap);
}

export function nextUtcMidnightIso(nowMs: number): string {
  const day = new Date(nowMs);
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1)).toISOString();
}

export function budgetStatusBody(input: BudgetStatusInput): BudgetStatusBody {
  const { spentMicroUsd, reservedMicroUsd, capMicroUsd, daily } = input;
  const projectParked = capMicroUsd > 0 && spentMicroUsd + reservedMicroUsd >= capMicroUsd;
  const dailyParked = daily !== null && daily.capMicroUsd > 0 && !daily.allowed;
  const parkedReason = dailyParked ? "daily_spend" : projectParked ? "project_budget" : null;
  return {
    spentMicroUsd,
    reservedMicroUsd,
    capMicroUsd: Math.max(0, capMicroUsd),
    parked: parkedReason !== null,
    parkedReason,
    dailySpentMicroUsd: daily !== null && daily.capMicroUsd > 0 ? daily.spentMicroUsd : null,
    dailyCapMicroUsd: daily !== null && daily.capMicroUsd > 0 ? daily.capMicroUsd : null,
    resetsAt: daily !== null && daily.capMicroUsd > 0 ? nextUtcMidnightIso(input.nowMs) : null,
    allowancePct: null,
  };
}

/**
 * The subscription allowance used, as a percentage, from a pacing reading. Null when the connection has no pacing
 * window (resetAt null): that is "no data", never a zero.
 */
export function allowancePctFromTelemetry(telemetry: { readonly resetAt: number | null; readonly windowUsedPpm: number }): number | null {
  if (telemetry.resetAt === null || !Number.isFinite(telemetry.windowUsedPpm)) return null;
  return Math.min(100, Math.max(0, Math.round(telemetry.windowUsedPpm / 10_000)));
}

/**
 * Last known allowance percentage per connection. A read never waits: it returns the last value at once and says when a
 * refresh is due, and only one refresh per connection runs at a time. The TTL is the at-most-once-per-30-s rule.
 */
export class AllowanceReadingCache {
  private readonly entries = new Map<string, { readonly pct: number | null; readonly at: number }>();
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly ttlMs = 30_000,
    private readonly now: () => number = () => Date.now(),
  ) {}

  peek(connectionId: string): { readonly pct: number | null; readonly due: boolean } {
    const entry = this.entries.get(connectionId);
    if (!entry) return { pct: null, due: true };
    return { pct: entry.pct, due: this.now() - entry.at >= this.ttlMs };
  }

  /** Returns true when the caller should start the refresh (no other refresh for this connection is running). */
  markPending(connectionId: string): boolean {
    if (this.inFlight.has(connectionId)) return false;
    this.inFlight.add(connectionId);
    return true;
  }

  settle(connectionId: string, pct: number | null): void {
    this.entries.set(connectionId, { pct, at: this.now() });
    this.inFlight.delete(connectionId);
  }
}
