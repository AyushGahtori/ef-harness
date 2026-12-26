// covers: AREA-PLAN — what the owner sets themselves can be set, and a value EF chose is named
import { describe, expect, it } from "vitest";
import { unnamedValues, unsettable } from "../../src/product-plan/owner-values.js";
import type { ProductCapability, ProductPlan } from "../../src/product-plan/types.js";

const capability = (id: string, actor: string, title: string, story: string): ProductCapability => ({
  id, actor, title, story, priority: "must", reason: "", basis: ["D1"], acceptance: [], failure_cases: [],
});
const plan = (capabilities: ProductCapability[], assumptions: ProductPlan["assumptions"] = []) =>
  ({
    actors: [{ name: "customer", wants: "a time", signs_in: false }, { name: "staff", wants: "the day", signs_in: true }],
    managed_by: ["staff"], capabilities, assumptions,
  }) as unknown as ProductPlan;

const WORDS = "Hide taken times. Only in my opening hours, which I set myself. It runs on the computer in the salon. You decide the rest.";
const book = capability("CAP-book", "customer", "Book a time", "A customer picks a free time within opening hours, which the salon sets, and gives a name.");

describe("what the owner says they set themselves", () => {
  it("asks for a capability that sets it, per weekday with closed days", () => {
    expect(unsettable(plan([book]), WORDS)).toEqual([expect.stringContaining("for each weekday and a day that can be closed")]);
    const once = capability("CAP-hours", "staff", "Set opening hours", "Staff set the time the salon opens and shuts.");
    expect(unsettable(plan([book, once]), WORDS)).toHaveLength(1);
    const weekly = capability("CAP-hours", "staff", "Set opening hours", "Staff set the opening hours of each weekday, or mark it closed.");
    expect(unsettable(plan([book, weekly]), WORDS)).toEqual([]);
  });

  it("asks for nothing when the owner leaves it to EF", () => {
    expect(unsettable(plan([book]), "Only in opening hours. You decide the rest. I run the salon myself.")).toEqual([]);
  });
});

describe("an assumption about a number, a time or a limit", () => {
  const assumed = (text: string, offers?: string) => unnamedValues(plan([book], [{ text, why: "", if_wrong: "Ask EF", ...(offers ? { offers } : {}) }]));

  it("names the value", () => {
    expect(assumed("Opening hours are set up by EF and are the same each week; the owner does not change them in the app")).toEqual([expect.stringContaining("names none")]);
    expect(assumed("The salon is open Monday to Saturday, 09:00 to 18:00")).toEqual([]);
    expect(assumed("Staff stay signed in for a short while")).toHaveLength(1);
    expect(assumed("Staff set the opening hours in the app", "CAP-hours")).toEqual([]);
    expect(assumed("Each service has its own length")).toEqual([]);
  });
});
