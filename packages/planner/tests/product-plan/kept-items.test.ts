import { describe, expect, it } from "vitest";
import { bakeryPlan } from "./bakery.js";
import { addLaterItems, keepReviewLater, changedRules, keepLifecycles, lostLifecycles, lostRules, parseProductPlan, type KeptFacts } from "../../src/product-plan/index.js";

const decision = (id: string, value: string) => ({ id, title: id, value, basis: "explicit" });
const facts = (changed: string[] = [], more: ReturnType<typeof decision>[] = []): KeptFacts => {
  const plan = parseProductPlan(bakeryPlan());
  const cited = [...plan.rules, ...plan.lifecycles].flatMap((item) => item.basis).filter((id) => id !== "proposed");
  return { decisions: [...[...new Set(cited)].map((id) => decision(id, "as before")), ...more], exclusions: [], changed: new Set(changed) };
};

describe("rules and lifecycles of an earlier plan", () => {
  const earlier = parseProductPlan(bakeryPlan());
  const bare = { ...earlier, rules: [], lifecycles: [] };

  it("are lost when they are gone with no reason", () => {
    expect(lostRules(earlier.rules, bare, facts())).toEqual(earlier.rules);
    expect(lostLifecycles(earlier.lifecycles, bare, facts())).toEqual(earlier.lifecycles);
  });

  it("are not lost when they are still there, reworded under the same id", () => {
    const reworded = { ...earlier, rules: earlier.rules.map((item) => ({ ...item, text: "Said another way" })) };
    expect(lostRules(earlier.rules, reworded, facts())).toEqual([]);
    expect(lostLifecycles(earlier.lifecycles, earlier, facts())).toEqual([]);
  });

  it("may go when the answer they rest on changed, or the owner asked", () => {
    const rule = { id: "RULE-pay", text: "Customers pay their orders in the shop", basis: ["D1"] };
    const life = { ...earlier.lifecycles[0]!, thing: "order", basis: ["proposed"] };
    expect(lostRules([rule], bare, facts(["D1"], [decision("D1", "pay online")]))).toEqual([]);
    const asked = facts(["D9"], [decision("D9", "No orders at all, remove them and paying in the shop")]);
    const named = { ...asked, removed: [{ id: "RULE-pay", by: "D9" }, { id: "order", by: "D9" }] };
    expect(lostRules([{ ...rule, basis: ["proposed"] }], bare, named)).toEqual([]);
    expect(lostLifecycles([life], bare, named)).toEqual([]);
  });
});

describe("what a review put off", () => {
  const found = [{ problem: "No reminder is sent", change: "Send a reminder" }];

  it("is still in a plan that was made again", () => {
    const before = addLaterItems(parseProductPlan(bakeryPlan()), found);
    const after = keepReviewLater(before, parseProductPlan(bakeryPlan()));
    expect(after.capabilities.map((item) => item.title)).toContain("No reminder is sent");
    // The model sends it back with its own reason: it stays one of the review's.
    const reworded = { ...before, capabilities: before.capabilities.map((item) => ({ ...item, reason: "Maybe" })) };
    const again = keepReviewLater(before, reworded);
    expect(again.capabilities).toHaveLength(before.capabilities.length);
    expect(keepReviewLater(again, parseProductPlan(bakeryPlan())).capabilities.map((item) => item.title)).toContain("No reminder is sent");
  });
});

describe("part of a lifecycle, and a rule that says something else", () => {
  const life = { thing: "order", states: ["new", "ready", "paid", "cancelled"], moves: [{ from: "new", to: "ready", actor: "owner" }, { from: "new", to: "cancelled", actor: "owner" }], basis: ["D1"] };
  const short = { ...life, states: ["new", "ready", "paid"], moves: [life.moves[0]!] };
  const plan = (lifecycles: (typeof life)[]) => ({ ...parseProductPlan(bakeryPlan()), lifecycles });
  const quiet = facts([], [decision("D1", "as before")]);

  it("counts a lost state or move as lost, and puts it back", () => {
    const lost = lostLifecycles([life], plan([short]), quiet);
    expect(lost).toEqual([{ ...life, states: ["cancelled"], moves: [life.moves[1]] }]);
    expect(keepLifecycles(plan([short]).lifecycles, lost)).toEqual([life]);
  });

  it("lets it go when an answer changed or the owner asked", () => {
    expect(lostLifecycles([life], plan([short]), facts(["D1"], [decision("D1", "new answer")]))).toEqual([]);
    expect(lostLifecycles([life], plan([short]), { ...facts(["D9"], [decision("D1", "as before"), decision("D9", "Nobody can cancel: remove cancelled")]), removed: [{ id: "order: cancelled", by: "D9" }] })).toEqual([]);
    // A removal that is about something else explains nothing, also for a state with a short name.
    expect(lostLifecycles([life], plan([{ ...life, states: ["ready", "paid", "cancelled"] }]), facts(["D9"], [decision("D1", "as before"), decision("D9", "Remove the photos")]))).toHaveLength(1);
  });

  it("names a rule that says something else under the same id", () => {
    const rule = { id: "RULE-week", text: "A tool is lent for 14 days.", basis: ["D1"] };
    const now = (text: string, basis = ["D1"]) => ({ ...parseProductPlan(bakeryPlan()), rules: [{ ...rule, text, basis }] });
    expect(changedRules([rule], now("A tool is lent for 14 days at most."), quiet)).toEqual([]);
    expect(changedRules([rule], now("A tool is lent for 7 days."), quiet)).toHaveLength(1);
    expect(changedRules([rule], now("Members pay a deposit at the counter."), quiet)).toHaveLength(1);
    expect(changedRules([rule], now("A tool is never lent for 14 days."), quiet)).toHaveLength(1);
    expect(changedRules([rule], now("A tool is lent for 7 days.", ["D2"]), facts(["D2"], [decision("D1", "as before"), decision("D2", "7 days")]))).toEqual([]);
  });
});
