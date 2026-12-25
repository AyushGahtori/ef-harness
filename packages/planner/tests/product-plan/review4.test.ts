// covers: AREA-PLAN — what a sentence means is the model's field; code checks structure and proof, and in doubt keeps the safe side
import { describe, expect, it } from "vitest";
import {
  architectProductLines, holdsByAbsence, lostCapabilities, managers, parseProductPlan, productRequirements, protectManagers, renderProductMd, validateProductPlan, withoutEmptyPromises,
  type ProductPlanFacts,
} from "../../src/product-plan/index.js";
import { saysOtherwise, repeatedMoves } from "../../src/task-author/repeated-moves.js";
import { bakeryPlan } from "./bakery.js";

const facts: ProductPlanFacts = { decisions: [{ id: "D1", title: "Accounts", value: "Customers do not need an account", basis: "explicit" }], exclusions: [] };

const open = (quote?: string, actor = "owner") => {
  const raw = bakeryPlan() as unknown as Record<string, unknown> & ReturnType<typeof bakeryPlan>;
  raw.actors[1]!.signs_in = false;
  if (quote !== undefined) raw["access"] = [{ actor, open_by: quote }];
  return parseProductPlan(raw)!;
};
const locked = (said: string, quote = said) => protectManagers(open(quote), [said]).actors[1]!.signs_in;

describe("the password is switched off only by the owner's own words", () => {
  it.each([
    "People can book a table without logging in.",
    "They should be able to order without an account or password.",
    "Booking works without sign-in.",
    "Nobody may see the orders without a password.",
    "Without a password nobody should see my prices.",
    "Ohne Passwort darf niemand die Bestellungen sehen.",
    "I don't want strangers in there without a password",
    "Meine Liste soll niemand ohne Anmeldung sehen.",
  ])("keeps the password for %s, even quoted by the model", (said) => expect(locked(said)).toBe(true));

  it.each(["I do not want a password on my page.", "Kein Passwort bitte.", "No password please.", "Ich will auf meiner Seite kein Passwort.", "The owner's page needs no login."])(
    "opens the pages for the quoted wish %s",
    (said) => expect(locked(said)).toBe(false),
  );

  it("keeps the password without a quote, with words the owner never wrote, or a quote about somebody else", () => {
    expect(protectManagers(open(), ["No password please."]).actors[1]!.signs_in).toBe(true);
    expect(locked("An app for my bakery.", "No password please.")).toBe(true);
    expect(protectManagers(open("No password please.", "customer"), ["No password please."]).actors[1]!.signs_in).toBe(true);
    expect(validateProductPlan(open("No password please."), { ...facts, ownerWords: "No password please." })).toEqual([]);
  });
});

describe("who manages is read from the permissions, never from a name", () => {
  const two = (first: string, second: string, reaches: (string | undefined)[] = ["others", "others", "own"]) =>
    parseProductPlan({
      ...bakeryPlan(),
      actors: [{ name: first, wants: "x", signs_in: false }, { name: second, wants: "y", signs_in: false }],
      permissions: [
        { actor: first, action: "delete", object: "booking", allowed: true, reaches: reaches[0] },
        { actor: first, action: "see", object: "phone numbers", allowed: true, reaches: reaches[1] },
        { actor: second, action: "make", object: "booking", allowed: true, reaches: reaches[2] },
      ],
    })!;
  it.each([
    ["owner", "customer"], ["admin user", "customer"], ["staff member", "customer"], ["club member secretary", "member"], ["owner", "tenant"],
    ["owner", "student"], ["owner", "volunteer"], ["coach", "player"], ["Inhaberin", "Kunden"], ["Besitzer", "Teilnehmer"],
  ])("finds %s beside %s", (boss, other) => expect(managers(two(boss, other)).map((item) => item.actor.name)).toEqual([boss]));

  it("counts nobody for own things and shared views, and sends an unmarked permission back", () => {
    expect(managers(two("a", "b", ["own", "shared_view", "own"]))).toEqual([]);
    expect(validateProductPlan(two("a", "b", [undefined, "own", "own"]), facts).join(" ")).toContain('permissions[0]: add "reaches"');
  });

  it("finds none in an app one person uses", () => {
    const plan = two("owner", "customer");
    expect(managers({ ...plan, permissions: plan.permissions.filter((item) => item.actor === "owner") })).toEqual([]);
  });

  it("asks a hosted app for a setup code, and a home app for the first password on its own computer", () => {
    const ids = (answer: string, extra: object = {}) => protectManagers({ ...two("owner", "customer"), ...extra }, [], [answer]).rules.map((item) => item.id);
    expect(ids("local_machine")).toContain("RULE-owner-first-password");
    expect(ids("A booking app for my salon.")).toContain("RULE-owner-first-password");
    expect(ids("managed_host")).toContain("RULE-owner-setup-code");
    expect(ids("own_servers")).not.toContain("RULE-owner-first-password");
    expect(ids("Put it online for everyone.", { runs_on: "managed_host" })).toContain("RULE-owner-setup-code");
  });
});

describe("a rule kept by leaving out", () => {
  const rule = (text: string, holds_by?: string) => ({ id: "RULE-x", text, basis: ["D1"], ...(holds_by ? { holds_by } : {}) });
  it.each([
    "A customer who does not confirm within a day gets a reminder e-mail.",
    "When an order is not collected, the owner gets a message.",
    "A booking without payment is not held: it shows as unpaid until the payment is entered.",
    "A parent who has not paid sees the open payments on the start page.",
    "Visitors who are not signed in cannot read the members' messages.",
    "Wenn eine Bestellung nicht abgeholt wird, bekommt die Inhaberin eine Nachricht.",
    "No customer receives the same reminder e-mail twice.",
    "The app runs on the owner's own computer and keeps a dated copy of the data every night.",
  ])("is built without the mark: %s", (text) => expect(holdsByAbsence(rule(text))).toBe(false));

  it("is left out only for one marked plain clause, and stays in PRODUCT.md", () => {
    expect(holdsByAbsence(rule("Nothing is paid online.", "leaving_out"))).toBe(true);
    expect(holdsByAbsence(rule("A parent who has not paid sees the open payments.", "leaving_out"))).toBe(false);
    expect(holdsByAbsence(rule("The app keeps no card data and e-mails a receipt.", "leaving_out"))).toBe(false);
    const plan = parseProductPlan({ ...bakeryPlan(), rules: [rule("Nothing is paid online.", "leaving_out")] })!;
    expect(productRequirements(plan, facts.decisions, { screens: true }).map((item) => item.id)).not.toContain("RULE-x");
    expect(architectProductLines(plan, { screens: true, answers: [] }).join("\n")).toContain("Nothing is paid online.");
    expect(renderProductMd({ plan, problems: [], sources: {} })).toContain("Nothing is paid online.");
  });
});

describe("what a change takes out is said by the model", () => {
  const before = parseProductPlan({ ...bakeryPlan(), capabilities: [{ id: "CAP-delivery", title: "Delivery", actor: "customer", story: "Bread is delivered to the door.", priority: "must", basis: ["D1"] }] })!;
  const after = (removed?: object[]) => parseProductPlan({ ...bakeryPlan(), ...(removed ? { removed } : {}) })!;
  const lost = (value: string, removed?: object[]) => {
    const plan = after(removed);
    const decisions = [...facts.decisions, { id: "D2", title: "Change", value, basis: "explicit" }];
    return lostCapabilities(before.capabilities, plan, { ...facts, decisions, changed: new Set(["D2"]), ...(plan.removed ? { removed: plan.removed } : {}) }).map((item) => item.id);
  };
  it.each(["We won't do delivery any more.", "We won't do delivery any more, only pickup.", "We cannot offer delivery after January.", "Lieferungen nur noch bis Januar."])("removes it when the plan says so: %s", (said) => {
    expect(lost(said, [{ id: "CAP-delivery", by: "D2" }])).toEqual([]);
    expect(lost(said)).toEqual(["CAP-delivery"]);
  });
  it("takes no removal by an answer that did not change", () => expect(lost("x", [{ id: "CAP-delivery", by: "D1" }])).toEqual(["CAP-delivery"]));
});

describe("offers", () => {
  const assume = (text: string, extra: object = {}) => parseProductPlan({ ...bakeryPlan(), assumptions: [{ text, why: "x", if_wrong: "Tell EF", ...extra }] })!;
  it.each(["Guests can choose one dish from the menu options.", "People can say what they cannot eat in their dietary preferences.", "Gäste können in den Einstellungen nichts umstellen."])("takes nothing out of: %s", (text) => {
    expect(withoutEmptyPromises(assume(text))).toEqual(assume(text));
    expect(validateProductPlan(assume(text), facts)).toEqual([]);
  });
  it("sends back an offer version 1 does not have", () => {
    const bad = assume("Ordering can be switched off.", { offers: "CAP-switch" });
    expect(validateProductPlan(bad, facts).join(" ")).toContain("CAP-switch");
    expect(withoutEmptyPromises(bad).assumptions[0]).toMatchObject({ text: "Ordering can be switched off.", if_wrong: "Ask EF to change it" });
  });
});

describe("PRODUCT.md of an app without screens", () => {
  it("says nothing about opening it", () => {
    const text = renderProductMd({ plan: parseProductPlan(bakeryPlan())!, problems: [], sources: {}, screens: false });
    expect(text).not.toMatch(/Who can reach it|npm run start/);
  });
});

describe("an app whose permissions say nothing about what they reach", () => {
  type Allow = [string, string, string, boolean?];
  const app = (actors: (string | [string, boolean])[], allows: Allow[], moves: [string, string, string][] = []) =>
    parseProductPlan({
      ...bakeryPlan(),
      actors: actors.map((item) => (typeof item === "string" ? { name: item, wants: "x", signs_in: false } : { name: item[0], wants: "x", signs_in: item[1] })),
      permissions: allows.map(([actor, action, object, allowed = true]) => ({ actor, action, object, allowed })),
      lifecycles: moves.length === 0 ? [] : [{ thing: "order", states: ["new", "ready", "cancelled"], moves: moves.map(([from, to, actor]) => ({ from, to, actor })), basis: ["D1"] }],
    })!;
  const protectedOf = (plan: ReturnType<typeof app>, said: string[] = []) =>
    protectManagers(plan, said).rules.filter((rule) => rule.id.endsWith("-password") && !rule.id.endsWith("-first-password")).map((rule) => rule.id.slice("RULE-".length, -"-password".length));

  it("takes as manager the one who does what another is refused", () => {
    const plan = app(["customer", "owner"], [["customer", "see", "products"], ["customer", "change", "products", false], ["owner", "change", "products"]]);
    expect(protectedOf(plan)).toEqual(["owner"]);
    expect(protectManagers(plan, []).assumptions.map((item) => item.text).join(" ")).toContain("EF decided that the pages of the owner ask for a password and those of the customer do not");
  });

  it("takes as manager the one who moves what another starts", () => {
    const plan = app(["customer", "owner"], [["customer", "place", "an order"], ["owner", "see", "orders"]], [["new", "ready", "owner"], ["new", "cancelled", "owner"], ["new", "cancelled", "customer"]]);
    expect(protectedOf(plan)).toEqual(["owner"]);
  });

  it("protects nobody by guess, and never everybody", () => {
    const even = app(["customer", "owner"], [["customer", "place", "an order"], ["owner", "see", "orders"]]);
    expect(protectedOf(even)).toEqual([]);
    expect(protectManagers(even, []).assumptions.map((item) => item.text).join(" ")).toContain("could not tell who manages");
    expect(managers(app(["customer", ["owner", true]], [["customer", "place", "an order"], ["owner", "see", "orders"]])).map((item) => item.actor.name)).toEqual(["owner"]);
    const all = app(["a", "b"], [["a", "change", "list"], ["a", "see", "log", false], ["b", "see", "log"], ["b", "change", "list", false]]);
    expect(managers(all)).toEqual([]);
  });

  it.each(["Customers need no account.", "Customers do not need an account.", "Kunden brauchen kein Konto."])("never locks out who the owner said needs no account: %s", (said) => {
    const name = said.startsWith("Kunden") ? "Kunden" : "customer";
    const plan = app([name, "owner"], [[name, "change", "products"], ["owner", "change", "prices"], ["owner", "change", "products", false]]);
    expect(protectedOf(plan, [said])).not.toContain(name.toLowerCase());
    expect(protectedOf(plan)).toContain(name.toLowerCase());
  });
});

describe("another action on a thing that already has a state", () => {
  const [move] = repeatedMoves([{ table: "bookings", states: ["booked", "cancelled"] }], [{ id: "c", method: "POST", route: "/api/bookings/:id/cancel", statuses: [{ code: 200, when: "cancelled" }] }]);
  it.each(["a booking already cancelled cannot be paid: 409", "Paying an already cancelled booking answers 409 BOOKING_CANCELLED.", "An already cancelled booking cannot be paid again: it answers 409."])("is no contradiction: %s", (line) =>
    expect(saysOtherwise(line, move!)).toBe(false),
  );
  it.each(["booking already cancelled: answer 409", "Cancelling an already cancelled booking is refused.", "answer INVALID_TRANSITION when the booking is already cancelled"])("is one: %s", (line) => expect(saysOtherwise(line, move!)).toBe(true));
});

describe("PRODUCT.md without being told whether there are screens", () => {
  it("says nothing about opening a tool one person uses", () => {
    const plan = parseProductPlan({ ...bakeryPlan(), actors: [{ name: "owner", wants: "to sort", signs_in: false }], permissions: [] })!;
    expect(renderProductMd({ plan, problems: [], sources: { D1: "A command line tool that runs on my own computer." } })).not.toMatch(/Who can reach it|npm run start/);
  });
});
