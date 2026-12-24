// covers: AREA-PLAN — what one feature imports is in the other's index, and limits reach every task
import { describe, expect, it } from "vitest";
import type { FeaturePlanDocument } from "@ef-harness/planner";
import { exportThroughIndex } from "../../src/pipeline/feature-exports.js";
import { buildPlanningInputs, sharedRuleLines } from "../../src/pipeline/pipeline-planning-inputs.js";

const task = (id: string, extra: object = {}) => ({ id, goal: "", behaviors: [], contractIds: [], dependsOn: [], exports: [], consumes: [], ...extra });
const plan = (featureId: string, tasks: object[], exports: string[]) => ({ featureId, tasks, integration: task(`${featureId}-index`, { exports }) }) as unknown as FeaturePlanDocument;

describe("importing from another feature", () => {
  const orders = plan("F-Orders", [task("place-order", { consumes: [{ feature: "F-Shop", export: "findProduct" }] })], ["placeOrder"]);

  it("finds a name the other feature's index does not give out, names both tasks and exports it", () => {
    const shop = plan("F-Shop", [task("product-store", { exports: ["findProduct"] })], ["listProducts"]);
    const result = exportThroughIndex([shop, orders]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toContain("place-order");
    expect(result.findings[0]).toContain("F-Shop-index");
    expect(result.plans[0]!.integration.exports).toEqual(["listProducts", "findProduct"]);
  });

  it("says nothing when the index gives it out", () => {
    const shop = plan("F-Shop", [task("product-store", { exports: ["findProduct"] })], ["findProduct"]);
    expect(exportThroughIndex([shop, orders]).findings).toEqual([]);
  });
});

describe("what every task is told", () => {
  const todos = { id: "entity:Todo", featureId: "F", title: "todos", table: "todos", columns: [{ name: "title", type: "text", nullable: false, max_length: 80 }] };
  const add = { id: "c", featureId: "F", title: "add", entryPoint: "", schemaName: "", route: "/api/todos", requestType: "{ title: string; idempotencyKey: string }" };

  it("has the field limits, and how long one idempotency key lasts", () => {
    const lines = sharedRuleLines([todos], [add]);
    expect(lines[0]).toContain("todos.title at most 80 characters");
    expect(lines[1]).toContain("one attempt");
  });

  it("is nothing for an app with neither", () => {
    expect(sharedRuleLines([{ ...todos, columns: [{ name: "title", type: "text", nullable: false }] }], [{ ...add, requestType: "{ title: string }" }])).toEqual([]);
  });
});

describe("the methods of a feature's routes", () => {
  const feature = (id: string) => ({ id, kind: "feature", status: "active", title: id, text: id, fields: { names: [{ kind: "api_route", value: "/api/orders" }] } });
  const contract = (id: string, producer: string, method: string) => ({ id, kind: "contract", status: "active", title: id, text: id, fields: { route: "/api/orders", method, producer, feature: producer } });
  const methods = (nodes: object[], featureId: string) => {
    const arch = { nodes, edges: [] } as never;
    const spec = { profile: "web_saas", cells: [], requirements: [], decisions: [], rules: [], touches: [], title: "Shop" } as never;
    return buildPlanningInputs(spec, arch).features.find((item) => item.id === featureId)!.endpoints.map((item) => item.method).sort();
  };

  it("are those of its own contracts, and of others only when it has none", () => {
    const nodes = [feature("F-Shop"), feature("F-Admin"), feature("F-Look"), contract("contract:place", "F-Shop", "POST"), contract("contract:list", "F-Admin", "GET")];
    expect(methods(nodes, "F-Shop")).toEqual(["POST"]);
    expect(methods(nodes, "F-Admin")).toEqual(["GET"]);
    expect(methods(nodes, "F-Look")).toEqual(["GET", "POST"]);
  });
});
