import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { efFaults, findInconsistencies, findingText, openForOwner } from "../../src/plan-consistency/index.js";
import type { CheckLetter, ConsistencyPlan } from "../../src/plan-consistency/index.js";

const load = (name: string): string => fs.readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8");
const GOOD = load("good-plan");

/** A fresh copy of the correct plan with one fault planted in it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function broken(plant: (plan: any) => void): ConsistencyPlan {
  const plan = JSON.parse(GOOD) as ConsistencyPlan;
  plant(plan);
  return plan;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const task = (plan: any, id: string): any => plan.tasks.find((one: { id: string }) => one.id === id);
const of = (plan: ConsistencyPlan, check: CheckLetter) => findInconsistencies(plan).filter((one) => one.check === check);

it("says nothing about a correct plan", () => {
  expect(findInconsistencies(JSON.parse(GOOD) as ConsistencyPlan).map(findingText)).toEqual([]);
});

type Plant = Parameters<typeof broken>[0];
const faults: readonly (readonly [CheckLetter, string, Plant, RegExp])[] = [
  ["a", "a check that only asks for the main area", (p) => (task(p, "menu-page").checks[1].assertion = "expect(page.getByRole('main')).toBeVisible()"), /part of the page/],
  ["a", "a promised case no journey names", (p) => (p.features[0].proves = []), /do not count as shown/],
  ["b", "a user list that names the wrong feature", (p) => (p.contracts[2].consumers = ["F-Menu"]), /called by: F-Orders/],
  ["b", "a status the address does not have", (p) => (task(p, "products-handler").checks[0].expected = "202"), /answers 201, 400, 401/],
  ["b", "no cut in one place and a limit in the other", (p) => (p.contracts[3].text = "lists orders with no cut; owner session required"), /200 rows/],
  ["c", "an example without a required field", (p) => (task(p, "order-handler").checks[0].input = '{"key":"k1","items":[]}'), /no customerName/],
  ["c", "a journey request with too long a value", (p) => (p.features[1].journey[3].body = `{"key":"${"k".repeat(70)}","customerName":"Ana","items":[]}`), /longer than 64/],
  ["d", "two forms of one function", (p) => task(p, "order-handler").detail.steps.push({ file: "x", title: "Add", detail: "orderStore keeps add(db: DatabaseSync, order: NewOrder): Order and listProducts(db: DatabaseSync, all: boolean): Product[] is used." }) && task(p, "order-handler").consumes.push({ feature: "F-Menu", export: "listProducts" }) && task(p, "product-store").exports.push("listProducts"), /one form|Use one form/],
  ["d", "a handler in another form than the shared rules", (p) => (task(p, "order-handler").detail.exports = [{ name: "postOrder", signature: "postOrder(db: DatabaseSync, input: OrderInput): HandlerResult" }]), /METHOD\(request: Request/],
  ["e", "a change behind the sign-in with no rule", (p) => (p.contracts[1].statuses = p.contracts[1].statuses.slice(0, 2)) && (p.contracts[1].text = "adds a product"), /no rule that asks for a sign-in/],
  ["e", "a table that records no rule", (p) => (p.documents[0].text += "| POST | /api/orders | F-Orders | not recorded |\n"), /not recorded/],
  ["f", "a promised test that no task has", (p) => (p.risks[1].mitigation = "The rollback is tested once before launch."), /no task does it/],
  ["g", "a second test runner", (p) => task(p, "menu-page").detail.steps.push({ file: "x", title: "Test", detail: "Test it with `vitest`." }), /One test runner/],
  ["g", "a library that is not in the stack", (p) => task(p, "order-handler").detail.steps.push({ file: "x", title: "Check", detail: "Validate the body with `zod`." }), /stack is Node\.js/],
  ["h", "two results of one action", (p) => (p.features[0].journeyCheck = { ...task(p, "menu-page").checks[1], expected: '"Saved"' }), /from the same action/],
  ["i", "a use without the dependency", (p) => (task(p, "order-handler").dependsOn = []), /does not wait for order-store/],
  ["i", "one file written by two tasks of a wave", (p) => task(p, "menu-page").writeScope.push("src/features/orders/ui/orders-page.tsx"), /writes it too/],
  ["j", "one edge case copied over tasks", (p) => ["product-store", "order-store", "orders-page"].forEach((id) => task(p, id).detail.edgeCases.push({ case: `${id} receives an unknown id`, handling: "Answer 404." })), /same edge cases/],
  ["k", "a code word on a page", (p) => (p.documents[1].text += "Two people at once: last_save_wins.\n"), /last_save_wins/],
  ["k", "a title cut off", (p) => p.product.capabilities.push({ ...p.product.capabilities[0], id: "CAP-x", priority: "later", title: `${"No task does this thing ".repeat(5)}`.slice(0, 120), acceptance: [], failure_cases: [] }), /cut off/],
  ["l", "a name stored under no personal data", (p) => (p.decisions[0].value = "no_personal_data"), /orders\.customer_name/],
  ["m", "two orders in one place, one in the other", (p) => (p.product.capabilities[1].failure_cases[0].sees = "the owner sees two identical new orders"), /returns the first order/],
  ["m", "cannot reach, where the design serves the network", (p) => (p.product.capabilities[1].story = "No task makes the running app reachable from other devices."), /local network/],
];

describe.each(faults)("check %s: %s", (check, _name, plant, says) => {
  it("is found", () => {
    const found = of(broken(plant), check);
    expect(found.map(findingText).join("\n")).toMatch(says);
  });
});

describe("n: a value that changed between seeing and saving", () => {
  const shop = (order: { requestType: string; statuses: { code: number; when: string }[] }, sees = "the customer sees the new price and confirms again"): ConsistencyPlan =>
    broken((p) => {
      p.entities = [{ table: "products", columns: ["id", "price_minor"] }, { table: "order_items", columns: ["id", "product_id", "unit_price_minor"] }];
      p.contracts.push({ id: "contract:buy", producer: "F-Orders", consumers: [], method: "POST", route: "/api/buy", text: "places the order", responseType: "Order", ...order });
      p.product.capabilities[0].failure_cases = [{ goes_wrong: "the price changed while the page was open", sees }];
    });
  const good = { requestType: "{ items: { productId: string; unitPriceMinor: number }[] }", statuses: [{ code: 409, when: "a price is no longer the one sent" }] };

  it("is quiet when the seen price is sent and a changed one is refused", () => {
    expect(of(shop(good), "n")).toEqual([]);
  });
  it("is found when only the product is sent", () => {
    expect(of(shop({ requestType: "{ items: { productId: string }[] }", statuses: [] }), "n")).toHaveLength(1);
  });
  it("is found when the product plan says otherwise than the design", () => {
    expect(of(shop(good, "the order uses the price shown when it is placed"), "n").map(findingText).join()).toMatch(/the design refuses/);
  });
  it("takes either way of saying what a repeated key with other content does", () => {
    for (const said of ["the same key with other content answers 409", "the page makes a new key whenever the basket changes"]) {
      expect(of(shop({ requestType: `${good.requestType.slice(0, -1)}; idempotencyKey: string }`, statuses: [...good.statuses, { code: 200, when: said }] }), "n"), said).toEqual([]);
    }
  });
});

describe("tools are only what is written as code", () => {
  const saying = (detail: string) => broken((p) => task(p, "menu-page").detail.steps.push({ file: "x", title: "Step", detail }));
  it("reads no tool out of a sentence", () => {
    for (const said of ['A coffee named "Mocha".', "One jest a day.", "Sent with express delivery.", "Kept with the moment it was made.", "Filled using the bootstrap rows."]) {
      expect(of(saying(said), "g"), said).toEqual([]);
    }
  });
  it("reads it from an import, a package.json entry, a command, a settings file and backticks", () => {
    for (const said of ['import express from "express";', "const e = require('express');", '"express": "^5.0.0"', "npm install express", "Use `express` here."]) {
      expect(of(saying(said), "g"), said).toHaveLength(1);
    }
    for (const said of ["Run npx vitest.", "Add vitest.config.ts.", "import { it } from 'jest'"]) expect(of(saying(said), "g"), said).toHaveLength(1);
  });
});

describe("o: what shows on a screen", () => {
  const asked = [{ question: "Which currency are the prices in?", default: "No sign." }];
  it("is quiet when the product plan assumes it", () => {
    const plan = broken((p) => ((p.openQuestions = asked), p.product.assumptions.push({ text: "Prices are in one currency, shown with two decimals", why: "none said", if_wrong: "say which" })));
    expect(of(plan, "o")).toEqual([]);
  });
  it("is found when only the design asks", () => {
    expect(of(broken((p) => (p.openQuestions = asked)), "o")).toHaveLength(1);
  });
});

it("keeps EF's own faults out of what the owner reads, and in the log", () => {
  const found = findInconsistencies(broken((p) => (p.documents[0].text += "| POST | /api/orders | F-Orders | not recorded |\n")));
  expect(openForOwner(found)).toEqual([]);
  expect(efFaults(found).join()).toMatch(/^e .*not recorded/);
});

describe("what is not a fault", () => {
  it("lets a named type stand for its written-out shape", () => {
    const plan = broken((p) => {
      task(p, "order-store").detail.steps.push({ file: "x", title: "Add", detail: "add(db: DatabaseSync, order: {key: string}): Order" });
      task(p, "order-store").detail.exports.push({ name: "add", signature: "add(db: DatabaseSync, order: NewOrder): Order" });
    });
    expect(of(plan, "d")).toEqual([]);
  });
  it("does not judge an example written in words", () => {
    expect(of(broken((p) => (task(p, "order-handler").checks[0].input = "a valid order for two breads")), "c")).toEqual([]);
  });
  it("reads the body out of a wrapped example and leaves path parts out", () => {
    const plan = broken((p) => (task(p, "order-handler").checks[0].input = '{"method":"POST","path":"/api/orders","body":{"key":"k","customerName":"A","items":[]}}'));
    expect(of(plan, "c")).toEqual([]);
  });
  it("lets the owner's own step meet a risk", () => {
    expect(of(broken((p) => (p.risks[1].mitigation = "The owner copies the file by hand.")), "f")).toEqual([]);
  });
});

describe("the bakery plan with 19 known faults", () => {
  const plan = JSON.parse(load("bakery-faults")) as ConsistencyPlan;
  const all = findInconsistencies(plan);
  const said = all.filter((one) => one.trust === "block").map((one) => `${one.check} ${findingText(one)}`);
  // The numbers are those of docs/handoff/two-day-plan.md, section 4.
  const found: readonly (readonly [number, CheckLetter, RegExp])[] = [
    [1, "a", /CHK-E2E.*part of the page/],
    [2, "e", /"not recorded" for 12 addresses/],
    [3, "b", /POST \/api\/orders \(listed: F-Products; called by: F-Orders\)/],
    [4, "h", /"Signed in".*"Orders"/],
    [5, "d", /fromThisComputer/],
    [6, "d", /METHOD\(request: Request.*postOrder|place-order-handler.*METHOD\(request: Request/],
    [7, "c", /check-create-product-api.*no idempotencyKey/],
    [12, "l", /orders\.customer_name/],
    [15, "j", /P0\.1, P0\.2.*same edge cases/],
    [16, "g", /vitest.*node:test/],
    [10, "n", /POST \/api\/orders.*sees the price.*409/],
  ];
  it.each(found)("finds fault %i (check %s)", (_number, check, says) => {
    expect(said.filter((line) => line.startsWith(`${check} `)).join("\n")).toMatch(says);
  });
  // These rest on sentences alone, so they are warnings and start no repair.
  const warned: readonly (readonly [number, CheckLetter, RegExp])[] = [
    [8, "b", /no cut.*200 rows/],
    [9, "m", /two identical new orders/],
    [14, "m", /No task makes the running app reachable/],
    [11, "n", /api\/orders, sent again.*other content/],
    [17, "f", /restore is tested once/],
    [18, "o", /Which currency/],
  ];
  it.each(warned)("finds fault %i (check %s) as a warning only", (_number, check, says) => {
    expect(all.filter((one) => one.check === check && one.trust === "warn").map(findingText).join("\n")).toMatch(says);
  });
  it("finds fault 13, code words, as a warning only", () => {
    expect(all.filter((one) => one.check === "k" && one.trust === "warn").map(findingText).join("\n")).toMatch(/last_save_wins/);
  });
});
