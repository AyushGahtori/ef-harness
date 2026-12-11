// covers: AREA-SPEC — spec-expansion F-SB-02 keep_verified skipping: skips matrices when all settled nodes are marked keep_verified
import { describe, expect, it } from "vitest";
import {
  evaluateApplicability,
  kitchenMealOrderingGraph,
  type AxisNode,
} from "../../src/generators/index.js";

describe("spec-expansion F-SB-02 keep_verified skipping", () => {
  it("skips matrices when all settled nodes are marked keep_verified", () => {
    const graph = kitchenMealOrderingGraph();
    const keepVerifiedNodes: AxisNode[] = graph.nodes.map((node) => ({
      ...node,
      attrs: { ...node.attrs, triageDisposition: "keep_verified" },
    }));

    const decisions = evaluateApplicability(graph, keepVerifiedNodes);
    const active = decisions.filter((d) => d.active);
    expect(active).toEqual([]);
  });

  it("still expands non-keep_verified nodes while skipping keep_verified ones", () => {
    const graph = kitchenMealOrderingGraph();
    const mixed = graph.nodes.map((node) =>
      node.kind === "screen"
        ? { ...node, attrs: { ...node.attrs, triageDisposition: "keep_verified" } }
        : node,
    );

    const decisions = evaluateApplicability(graph, mixed);
    const m03 = decisions.find((d) => d.matrixId === "M03");
    const m02 = decisions.find((d) => d.matrixId === "M02");
    expect(m03?.active).toBe(false);
    expect(m03?.skippedReason).toBe("no_screens");
    expect(m02?.active).toBe(true);
  });
});
