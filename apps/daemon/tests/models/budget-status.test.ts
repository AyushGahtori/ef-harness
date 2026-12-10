// covers: AREA-CONN — model budget status reports spend and cap
import { describe, expect, it } from "vitest";
import {
  allowancePctFromTelemetry,
  AllowanceReadingCache,
  BUDGET_CAP_SETTING,
  BUDGET_DAILY_CAP_SETTING,
  budgetStatusBody,
  MAX_BUDGET_CAP_MICRO_USD,
  nextUtcMidnightIso,
  parseBudgetCapRequest,
  readBudgetCap,
  readDailyCap,
} from "../../src/models/budget-status.js";

const NOW = Date.UTC(2026, 11, 7, 15, 30);

describe("budget status (budget.status / budget.setCap)", () => {
  it("reports spend against the cap, and parks when spend plus reservations reach it", () => {
    const under = budgetStatusBody({ spentMicroUsd: 4_000_000, reservedMicroUsd: 1_000_000, capMicroUsd: 10_000_000, daily: null, nowMs: NOW });
    expect(under).toMatchObject({ parked: false, parkedReason: null, capMicroUsd: 10_000_000, spentMicroUsd: 4_000_000 });

    const atCap = budgetStatusBody({ spentMicroUsd: 9_000_000, reservedMicroUsd: 1_000_000, capMicroUsd: 10_000_000, daily: null, nowMs: NOW });
    expect(atCap).toMatchObject({ parked: true, parkedReason: "project_budget", resetsAt: null });
  });

  it("treats a cap of zero as no limit, never as exceeded", () => {
    const body = budgetStatusBody({ spentMicroUsd: 5_000_000, reservedMicroUsd: 0, capMicroUsd: 0, daily: null, nowMs: NOW });
    expect(body).toMatchObject({ parked: false, parkedReason: null, capMicroUsd: 0 });
  });

  it("parks for the daily spend cap and names the next UTC midnight as the reset", () => {
    const body = budgetStatusBody({
      spentMicroUsd: 1_000_000,
      reservedMicroUsd: 0,
      capMicroUsd: 10_000_000,
      daily: { allowed: false, spentMicroUsd: 20_000_000, capMicroUsd: 20_000_000 },
      nowMs: NOW,
    });
    expect(body).toMatchObject({ parked: true, parkedReason: "daily_spend", dailyCapMicroUsd: 20_000_000, dailySpentMicroUsd: 20_000_000 });
    expect(body.resetsAt).toBe("2026-12-08T00:00:00.000Z");
  });

  it("reports no pacing data as null, never as zero", () => {
    expect(budgetStatusBody({ spentMicroUsd: 0, reservedMicroUsd: 0, capMicroUsd: 10_000_000, daily: null, nowMs: NOW }).allowancePct).toBeNull();
  });

  it("reads a stored cap only when it is a positive number within the guard", () => {
    const store = (value: unknown) => ({ getSetting: (key: string) => (key === BUDGET_CAP_SETTING ? value : undefined), setSetting: () => undefined });
    expect(readBudgetCap(store(15_000_000))).toBe(15_000_000);
    expect(readBudgetCap(store("15000000"))).toBe(15_000_000);
    expect(readBudgetCap(store(0))).toBeUndefined();
    expect(readBudgetCap(store(-1))).toBeUndefined();
    expect(readBudgetCap(store("garbage"))).toBeUndefined();
    expect(readBudgetCap(store(MAX_BUDGET_CAP_MICRO_USD + 1))).toBeUndefined();
    expect(readBudgetCap(store(undefined))).toBeUndefined();
  });

  it("refuses a cap that is zero, negative, non-numeric or above the guard", () => {
    expect(parseBudgetCapRequest({ capMicroUsd: 15_000_000 })).toBe(15_000_000);
    expect(() => parseBudgetCapRequest({ capMicroUsd: 0 })).toThrow("positive");
    expect(() => parseBudgetCapRequest({ capMicroUsd: -5 })).toThrow("positive");
    expect(() => parseBudgetCapRequest({ capMicroUsd: "5" })).toThrow("positive");
    expect(() => parseBudgetCapRequest({})).toThrow("positive");
    expect(() => parseBudgetCapRequest({ capMicroUsd: MAX_BUDGET_CAP_MICRO_USD + 1 })).toThrow("guard");
  });

  it("computes the next UTC midnight from any time of day", () => {
    expect(nextUtcMidnightIso(Date.UTC(2026, 11, 7, 0, 0))).toBe("2026-12-08T00:00:00.000Z");
    expect(nextUtcMidnightIso(Date.UTC(2026, 11, 31, 23, 59))).toBe("2027-01-01T00:00:00.000Z");
  });

  it("reads the stored daily cap from its own setting, separate from the project cap", () => {
    const store = (values: Record<string, unknown>) => ({ getSetting: (key: string) => values[key], setSetting: () => undefined });
    const both = store({ [BUDGET_CAP_SETTING]: 15_000_000, [BUDGET_DAILY_CAP_SETTING]: 3_000_000 });
    expect(readBudgetCap(both)).toBe(15_000_000);
    expect(readDailyCap(both)).toBe(3_000_000);
    expect(readDailyCap(store({ [BUDGET_CAP_SETTING]: 15_000_000 }))).toBeUndefined();
  });

  it("turns telemetry into a whole percentage, and reads no window as no data rather than zero", () => {
    expect(allowancePctFromTelemetry({ resetAt: NOW + 3_600_000, windowUsedPpm: 425_000 })).toBe(43);
    expect(allowancePctFromTelemetry({ resetAt: NOW + 3_600_000, windowUsedPpm: 1_250_000 })).toBe(100);
    expect(allowancePctFromTelemetry({ resetAt: null, windowUsedPpm: 0 })).toBeNull();
    expect(allowancePctFromTelemetry({ resetAt: NOW, windowUsedPpm: Number.NaN })).toBeNull();
  });

  it("serves the last allowance reading at once and refreshes at most once per 30 s per connection", () => {
    let clock = 1_000_000;
    const cache = new AllowanceReadingCache(30_000, () => clock);
    expect(cache.peek("conn-openai")).toEqual({ pct: null, due: true });
    expect(cache.markPending("conn-openai")).toBe(true);
    expect(cache.markPending("conn-openai")).toBe(false);
    cache.settle("conn-openai", 42);

    clock += 29_999;
    expect(cache.peek("conn-openai")).toEqual({ pct: 42, due: false });
    clock += 1;
    expect(cache.peek("conn-openai")).toEqual({ pct: 42, due: true });
    expect(cache.markPending("conn-openai")).toBe(true);
    cache.settle("conn-openai", null);
    expect(cache.peek("conn-other")).toEqual({ pct: null, due: true });
  });
});
