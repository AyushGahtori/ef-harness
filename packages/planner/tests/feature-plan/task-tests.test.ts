// covers: AREA-PLAN — every task that writes logic owns one test file of its own
import { describe, expect, it } from "vitest";
import { addTaskTests } from "../../src/feature-plan/task-tests.js";
import { assertTaskBounds } from "../../src/feature-plan/scope.js";
import type { FeaturePlanDocument, PlannedTask } from "../../src/feature-plan/types.js";

const task = (id: string, files: string[], taskType: PlannedTask["taskType"] = "leaf") =>
  ({ id, files, writeScope: [...files], taskType, checks: [] }) as unknown as PlannedTask;
const plan = (featureId: string, tasks: PlannedTask[], integration: PlannedTask) => ({ featureId, tasks, integration }) as unknown as FeaturePlanDocument;
const scopes = (plans: readonly FeaturePlanDocument[]) => Object.fromEntries(plans.flatMap((one) => [...one.tasks, one.integration]).map((item) => [item.id, item.writeScope]));

describe("a task's own test file", () => {
  const five = ["a", "b", "c", "d", "e"].map((name) => `src/features/orders/${name}.ts`);
  const before = [
    plan(
      "F-Orders",
      [
        task("orders-rules", ["src/features/orders/status-rules.ts"]),
        task("orders-page", ["src/features/orders/OrderPage.tsx"]),
        task("orders-route", ["src/app/api/orders/route.ts"]),
        task("orders-five", five),
        task("orders-types", ["src/features/orders/types.ts", "src/features/orders/page.css"]),
        task("orders-shared", ["src/App.tsx"]),
      ],
      task("orders-index", ["src/features/orders/index.ts"], "feature_integration"),
    ),
  ];

  it("is added to the write scope of logic only, at one path per task, under tests/<feature>/", () => {
    const after = addTaskTests(before);
    const scope = scopes(after.plans);
    expect(scope["orders-rules"]).toEqual(["src/features/orders/status-rules.ts", "tests/orders/orders-rules.test.ts"]);
    expect(scope["orders-page"]![1]).toBe("tests/orders/orders-page.test.ts");
    expect(scope["orders-route"]![1]).toBe("tests/orders/orders-route.test.ts");
    for (const id of ["orders-types", "orders-shared", "orders-index"]) expect(scope[id]!.some((file) => file.startsWith("tests/"))).toBe(false);
    const all = Object.values(scope).flat();
    expect(new Set(all).size).toBe(all.length);
    expect(after.added).toBe(4);
  });

  it("counts against no file limit and is added once", () => {
    const after = addTaskTests(before);
    for (const item of after.plans[0]!.tasks) if (item.id === "orders-five") expect(() => assertTaskBounds(item)).not.toThrow();
    expect(addTaskTests(after.plans).added).toBe(0);
  });

  it("is never a file that one of EF's checks runs", () => {
    const checked = { ...task("orders-rules", ["src/features/orders/status-rules.ts"]), checks: [{ entryPoint: "tests/orders/orders-rules.test.ts" }] } as unknown as PlannedTask;
    const after = addTaskTests([plan("F-Orders", [checked], task("orders-index", ["src/features/orders/index.ts"], "feature_integration"))]);
    expect(scopes(after.plans)["orders-rules"]).toEqual(["src/features/orders/status-rules.ts"]);
  });
});
