// covers: plan-wide normalisation — unique integration ids and descriptive leaf-group tasks
import { describe, expect, it } from "vitest";
import {
  checkPlanCompleteness,
  type FeaturePlanDocument,
  type PlannedTask,
} from "@ef-harness/planner";
import {
  dedupeIntegrationTaskIds,
  repairLeafGroupTasks,
} from "../../src/pipeline/planning-plan-normalize.js";
import { completenessInputFor } from "../../src/pipeline/planning-plan-gate.js";

function task(id: string, over: Partial<PlannedTask> = {}): PlannedTask {
  return {
    id,
    goal: `Build ${id}`,
    writeScope: [`src/features/${id}/${id}.ts`],
    files: [`src/features/${id}/${id}.ts`],
    touches: ["route"],
    requirementIds: [`REQ-${id}`],
    dependsOn: [],
    level: "Junior",
    behaviors: [`${id} works`],
    taskType: "leaf",
    integrationSlot: null,
    contractIds: [],
    entityIds: [],
    exports: [],
    consumes: [],
    checks: [],
    ...over,
  };
}

function plan(
  featureId: string,
  tasks: PlannedTask[],
  integrationId = `${featureId}-integration`,
): FeaturePlanDocument {
  return {
    schema: "feature-planner@1",
    featureId,
    tasks,
    integration: task(integrationId, {
      taskType: "feature_integration",
      integrationSlot: "096",
      dependsOn: tasks.map((item) => item.id),
      requirementIds: [],
    }),
    journeyCheck: {
      id: `${featureId}-journey`,
      kind: "unit",
      requirementIds: [],
      visibility: "visible",
      entryPoint: "src/index.ts",
      example: { input: "journey", expected: "ok", assertion: "expect(true).toBe(true)" },
    },
  };
}

describe("integration task ids", () => {
  it("renames colliding integration ids and keeps unique ones", () => {
    const plans = [
      plan("F-A", [task("a-leaf")], "feature-integration"),
      plan("F-B", [task("b-leaf")], "feature-integration"),
      plan("F-C", [task("c-leaf")], "integration-F-C"),
    ];
    const result = dedupeIntegrationTaskIds(plans);
    expect(result.renames).toHaveLength(2);
    const ids = result.plans.flatMap((item) =>
      [...item.tasks, item.integration].map((row) => row.id),
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(result.plans[2]?.integration.id).toBe("integration-F-C");
    expect(result.plans[0]?.integration.id).toBe("integration-F-A");
    expect(result.plans[1]?.integration.id).toBe("integration-F-B");
  });

  it("moves a consumer's dependency to the renamed integration whose feature it consumes", () => {
    const plans = [
      plan("F-A", [task("a-leaf")], "feature-integration"),
      plan("F-B", [task("b-leaf")], "feature-integration"),
      plan("F-C", [
        task("c-leaf", {
          dependsOn: ["feature-integration"],
          consumes: [{ feature: "F-A", export: "a-result" }],
        }),
      ]),
    ];
    const result = dedupeIntegrationTaskIds(plans);
    expect(result.plans[2]?.tasks[0]?.dependsOn).toEqual(["integration-F-A"]);
  });
});

describe("leaf-group task repair", () => {
  it("removes the internal token from ids, goals and paths and rewrites every dependency", () => {
    const group = task("leafgroup-001", {
      goal: "Implement the 29 rules from LEAFGROUP-001.",
      files: ["src/features/crosscuttingrules/leafgroup-001.ts"],
      writeScope: ["src/features/crosscuttingrules/leafgroup-001.ts"],
    });
    const plans = [
      plan("F-CrossCuttingRules", [group]),
      plan("F-Navigation", [task("nav-leaf", { dependsOn: ["leafgroup-001"] })]),
    ];
    const result = repairLeafGroupTasks(plans);
    const repaired = result.plans[0]!.tasks[0]!;
    expect(repaired.id).toBe("crosscuttingrules-rules-001");
    expect(repaired.goal).not.toMatch(/LEAFGROUP/i);
    expect(repaired.files).toEqual(["src/features/crosscuttingrules/rules-001.ts"]);
    expect(repaired.writeScope).toEqual(["src/features/crosscuttingrules/rules-001.ts"]);
    expect(result.plans[0]?.integration.dependsOn).toContain("crosscuttingrules-rules-001");
    expect(result.plans[1]?.tasks[0]?.dependsOn).toEqual(["crosscuttingrules-rules-001"]);
    expect(result.renames.map((rename) => [rename.from, rename.to])).toEqual([
      ["leafgroup-001", "crosscuttingrules-rules-001"],
    ]);
  });

  it("remaps colliding leafgroup-001 tasks per feature without cross-wiring dependencies", () => {
    const groupA = task("leafgroup-001", {
      goal: "Implement rules from LEAFGROUP-001.",
      files: ["src/a/leafgroup-001.ts"],
      writeScope: ["src/a/leafgroup-001.ts"],
    });
    const groupB = task("leafgroup-001", {
      goal: "Implement rules from LEAFGROUP-001.",
      files: ["src/b/leafgroup-001.ts"],
      writeScope: ["src/b/leafgroup-001.ts"],
    });
    const result = repairLeafGroupTasks([plan("F-Alpha", [groupA]), plan("F-Beta", [groupB])]);
    expect(result.plans[0]?.tasks[0]?.id).toBe("alpha-rules-001");
    expect(result.plans[1]?.tasks[0]?.id).toBe("beta-rules-001");
    expect(result.plans[0]?.integration.dependsOn).toEqual(["alpha-rules-001"]);
    expect(result.plans[1]?.integration.dependsOn).toEqual(["beta-rules-001"]);
    expect(result.plans[0]?.tasks[0]?.goal).not.toMatch(/requirement group/i);
  });

  it("takes group ids out of behaviors and checks even when no id or path has to change", () => {
    const worded = task("baseline-manifest", {
      behaviors: ["Encode the 21 decisions for LEAFGROUP-001"],
      checks: [
        {
          id: "baseline-check",
          kind: "unit",
          requirementIds: ["LEAFGROUP-001"],
          visibility: "visible",
          entryPoint: "src/baseline.ts",
          example: { input: "load", expected: "ok", assertion: "expect(rules).toContain('LEAFGROUP-001')" },
        },
      ],
    });
    const result = repairLeafGroupTasks([plan("F-Base", [worded])]);
    const repaired = result.plans[0]!.tasks[0]!;
    expect(result.renames).toEqual([]);
    expect(repaired.behaviors).toEqual(["Encode the 21 decisions for the feature rules"]);
    expect(repaired.checks[0]?.example.assertion).not.toMatch(/LEAFGROUP/);
    // Traceability still reads the group ids.
    expect(repaired.checks[0]?.requirementIds).toEqual(["LEAFGROUP-001"]);
  });

  it("leaves an ordinary task untouched and a repaired plan has no G3 failure", () => {
    const plain = plan("F-Auth", [task("auth-login")]);
    const result = repairLeafGroupTasks([plain]);
    expect(result.renames).toEqual([]);
    expect(result.plans[0]).toBe(plain);

    const group = task("leafgroup-002", {
      goal: "Implement LEAFGROUP-002.",
      files: ["src/features/crosscuttingrules/leafgroup-002.ts"],
      writeScope: ["src/features/crosscuttingrules/leafgroup-002.ts"],
    });
    const repaired = repairLeafGroupTasks([plan("F-CrossCuttingRules", [group])]).plans;
    const failures = checkPlanCompleteness(
      completenessInputFor({ plans: repaired, contracts: [], routes: [] }),
    );
    expect(failures.filter((failure) => failure.rule === "G3")).toEqual([]);
  });
});
