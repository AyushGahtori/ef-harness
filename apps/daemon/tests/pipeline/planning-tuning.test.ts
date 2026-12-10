// covers: AREA-PLAN — BUG-017 planning tuning: deadline per task, retry cap per call, and the planning.secondModelReview setting
import { describe, expect, it } from "vitest";
import { resolveRuntimeLimits, DEFAULT_RUNTIME_LIMITS } from "../../src/config/runtime-limits.js";
import { MAX_RETRIES_PER_CALL, networkRetryDelaysWithin } from "../../src/pipeline/network-retry.js";
import { planningDeadlineFor } from "../../src/pipeline/planning-stage-support.js";

describe("planning tuning (BUG-017)", () => {
  it("gives a run max(30 minutes, tasks x 45 s)", () => {
    expect(planningDeadlineFor(10)).toBe(1_800_000);
    expect(planningDeadlineFor(70)).toBe(70 * 45_000);
  });

  it("keeps gateway and network retries of one call at 3 in all", () => {
    expect(MAX_RETRIES_PER_CALL).toBe(3);
    // The gateway retries twice by default, so the planning network retry keeps one wait.
    expect(networkRetryDelaysWithin(DEFAULT_RUNTIME_LIMITS.gatewayRetryDelaysMs.length)).toHaveLength(1);
    expect(networkRetryDelaysWithin(0)).toHaveLength(3);
    expect(networkRetryDelaysWithin(3)).toHaveLength(0);
  });

  it("uses a provider limit of 6 by default, and the review setting is off unless turned on", () => {
    expect(DEFAULT_RUNTIME_LIMITS.planningParallelism.providerSlots).toBe(6);
    expect(DEFAULT_RUNTIME_LIMITS.planningSecondModelReview).toBe(false);
    expect(resolveRuntimeLimits(undefined).planningSecondModelReview).toBe(false);
    expect(resolveRuntimeLimits(JSON.stringify({ planning: { secondModelReview: true } })).planningSecondModelReview).toBe(true);
    expect(() => resolveRuntimeLimits(JSON.stringify({ planning: { secondModelReview: "yes" } }))).toThrow(/true or false/);
    expect(() => resolveRuntimeLimits(JSON.stringify({ planning: { other: true } }))).toThrow(/unknown key planning.other/);
  });
});
