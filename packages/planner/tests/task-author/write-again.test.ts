// covers: AREA-PLAN — a task is written again only when something it uses changed
import { describe, expect, it } from "vitest";
import { authorTasks, buildTaskContextPacket, taskDetailHash, type AuthorTask, type AuthorWorld, type TaskAuthorPort } from "../../src/task-author/index.js";

const task = (id: string, featureId: string, extra: Partial<AuthorTask> = {}): AuthorTask => ({
  id, title: id, featureId, level: "Junior", type: "leaf", goal: `Make ${id}.`, writeScope: [`src/${id}.ts`], files: [`src/${id}.ts`], dependsOn: [],
  checks: [], behaviors: [`${id} works`], contractIds: [], entityIds: [], requirementIds: [], touches: [], exports: [], seedSteps: [], expectedOutputs: [], ...extra,
});
const page = (path: string) => [{ id: `check-${path}`, kind: "ui", entryPoint: `${path} role=main`, input: "open the page", expected: "x", assertion: "visible" }];
const route = { id: "contract:orders", producer: "F-a", consumers: ["F-b"], schema: "Order", route: "/api/orders", method: "GET", responseType: "Order[]" };

const BASE: AuthorWorld = {
  tasks: [
    task("store", "F-a", { exports: ["listOrders"] }),
    task("board", "F-b", { dependsOn: ["store"], checks: page("/board"), contractIds: ["contract:orders"] }),
    task("menu", "F-c", { checks: page("/menu") }),
  ],
  contracts: [route], entities: [], rules: [], adrs: [], decisions: [], flows: [], conventions: [], errorEnvelope: "", stack: [],
  featureRootOf: (featureId) => `src/features/${featureId.slice(2)}`,
  finalChecks: [{ feature: "F-a", steps: [{ do: "goto", path: "/admin" }, { do: "expectText", text: "Saved" }] }],
};

const hashes = (world: AuthorWorld): Record<string, string> => Object.fromEntries(world.tasks.map((one) => [one.id, taskDetailHash(buildTaskContextPacket(world, one.id))]));
const changed = (world: AuthorWorld): string[] => {
  const before = hashes(BASE);
  return Object.entries(hashes(world)).filter(([id, hash]) => before[id] !== hash).map(([id]) => id);
};
const withTask = (id: string, extra: Partial<AuthorTask>): AuthorWorld => ({ ...BASE, tasks: BASE.tasks.map((one) => (one.id === id ? { ...one, ...extra } : one)) });

describe("what a task is written again for", () => {
  it("is not for another task's new behaviour line, whether it builds on that task or not", () => {
    expect(changed(withTask("store", { behaviors: ["store works", "store sorts"] }))).toEqual(["store"]);
    expect(changed(withTask("board", { behaviors: ["board works", "board refreshes"] }))).toEqual(["board"]);
  });

  it("is not for a new decision that the task does not build on: a change elsewhere rewrites nothing here", () => {
    const decisions = [1, 2, 3, 4, 5].map((n) => ({ id: `D-${String(n)}`, title: `Answer ${String(n)}`, value: "yes" }));
    const before = { ...BASE, decisions: decisions.slice(0, 4) };
    expect(hashes({ ...BASE, decisions })).toEqual(hashes(before));
  });

  it("is not for another feature's final check on pages it does not draw", () => {
    const more = { feature: "F-a", steps: [{ do: "goto" as const, path: "/admin" }, { do: "expectText" as const, text: "Removed" }] };
    expect(changed({ ...BASE, finalChecks: [more] })).toEqual(["store"]);
  });

  it("is for what it really uses: the export and the file it builds on, the contract, a check on its page", () => {
    expect(changed(withTask("store", { exports: ["listOpenOrders"] }))).toEqual(["store", "board"]);
    expect(changed(withTask("store", { files: ["src/orders.ts"] }))).toEqual(["store", "board"]);
    expect(changed({ ...BASE, contracts: [{ ...route, responseType: "OpenOrder[]" }] })).toEqual(["board"]);
    const onMenu = { feature: "F-a", steps: [{ do: "goto" as const, path: "/menu" }, { do: "expectText" as const, text: "Open now" }] };
    // The check is of F-a, so its own task has it as well.
    expect(changed({ ...BASE, finalChecks: [...BASE.finalChecks!, onMenu] })).toEqual(["store", "menu"]);
  });

  it("is not asked for again because of a handoff to a task that is not there", async () => {
    const told: string[] = [];
    const answer = { scope_steps: [1, 2, 3, 4, 5].map((n) => ({ title: `Step ${String(n)}`, file: "src/store.ts", detail: "Write this part of the store so that the list of orders is returned." })), acceptance: "The list of orders is returned.", edge_cases: [1, 2, 3, 4].map((n) => ({ case: `case ${String(n)}`, handling: "Return an empty list." })), invariants: [1, 2, 3].map((n) => ({ name: `Rule ${String(n)}`, rule: `Orders stay ${String(n)}.`, source_id: "arch:topology" })), exports: [{ kind: "function", name: "listOrders", signature: "listOrders(): string[]" }], handoff_to: [{ task: "e2e", what: "The end to end test lists the orders." }, { task: "board", what: "The board calls listOrders and shows the orders." }] };
    const port: TaskAuthorPort = { open: () => { const node = { fork: () => node, prime: () => undefined, ask: async () => answer, repair: async (problems: readonly string[]) => { told.push(...problems); return null; } }; return node; } };
    const world: AuthorWorld = { ...BASE, tasks: BASE.tasks.slice(0, 2), finalChecks: [] };
    const written = (await authorTasks({ world, port })).get("store")!;
    expect(written.fallbackReason ?? written.basis).toBe("model");
    expect(written.detail.handoff_to.map((item) => item.task)).toEqual(["board"]);
    expect(told.filter((line) => line.includes("handoff_to[0].task e2e"))).toEqual([]);
  });

  it("is not written at all when the plan goes back to what it was", async () => {
    let calls = 0;
    const answer = { scope_steps: [1, 2, 3, 4, 5].map((n) => ({ title: `Step ${String(n)}`, file: "src/store.ts", detail: "Write this part of the store so that the list of orders is returned." })), acceptance: "The list of orders is returned.", edge_cases: [1, 2, 3, 4].map((n) => ({ case: `case ${String(n)}`, handling: "Return an empty list." })), invariants: [1, 2, 3].map((n) => ({ name: `Rule ${String(n)}`, rule: `Orders stay ${String(n)}.`, source_id: "arch:topology" })), exports: [{ kind: "function", name: "listOrders", signature: "listOrders(): string[]" }], handoff_to: [] };
    const port: TaskAuthorPort = { open: () => { const node = { fork: () => node, prime: () => undefined, ask: async () => { calls += 1; return answer; }, repair: async () => null }; return node; } };
    const one: AuthorWorld = { ...BASE, tasks: [BASE.tasks[0]!], finalChecks: [] };
    const first = (await authorTasks({ world: one, port })).get("store")!;
    expect(first.fallbackReason ?? first.basis).toBe("model");
    const byHash = new Map([[first.hash, { detail: first.detail, hash: first.hash, basis: first.basis }]]);
    // The task's node now holds the text of a later plan; the earlier text is found by its hash.
    const stored = new Map([["store", { detail: first.detail, hash: "of-a-later-plan", basis: "model" }]]);
    const again = (await authorTasks({ world: one, port, stored, earlier: (hash) => byHash.get(hash) })).get("store")!;
    expect(again.cached).toBe(true);
    expect(calls).toBe(1);
  });
});
