// covers: AREA-PLAN — the wave compiler accepts a task dependency on a task of another feature (WP9 edges), and still finds cycles across features
import { describe, expect, it } from "vitest";
import { createKitchenAppWavePlan, DeterministicGraphCompiler } from "@ef-harness/planner";

const DEPENDENCY_CODES = new Set(["dangling_dependency", "task_cycle"]);

function withTaskDependsOn(taskId: string, dependsOn: string[]) {
  const input = createKitchenAppWavePlan();
  return {
    ...input,
    tasks: input.tasks.map((task) => (task.id === taskId ? { ...task, dependsOn: [...task.dependsOn, ...dependsOn] } : task)),
  };
}

describe("cross-feature task dependencies in the wave compiler", () => {
  it("accepts a task of one feature depending on a task of an earlier feature, with no dependency diagnostic", () => {
    const compiler = new DeterministicGraphCompiler();
    const baseline = compiler.compileFeatureWave(createKitchenAppWavePlan());
    // F-Orders depends on F-Menu at feature level already; this adds the same edge at task level (WP9 would add it from a consume).
    const wired = compiler.compileFeatureWave(withTaskDependsOn("T-Orders-Api", ["T-Menu-Api"]));

    const codes = (result: { diagnostics: readonly { code: string }[] }) => result.diagnostics.map((d) => d.code);
    expect(codes(wired).filter((code) => DEPENDENCY_CODES.has(code))).toEqual([]);
    // Nothing new appears beyond what the baseline already reports.
    expect(codes(wired).length).toBeLessThanOrEqual(codes(baseline).length);
  });

  it("still reports a cycle that runs across two features", () => {
    const compiler = new DeterministicGraphCompiler();
    const cyclic = withTaskDependsOn("T-Menu-Api", ["T-Orders-Api"]);
    const result = compiler.compileFeatureWave({
      ...cyclic,
      tasks: cyclic.tasks.map((task) => (task.id === "T-Orders-Api" ? { ...task, dependsOn: [...task.dependsOn, "T-Menu-Api"] } : task)),
    });
    expect(result.diagnostics.map((d) => d.code)).toContain("task_cycle");
  });
});
