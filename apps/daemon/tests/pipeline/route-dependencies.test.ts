import { describe, expect, it } from "vitest";
import type { FeaturePlanDocument } from "@ef-harness/planner";
import { addRouteDependencies } from "../../src/pipeline/route-dependencies.js";

const task = (id: string, extra: object = {}) => ({ id, goal: "", behaviors: [], contractIds: [], dependsOn: [], ...extra });
const plan = (featureId: string, tasks: object[]) => ({ featureId, tasks, integration: task(`${featureId}-done`) }) as unknown as FeaturePlanDocument;
const routes = [{ id: "contract:tools", featureId: "F-Tools", route: "/api/tools" }];

describe("a task that uses another feature's route", () => {
  const tools = plan("F-Tools", [task("tools-store", { contractIds: ["contract:tools"] }), task("tools-route", { contractIds: ["contract:tools"] })]);

  it("starts after the task that writes it", () => {
    const loans = plan("F-Loans", [task("loan-form", { goal: "Fill the list from GET /api/tools." }), task("loan-store", { contractIds: ["contract:tools"] }), task("loan-name", { goal: "Shows /api/tools-old." })]);
    const result = addRouteDependencies([tools, loans], routes);
    expect(result.added).toEqual([{ taskId: "loan-form", dependsOn: "tools-route" }, { taskId: "loan-store", dependsOn: "tools-route" }]);
    expect(result.plans[1]!.tasks[0]!.dependsOn).toEqual(["tools-route"]);
  });

  it("gets no edge that would close a cycle", () => {
    const waiting = plan("F-Tools", [task("tools-route", { contractIds: ["contract:tools"], dependsOn: ["loan-store"] })]);
    const loans = plan("F-Loans", [task("loan-store", { contractIds: ["contract:tools"] })]);
    expect(addRouteDependencies([waiting, loans], routes).added).toEqual([]);
  });
});

describe("a page that calls what its screen names", () => {
  it("lists those contracts and starts after their routes, in its own feature too", () => {
    const shop = [{ id: "contract:list", featureId: "F-Shop", route: "/api/products" }, { id: "contract:order", featureId: "F-Order", route: "/api/orders" }];
    const plans = [
      plan("F-Shop", [task("list-route", { contractIds: ["contract:list"] })]),
      plan("F-Order", [task("order-route", { contractIds: ["contract:order"] }), task("order-page", { contractIds: ["contract:order"], wiringNeeds: [{ kind: "route", path: "/order", symbol: "OrderPage" }] })]),
    ];
    const result = addRouteDependencies(plans, shop, [{ route: "/order", calls: ["contract:list", "contract:order"] }]);
    const page = result.plans[1]!.tasks[1]!;
    expect(page.dependsOn).toEqual(["list-route", "order-route"]);
    expect(page.contractIds).toEqual(["contract:order", "contract:list"]);
  });
});
