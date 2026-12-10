// covers: AREA-PLAN — renders steps, edge cases, invariants with expanded rule text, and handoffs
import { describe, expect, it } from "vitest";
import {
  KnowledgePacketSlicer,
  SqliteSliceGraph,
  countTokens,
  createSliceDatabase,
  insertEdge,
  insertNode,
  insertRuntime,
  insertScope,
  type ProjectPrefix,
} from "../../src/slicer/index.js";

const PROJECT: ProjectPrefix = { projectId: "cafe", stackOverview: "typescript node sqlite", universalRules: ["integer money"] };

const DETAIL = {
  schema: "task-detail@1",
  basis: "model",
  scope_steps: [1, 2, 3, 4, 5].map((n) => ({ title: `STEPTITLE${String(n)}`, file: "src/orders/list.ts", detail: `STEPBODY${String(n)} reads the page` })),
  edge_cases: [1, 2, 3, 4].map((n) => ({ case: `EDGECASE${String(n)}`, handling: `EDGEHANDLING${String(n)}` })),
  invariants: [1, 2, 3].map((n) => ({ name: `INVNAME${String(n)}`, rule: `INVRULE${String(n)}`, source_id: "RULE-1" })),
  exports: [{ name: "listOrders", kind: "function", signature: "listOrders(page: number): Order[]" }],
  handoff_to: [{ task: "T-Next", what: "HANDOFFTEXT the list result" }],
  acceptance: "The list endpoint returns the page.",
};

function build(withDetail: boolean, shouldText = "", ruleText = "EXPANDEDRULE amounts are stored as integer cents.") {
  const db = createSliceDatabase();
  insertNode(db, {
    id: "T-Api",
    kind: "task",
    title: "T-Api",
    text: "Expose the order endpoint",
    fields: withDetail ? { tags: ["api"], role: "leaf-worker", detail: DETAIL } : { tags: ["api"], role: "leaf-worker" },
  });
  insertRuntime(db, { task: "T-Api", feature: "F-Orders", level: "junior" });
  insertScope(db, "T-Api", "src/orders/**", "write");
  insertNode(db, { id: "RULE-1", kind: "rule", title: "Integer money", text: ruleText });
  insertNode(db, { id: "REQ-1", kind: "spec_item", title: "List orders", text: "The endpoint shall return the page." });
  insertEdge(db, { src: "T-Api", type: "implements", dst: "REQ-1" });
  if (shouldText) {
    for (let n = 0; n < 6; n += 1) {
      insertNode(db, { id: `F-${String(n)}`, kind: "research_fact", title: `Fact ${String(n)}`, text: shouldText, fields: { verified: true, relevance: 50 + n } });
      insertEdge(db, { src: "T-Api", type: "cites", dst: `F-${String(n)}` });
    }
  }
  return new KnowledgePacketSlicer().compile(new SqliteSliceGraph(db).neighborhood("T-Api"), { project: PROJECT });
}

describe("Q09: briefs carry the task detail", () => {
  it("renders steps, edge cases, invariants with expanded rule text, and handoffs", () => {
    const brief = build(true);
    for (const needle of ["### steps", "STEPTITLE1", "### edge-cases", "EDGECASE4", "### invariant-rules", "INVRULE2", "EXPANDEDRULE", "### handoffs", "HANDOFFTEXT", "listOrders"]) {
      expect(brief.text).toContain(needle);
    }
    expect(brief.packet.must.some((item) => item.text.includes("STEPBODY3"))).toBe(true);
  });

  it("is unchanged for tasks without detail", () => {
    const brief = build(false);
    expect(brief.text).not.toContain("### steps");
    expect(brief.text).not.toContain("### handoffs");
  });

  it("trims reference sections before it ever touches steps or edge cases", () => {
    const brief = build(true, Array.from({ length: 900 }, (_, i) => `refword${String(i)}`).join(" "));
    expect(brief.text).toContain("STEPBODY5");
    expect(brief.text).toContain("EDGEHANDLING4");
    expect(brief.text.split("refword899").length - 1).toBeLessThan(6);
    expect(countTokens(brief.text)).toBeLessThanOrEqual(3200);
  });

  it("drops invariant rule text and handoffs, never steps or edge cases, when the brief is over the ceiling", () => {
    const brief = build(true, "", `EXPANDEDRULE ${Array.from({ length: 3300 }, (_, i) => `ruleword${String(i)}`).join(" ")}`);
    expect(brief.text).toContain("STEPBODY5");
    expect(brief.text).toContain("EDGEHANDLING4");
    expect(brief.text).not.toContain("ruleword3299");
    expect(countTokens(brief.text)).toBeLessThanOrEqual(3200);
  });
});
