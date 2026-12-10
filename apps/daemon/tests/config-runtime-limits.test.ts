// covers: AREA-BOOT — runtime limit config: defaults, a valid override, unknown keys refused
import { describe, expect, it } from "vitest";
import { DEFAULT_RUNTIME_LIMITS, RUNTIME_LIMITS, RuntimeLimitsError, resolveRuntimeLimits } from "../src/config/runtime-limits.js";

describe("P06 runtime limits", () => {
  it("defaults equal the old literals", () => {
    expect(DEFAULT_RUNTIME_LIMITS.finalAuditProjectLimitUnits).toBe(1_000_000n);
    expect(DEFAULT_RUNTIME_LIMITS.finalAuditCostPerShardUnits).toBe(100n);
    expect(DEFAULT_RUNTIME_LIMITS.planningParallelism).toEqual({ hardwareSlots: 4, providerSlots: 6, developerMax: 4 });
    expect([...DEFAULT_RUNTIME_LIMITS.gatewayRetryDelaysMs]).toEqual([2000, 5000]);
    expect(DEFAULT_RUNTIME_LIMITS.compactionThresholdShare).toBe(0.6);
    expect(resolveRuntimeLimits(undefined)).toBe(DEFAULT_RUNTIME_LIMITS);
    expect(RUNTIME_LIMITS.finalAuditProjectLimitUnits).toBe(1_000_000n);
    expect(Object.isFrozen(DEFAULT_RUNTIME_LIMITS)).toBe(true);
  });

  it("applies a valid override and keeps the other defaults", () => {
    const limits = resolveRuntimeLimits(
      JSON.stringify({ finalAuditProjectLimitUnits: "2500000", planningParallelism: { providerSlots: 2 }, gatewayRetryDelaysMs: [100, 200, 400], compactionThresholdShare: 0.5 }),
    );
    expect(limits.finalAuditProjectLimitUnits).toBe(2_500_000n);
    expect(limits.finalAuditCostPerShardUnits).toBe(100n);
    expect(limits.planningParallelism).toEqual({ hardwareSlots: 4, providerSlots: 2, developerMax: 4 });
    expect([...limits.gatewayRetryDelaysMs]).toEqual([100, 200, 400]);
    expect(limits.compactionThresholdShare).toBe(0.5);
  });

  it("throws a clear error for unknown keys, wrong types and bad JSON", () => {
    for (const bad of ["{", "[]", '{"nope":1}', '{"planningParallelism":{"x":1}}', '{"finalAuditCostPerShardUnits":-1}', '{"gatewayRetryDelaysMs":"fast"}', '{"compactionThresholdShare":2}', '{"planningParallelism":{"hardwareSlots":1.5}}']) {
      expect(() => resolveRuntimeLimits(bad), bad).toThrow(RuntimeLimitsError);
    }
    expect(() => resolveRuntimeLimits('{"nope":1}')).toThrow(/EF_HARNESS_LIMITS_JSON: unknown key nope/);
  });
});
