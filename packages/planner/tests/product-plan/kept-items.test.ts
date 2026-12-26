import { describe, expect, it } from "vitest";
import { bakeryPlan } from "./bakery.js";
import { addLaterItems, keepReviewLater, settleByDesign, changedRules, keepLifecycles, lostLifecycles, lostRules, parseProductPlan, type KeptFacts } from "../../src/product-plan/index.js";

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

describe("what comes later, in the owner's words", () => {
  const plan = parseProductPlan(bakeryPlan());

  it("keeps a long finding's sentence whole and leaves out what EF already provides", () => {
    const long = `No step sends the customer a reminder on the morning of the pickup day, ${"and the owner cannot say when that would be, ".repeat(4)}so it waits`;
    const titles = addLaterItems(plan, [
      { problem: long, change: "Send a reminder" },
      { problem: "No task makes the running app reachable from other devices on the same network, so the step where other people open it cannot work.", change: "Add one" },
      { problem: "No reminder is sent. The customer may forget.", change: "Send one" },
    ]).capabilities.slice(plan.capabilities.length).map((item) => item.title);
    expect(titles).toHaveLength(2);
    expect(long.startsWith(titles[0]!)).toBe(true);
    expect(long.charAt(titles[0]!.length)).toBe(",");
    expect(titles[1]).toBe("No reminder is sent");
  });

  it("leaves out only what the starter really does", () => {
    const stay = ["Staff have no reachable button to add a product.", "A customer cannot change an order from another phone.", "The app has no reachable button for refunds."];
    const goes = ["Other devices cannot reach the app.", "Nothing starts the server.", "The server does not listen on the local network."];
    const titles = addLaterItems(plan, [...stay, ...goes].map((problem) => ({ problem, change: "Add it" }))).capabilities.slice(plan.capabilities.length).map((item) => item.title);
    expect(titles).toEqual(stay.map((one) => one.slice(0, -1)));
  });

  it("says one order for a double tap where the design gives each order a key", () => {
    const two = { ...plan.capabilities[0]!, failure_cases: [{ goes_wrong: "a customer submits the order twice by tapping twice", sees: "the owner sees two identical new orders" }] };
    const calls = [{ method: "POST", route: "/api/orders", requestType: "{ idempotencyKey: string; items: string[] }" }];
    const settled = settleByDesign({ ...plan, capabilities: [two] }, calls);
    expect(settled.capabilities[0]!.failure_cases[0]!.sees).toBe("one order only: the second tap is answered like the first and nothing is saved twice");
    const without = { ...plan, capabilities: [two] };
    expect(settleByDesign(without, [{ method: "POST", route: "/api/orders", requestType: "{ items: string[] }" }])).toBe(without);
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
