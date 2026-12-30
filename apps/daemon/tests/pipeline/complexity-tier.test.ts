import { describe, expect, it } from "vitest";
import { classifyComplexityTier } from "../../src/pipeline/complexity-tier.js";

describe("V2 P1.1 adaptive complexity tier classifier", () => {
  it("classifies small brownfield edits as XS with 1 task and skipped Phase 0", () => {
    const plan = classifyComplexityTier({
      existingRepo: true,
      featureCount: 1,
      tableCount: 0,
      endpointCount: 0,
      filesTouched: 2,
    });
    expect(plan.tier).toBe("XS");
    expect(plan.maxLeafTasksTotal).toBe(1);
    expect(plan.skipPhase0Scaffold).toBe(true);
  });

  it("classifies a 1-feature To-Do app as S with compact vertical-slice bounds", () => {
    const plan = classifyComplexityTier({
      featureCount: 1,
      tableCount: 1,
      endpointCount: 5,
      hasAuth: false,
    });
    expect(plan.tier).toBe("S");
    expect(plan.maxLeafTasksTotal).toBeLessThanOrEqual(4);
    expect(plan.preferVerticalSlices).toBe(true);
    expect(plan.skipPhase0Scaffold).toBe(false);
  });

  it("classifies a 4-feature authenticated shop app as M", () => {
    const plan = classifyComplexityTier({
      featureCount: 4,
      tableCount: 6,
      endpointCount: 14,
      hasAuth: true,
    });
    expect(plan.tier).toBe("M");
    expect(plan.maxLeafTasksPerFeature).toBe(2);
    expect(plan.maxLeafTasksTotal).toBe(12);
  });

  it("classifies multi-tenant or >6-feature epics as L with hard per-slice LOC/file caps", () => {
    const plan = classifyComplexityTier({
      featureCount: 8,
      tableCount: 14,
      endpointCount: 30,
      hasAuth: true,
      hasMultiTenant: true,
    });
    expect(plan.tier).toBe("L");
    expect(plan.maxEstimatedLocPerSlice).toBe(500);
    expect(plan.maxWritableFilesPerSlice).toBe(6);
  });
});
