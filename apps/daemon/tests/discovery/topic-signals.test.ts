// covers: AREA-DISCOVERY — a topic is raised by words that can only mean it, and "no e-mails" ends it
import type { DecisionRecord } from "@ef-harness/discovery";
import { describe, expect, it } from "vitest";
import { buildCatalogPack, extractNegativeConstraints, raisedGate, resolveActivatedPackIds } from "../../src/discovery/discovery-catalog.js";
import { authStance, delegatesTheRest, isUpkeepPointNotRaised, messagingStance } from "../../src/discovery/topic-signals.js";

const BAKERY =
  "I run a small bakery and I want customers to order custom cakes - size, flavour, message on top, pickup date - and a list where I can see and mark orders ready.";

function decision(criterion: string, value: string, basis = "delegated"): DecisionRecord {
  return { fields: { criterion, value, basis, status: "settled" } } as unknown as DecisionRecord;
}

describe("single words do not start a topic", () => {
  it("a message on a cake is not e-mail or texts, and EF's own ids are not the owner's words", () => {
    const own = [decision("messaging.rate_limits", "per_recipient_cap"), decision("data.entities", "x"), decision("privacy.class", "basic_contact_data")];
    const packs = resolveActivatedPackIds(BAKERY, own, null, []);
    expect(packs).not.toContain("notifications");
    expect(packs).not.toContain("privacy-scale-obs");
  });

  it("neither is 'the rest' an API, a photo of a cake a privacy law, or a baking role a sign-in", () => {
    const packs = resolveActivatedPackIds(
      "Just pick defaults for the rest. Add a photo of the cake. A daily report, a size limit, and my role is baker.",
      [],
      null,
      [],
    );
    expect(packs).not.toContain("api");
    expect(packs).not.toContain("privacy-scale-obs");
    expect(packs).not.toContain("auth");
  });

  it("still starts them when the words mean them", () => {
    const packs = resolveActivatedPackIds(
      "Customers sign in, I send them an email when the cake is ready, there is a REST API and we follow GDPR.",
      [],
      null,
      [],
    );
    for (const pack of ["auth", "notifications", "api", "privacy-scale-obs"]) expect(packs, pack).toContain(pack);
    expect(messagingStance("Text me when an order comes in")).toBe("raised");
  });

  it("'we don't send emails or texts' ends it, until the owner says otherwise", () => {
    const said = `${BAKERY}\nWe don't send emails or texts, the message is just icing written on the cake!`;
    expect(extractNegativeConstraints(said)).toContain("no_messaging");
    expect(resolveActivatedPackIds(said, [], null, extractNegativeConstraints(said))).not.toContain("notifications");
    expect(messagingStance(`${said}\nActually, send customers an email when it is ready.`)).toBe("raised");
  });

  it("asks a small local app nothing about privacy law or dead letters unless raised", () => {
    for (const id of ["privacy.activation", "privacy.audit_log", "messaging.delivery_failure"]) {
      expect(isUpkeepPointNotRaised(id, BAKERY), id).toBe(true);
    }
    expect(isUpkeepPointNotRaised("privacy.activation", "a shop app that follows GDPR")).toBe(false);
    expect(isUpkeepPointNotRaised("privacy.activation", "a B2B SaaS for many shops")).toBe(false);
  });

  it("knows when the owner hands over the rest", () => {
    for (const yes of [
      "Just pick sensible simple defaults for the rest, I just want the cake order form and my order list.",
      "You choose everything else",
      "The rest is up to you.",
      "Use sensible defaults.",
    ]) {
      expect(delegatesTheRest(yes), yes).toBe(true);
    }
    for (const no of ["Don't pick defaults for the rest, ask me.", "I will choose the rest myself", "Use a default size of medium"]) {
      expect(delegatesTheRest(no), no).toBe(false);
    }
  });

  it("words what it still asks for a shop owner", () => {
    const wanted = ["privacy.class", "privacy.activation", "privacy.audit_log", "messaging.opt_out", "messaging.delivery_failure", "data.ownership"];
    const pack = buildCatalogPack(wanted.map((id) => decision(id, "x")));
    const shown = pack.questions
      .filter((question) => wanted.includes(question.targetCriteria[0]!))
      .flatMap((question) => [question.text, question.whyAsking ?? "", ...question.options.map((option) => option.label)])
      .join(" ");
    expect(shown).toContain("Can people choose to stop getting your messages?");
    expect(shown).not.toMatch(/GDPR|CCPA|dead.?letter|PII|immutable|idempoten|conflicts? with|opt-out|retry/i);
  });
});

describe("the question about running costs", () => {
  it("is raised by paying online or a budget, not by the words shop, order or paying in person", () => {
    const raised = (said: string) => raisedGate("constraints.deadline_budget", said)?.raised;
    expect(raised("An app for my shop. Customers order cakes and pay at the bakery on pickup. Gluten free cakes too.")).toBe(false);
    for (const said of ["Customers book and pay online", "I have a small budget", "It should not cost me money each month"]) {
      expect(raised(said), said).toBe(true);
    }
  });
});

describe("paying", () => {
  it("in the shop ends the card points; paying online raises them, and the last word counts", () => {
    for (const no of ["They pay in the shop when they pick it up. No online payment.", "Customers pay at the counter", "payment in cash", "cash only please", "We don't take card payments", "People pay when they collect the bread"]) {
      expect(extractNegativeConstraints(no), no).toContain("no_payments");
      expect(resolveActivatedPackIds(no, [], null, extractNegativeConstraints(no)), no).not.toContain("payments");
    }
    for (const yes of ["Customers book and pay online", "They pay in the shop. But later I want online payments with Stripe", "customers order and pay"]) {
      expect(extractNegativeConstraints(yes), yes).not.toContain("no_payments");
    }
  });
});

describe("sign-in and accounts", () => {
  it("does not activate the auth pack when the owner says no user accounts or no login", () => {
    for (const no of [
      "Build a simple personal to-do list web app where I can add, complete, and delete tasks. No user accounts needed; store tasks locally.",
      "A local recipe notebook without login or user accounts.",
      "Just for me — no sign-in required.",
      "Accounts are not needed for this tool.",
    ]) {
      expect(authStance(no), no).toBe("denied");
      const neg = extractNegativeConstraints(no);
      expect(neg, no).toContain("no_auth");
      expect(resolveActivatedPackIds(no, [], null, neg), no).not.toContain("auth");
      expect(raisedGate("auth.needed", no), no).toEqual({ raised: false, plain: "public_anonymous" });
    }
  });

  it("still activates auth when only visitors lack accounts or when the owner later asks for sign-in", () => {
    expect(authStance("Only you sign in; the people who order or book need no account")).toBe("raised");
    expect(authStance("A shop where people order cakes without an account and the owner has a list of the orders.")).not.toBe("denied");
    expect(authStance("No login for browsing, but admin login is required")).toBe("raised");
    expect(authStance("No user accounts needed. Actually, add email and password sign-in.")).toBe("raised");
    expect(resolveActivatedPackIds("No user accounts needed. Actually, add email and password sign-in.", [], null, [])).toContain("auth");
  });
});
