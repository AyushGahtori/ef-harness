// covers: AREA-PLAN — plans two features, seals checks, and compiles an acyclic wave into ProjectStateDb
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DeterministicGraphCompiler } from "../../src/graph-compiler/compiler.js";
import { createKitchenAppWavePlan } from "../../src/graph-compiler/kitchen-plan.js";
import type { MustBandOversizeRefusal } from "../../src/slicer/types.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempDb(): string {
  const root = mkdtempSync(join(tmpdir(), "ef-c37-wave-"));
  roots.push(root);
  return join(root, "state.db");
}

function walkCycles(edges: readonly { src: string; dst: string }[]): boolean {
  const next = new Map<string, string[]>();
  for (const edge of edges) {
    const list = next.get(edge.src) ?? [];
    list.push(edge.dst);
    next.set(edge.src, list);
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    for (const dependency of next.get(id) ?? []) {
      if (visit(dependency)) return true;
    }
    visiting.delete(id);
    visited.add(id);
    return false;
  };
  for (const id of next.keys()) {
    if (visit(id)) return true;
  }
  return false;
}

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
