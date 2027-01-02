import { describe, expect, it } from "vitest";
import type { FeaturePlanDocument } from "@ef-harness/planner";
import { scopesOverlap } from "../../src/execution/build-coordinator-loop.js";
import { isolateSharedLeafScopes } from "../../src/pipeline/planning-plan-gate.js";
import { addRouteDependencies } from "../../src/pipeline/route-dependencies.js";

const task = (id: string, extra: object = {}) => ({ id, goal: "", behaviors: [], files: [], requirementIds: [], checks: [], contractIds: [], dependsOn: [], ...extra });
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

  it("W1.2: admits >= 4 parallel tasks across a 4-feature Next.js plan using frozen contracts and shared-file isolation", () => {
    const contracts = [
      { id: "contract:auth", featureId: "F-Auth", route: "/api/auth" },
      { id: "contract:catalog", featureId: "F-Catalog", route: "/api/products" },
      { id: "contract:orders", featureId: "F-Orders", route: "/api/orders" },
      { id: "contract:reports", featureId: "F-Reports", route: "/api/reports" },
    ];
    const plans = [
      plan("F-Auth", [
        task("auth-route", { contractIds: ["contract:auth"], writeScope: ["src/app/api/auth/route.ts", "package.json"] }),
        task("auth-page", { contractIds: ["contract:auth"], writeScope: ["src/app/login/page.tsx", "src/app/layout.tsx"], wiringNeeds: [{ kind: "route", path: "/login", symbol: "LoginPage" }] }),
      ]),
      plan("F-Catalog", [
        task("catalog-route", { contractIds: ["contract:catalog"], writeScope: ["src/app/api/products/route.ts", "db/schema.sql"] }),
        task("catalog-page", { contractIds: ["contract:catalog"], writeScope: ["src/app/catalog/page.tsx", "src/app/globals.css"], wiringNeeds: [{ kind: "route", path: "/catalog", symbol: "CatalogPage" }] }),
      ]),
      plan("F-Orders", [
        task("orders-route", { contractIds: ["contract:orders"], writeScope: ["src/app/api/orders/route.ts", "package.json"] }),
        task("orders-page", { contractIds: ["contract:orders"], writeScope: ["src/app/orders/page.tsx", "src/app/**"], wiringNeeds: [{ kind: "route", path: "/orders", symbol: "OrdersPage" }] }),
      ]),
      plan("F-Reports", [
        task("reports-route", { contractIds: ["contract:reports"], writeScope: ["src/app/api/reports/route.ts"] }),
        task("reports-page", { contractIds: ["contract:reports"], writeScope: ["src/app/reports/page.tsx"], wiringNeeds: [{ kind: "route", path: "/reports", symbol: "ReportsPage" }] }),
      ]),
    ];

    const frozen = new Set(contracts.map((c) => c.id));
    const routed = addRouteDependencies(plans, contracts, [], { frozenContractIds: frozen });
    const isolated = isolateSharedLeafScopes(routed.plans);

    expect(isolated.stripped.length).toBeGreaterThanOrEqual(5);
    const wave0 = isolated.plans.flatMap((p) => p.tasks).filter((t) => t.dependsOn.length === 0);
    // All 8 leaf tasks (4 backend routes + 4 frontend pages) are unblocked in Wave 0 with zero scope overlaps!
    expect(wave0.length).toBe(8);
    for (let i = 0; i < wave0.length; i += 1) {
      for (let j = i + 1; j < wave0.length; j += 1) {
        expect(scopesOverlap(wave0[i]!.writeScope, wave0[j]!.writeScope)).toBe(false);
      }
    }
  });

  it("drops a task that only listed its feature in a file of the last task, and loses nothing it stood for", () => {
    const check = { id: "chk-routes", entryPoint: "GET /api/session", example: { input: "{}", expected: "401", assertion: "x" } };
    const wiring = task("auth-wiring", { writeScope: ["src/server.ts", "tests/auth/auth-wiring.test.ts"], files: ["src/server.ts"], dependsOn: ["auth-api"], requirementIds: ["REQ-in"], delivers: ["Sign in"], checks: [check] } as never);
    const before = plan("F-Auth", [
      task("auth-api", { writeScope: ["src/auth/api.ts"], files: ["src/auth/api.ts"] }),
      wiring,
      task("auth-provider", { writeScope: ["src/auth/provider.tsx", "src/App.tsx"], files: ["src/auth/provider.tsx", "src/App.tsx"], dependsOn: ["auth-wiring"] }),
      task("auth-load", { writeScope: ["package.json", "tests/auth/load.test.ts"], files: ["tests/auth/load.test.ts"] }),
    ]);
    const { plans: [after], dropped } = isolateSharedLeafScopes([{ ...before, integration: { ...before.integration, dependsOn: ["auth-wiring", "auth-provider"] } }]);

    expect(dropped).toEqual([{ taskId: "auth-wiring", featureId: "F-Auth" }]);
    expect(after!.tasks.map((item) => [item.id, item.dependsOn])).toEqual([["auth-api", []], ["auth-provider", ["auth-api"]], ["auth-load", []]]);
    expect(after!.tasks[1]!.files).toEqual(["src/auth/provider.tsx"]);
    expect(after!.integration.dependsOn).toEqual(["auth-api", "auth-provider"]);
    expect(after!.integration.requirementIds).toContain("REQ-in");
    expect(after!.integration.delivers).toEqual(["Sign in"]);
    expect(after!.integration.checks).toContainEqual(check);

    // The same plan taken up again after a stop: the file left the scope on the first pass.
    const again = { ...before, tasks: before.tasks.map((item) => (item.id === "auth-wiring" ? { ...item, writeScope: ["tests/auth/auth-wiring.test.ts"] } : item)) };
    expect(isolateSharedLeafScopes([again]).dropped).toEqual([{ taskId: "auth-wiring", featureId: "F-Auth" }]);
  });
});
