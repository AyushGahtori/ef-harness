// covers: AREA-PLAN — WP13 plain contradiction rules put two-option conflicts into the owner's question path
import { describe, expect, it } from "vitest";
import type { MaterializedRequirement } from "@ef-harness/spec-expansion";
import { plainContradictionConflicts } from "../../src/pipeline/spec-expansion-contradictions.js";
import type { ParsedDecisionInfo } from "../../src/pipeline/spec-expansion-stage.js";

function decision(nodeId: string, criterionId: string, value: string, text = value, status = "settled"): ParsedDecisionInfo {
  return {
    nodeId,
    criterionId,
    title: criterionId,
    text,
    status,
    value,
    rawBasis: null,
    groupId: null,
    selectedOptionId: null,
    workItemId: "WI-1",
    constraints: [],
  };
}

function requirement(id: string, text: string): MaterializedRequirement {
  return { id, text, earsText: "", entities: [], touches: [], featureId: "F-1", pass: 1, basis: "derived", status: "active" } as unknown as MaterializedRequirement;
}

describe("WP13 plain contradiction rules", () => {
  it("flags Stripe subscriptions against a one-time order, with two options", () => {
    const conflicts = plainContradictionConflicts({
      decisions: [
        decision("decision:billing", "billing.activation", "stripe_subscriptions"),
        decision("decision:checkout", "project.checkout_order_scope", "one-time order per visit"),
      ],
      requirements: [],
    });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.nodeIds).toEqual(["decision:billing", "decision:checkout"]);
    expect(conflicts[0]?.resolutionOptions).toHaveLength(2);
  });

  it("does not flag subscriptions when the checkout is not a one-time order", () => {
    const conflicts = plainContradictionConflicts({
      decisions: [
        decision("decision:billing", "billing.activation", "stripe_subscriptions"),
        decision("decision:checkout", "project.checkout_order_scope", "recurring plan"),
      ],
      requirements: [],
    });
    expect(conflicts).toHaveLength(0);
  });

  it("flags 'no external integrations' against a settled provider, and not when there is none", () => {
    const clash = plainContradictionConflicts({
      decisions: [decision("decision:ext", "integrations.external", "none"), decision("decision:auth", "auth.provider", "Firebase Auth")],
      requirements: [],
    });
    expect(clash).toHaveLength(1);
    expect(clash[0]?.resolutionOptions[0]).toContain("Firebase");
    expect(clash[0]?.resolutionOptions).toHaveLength(2);

    const clean = plainContradictionConflicts({
      decisions: [decision("decision:ext", "integrations.external", "none"), decision("decision:ui", "ui.theme", "dark mode")],
      requirements: [],
    });
    expect(clean).toHaveLength(0);
  });

  it("flags an over-budget rule that shows a dollar amount against a disclosure that says no number", () => {
    const conflicts = plainContradictionConflicts({
      decisions: [],
      requirements: [
        requirement("REQ-1", "When a user goes over budget, the app shows $25 as the overage."),
        requirement("REQ-2", "When a user is over budget, the disclosure says there is no number to show."),
      ],
    });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.nodeIds).toEqual(["REQ-1", "REQ-2"]);
    expect(conflicts[0]?.resolutionOptions).toHaveLength(2);

    const onlyAmount = plainContradictionConflicts({
      decisions: [],
      requirements: [requirement("REQ-1", "When a user goes over budget, the app shows $25.")],
    });
    expect(onlyAmount).toHaveLength(0);
  });
});

describe("P9 topic rules", () => {
  const ids = (first: string, second: string) =>
    plainContradictionConflicts({ decisions: [decision("decision:a", "project.a", first), decision("decision:b", "project.b", second)], requirements: [] }).map((item) => item.id);

  it.each([
    ["no payments", "Members pay online for the monthly plan", "P9:payments"],
    ["No backend, static site only", "Send email reminders before each lesson", "P9:server"],
    ["Nothing is saved", "Keeps a history of past scores", "P9:storage"],
    ["Offline only", "Cloud backup of every note", "P9:internet"],
    ["No notifications", "Remind users a day before", "P9:notifications"],
    ["no uploads", "Users can upload a photo", "P9:uploads"],
    ["Web app only", "Publish it in the app store", "P9:platform"],
    ["English only", "A French version too", "P9:language"],
    ["Just for me", "Invite friends to the list", "P9:single-user"],
  ])("%s against %s", (first, second, id) => {
    expect(ids(first, second)).toEqual([id]);
    expect(ids(second, first)).toEqual([id]);
  });

  it("reads a 'none' answer to a payments question as no payments", () => {
    const found = plainContradictionConflicts({
      decisions: [decision("decision:a", "billing.model", "none"), decision("decision:b", "project.b", "Pay with a card")],
      requirements: [],
    });
    expect(found.map((item) => item.id)).toEqual(["P9:payments"]);
  });

  it.each([
    ["No login for visitors", "Admins sign in with a password"],
    ["No login", "No admin area and no ownership"],
    ["No payments", "Subscriptions to the newsletter"],
    ["No server", "Scores are saved in the browser"],
    ["Works offline", "Sync to the cloud when online"],
    ["No notifications yet", "Send reminders in a later version"],
    ["No payments", "A library where members check out books"],
  ])("leaves %s with %s alone", (first, second) => {
    expect(ids(first, second)).toEqual([]);
  });
});
