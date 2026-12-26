// covers: AREA-PLAN — after a change, what it does not concern is the plan before, letter by letter
import { describe, expect, it } from "vitest";
import { keepUnconcerned, parseProductPlan, type ProductPlan } from "../../src/product-plan/index.js";
import { bakeryPlan } from "./bakery.js";

const before = parseProductPlan(bakeryPlan(["D1"]))!;
const facts = (words: string) => ({ changed: new Set(["D2"]), known: new Set(["D1", "D2"]), words: [words] });
const HOURS = { id: "CAP-hours", title: "See opening hours", actor: "customer", story: "Customers see when the shop is open.", priority: "must" as const, reason: "Asked for", basis: ["D2"], acceptance: [], failure_cases: [] };

/** A model's second writing: it adds what was asked, and rewrites a lot that was not. */
function drifted(plan: ProductPlan): ProductPlan {
  return {
    ...plan,
    problem: "People cannot order.",
    success: "Orders arrive.",
    actors: plan.actors.map((item) => ({ ...item, wants: `${item.wants}, quickly` })),
    capabilities: [
      ...plan.capabilities.filter((item) => item.id !== "CAP-pay-online").map((item) => ({ ...item, story: `${item.story} It is easy.`, reason: "Core" })).reverse(),
      HOURS,
      { ...HOURS, id: "CAP-newsletter", title: "Send a newsletter", basis: ["proposed"] },
    ],
    rules: plan.rules.map((item) => ({ ...item, text: "Payment happens at the counter only." })),
    lifecycles: plan.lifecycles.map((item) => ({ ...item, states: [...item.states, "archived"] })),
    permissions: plan.permissions.slice(1),
    assumptions: [{ text: "Any time for pickup within the opening hours is possible", why: "x", if_wrong: "y" }],
  };
}

describe("a plan made again after a change", () => {
  it("is the plan before wherever the change is not named, and new things come last", () => {
    const kept = keepUnconcerned(before, drifted(before), facts("Show when we are open."));
    expect(kept).toEqual({ ...before, capabilities: [...before.capabilities, HOURS] });
  });

  it("takes out what the change takes out and does not bring back what was taken out before", () => {
    const without = { ...before, capabilities: before.capabilities.filter((item) => item.id !== "CAP-order-history") };
    const written = { ...without, capabilities: [...before.capabilities.filter((item) => item.id !== "CAP-mark-ready")], removed: [{ id: "CAP-mark-ready", by: "D2" }] };
    const kept = keepUnconcerned(without, written, facts("Nobody marks orders any more."));
    expect(kept.capabilities.map((item) => item.id)).toEqual(without.capabilities.filter((item) => item.id !== "CAP-mark-ready").map((item) => item.id));
  });

  it("does not let a thing the change takes out stand in the plan that says so", () => {
    const written = { ...before, removed: [{ id: "CAP-mark-ready", by: "D2" }], rules: [{ ...before.rules[0]!, basis: ["D2"] }] };
    const kept = keepUnconcerned(before, written, facts("Nobody marks orders any more."));
    expect(kept.capabilities.map((item) => item.id)).not.toContain("CAP-mark-ready");
  });

  it("changes the people a change concerns, and an assumption it speaks of", () => {
    const written: ProductPlan = {
      ...before,
      actors: before.actors.map((item) => (item.name === "customer" ? { ...item, signs_in: true } : { ...item, wants: "something else" })),
      capabilities: before.capabilities.map((item) => (item.id === "CAP-place-order" ? { ...item, story: "A signed in customer orders.", basis: ["D1", "D2"] } : item)),
      assumptions: [],
    };
    const kept = keepUnconcerned(before, written, facts("Customers sign in before the pickup."));
    expect(kept.actors).toEqual([{ ...before.actors[0]!, signs_in: true }, before.actors[1]!]);
    expect(kept.capabilities.find((item) => item.id === "CAP-place-order")!.story).toBe("A signed in customer orders.");
    expect(kept.assumptions).toEqual([]);
  });

  it("is left as the model wrote it when nothing names the change, so the change is not lost", () => {
    const written = { ...before, rules: [{ ...before.rules[0]!, text: "Payment at the counter." }] };
    expect(keepUnconcerned(before, written, facts("x"))).toBe(written);
  });
});
