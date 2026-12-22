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

  it("G6 fails when no task names the capability, and passes when one does (including via behaviors)", () => {
    const caps = capabilitiesFromDecisions([decision("How are refunds applied?", "active", "F-Checkout")]);
    const missing = checkPlanCompleteness({ contracts: [], routes: [], tasks: [task("t1", "Catalog listing")], capabilities: caps });
    expect(missing.map((item) => [item.rule, item.featureId])).toEqual([["G6", "F-Checkout"]]);
    const covered = checkPlanCompleteness({ contracts: [], routes: [], tasks: [task("t2", "Refund ledger")], capabilities: caps });
    expect(covered.filter((item) => item.rule === "G6")).toEqual([]);
    const coveredByBehavior = checkPlanCompleteness({
      contracts: [],
      routes: [],
      tasks: [{ ...task("t3", "Order actions"), behaviors: ["Issues a refund when order is cancelled"] }],
      capabilities: caps,
    });
    expect(coveredByBehavior.filter((item) => item.rule === "G6")).toEqual([]);
  });

  it("ignores decisions that explicitly exclude or mark a capability not applicable", () => {
    const caps = capabilitiesFromDecisions([
      { kind: "decision", status: "active", title: "How do GDPR export and erasure work?", text: "Not applicable — local-only single-user app with no accounts.", fields: {} },
      { kind: "decision", status: "active", title: "What rate limit applies?", text: "None (no server endpoints)", fields: {} },
      { kind: "decision", status: "active", title: "How do refunds work?", text: "No payments in MVP", fields: { not_applicable: true } },
    ]);
    expect(caps).toEqual([]);
  });

  const settled = (title: string, text: string) => ({ kind: "decision", status: "active", title, text, fields: {} });
  const idsFor = (title: string, text: string) => capabilitiesFromDecisions([settled(title, text)]).map((cap) => cap.id);

  it("turns down only the capability the sentence negates", () => {
    expect(idsFor("Do people need accounts?", "No accounts — guests pay with Stripe")).toEqual(["cap:payments-webhook"]);
    expect(idsFor("How is the API protected?", "Rate limit the public API; no login required")).toEqual(["cap:rate-limit"]);
    expect(idsFor("How do refunds work?", "Off-session payments are allowed and refunds are automatic")).toEqual(["cap:refunds", "cap:payments-webhook"]);
    expect(idsFor("Messaging", "Users can unsubscribe, rate limiting is not needed")).toEqual(["cap:unsubscribe"]);
    expect(idsFor("What anti-spam rate limit applies?", "Per-recipient anti-spam cap")).toEqual(["cap:rate-limit"]);
  });

  it("reads the common ways of saying no", () => {
    for (const answer of ["No.", "Refunds are not needed", "We will not offer any refund", "Refunds: none", "A refund does not apply here", "Sold without refunds"]) {
      expect(idsFor("How do refunds work?", answer), answer).toEqual([]);
    }
  });

  it("never gives a capability to a feature that is not being planned", () => {
    const nodes = [{ ...settled("How are refunds applied?", "Within 30 days"), fields: { feature: "F-Later" } }];
    expect(capabilitiesFromDecisions(nodes, new Set(["F-Now"]))[0]?.featureId).toBe("phase0-foundation");
    expect(capabilitiesFromDecisions(nodes, new Set(["F-Later"]))[0]?.featureId).toBe("F-Later");
  });
});
