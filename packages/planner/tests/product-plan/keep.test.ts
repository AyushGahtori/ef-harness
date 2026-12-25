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
    expect(lostCapabilities(plan.capabilities, without, facts(`Remove "${first.title}"`, ["change-1"]))).toEqual([]);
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

describe("a change that asks to remove something", () => {
  const basis = ["D1"];
  const lifecycle = { thing: "order", states: ["placed", "ready", "cancelled"], moves: [{ from: "placed", to: "ready", actor: "owner" }, { from: "placed", to: "cancelled", actor: "owner" }], basis };
  const rule = { id: "RULE-cancel", text: "The owner can cancel a placed order.", basis };
  const phone = { id: "RULE-phone", text: "An order needs a phone number.", basis };
  const plan = read(bakeryPlan());
  const before = { ...plan, lifecycles: [lifecycle], rules: [rule, phone] };
  const after = { ...plan, lifecycles: [{ ...lifecycle, states: ["placed", "ready"], moves: lifecycle.moves.slice(0, 1) }], rules: [] };
  const facts = (value: string) => ({
    decisions: [{ id: "D1", title: "t", value: "Customers order bread for pickup", basis: "explicit" }, { id: "C1", title: "Change", value, basis: "explicit" }],
    exclusions: [],
    changed: new Set(["C1"]),
    earlier: before,
  });

  it.each(["Please remove cancelling orders.", "Drop the cancel button, I never cancel.", "No cancellation of orders, remove it.", "Orders should not be cancellable."])("lets it go: %s", (change) => {
    expect(lostLifecycles([lifecycle], after, facts(change))).toEqual([]);
    // Naming the thing everything is about is not asking to lose every rule about it.
    expect(lostRules([rule, phone], after, facts(change)).map((item) => item.id)).toEqual(["RULE-phone"]);
  });

  it("lets a whole thing go when the change names nothing else", () => {
    expect(lostLifecycles([lifecycle], { ...plan, lifecycles: [] }, facts("Remove orders completely."))).toEqual([]);
  });

  it("does not read a wish to cancel as a wish to lose it", () => {
    expect(lostLifecycles([lifecycle], after, facts("Customers can cancel their own order too."))).toHaveLength(1);
  });
});

describe("a sentence that states a rule", () => {
  it.each(["Guests should not see other guests' bookings", "The booking form must not accept a date in the past", "Guests can't book more than 8 people", "A guest cannot book twice"])("removes nothing: %s", (change) => {
    const item = (id: string, title: string, story: string) => ({ id, title, actor: "Guest", story, priority: "must" as const, reason: "", basis: ["proposed"], acceptance: [], failure_cases: [] });
    const capabilities = [item("CAP-book", "Book a table", "A guest books a table for an evening"), item("CAP-mine", "See my booking", "A guest sees their own booking")];
    const earlier = { actors: [{ name: "Guest" }], lifecycles: [], capabilities, rules: [] } as never;
    const facts = { decisions: [{ id: "D1", value: change }], exclusions: [], changed: new Set(["D1"]), earlier } as never;
    expect(lostCapabilities(capabilities, { capabilities: [], rules: [] } as never, facts)).toHaveLength(2);
  });
});

describe("a removal of something else that shares one common word", () => {
  it("keeps what the word does not name by itself", () => {
    const item = (id: string, title: string, story: string) => ({ id, title, actor: "Guest", story, priority: "must" as const, reason: "", basis: ["proposed"], acceptance: [], failure_cases: [] });
    const capabilities = [item("CAP-book", "Book a table", "A guest books a table"), item("CAP-mine", "See my booking", "A guest sees their booking")];
    const earlier = { actors: [{ name: "Guest" }], lifecycles: [], capabilities, rules: [] } as never;
    const facts = { decisions: [{ id: "D1", value: "Remove the booking confirmation email" }], exclusions: [], changed: new Set(["D1"]), earlier } as never;
    expect(lostCapabilities(capabilities, { capabilities: [], rules: [] } as never, facts)).toHaveLength(2);
  });
});

describe("a change with a modal verb", () => {
  const pay = { id: "CAP-pay", title: "Pay online", actor: "Customer", story: "A customer pays online by card", priority: "must" as const, reason: "", basis: ["proposed"], acceptance: [], failure_cases: [] };
  const lost = (value: string) => lostCapabilities([pay], { capabilities: [], rules: [] } as never, { decisions: [{ id: "c", value }], exclusions: [], changed: new Set(["c"]), earlier: { actors: [], lifecycles: [], rules: [], capabilities: [pay] } } as never);

  it.each(["Remove online payment", "Customers shouldn't be able to pay online", "Customers should not be able to pay online", "We won't need online payment", "Customers cannot pay online any more", "I changed my mind, we must not take online payment"])("asks to remove: %s", (change) => {
    expect(lost(change)).toEqual([]);
  });

  it.each(["Customers can't pay online more than 500", "Customers cannot pay online without an email address", "Customers should not be able to pay online before 8", "Customers must not see how others pay online"])("states a limit: %s", (change) => {
    expect(lost(change)).toHaveLength(1);
  });
});
