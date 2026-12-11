// covers: `role=` and `/path role=` Playwright selectors are page entry points for the gate (G5) and the journey script (D11)
import { expect, it } from "vitest";
import { classifyJourneyEntry } from "../../src/feature-plan/journey-script.js";
import { checkPlanCompleteness, entryPointKind } from "../../src/graph-compiler/plan-completeness-gate.js";

it("classifies role selectors as page entries, the gate passes them, and the journey script reads the path and selector", () => {
  expect(entryPointKind("role=button[name=Buy now]")).toBe("page");
  expect(entryPointKind("/checkout role=button[name=Pay]")).toBe("page");
  expect(classifyJourneyEntry("/checkout role=button[name=Pay]", null)).toEqual({ kind: "page", path: "/checkout", role: "button", name: "Pay" });
  const task = {
    id: "F-Pay-T001",
    title: "Pay button",
    featureId: "F-Pay",
    writeScope: ["src/app/checkout/page.tsx"],
    contractIds: [],
    dependsOn: [],
    exports: [],
    consumedExports: [],
    checks: [{ id: "chk-pay", entryPoint: "/checkout role=button[name=Pay]", expected: "Pay" }],
  };
  expect(checkPlanCompleteness({ contracts: [], routes: [], tasks: [task] }).filter((item) => item.rule === "G5")).toEqual([]);
});
