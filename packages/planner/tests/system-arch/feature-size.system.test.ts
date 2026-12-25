// covers: AREA-PLAN — a feature is an area with its own data or pages: what only works on another's data is part of it
import { afterEach, describe, expect, it } from "vitest";
import { FakeModelAdapter, SystemArchitectureSynthesizer, openArchitectureStore, type ArchitectureStore } from "../../src/system-arch/index.js";
import { mergeFeatures, smallFeatures } from "../../src/system-arch/feature-size.js";
import { kitchenInput, kitchenJson } from "./kitchen-fixture.js";

const feature = (id: string, depends_on: string[] = [], owns: string[] = [], requirements: string[] = [`CAP-${id}`]) => ({ id, title: id, depends_on, requirements, owns });
const contract = (id: string, producer: string, route: string, consumers: string[] = []) => ({ id, producer, consumers, method: "POST", route });
const entity = (name: string, table: string, owner: string) => ({ id: `entity:${name}`, table, owner });

/** One table, and a feature for every verb and page. */
const todo = {
  entities: [entity("Task", "tasks", "F-store")],
  contracts: [contract("c:add", "F-add", "/api/tasks", ["F-screens"]), contract("c:done", "F-complete", "/api/tasks/{id}/complete", ["F-screens"]), contract("c:list", "F-store", "/api/tasks/done", ["F-done"])],
  screens: [{ route: "/", owner: "F-screens", calls: ["c:add", "c:done"] }, { route: "/done", owner: "F-done", calls: ["c:list"] }],
  seams: [{ id: "s1", from: "F-add", to: "F-screens", contract_id: "c:add" }],
  feature_map: [feature("F-store"), feature("F-add", ["F-store"]), feature("F-complete", ["F-store"]), feature("F-done", ["F-complete", "F-store"]), feature("F-screens", ["F-add", "F-complete"])],
};

/** A shop: the order board owns no table but has its own page and its own calls. */
const shop = {
  entities: [entity("Product", "products", "F-catalog"), entity("Order", "orders", "F-ordering"), entity("Owner", "owner_account", "F-access")],
  contracts: [contract("c:place", "F-ordering", "/api/orders"), contract("c:list", "F-board", "/api/owner/orders"), contract("c:products", "F-catalog", "/api/products", ["F-ordering"])],
  screens: [{ route: "/order", owner: "F-ordering", calls: ["c:place", "c:products"] }, { route: "/owner/orders", owner: "F-board", calls: ["c:list"] }],
  seams: [],
  feature_map: [feature("F-access"), feature("F-catalog"), feature("F-ordering"), feature("F-board"), feature("F-platform")],
};

let store: ArchitectureStore | undefined;
afterEach(() => {
  store?.close();
  store = undefined;
});

describe("how big a feature is", () => {
  it("finds what belongs to another feature, and leaves an area with its own pages and calls", () => {
    expect([...smallFeatures(todo)]).toEqual([["F-add", "F-store"], ["F-complete", "F-store"], ["F-done", "F-store"], ["F-screens", "F-store"]]);
    expect([...smallFeatures(shop)]).toEqual([]);
  });

  it("merges without losing anything or making a circle", () => {
    const made = mergeFeatures(todo, smallFeatures(todo));
    expect(made.feature_map).toEqual([{ ...todo.feature_map[0], requirements: ["CAP-F-store", "CAP-F-add", "CAP-F-complete", "CAP-F-done", "CAP-F-screens"] }]);
    expect(made.contracts.map((item) => [item.producer, item.consumers])).toEqual([["F-store", ["F-store"]], ["F-store", ["F-store"]], ["F-store", ["F-store"]]]);
    expect(made.screens.map((screen) => screen.owner)).toEqual(["F-store", "F-store"]);
    expect(made.seams).toEqual([]);
    // F-list depends on a merged feature, and the store's merged part depended on F-list: one way only.
    const round = mergeFeatures({ ...todo, feature_map: [feature("F-store"), feature("F-list", ["F-add"]), feature("F-add", ["F-list", "F-store"])] }, new Map([["F-add", "F-store"]]));
    expect(round.feature_map.map((item) => [item.id, item.depends_on])).toEqual([["F-store", []], ["F-list", ["F-store"]]]);
  });

  it("sends the design back with the feature it belongs to, and merges it when it stays", async () => {
    const value = JSON.parse(kitchenJson()) as { entities: { table: string; owner: string }[]; contracts: unknown[]; feature_map: ReturnType<typeof feature>[] };
    const home = value.entities[0]!;
    value.feature_map.push(feature("F-Extra", [], [], ["CAP-extra"]));
    value.contracts.push({ id: "contract:extra", producer: "F-Extra", consumers: [home.owner], schema: "one more call", method: "POST", route: `/api/${home.table}/extra` });
    const base = kitchenInput();
    const asked: string[] = [];
    const model = new FakeModelAdapter([JSON.stringify(value), ...Array(6).fill('{"patch":[]}')]);
    const complete = model.complete.bind(model);
    model.complete = async (request) => {
      asked.push(JSON.stringify(request));
      return complete(request);
    };
    store = openArchitectureStore();
    const result = await new SystemArchitectureSynthesizer({ model, store, now: () => 1 }).synthesize({ ...base, product: ["a kitchen"], requirements: [...base.requirements, { ...base.requirements[0]!, id: "CAP-extra", title: "extra", text: "Extra." }] });
    expect(asked[1]).toContain(`make F-Extra part of ${home.owner}`);
    expect(result.accepted).toBe(true);
    expect(store.getNode("F-Extra")).toBeUndefined();
    expect(store.getNode("contract:extra")?.fields.producer).toBe(home.owner);
    expect(result.lastDraftRaw).not.toContain('"F-Extra"');
    expect(store.listEdges().some((edge) => edge.src === home.owner && edge.dst === "CAP-extra")).toBe(true);
  });
});
