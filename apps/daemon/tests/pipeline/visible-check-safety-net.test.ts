// covers: the last repair can attach an export check, and the repair text quotes the validator
import { describe, expect, it } from "vitest";
import { FeaturePlanError, FeaturePlannerV1Schema, validateFeaturePlan, type PlanContext } from "@ef-harness/planner";
import { attachExportVisibleCheck, normalizeFeaturePlanPayload } from "../../src/pipeline/feature-plan-guard.js";
import { repairHint } from "../../src/pipeline/planning-feature-model.js";

const ROOT = "src/features/city";

function rawPlan(checks: Record<string, unknown>[]): Record<string, unknown> {
  const check = (id: string) => ({
    id,
    kind: "api",
    requirement_ids: ["REQ-city"],
    visibility: "visible",
    entry_point: "GET /api/cities",
    export_name: null,
    example: { input: "GET /api/cities", expected: "200", assertion: "expect(res.status).toBe(200)" },
  });
  return {
    schema: "feature-planner@1",
    tasks: [
      {
        id: "city-leaf",
        goal: "List cities",
        files: [`${ROOT}/cities.ts`],
        touches: ["route"],
        requirements: ["REQ-city"],
        depends_on: [],
        level: "Mid",
        behaviors: ["returns the cities that have stock"],
        task_type: "leaf",
        checks,
        contract_ids: [],
        entity_ids: [],
        exports: ["listCities"],
        consumes: [],
      },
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
    journey_check: check("journey-cities"),
    feature_integration: {
      id: "city-int",
      goal: "Wire the leaves",
      files: [`${ROOT}/wiring.ts`],
      touches: ["route"],
      requirements: [],
      level: "Senior",
      behaviors: ["wires the leaves"],
      task_type: "feature_integration",
      checks: [check("journey-cities")],
      contract_ids: [],
      entity_ids: [],
      exports: [],
      consumes: [],
    },
  };
}

function context(): PlanContext {
  return {
    featureId: "F-Catalog",
    featureTitle: "Product catalog",
    architecture: { schema: "feature-architect@1", featureId: "F-Catalog", passed: true, failures: [] },
    requirements: [
      {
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
      },
    ],
    contracts: [],
    entities: [],
  };
}

function normalized(raw: Record<string, unknown>): Record<string, unknown> {
  return normalizeFeaturePlanPayload(raw, {
    featureId: "F-Catalog",
    featureSlug: "city",
    featureRoot: ROOT,
    contracts: [],
    entities: [],
  }) as Record<string, unknown>;
}

function validate(raw: Record<string, unknown>): void {
  validateFeaturePlan(FeaturePlannerV1Schema.parse(raw, "F-Catalog"), context());
}

describe("missing visible check safety net", () => {
  it("attaches a module check from the owning task's export and the plan then passes", () => {
    const prose = {
      id: "chk-seed",
      kind: "unit",
      requirement_ids: ["REQ-city"],
      visibility: "visible",
      entry_point: "seed the city table",
      export_name: null,
      example: { input: "seed", expected: "ok", assertion: 'expect(result.value).toBe("ok")' },
    };
    const payload = normalized(rawPlan([prose]));
    let error: unknown;
    try {
      validate(payload);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(FeaturePlanError);
    const planError = error as FeaturePlanError;
    expect(planError.code).toBe("missing_visible_check");
    const hint = repairHint(planError, payload, ["/api/cities"]);
    expect(hint).toContain(planError.message);
    expect(hint).toContain("REQ-city");
    expect(hint).toContain("missing_visible_check");

    const covered = attachExportVisibleCheck(payload, planError);
    expect(covered).not.toBeNull();
    const checks = ((covered!.tasks as Record<string, unknown>[])[0]?.checks ?? []) as Record<string, unknown>[];
    expect(checks.some((check) => check.entry_point === `${ROOT}/cities.ts` && check.export_name === "listCities")).toBe(true);
    expect(() => validate(covered!)).not.toThrow();
  });

  it("does not invent a check when the error is not a missing visible check", () => {
    const payload = normalized(rawPlan([]));
    const other = new FeaturePlanError("uncovered_requirement", "Requirement REQ-city has no implementing leaf task", {
      nodeId: "REQ-city",
    });
    expect(attachExportVisibleCheck(payload, other)).toBeNull();
  });
});
