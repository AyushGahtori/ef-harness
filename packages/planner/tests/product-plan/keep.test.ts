// covers: AREA-PLAN — nothing of the product plan is dropped or widened without a word
import { describe, expect, it } from "vitest";
import { requiredBehaviours } from "../../src/feature-plan/journey-coverage.js";
import { keepBuilt, lostCapabilities, lostLifecycles, lostRules, putOffWishes, settleIds } from "../../src/product-plan/keep.js";
import { parseProductPlan } from "../../src/product-plan/parse.js";
import { productRequirements, productRuleLines } from "../../src/product-plan/requirements.js";
import { bakeryPlan } from "./bakery.js";

const read = (value: unknown) => parseProductPlan(value)!;

describe("ids", () => {
  it("replaces an empty, bad, repeated or taken one and keeps every capability", () => {
    for (const id of ["", "CAP-place-order", "CAP/mark ready", "dec-accounts", "CAP-taken"]) {
      const raw = bakeryPlan();
      const count = raw.capabilities.length;
      raw.capabilities[2]!.id = id;
      const ids = settleIds(read(raw), new Set(["dec-accounts", "CAP-taken"])).capabilities.map((item) => item.id);
      expect(ids).toHaveLength(count);
      expect(new Set(ids).size).toBe(count);
      for (const one of ids) expect(one).toMatch(/^CAP-[A-Za-z0-9-]+$/);
      expect(ids).not.toContain("CAP-taken");
    }
  });
});

describe("a capability that disappears", () => {
  const plan = read(bakeryPlan());
  const first = plan.capabilities.find((item) => item.priority === "must")!;
  const without = { ...plan, capabilities: plan.capabilities.filter((item) => item !== first) };
  const facts = (value = "", changed: string[] = []) => ({
    decisions: [...new Set(plan.capabilities.flatMap((item) => item.basis))].filter((id) => id !== "proposed").map((id) => ({ id, title: id, value: id, basis: "explicit" })).concat(value === "" ? [] : [{ id: "change-1", title: "Change", value, basis: "explicit" }]),
    exclusions: [],
    changed: new Set(changed),
  });

  it("is named unless a settled change explains it", () => {
    expect(lostCapabilities(plan.capabilities, without, facts()).map((item) => item.id)).toEqual([first.id]);
    expect(lostCapabilities(plan.capabilities, without, facts("Show the opening hours", ["change-1"]))).toHaveLength(1);
    expect(lostCapabilities(plan.capabilities, without, { ...facts(`Remove "${first.title}"`, ["change-1"]), removed: [{ id: first.id, by: "change-1" }] })).toEqual([]);
    const off = { ...plan, capabilities: plan.capabilities.map((item) => (item === first ? { ...item, priority: "no" as const, basis: ["change-1"] } : item)) };
    expect(lostCapabilities(plan.capabilities, off, facts("We do not want it", ["change-1"]))).toEqual([]);
    const silently = { ...plan, capabilities: plan.capabilities.map((item) => (item === first ? { ...item, priority: "later" as const, basis: ["proposed"] } : item)) };
    expect(lostCapabilities(plan.capabilities, silently, facts())).toHaveLength(1);
  });
});

describe("what the owner asked for and what is already built", () => {
  it("is an open point when only a later item cites a wish, and not when the answer itself says no", () => {
    const raw = bakeryPlan();
    raw.capabilities.push({ ...raw.capabilities[0]!, id: "CAP-gift-cards", title: "Gift cards", priority: "later", basis: ["wish", "refusal", "choice", "unasked"] });
    const decisions = [
      { id: "wish", title: "Gifts", value: "Sell gift cards", basis: "explicit" },
      { id: "refusal", title: "Online", value: "No online payment", basis: "explicit" },
      { id: "choice", title: "Cards", value: "card_payments", basis: "explicit" },
      { id: "unasked", title: "Refunds", value: "not_applicable", basis: "explicit" },
    ];
    expect(putOffWishes(read(raw), decisions)).toEqual([expect.stringContaining("Sell gift cards"), expect.stringContaining('"card payments"')]);
  });

  it("adds a built feature no capability names", () => {
    const plan = read(bakeryPlan());
    const kept = keepBuilt(plan, ["Loyalty stamps", plan.capabilities[0]!.title, "Phase 0 platform"]);
    expect(kept.capabilities.slice(plan.capabilities.length)).toEqual([expect.objectContaining({ title: "Loyalty stamps", priority: "should" })]);
  });
});

describe("what is read from the plan", () => {
  it("allows only on a clear yes", () => {
    const raw = { permissions: ["False", "denied", undefined, "yes", true, false].map((allowed) => ({ actor: "a", action: "x", object: "y", allowed })) };
    expect(read(raw).permissions.map((item) => item.allowed)).toEqual([false, false, false, true, true, false]);
  });

  it("does not ask a journey to prove what may not be done, or deleting where nothing is deleted", () => {
    const behaviours = (id: string, text: string) => requiredBehaviours([{ id, text }]).map((item) => item.behaviour);
    expect(behaviours("CAP-x", "Customers may not delete products. They cannot remove an order, and nobody can edit it.")).toEqual([]);
    expect(behaviours("CAP-x", "A person's details are removed when their record is deleted.")).toEqual([]);
    expect(behaviours("ACTOR-owner", "May: delete products.")).toEqual([]);
    expect(behaviours("QUAL-x", "Pressing delete twice deletes once.")).toEqual([]);
    expect(behaviours("CAP-x", "The owner can delete a product.")).toContain("delete");
  });

  it("gives names of any alphabet their own ids in any order, and keeps two that look alike", () => {
    const things = (names: string[]) => productRequirements(read({ lifecycles: names.map((thing) => ({ thing, states: ["a"] })), actors: names.map((name) => ({ name, wants: "x" })) }), [], { screens: true })
      .filter((item) => /^(LIFE|ACTOR)-/.test(item.id))
      .map((item) => `${item.id.split("-")[0]}|${item.title}|${item.id}`)
      .sort();
    for (const names of [["заказ", "товар"], ["Bestellung (Kunde)", "Bestellung Kunde"]]) {
      expect(things(names)).toHaveLength(4);
      expect(things([...names].reverse())).toEqual(things(names));
    }
  });

  it("tells every worker every rule", () => {
    const plan = read(bakeryPlan());
    expect(productRuleLines(plan)).toHaveLength(plan.rules.length);
    expect(productRuleLines(plan)[0]).toContain(plan.rules[0]!.id);
  });
});

describe("a change that takes something out", () => {
  const basis = ["D1"];
  const lifecycle = { thing: "order", states: ["placed", "ready", "cancelled"], moves: [{ from: "placed", to: "ready", actor: "owner" }, { from: "placed", to: "cancelled", actor: "owner" }], basis };
  const rule = { id: "RULE-cancel", text: "The owner can cancel a placed order.", basis };
  const phone = { id: "RULE-phone", text: "An order needs a phone number.", basis };
  const plan = read(bakeryPlan());
  const after = { ...plan, lifecycles: [{ ...lifecycle, states: ["placed", "ready"], moves: lifecycle.moves.slice(0, 1) }], rules: [] };
  const facts = (value: string, removed?: { id: string; by: string }[]) => ({
    decisions: [{ id: "D1", title: "t", value: "Customers order bread for pickup", basis: "explicit" }, { id: "C1", title: "Change", value, basis: "explicit" }],
    exclusions: [],
    changed: new Set(["C1"]),
    ...(removed ? { removed } : {}),
  });

  it("goes only where the plan names it and the change that does it", () => {
    const named = facts("Please remove cancelling orders.", [{ id: "order: cancelled", by: "C1" }, { id: "RULE-cancel", by: "C1" }]);
    expect(lostLifecycles([lifecycle], after, named)).toEqual([]);
    expect(lostRules([rule, phone], after, named).map((item) => item.id)).toEqual(["RULE-phone"]);
    expect(lostLifecycles([lifecycle], { ...plan, lifecycles: [] }, facts("Remove orders completely.", [{ id: "order", by: "C1" }]))).toEqual([]);
  });

  it.each(["Please remove cancelling orders.", "Guests should not see other guests' bookings", "Remove the booking confirmation email", "Customers cannot pay online any more"])("deletes nothing by its words: %s", (change) => {
    expect(lostRules([rule, phone], after, facts(change))).toHaveLength(2);
    expect(lostLifecycles([lifecycle], after, facts(change))).toHaveLength(1);
  });
});
