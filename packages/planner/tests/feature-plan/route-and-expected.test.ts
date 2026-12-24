// covers: required route files and prose expected values are rejected inside the feature call
import { describe, expect, it } from "vitest";
import { FeaturePlanError, validateFeaturePlan } from "../../src/feature-plan/index.js";
import type { PlanContext } from "../../src/feature-plan/ports.js";
import type { ArchitectureContext, FeaturePlanDocument, PlannedCheck, PlannedTask, RequirementInput } from "../../src/feature-plan/types.js";

const ROOT = "src/features/auth";

const requirement: RequirementInput = {
  id: "REQ-login",
  title: "Login",
  ears: "A shopper can request a login link.",
  oracleSketch: "request link",
  touches: ["route"],
  trivial: false,
  nodeKind: "spec_item",
  kind: "api",
  entryPoint: "GET /login",
  files: [`${ROOT}/login.ts`],
  contractId: null,
  entityId: null,
  ruleId: null,
};

function architecture(stack: readonly string[], required = false): ArchitectureContext {
  return {
    featureRoot: ROOT,
    stack: stack.map((name) => ({ name })),
    ...(required
      ? { requiredRouteFiles: [{ kind: "page_route" as const, route: "/login", file: "src/app/login/page.tsx" }] }
      : {}),
  };
}

function context(stack: readonly string[], required = false): PlanContext {
  return {
    featureId: "F-Auth",
    featureTitle: "Auth",
    architecture: { schema: "feature-architect@1", featureId: "F-Auth", passed: true, failures: [] },
    requirements: [requirement],
    contracts: [],
    entities: [],
    architectureContext: architecture(stack, required),
  };
}

function check(id: string, expected = "200"): PlannedCheck {
  return {
    id,
    kind: "ui",
    requirementIds: id === "journey-login" ? [] : [requirement.id],
    visibility: "visible",
    entryPoint: "/login",
    example: { input: "open /login", expected, assertion: "expect(screen.getByRole('button', { name: 'Send' })).toBeVisible()" },
  };
}

function leaf(files: readonly string[], expected = "200"): PlannedTask {
  return {
    id: "login-leaf",
    goal: "Render the login page",
    writeScope: files,
    files,
    touches: ["route"],
    requirementIds: [requirement.id],
    dependsOn: [],
    level: "Mid",
    behaviors: ["renders the login form"],
    taskType: "leaf",
    integrationSlot: null,
    contractIds: [],
    entityIds: [],
    checks: [check("chk-login", expected)],
    exports: [],
  };
}

function plan(files: readonly string[], expected = "200"): FeaturePlanDocument {
  const integration: PlannedTask = {
    ...leaf([`${ROOT}/wiring.ts`]),
    id: "login-int",
    requirementIds: [],
    dependsOn: ["login-leaf"],
    taskType: "feature_integration",
    behaviors: ["wires the leaf"],
    checks: [check("journey-login", expected)],
    integrationSlot: "096",
  };
  return {
    schema: "feature-planner@1",
    featureId: "F-Auth",
    tasks: [leaf(files, expected)],
    integration,
    journeyCheck: check("journey-login", expected),
  };
}

function thrown(fn: () => void): FeaturePlanError | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    if (error instanceof FeaturePlanError) return error;
    throw error;
  }
}

describe("required route files and expected values", () => {
  it("throws route_file_missing until the page file is on a task", () => {
    const missing = thrown(() => validateFeaturePlan(plan([`${ROOT}/login.ts`]), context(["Next.js"], true)));
    expect(missing?.code).toBe("route_file_missing");
    expect(missing?.message).toBe(
      "Route /login needs a task that writes src/app/login/page.tsx (a thin adapter that calls this feature's code). Add it to an existing task or add one task.",
    );
    expect(missing?.details).toEqual({ route: "/login", file: "src/app/login/page.tsx" });

    const present = thrown(() =>
      validateFeaturePlan(plan([`${ROOT}/login.ts`, "src/app/login/page.tsx"]), context(["Next.js"], true)),
    );
    expect(present).toBeUndefined();
  });

  it("accepts a non-Next plan that has no required route files", () => {
    expect(thrown(() => validateFeaturePlan(plan([`${ROOT}/login.ts`]), context(["Node.js"])))).toBeUndefined();
  });

  it("throws check_expected_prose when expected is a sentence", () => {
    const error = thrown(() =>
      validateFeaturePlan(
        plan([`${ROOT}/login.ts`], "Shoppers see the deck within two seconds on phones."),
        context(["Node.js"]),
      ),
    );
    expect(error?.code).toBe("check_expected_prose");
    expect(error?.details).toMatchObject({ checkId: "chk-login" });
  });
});
