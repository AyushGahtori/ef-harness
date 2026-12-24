// covers: AREA-PLAN — a worker's brief is cut from what the task delivers, not from its whole group
import { describe, expect, it } from "vitest";
import { deliveredSlice } from "../../src/pipeline/planning-master-plan.js";

const item = (id: string) => ({ id, kind: "spec_item", version: 1, contentHash: id, title: id, text: id, status: "active", fields: { record_type: "product_plan_item" } });
const implementsEdge = (src: string, dst: string) => ({ src, type: "implements", dst, dstVersionPin: null });

describe.each([
  ["to-do", "CAP-add-task", "CAP-tick-task"],
  ["bakery", "CAP-manage-products", "CAP-browse-products"],
])("the brief of a task: %s", (_shape, own, other) => {
  const ids = [own, other, "LIFE-thing"];
  const task = { ...item("t1"), kind: "task", text: "Build it.", fields: {} };
  const base = { nodes: [task, ...ids.map(item)], edges: ids.flatMap((id) => [implementsEdge("t1", id), implementsEdge("t2", id)]) };
  const seen = (graph: typeof base, task: string) => graph.edges.filter((edge) => edge.src === task).map((edge) => edge.dst);

  it("holds what the task delivers and the states of things, and leaves other tasks and the stored edges alone", () => {
    const cut = deliveredSlice(base, "t1", [own]);
    expect(seen(cut, "t1")).toEqual([own, "LIFE-thing"]);
    expect(seen(cut, "t2")).toEqual(ids);
    expect(seen(base, "t1")).toEqual(ids);
    expect(cut.nodes.find((node) => node.id === "t1")!.text).toBe(`Build it.\nAlso in this feature: ${other}.`);
    expect(base.nodes[0]!.text).toBe("Build it.");
  });

  it("is the whole group for a task from before this change", () => {
    expect(deliveredSlice(base, "t1", undefined)).toBe(base);
  });
});
