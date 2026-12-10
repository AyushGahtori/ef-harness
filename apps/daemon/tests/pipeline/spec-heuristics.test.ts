// covers: AREA-PLAN — spec heuristics find vague requirements
import { describe, expect, it } from "vitest";
import {
  entitiesFromDecisions,
  extractDomainOutline,
  inferFallbackEntities,
  inferTitleFromText,
  paymentsExcludedBySettledDecision,
  type ParsedDecisionInfo,
} from "../../src/pipeline/spec-expansion-stage.js";

function decision(criterionId: string, value: string, status = "settled"): ParsedDecisionInfo {
  return {
    nodeId: `D-${criterionId}`,
    criterionId,
    title: criterionId,
    text: value,
    status,
    value,
    rawBasis: "explicit",
    groupId: null,
    selectedOptionId: null,
    workItemId: "WI",
    constraints: [],
  };
}

const outlineJson = {
  project_title: "SwipeMatch",
  profile: "web_saas",
  roles: [{ title: "Shopper", slug: "shopper" }],
  entities: [
    { title: "Orders", slug: "orders", primary_field: "status" },
    { title: "Order events", slug: "order_events" },
    { title: "Refunds", slug: "refunds" },
    { title: "Payment methods", slug: "payment_methods" },
  ],
  screens: [{ title: "Deck", slug: "deck" }],
  integrations: [{ title: "Stripe checkout", slug: "stripe_checkout" }],
  states: [
    { slug: "placed", title: "placed" },
    { slug: "refunded", title: "refunded", terminal: true },
  ],
  transitions: [{ from: "placed", to: "refunded", kind: "valid" }],
  extra_touches: ["money"],
};

function gatewayReturning(parsed: unknown) {
  return { adapterForRole: () => ({ completeJson: async () => ({ parsed }) }) } as never;
}

async function outlineFor(decisions: ParsedDecisionInfo[], turns: string) {
  return extractDomainOutline({ title: "x", decisions, developerTurnsText: turns, modelGateway: gatewayReturning(outlineJson) });
}

describe("spec expansion has no project-specific heuristics", () => {
  const swipeMatchDecisions = [
    decision("product.purpose", "Build a swipe-to-buy marketplace"),
    decision("payments.integration", "Stripe test mode"),
    decision("data.entities", "Orders, order events and refunds"),
  ];

  it("keeps payment entities for a brief that says free and local but chose Stripe test mode", async () => {
    const outline = await outlineFor(swipeMatchDecisions, "It is free and local only. We use Stripe test mode.");
    expect(outline?.entities.map((e) => e.slug)).toEqual(["orders", "order_events", "refunds", "payment_methods"]);
    expect(outline?.integrations.map((i) => i.slug)).toContain("stripe_checkout");
    expect(paymentsExcludedBySettledDecision(swipeMatchDecisions)).toBe(false);
  });

  it("drops payment entities only when a settled decision excludes payments", async () => {
    const decisions = [decision("payments.integration", "none"), decision("data.entities", "Orders and refunds")];
    expect(paymentsExcludedBySettledDecision(decisions)).toBe(true);
    const outline = await outlineFor(decisions, "free and local");
    expect(outline?.entities.map((e) => e.slug)).toEqual(["orders", "order_events", "refunds"]);
    expect(outline?.integrations).toEqual([]);
    expect(outline?.extraTouches).not.toContain("money");
    // An unsettled "none" does not count, and "free"/"local" in the turns alone never drops anything.
    expect(paymentsExcludedBySettledDecision([decision("payments.integration", "none", "open")])).toBe(false);
    expect((await outlineFor([], "free and local only, no payments"))?.entities).toHaveLength(4);
  });

  it("treats a horse-swipe brief and a generic brief the same way", () => {
    const horse = [decision("data.entities", "Horse profiles, swipes and matches")];
    const generic = [decision("data.entities", "Widget profiles, swipes and matches")];
    const shape = (list: ParsedDecisionInfo[]) => inferFallbackEntities(list, true).map((e) => e.title.replace(/Horse|Widget/, "X"));
    expect(shape(horse)).toEqual(shape(generic));
    expect(shape(horse)).toEqual(["XProfiles", "Swipes", "Matches"]);
    // Without an entities decision, even a horse-tinder text yields one generic record, never a named seed.
    expect(inferFallbackEntities([], false).map((e) => e.title)).toEqual(["PrimaryRecord"]);
    expect(entitiesFromDecisions([decision("data.entities", "x", "open")])).toEqual([]);
  });

  it("takes the title from product.purpose, then the generic build-a regex, never a named product", () => {
    expect(inferTitleFromText([decision("product.purpose", "Build a pottery booking tool")], "horse tinder swipe")).toBe("Pottery Booking");
    expect(inferTitleFromText([], "I want to build a recipe organizer app for my family")).toBe("Recipe Organizer");
    expect(inferTitleFromText([], "horses swipe tinder")).toBeNull();
  });
});
