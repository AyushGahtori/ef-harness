import { describe, expect, it } from "vitest";
import { bakeryPlan } from "./bakery.js";
import { featureProductView, fitOwnerWords, parseProductPlan } from "../../src/product-plan/index.js";

const long = `An app for a bakery. OLDEST\n${"more about bread. ".repeat(400)}\nLAST: also show the hours.`;

describe("cutting the owner's words", () => {
  it("keeps short words as they are", () => {
    expect(fitOwnerWords("A bakery app.")).toEqual({ text: "A bakery app.", cut: false });
  });

  it("keeps the start and the newest words, says that it cut the middle, and does not cut twice", () => {
    const fitted = fitOwnerWords(long);
    expect(fitted.cut).toBe(true);
    expect(fitted.text.length).toBeLessThanOrEqual(4_000);
    expect(fitted.text).toContain("LAST: also show the hours.");
    expect(fitted.text).toContain("the middle of what the owner wrote is left out");
    expect(fitted.text.startsWith("An app for a bakery. OLDEST")).toBe(true);
    expect(fitOwnerWords(fitted.text)).toEqual({ text: fitted.text, cut: false });
  });

  it("keeps the newest change even when it is in the middle", () => {
    const words = `${"an app for a bakery. ".repeat(100)}\nNewest change (wins over what was said before): SOUP on Fridays\n${"more about bread. ".repeat(400)}`;
    const fitted = fitOwnerWords(words);
    expect(fitted.text).toContain("SOUP on Fridays");
    expect(fitted.text.length).toBeLessThanOrEqual(4_000);
  });

  it("is what a feature planner is given", () => {
    expect(featureProductView(parseProductPlan(bakeryPlan()), new Set(), long).owner_brief).toBe(fitOwnerWords(long).text);
  });
});
