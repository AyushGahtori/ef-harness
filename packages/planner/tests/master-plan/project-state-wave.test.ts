// covers: AREA-PLAN — plans two features, seals checks, and compiles an acyclic wave into ProjectStateDb
import { rmSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { DeterministicGraphCompiler } from "../../src/graph-compiler/compiler.js";
import { createKitchenAppWavePlan } from "../../src/graph-compiler/kitchen-plan.js";
import type { MustBandOversizeRefusal } from "../../src/slicer/types.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("C37 project state wave", () => {

  it("refuses a wave that is missing sealed checks or whose must band does not fit", () => {
    const compiler = new DeterministicGraphCompiler();
    const plan = createKitchenAppWavePlan();
    const missing = compiler.compileFeatureWave({
      ...plan,
      checks: plan.checks.filter((check) => check.visibility !== "sealed"),
    });
    expect(missing.ok).toBe(false);
    expect(missing.diagnostics.map((item) => item.code)).toContain("missing_feature_sealed_check");
    const refusal: MustBandOversizeRefusal = {
      code: "MustBandOversizeRefusal",
      taskId: plan.tasks[0]?.id ?? "T",
      tier: "Junior",
      level: "junior",
      mustTokens: 9_000,
      ceiling: 3_000,
      attribution: [],
      recommendations: [{ action: "split", estimatedUsd: 0 }],
      summary: "must band does not fit",
    };
    const refused = new DeterministicGraphCompiler({
      slicer: { measureMust: () => refusal },
    }).compileFeatureWave(plan);
    expect(refused.ok).toBe(false);
    expect(refused.diagnostics.map((item) => item.code)).toContain("oversized_must");
    expect(compiler.validateDisjointWriteScopes(plan)).toEqual([]);
  });
});
