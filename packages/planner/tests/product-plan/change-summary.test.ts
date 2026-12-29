// covers: AREA-PLAN — what a change did, in the person's words
import { describe, expect, it } from "vitest";
import { parseProductPlan, planChangeLines, type ProductPlan } from "../../src/product-plan/index.js";
import { bakeryPlan } from "./bakery.js";

const before = parseProductPlan(bakeryPlan(["D1"]))!;
const change = (id: string, over: object): ProductPlan => ({ ...before, capabilities: before.capabilities.map((item) => (item.id === id ? { ...item, ...over } : item)) });

describe("the lines that say what a change did", () => {
  it("say nothing when version 1 is what it was", () => {
    expect(planChangeLines(before, before)).toEqual([]);
    expect(planChangeLines(before, change("CAP-order-history", { reason: "Other words" }))).toEqual([]);
  });

  it("name what is new, changed, taken out and what stays, by title and never by id", () => {
    const after: ProductPlan = {
      ...change("CAP-see-products", { title: "Our bakes" }),
      actors: before.actors.map((item) => (item.name === "customer" ? { ...item, signs_in: true } : item)),
      rules: [],
    };
    const lines = planChangeLines(before, { ...after, capabilities: after.capabilities.map((item) => (item.id === "CAP-mark-ready" ? { ...item, priority: "later" as const } : item)) });
    expect(lines).toEqual([
      "Changed: Our bakes (was See breads and cakes); the customer now signs in",
      'Taken out: Mark orders ready (now for later); the rule "There is no online payment in the app"',
      "Stays: Order for pickup",
      "Nothing you entered is deleted, also not for what is taken out.",
    ]);
    expect(lines.join("\n")).not.toMatch(/CAP-|RULE-/);
  });

  it("stay short when very much changed", () => {
    const many = { ...before, capabilities: Array.from({ length: 20 }, (_, n) => ({ ...before.capabilities[0]!, id: `CAP-${String(n)}`, title: `Thing ${String(n)}` })) };
    const lines = planChangeLines(before, many);
    expect(lines.length).toBeLessThanOrEqual(10);
    expect(lines[0]).toMatch(/^New: Thing 0; .*; and 14 more$/);
  });

  it("truncates a long spaceless rule to 80 characters", () => {
    const longRule = "x".repeat(120);
    const lines = planChangeLines(before, { ...before, rules: [...before.rules, { id: "RULE-long", text: longRule, basis: ["D1"] }] });
    expect(lines[0]).toBe(`New: the rule "${"x".repeat(80)} ..."`);
  });
});
