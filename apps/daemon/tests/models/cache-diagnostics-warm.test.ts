// covers: AREA-CONN — warmHitRatio leaves out the first call of each lineage
import { describe, expect, it } from "vitest";
import type { UsageReceiptRow } from "@ef-harness/shared-contracts";
import { buildCacheDiagnostics } from "../../src/models/cache-diagnostics.js";

const base: UsageReceiptRow = {
  timestamp: 1,
  project: "p",
  feature: "",
  taskId: "t",
  role: "architect",
  connection: "deepseek",
  model: "deepseek-flash",
  phase: "paperwork",
  currency: "micro_usd",
  inputTokens: 1000,
  cachedTokens: 0,
  outputTokens: 10,
  reasoningTokens: 0,
  costMicroUsd: 1,
  lineageKey: "L",
} as UsageReceiptRow;

const flatPrice = (_p: string, _m: string, usage: { inputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number }) =>
  usage.inputTokens * 10 + usage.cacheReadInputTokens * 1 + usage.cacheCreationInputTokens * 12;

describe("warmHitRatio", () => {
  it("leaves out the cold first call of a lineage, so a short task is not read as a fault", () => {
    const rows: UsageReceiptRow[] = [
      { ...base, timestamp: 1, cachedTokens: 0 },
      { ...base, timestamp: 2, cachedTokens: 900 },
      { ...base, timestamp: 3, cachedTokens: 900 },
    ];
    const report = buildCacheDiagnostics(rows, flatPrice);
    expect(report.total.hitRatio).toBe(0.6);
    expect(report.total.warmHitRatio).toBe(0.9);
    expect(report.roles[0]?.warmHitRatio).toBe(0.9);
  });

  it("counts the first call of each lineage separately", () => {
    const rows: UsageReceiptRow[] = [
      { ...base, timestamp: 1, lineageKey: "A", cachedTokens: 0 },
      { ...base, timestamp: 2, lineageKey: "B", cachedTokens: 0 },
      { ...base, timestamp: 3, lineageKey: "A", cachedTokens: 500 },
      { ...base, timestamp: 4, lineageKey: "B", cachedTokens: 250 },
    ];
    const report = buildCacheDiagnostics(rows, flatPrice);
    expect(report.total.warmHitRatio).toBe(0.375);
  });

  it("is zero for a role with no warm call, and does not change hitRatio", () => {
    const report = buildCacheDiagnostics([{ ...base, cachedTokens: 800 }], flatPrice);
    expect(report.roles[0]?.warmHitRatio).toBe(0);
    expect(report.total.warmHitRatio).toBe(0);
    expect(report.total.hitRatio).toBe(0.8);
  });

  it("reports each role on its own warm calls", () => {
    const rows: UsageReceiptRow[] = [
      { ...base, timestamp: 1, role: "architect", cachedTokens: 0 },
      { ...base, timestamp: 2, role: "architect", cachedTokens: 1000 },
      { ...base, timestamp: 3, role: "taskAuthor", lineageKey: "T", cachedTokens: 0 },
      { ...base, timestamp: 4, role: "taskAuthor", lineageKey: "T", cachedTokens: 0 },
    ];
    const report = buildCacheDiagnostics(rows, flatPrice);
    const byRole = Object.fromEntries(report.roles.map((row) => [row.role, row.warmHitRatio]));
    expect(byRole).toEqual({ architect: 1, taskAuthor: 0 });
  });
});
