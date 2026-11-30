import { describe, expect, it } from "vitest";
import { materialize } from "../../src/feature-plan/materialize.js";
import {
  FEATURE_INTEGRATION_SLOT,
  FEATURE_PLANNER_SCHEMA,
  type FeaturePlanDocument,
  type PlannedCheck,
  type PlannedTask,
} from "../../src/feature-plan/types.js";

function check(id: string): PlannedCheck {
  return {
    id,
    kind: "unit",
    requirementIds: ["R1"],
    visibility: "visible",
    entryPoint: "src/greeter.ts#greet",
    example: {
      input: "Ada",
      expected: "Hello, Ada",
      assertion: "expect(greet('Ada')).toBe('Hello, Ada')",
    },
  };
}

function task(id: string, checks: readonly PlannedCheck[], integration: boolean): PlannedTask {
  return {
    id,
    goal: id,
    writeScope: ["src/greeter.ts"],
    files: ["src/greeter.ts"],
    touches: [],
    requirementIds: ["R1"],
    dependsOn: [],
    level: "Mid",
    behaviors: ["returns a greeting"],
    taskType: integration ? "feature_integration" : "leaf",
    integrationSlot: integration ? FEATURE_INTEGRATION_SLOT : null,
    contractIds: [],
    entityIds: [],
    checks,
  };
}

function plan(integrationChecks: readonly PlannedCheck[], journey: PlannedCheck): FeaturePlanDocument {
  return {
    schema: FEATURE_PLANNER_SCHEMA,
    featureId: "F-Greet",
    tasks: [task("T-leaf", [check("check-leaf")], false)],
    integration: task("T-integration", integrationChecks, true),
    journeyCheck: journey,
  };
}

function materializePlan(document: FeaturePlanDocument) {
  return materialize({
    featureId: "F-Greet",
    featureTitle: "Greet",
    requirements: [],
    contracts: [],
    entities: [],
    plan: document,
    sealed: [],
    includeTaskIds: null,
    includeRequirementIds: null,
  });
}

describe("materialize journey tagging", () => {
  it("replaces the integration copy of the journey check with one tagged node and no duplicate ids", () => {
    const journey = check("journey-greet");
    const sources = materializePlan(plan([journey], journey));
    const checks = sources.filter((source) => source.kind === "check");
    const ids = checks.map((source) => source.id);
    const tagged = checks.filter((source) => source.fields.gate === "feature_journey");
    expect(new Set(ids).size).toBe(ids.length);
    expect(tagged).toHaveLength(1);
    expect(tagged[0]?.id).toBe(journey.id);
  });

  it("appends a tagged journey node when the integration task does not already list it", () => {
    const journey = check("journey-greet");
    const sources = materializePlan(plan([check("check-wire")], journey));
    const checks = sources.filter((source) => source.kind === "check");
    const tagged = checks.filter((source) => source.fields.gate === "feature_journey");
    expect(checks.map((source) => source.id)).toEqual(["check-leaf", "check-wire", journey.id]);
    expect(tagged).toHaveLength(1);
    expect(tagged[0]?.id).toBe(journey.id);
  });
});
