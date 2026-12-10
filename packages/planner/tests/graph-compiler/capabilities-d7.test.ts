// covers: G6 from stored data (D7) — capabilities come from settled decisions, and the gate checks them
import { describe, expect, it } from "vitest";
import { capabilitiesFromDecisions } from "../../src/graph-compiler/capabilities.js";
import { checkPlanCompleteness, type GateTask } from "../../src/graph-compiler/plan-completeness-gate.js";

const decision = (title: string, status: string, feature?: string) => ({
  kind: "decision",
  status,
  title,
  text: "",
  fields: feature === undefined ? {} : { feature },
});

function task(id: string, title: string): GateTask {
  return { id, title, featureId: "F-Core", writeScope: ["src/core/x.ts"], contractIds: [], dependsOn: [], exports: [], consumedExports: [], checks: [] };
}

describe("capabilities from settled decisions (D7)", () => {
  it("derives a capability from an active decision, attributed to its feature, and ignores drafts", () => {
    const caps = capabilitiesFromDecisions([
      decision("How are refunds applied?", "active", "F-Checkout"),
      decision("Refund policy", "draft", "F-Other"),
      decision("Which city is the default?", "active"),
    ]);
    expect(caps).toEqual([{ id: "cap:refunds", featureId: "F-Checkout", keywords: ["refund"] }]);
  });

  it("attributes a capability with no decision feature to the foundation", () => {
    const caps = capabilitiesFromDecisions([decision("What rate limit applies?", "active")]);
    expect(caps[0]?.featureId).toBe("phase0-foundation");
  });

  it("G6 fails when no task names the capability, and passes when one does", () => {
    const caps = capabilitiesFromDecisions([decision("How are refunds applied?", "active", "F-Checkout")]);
    const missing = checkPlanCompleteness({ contracts: [], routes: [], tasks: [task("t1", "Catalog listing")], capabilities: caps });
    expect(missing.map((item) => [item.rule, item.featureId])).toEqual([["G6", "F-Checkout"]]);
    const covered = checkPlanCompleteness({ contracts: [], routes: [], tasks: [task("t2", "Refund ledger")], capabilities: caps });
    expect(covered.filter((item) => item.rule === "G6")).toEqual([]);
  });
});
