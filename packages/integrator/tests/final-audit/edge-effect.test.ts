// covers: AREA-AUDIT — how bad a reviewer's finding is follows from what it does to the person
import { expect, it } from "vitest";
import { gateAuditorFindings } from "../../src/final-audit/evidence-gate.js";

it("a lost order is no small problem, whatever words the reviewer used", () => {
  const finding = (effect?: string) =>
    gateAuditorFindings({
      shardId: "s",
      output: { missing: [], stubbed: [], weak_checks: [], verdict: "incomplete", unhandled_edge_cases: [{ requirement: "R1", location: "src/a.ts:1", detail: "The second order is never saved, but the customer is told it is placed.", ...(effect === undefined ? {} : { effect }) }] } as never,
      files: [{ path: "src/a.ts", content: "one" }],
      catalog: { requirementIds: ["R1"], ruleIds: [], checkIds: [] } as never,
      fixCostUnits: 1n,
    }).confirmed[0]?.severity;
  expect([finding("lost_or_wrong"), finding("blocked"), finding("minor"), finding()]).toEqual(["high", "high", "medium", "medium"]);
});
