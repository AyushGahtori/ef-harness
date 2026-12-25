// covers: AREA-PLAN — who manages, open pages, hosting and code-written rules are fields the model states and code checks
import { describe, expect, it } from "vitest";
import { hosted, isPasswordRule, keepSettings, leftOpen, managers, parseProductPlan, protectManagers, renderProductMd, validateProductPlan, type ProductPlan, type ProductPlanFacts } from "../../src/product-plan/index.js";
import { bakeryPlan } from "./bakery.js";

const facts: ProductPlanFacts = { decisions: [{ id: "D1", title: "Accounts", value: "Customers do not need an account", basis: "explicit" }], exclusions: [] };

type Perm = [actor: string, action: string, object: string, reaches: string];
const app = (actors: [string, boolean][], permissions: Perm[], more: Record<string, unknown> = {}): ProductPlan =>
  parseProductPlan({
    ...bakeryPlan(),
    managed_by: undefined,
    actors: actors.map(([name, signs_in]) => ({ name, wants: "x", signs_in })),
    permissions: permissions.map(([actor, action, object, reaches]) => ({ actor, action, object, reaches, allowed: true })),
    ...more,
  })!;
const booking = (more: Record<string, unknown> = {}) =>
  app([["visitor", false], ["owner", false]], [["visitor", "book", "a time slot", "shared_change"], ["owner", "add and remove", "time slots", "shared_change"], ["owner", "see and cancel", "bookings", "others"]], more);
const names = (plan: ProductPlan) => managers(plan).map((item) => item.actor.name);
const faults = (plan: ProductPlan) => validateProductPlan(plan, facts).filter((item) => item.includes("managed_by")).join(" ");

describe("who manages is the plan's managed_by", () => {
  it("is asked for when two actors use the app, names only actors and holds whoever reaches others", () => {
    expect(faults(booking())).toContain("managed_by");
    expect(faults(booking({ managed_by: ["baker"] }))).toContain('"baker"');
    expect(faults(booking({ managed_by: ["visitor"] }))).toContain("owner");
    expect(faults(booking({ managed_by: [] }))).toContain("nobody_manages");
    expect(faults(booking({ managed_by: ["owner"] }))).toBe("");
    expect(faults(app([["owner", false]], [["owner", "keep", "a list", "own"]]))).toBe("");
  });

  it("is what gets the password, and a customer without an account is not locked out beside a manager", () => {
    const shared = app([["member", false], ["board", false]], [["member", "sign up for", "events", "shared_change"], ["board", "edit", "events", "shared_change"]], { managed_by: ["board"] });
    expect(names(shared)).toEqual(["board"]);
    expect(protectManagers(shared, []).actors.map((item) => item.signs_in)).toEqual([false, true]);
    expect(names(app([["member", false], ["board", false]], [["member", "sign up for", "events", "shared_change"], ["board", "edit", "events", "shared_change"]], { managed_by: [], nobody_manages: "Everybody is equal" }))).toEqual([]);
  });

  it("if still missing: whoever reaches others, else whoever signs in, else all but the one who only sends something in", () => {
    expect(names(booking())).toEqual(["owner"]);
    expect(names(app([["visitor", false], ["organiser", true]], [["visitor", "see", "the list", "shared_view"], ["organiser", "change", "the list", "shared_change"]]))).toEqual(["organiser"]);
    const slots = app([["visitor", false], ["owner", false]], [["visitor", "book", "a slot", "shared_change"], ["owner", "add", "slots", "shared_change"], ["owner", "remove", "slots", "shared_change"]]);
    expect(names(slots)).toEqual(["owner"]);
    expect(protectManagers(slots, []).assumptions.map((item) => item.text).join(" ")).toContain("EF decided");
    const equals = app([["cook", false], ["helper", false]], [["cook", "change", "the menu", "shared_change"], ["helper", "change", "the rota", "shared_change"]]);
    expect(names(equals)).toEqual(["cook", "helper"]);
  });
});

const SENTENCE = "It should work without a login.";
const asked = (confirmed: boolean | undefined) => {
  const plan = booking({ managed_by: ["owner"], access: [{ actor: "all", open_by: "It should work without a login", confirmed: true }] });
  // The model's own "confirmed" is never taken.
  expect(plan.access![0]).toEqual({ actor: "all", open_by: "It should work without a login" });
  return confirmed === undefined ? plan : { ...plan, access: plan.access!.map((item) => ({ ...item, confirmed })) };
};

describe("pages are open only on the owner's words that a second question confirmed", () => {
  it("keeps the password without the confirmation and quotes the sentence", () => {
    for (const answer of [undefined, false]) {
      const plan = protectManagers(asked(answer), [SENTENCE]);
      expect(plan.actors[1]!.signs_in).toBe(true);
      expect(plan.assumptions.map((item) => `${item.text} ${item.if_wrong}`).join(" ")).toContain(SENTENCE.replace(".", ""));
    }
  });

  it("opens them with it, and says why", () => {
    const plan = protectManagers(asked(true), [SENTENCE]);
    expect(plan.actors[1]!.signs_in).toBe(false);
    expect(leftOpen(plan, "owner", [SENTENCE])).toBe(true);
    expect(leftOpen(plan, "owner", ["Something else."])).toBe(false);
    expect(renderProductMd({ plan, problems: [], sources: {} })).toContain('open without a password, because you said: "It should work without a login"');
  });
});

describe("where it runs", () => {
  it("is the newest plan's runs_on; the interview's option counts only without one", () => {
    expect(hosted(booking({ runs_on: "managed_host" }), ["local_machine"])).toBe(true);
    expect(hosted(booking({ runs_on: "local_machine" }), ["managed_host"])).toBe(false);
    expect(hosted(booking(), ["managed_host"])).toBe(true);
    expect(hosted(booking(), ["local_machine"])).toBe(false);
  });
});

describe("what code wrote into a plan", () => {
  it("is marked, removed before it is written again, and nothing the owner said", () => {
    const local = protectManagers(booking({ managed_by: ["owner"], runs_on: "local_machine" }), []);
    expect(local.rules.filter(isPasswordRule).map((item) => item.id)).toEqual(["RULE-owner-password", "RULE-owner-first-password"]);
    const moved = protectManagers({ ...local, runs_on: "managed_host" }, []);
    expect(moved.rules.map((item) => item.id)).not.toContain("RULE-owner-first-password");
    expect(moved.rules.map((item) => item.id)).toContain("RULE-owner-setup-code");
    expect(moved.rules.find((item) => item.id === "RULE-owner-setup-code")!.text).not.toContain("isSetupCode");
    expect(parseProductPlan(local)!.rules.some((item) => "by_code" in item)).toBe(false);
  });

  it("keeps access, managed_by and runs_on when a later plan says nothing of them", () => {
    const before = booking({ managed_by: ["owner"], runs_on: "managed_host", access: [{ actor: "all", open_by: "no password" }] });
    const later = keepSettings(before, booking());
    expect([later.managed_by, later.runs_on, later.access]).toEqual([["owner"], "managed_host", before.access]);
    expect(keepSettings(before, booking({ removed: [{ id: "access", by: "D2" }] })).access).toBeUndefined();
  });
});
