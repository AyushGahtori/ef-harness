// covers: AREA-METALAB — meta-lab combination & efficiency suites (CB-28): registers the 3 frozen combination suites with deterministic manifest digests
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  COMBINATION_SUITE_DEFINITIONS,
  COMBINATION_SUITE_IDS,
  evaluateWaveCombinationPlan,
  evaluateZeroSeamEfficiency,
  runCombinationSuite,
} from "../../src/benchmarks/combination-suites.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

describe("meta-lab combination & efficiency suites (CB-28)", () => {
  it("registers the 3 frozen combination suites with deterministic manifest digests", () => {
    expect(COMBINATION_SUITE_IDS).toEqual([
      "suite:combination-audit",
      "suite:wave-combination",
      "suite:upstream-zero-seam-efficiency",
    ]);
    for (const suite of COMBINATION_SUITE_DEFINITIONS) {
      expect(suite.manifestDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(suite.cases.length).toBeGreaterThan(0);
    }
  });

  it("passes suite:combination-audit on the live repository workspace", () => {
    const results = runCombinationSuite("suite:combination-audit", REPO_ROOT);
    expect(results).toHaveLength(2);
    for (const res of results) {
      expect(res.passed).toBe(true);
      expect(res.failedCheckIds).toEqual([]);
    }
  });

  it("evaluates suite:wave-combination and rejects out-of-order or blocked plans", () => {
    const passResults = runCombinationSuite("suite:wave-combination", REPO_ROOT);
    expect(passResults[0]?.passed).toBe(true);

    const badPlan = evaluateWaveCombinationPlan([
      { id: "C02", dependsOn: ["C01"], scopePaths: ["apps/daemon"], resolvedBlockers: true },
      { id: "C01", dependsOn: [], scopePaths: ["packages/shared-contracts"], resolvedBlockers: false },
    ]);
    expect(badPlan.passed).toBe(false);
    expect(badPlan.failedCheckIds).toContain("topo-violation:C02->C01");
    expect(badPlan.failedCheckIds).toContain("unresolved-blockers:C01");
  });

  it("evaluates suite:upstream-zero-seam-efficiency and enforces Tier-0 ratio and zero seams", () => {
    const passResults = runCombinationSuite("suite:upstream-zero-seam-efficiency", REPO_ROOT);
    expect(passResults[0]?.passed).toBe(true);

    const lowEff = evaluateZeroSeamEfficiency({
      tier0Steps: 1,
      llmSteps: 9,
      tier0TokensSaved: 100,
      llmTokensUsed: 5000,
      seamsRemaining: 2,
    });
    expect(lowEff.passed).toBe(false);
    expect(lowEff.failedCheckIds).toContain("seams-remaining:2");
    expect(lowEff.failedCheckIds.some((id) => id.startsWith("tier0-share-low:"))).toBe(true);
  });
});
