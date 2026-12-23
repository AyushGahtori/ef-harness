// covers: a task with no requirements may omit visible checks; each requirement still needs one
import { describe, expect, it } from "vitest";
import { FeaturePlanError, FeaturePlannerV1Schema, validateFeaturePlan } from "../../src/feature-plan/index.js";
import { visibleExamplesFrom } from "../../src/feature-plan/model-input.js";
import type { PlanContext } from "../../src/feature-plan/ports.js";
import type { FeaturePlanDocument, PlannedCheck, PlannedTask, RequirementInput } from "../../src/feature-plan/types.js";

const ROOT = "src/features/city";

const requirement: RequirementInput = {
  id: "REQ-city",
  title: "City availability",
  ears: "A shopper sees which cities have stock.",
  oracleSketch: "list cities",
  touches: ["route"],
  trivial: false,
  nodeKind: "spec_item",
  kind: "api",
  entryPoint: "GET /api/cities",
  files: [`${ROOT}/cities.ts`],
  contractId: null,
  entityId: null,
  ruleId: null,
};

function context(): PlanContext {
  return {
    featureId: "F-Catalog",
    featureTitle: "Product catalog",
    architecture: { schema: "feature-architect@1", featureId: "F-Catalog", passed: true, failures: [] },
    requirements: [requirement],
    contracts: [],
    entities: [],
  };
}

function apiCheck(id: string): PlannedCheck {
  return {
    id,
    kind: "api",
    requirementIds: [requirement.id],
    visibility: "visible",
    entryPoint: "GET /api/cities",
    example: { input: "GET /api/cities", expected: "200", assertion: "expect(res.status).toBe(200)" },
  };
}

function proseCheck(id: string, requirementIds: readonly string[]): PlannedCheck {
  return {
    id,
    kind: "unit",
    requirementIds,
    visibility: "visible",
    entryPoint: "seed the city table",
    example: { input: "seed", expected: "ok", assertion: 'expect(result.value).toBe("ok")' },
  };
}

function task(overrides: Partial<PlannedTask> = {}): PlannedTask {
  const files = overrides.files ?? [`${ROOT}/cities.ts`];
  return {
    id: "city-leaf",
    goal: "List cities",
    writeScope: files,
    files,
    touches: ["route"],
    requirementIds: [requirement.id],
    dependsOn: [],
    level: "Mid",
    behaviors: ["returns the cities that have stock"],
    taskType: "leaf",
    integrationSlot: null,
    contractIds: [],
    entityIds: [],
    exports: [],
    checks: [apiCheck("chk-cities")],
    ...overrides,
  };
}

function plan(tasks: PlannedTask[]): FeaturePlanDocument {
  const journey = apiCheck("journey-cities");
  return {
    schema: "feature-planner@1",
    featureId: "F-Catalog",
    tasks,
    integration: {
      ...task({
        id: "city-int",
        files: [`${ROOT}/wiring.ts`],
        requirementIds: [],
        dependsOn: tasks.map((item) => item.id),
        taskType: "feature_integration",
        behaviors: ["wires the leaves"],
        checks: [journey],
      }),
      integrationSlot: "096",
    },
    journeyCheck: journey,
  };
}

function thrown(fn: () => void): unknown {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error;
  }
}

describe("visible checks are required per requirement, not per task", () => {
  it("accepts a task with no requirements and checks []", () => {
    const document = plan([
      task(),
      task({ id: "city-seed", files: [`${ROOT}/seed.ts`], requirementIds: [], checks: [], behaviors: ["loads the city table"] }),
    ]);
    expect(thrown(() => validateFeaturePlan(document, context()))).toBeUndefined();
  });

  it("accepts a task with no requirements whose checks are not visible", () => {
    const document = plan([
      task(),
      task({
        id: "city-seed",
        files: [`${ROOT}/seed.ts`],
        requirementIds: [],
        checks: [proseCheck("chk-seed", [])],
        behaviors: ["loads the city table"],
      }),
    ]);
    expect(thrown(() => validateFeaturePlan(document, context()))).toBeUndefined();
  });

  it("accepts a requirement covered by a name its task exports", () => {
    const document = plan([
      task({
        exports: ["listCities"],
        checks: [
          {
            ...proseCheck("chk-export", [requirement.id]),
            entryPoint: "listCities",
            exportName: "listCities",
          },
        ],
      }),
    ]);
    expect(thrown(() => validateFeaturePlan(document, context()))).toBeUndefined();
  });

  it("rejects a requirement with no visible check and names how to fix it", () => {
    const document = plan([
      task({ checks: [proseCheck("chk-seed", [requirement.id])] }),
    ]);
    const error = thrown(() => validateFeaturePlan(document, context()));
    expect(error).toBeInstanceOf(FeaturePlanError);
    const planError = error as FeaturePlanError;
    expect(planError.code).toBe("missing_visible_check");
    expect(planError.message).toContain("REQ-city");
    expect(planError.message).toContain("city-leaf");
    expect(planError.message).toContain("GET /api/items");
    expect(planError.message).toContain("role=button[name=Save]");
    expect(planError.message).toContain("exports");
  });

  it("parses checks [] on a task that owns no requirement", () => {
    const raw = {
      schema: "feature-planner@1",
      tasks: [
        {
          id: "city-seed",
          goal: "Load the city table",
          files: [`${ROOT}/seed.ts`],
          touches: ["route"],
          requirements: [],
          depends_on: [],
          level: "Mid",
          behaviors: ["loads the city table"],
          task_type: "leaf",
          checks: [],
          contract_ids: [],
          entity_ids: [],
          exports: [],
          consumes: [],
        },
      ],
      wiring_tasks: [],
      journey_check: {
        id: "journey-cities",
        kind: "api",
        requirement_ids: [],
        visibility: "visible",
        entry_point: "GET /api/cities",
        export_name: null,
        example: { input: "GET /api/cities", expected: "200", assertion: "expect(res.status).toBe(200)" },
      },
      feature_integration: {
        id: "city-int",
        goal: "Wire the leaves",
        files: [`${ROOT}/wiring.ts`],
        touches: ["route"],
        requirements: [],
        depends_on: ["city-seed"],
        level: "Senior",
        behaviors: ["wires the leaves"],
        task_type: "feature_integration",
        integration_slot: "096",
        checks: [],
        contract_ids: [],
        entity_ids: [],
        exports: [],
        consumes: [],
      },
    };
    const parsed = FeaturePlannerV1Schema.parse(raw, "F-Catalog");
    expect(parsed.tasks[0]?.requirementIds).toEqual([]);
    expect(parsed.tasks[0]?.checks).toEqual([]);
  });
});

describe("the examples the oracle author is shown", () => {
  it("name the public function, never a private src path", () => {
    const check = (entryPoint: string, input: string, exportName?: string) => ({
      requirementIds: ["REQ-city"],
      kind: "api" as const,
      entryPoint,
      exportName,
      example: { input, expected: "[]", assertion: "equals" },
    });
    const shown = visibleExamplesFrom(
      [requirement],
      [check("src/city/list.ts", "listCities()"), check("src/city/list.ts", "x", "cityList"), check("GET /api/cities", "open")],
    );
    expect(shown.map((example) => example.entryPoint)).toEqual(["listCities", "cityList", "GET /api/cities"]);
  });
});
