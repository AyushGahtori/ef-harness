// covers: AREA-PLAN — correct plans of several kinds of app get no trusted finding from any check
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { findInconsistencies, findingText, type ConsistencyPlan, type PlanContract, type PlanTask } from "../../src/plan-consistency/index.js";

const task = (id: string, featureId: string, files: readonly string[], said: readonly string[], more: Partial<PlanTask> = {}): PlanTask => ({
  id, type: "leaf", featureId, wave: 1, goal: said[0] ?? id, dependsOn: [], writeScope: files, contractIds: [], exports: [], consumes: [], delivers: [], behaviors: [], checks: [],
  detail: { steps: said.map((detail) => ({ file: files[0] ?? "", title: "Step", detail })), edgeCases: [], invariants: [], exports: [], acceptance: "" },
  ...more,
});
const route = (method: string, path: string, requestType: string, codes: readonly (readonly [number, string])[], more: Partial<PlanContract> = {}): PlanContract => ({
  id: `contract:${method}-${path}`, producer: "F-App", consumers: [], method, route: path, text: `${method} ${path}`, requestType, responseType: "{ id: string }",
  statuses: codes.map(([code, when]) => ({ code, when })), ...more,
});
/** [goes wrong, what the person sees] */
const capability = (title: string, failures: readonly (readonly [string, string])[] = [], priority = "must", story = title) => ({
  id: `CAP-${title.toLowerCase().replace(/\W+/g, "-")}`, title, actor: "user", story, priority, reason: "needed", basis: ["D1"], acceptance: [], failure_cases: failures.map(([goes_wrong, sees]) => ({ goes_wrong, sees })),
});
const product = (capabilities: readonly object[], assumptions: readonly string[] = []) =>
  ({ capabilities, assumptions: assumptions.map((text) => ({ text, why: "none said", if_wrong: "say so" })) }) as unknown as ConsistencyPlan["product"];

const plan = (parts: Partial<ConsistencyPlan>): ConsistencyPlan => ({
  features: [], tasks: [], contracts: [], screens: [], entities: [], risks: [], flows: [], stack: ["Node.js", "React", "SQLite", "TypeScript", "Vite"], sharedRules: [], decisions: [], operations: "", documents: [],
  ...parts,
});

const PLANS: Readonly<Record<string, ConsistencyPlan>> = {
  "a to-do list for one person": plan({
    product: product(
      [capability("Add a task", [["the person presses Add twice", "no two identical tasks, one task"]]), capability("Share lists", [], "later", "Other people cannot use the list, which stays on this computer.")],
      ["Dates are written day first"],
    ),
    openQuestions: [{ question: "What is the date format of due days?", default: "Day first." }],
    entities: [{ table: "tasks", columns: ["id", "title", "done", "due"] }],
    contracts: [
      route("POST", "/api/tasks", "{ title: string /* 1-200 chars */; idempotencyKey: string }", [[201, "added"], [200, "the key was used already"], [400, "no title"], [409, "that key already saved another title"]]),
      route("GET", "/api/tasks", "{}", [[200, "all tasks, with no cut"]], { text: "lists every task with no cut" }),
    ],
    tasks: [
      task("task-store", "F-App", ["src/tasks/store.ts"], [
        "Run one jest a day is a sample title a person could type.",
        "Keep the list in order with express attention to the date, using the moment it was made.",
        "Save the rows using the bootstrap rows of an empty database. Tests run with node:test.",
        "Show at most 3 items in the preview of the Sunday list.",
      ], { contractIds: ["contract:POST-/api/tasks", "contract:GET-/api/tasks"] }),
    ],
    risks: [{ id: "risk:typo", text: "A title is typed wrong.", mitigation: "A wrong title is checked by eye and corrected in the list.", owner: "F-App" }],
  }),

  "a calculator without data": plan({
    product: product([capability("Add two numbers", [["a letter is typed", "the screen says it is not a number"]])], ["The app is in English"]),
    openQuestions: [{ question: "Which language is the app written in?", default: "English." }],
    screens: [{ route: "/", owner: "F-App", signedIn: false, calls: [] }],
    tasks: [task("sum", "F-App", ["src/sum.ts", "tests/sum.test.ts"], ["add(a: number, b: number): number adds them. Import nothing: import { test } from 'node:test'."])],
    risks: [{ id: "risk:round", text: "Sums of decimals look odd.", mitigation: "The result is checked for more than two decimals before it is shown.", owner: "F-App" }],
  }),

  "a small game with a high score": plan({
    product: product([capability("Play a round", [["the player taps the field twice", "two cards turn over and the round goes on"]]), capability("See the best score")]),
    entities: [{ table: "scores", columns: ["id", "points", "rate", "made_at"] }, { table: "rounds", columns: ["id", "score_id", "rate"] }],
    contracts: [
      route("POST", "/api/scores", "{ points: number /* integer >= 0 */ }", [[201, "saved"], [400, "not a number"]]),
      route("POST", "/api/rounds", "{ scoreId: string }", [[201, "a round starts"]]),
      route("GET", "/api/scores", "{}", [[200, "the best ten scores, with no cut of the rest"]]),
    ],
    tasks: [task("score-store", "F-App", ["src/game/scores.ts"], ["Keep at most 10 notes of the rounds in memory.", "The game shows one card with the moment of the best round."], { contractIds: ["contract:GET-/api/scores"] })],
    operations: "Served on the local network.",
  }),

  "a club with trainers and members": plan({
    product: product([
      capability("Set a training time", [["the trainer saves twice", "one training time, not two identical training times"]]),
      capability("Say you are coming"),
      capability("Payments", [], "later", "Members cannot open the fee page yet."),
    ]),
    screens: [
      { route: "/sign-in", owner: "F-App", signedIn: false, calls: ["contract:POST-/api/session"] },
      { route: "/trainer", owner: "F-App", signedIn: true, calls: ["contract:POST-/api/trainings"] },
      { route: "/", owner: "F-App", signedIn: false, calls: ["contract:GET-/api/trainings"] },
    ],
    entities: [{ table: "trainings", columns: ["id", "starts_at", "place"] }, { table: "answers", columns: ["id", "training_id", "member_name"] }],
    contracts: [
      route("POST", "/api/session", "{ password: string }", [[200, "signed in"], [401, "wrong password"]], { consumers: [] }),
      route("POST", "/api/trainings", "{ startsAt: string; place: string }", [[201, "saved"], [401, "UNAUTHORIZED"]]),
      route("GET", "/api/trainings", "{}", [[200, "the times; nobody needs a session required form here"]]),
    ],
    tasks: [task("trainings", "F-App", ["src/club/trainings.ts"], ["Members see the list with express times."])],
    decisions: [{ id: "D-privacy", title: "privacy.class", value: "basic_contact_data" }],
    risks: [{ id: "risk:names", text: "Made-up names are sent.", mitigation: "Accepted: the trainer removes them.", owner: "F-App" }],
  }),

  "a shop with favourites and price edits": plan({
    product: product([capability("Change a price", [["the price changed while the list is open", "the list shows the new price after a reload"]]), capability("Keep favourites"), capability("Order")]),
    entities: [
      { table: "products", columns: ["id", "name", "price_minor"] },
      { table: "favourites", columns: ["id", "product_id"] },
      { table: "orders", columns: ["id", "total_minor"] },
      { table: "order_items", columns: ["id", "order_id", "product_id", "unit_price_minor"] },
    ],
    contracts: [
      route("PATCH", "/api/products/:id", "{ productId: string; priceMinor: number }", [[200, "saved"], [404, "no such product"]], { responseType: "{ id: string; priceMinor: number }" }),
      route("POST", "/api/favourites", "{ productId: string }", [[201, "kept"]], { responseType: "{ id: string; priceMinor: number }" }),
      route("POST", "/api/orders", "{ items: { productId: string; unitPriceMinor: number }[]; idempotencyKey: string }", [[201, "placed"], [409, "a price is no longer the one sent"], [422, "the key was used for other items"]]),
    ],
    tasks: [task("orders", "F-App", ["src/shop/orders.ts", "tests/shop/orders.test.ts"], ["Tests run with `node:test`. A coffee named \"Mocha\" and one with express delivery are two products."])],
  }),

  "a plan with German texts": plan({
    product: product(
      [capability("Brot bestellen", [["jemand tippt zweimal", "die Bäckerin sieht eine Bestellung, nicht zwei"]]), capability("Preis ändern", [["der Preis hat sich geändert", "die Kundin sieht den neuen Preis"]])],
      ["Die Preise sind in Euro"],
    ),
    openQuestions: [{ question: "In welcher Währung stehen die Preise?", default: "Euro." }],
    entities: [{ table: "products", columns: ["id", "name", "price_minor"] }, { table: "orders", columns: ["id", "product_id", "price_minor"] }],
    contracts: [
      route("POST", "/api/orders", "{ productId: string; priceMinor: number; idempotencyKey: string }", [[201, "Bestellung gespeichert"], [409, "der Preis ist nicht mehr derselbe"], [422, "derselbe Schlüssel mit anderem Inhalt"]]),
    ],
    tasks: [task("bestellungen", "F-App", ["src/bestellungen.ts"], ["Ein Kaffee namens Mocha, mit Express-Lieferung; die Tests laufen mit `node:test`, using the moment of the order."])],
    risks: [{ id: "risk:verlust", text: "Die Datei geht verloren.", mitigation: "Die Datei wird jeden Abend kopiert und geprüft.", owner: "F-App" }],
  }),
};

describe("correct plans", () => {
  it.each(Object.entries(PLANS))("gets no trusted finding: %s", (_name, one) => {
    expect(findInconsistencies(one).filter((finding) => finding.trust === "block").map((finding) => `${finding.check} ${findingText(finding)}`)).toEqual([]);
  });

  it("gets none for the bakery either", () => {
    const bakery = JSON.parse(fs.readFileSync(new URL("./fixtures/good-plan.json", import.meta.url), "utf8")) as ConsistencyPlan;
    expect(findInconsistencies(bakery)).toEqual([]);
  });
});
