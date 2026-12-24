import { describe, expect, it } from "vitest";
import { bakeryPlan } from "./bakery.js";
import { addLaterItems, keepReviewLater, lostLifecycles, lostRules, parseProductPlan, type KeptFacts } from "../../src/product-plan/index.js";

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
    expect(lostRules([{ ...rule, basis: ["proposed"] }], bare, asked)).toEqual([]);
    expect(lostLifecycles([life], bare, asked)).toEqual([]);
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
