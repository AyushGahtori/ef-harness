import { describe, expect, it } from "vitest";
import type { FeaturePlanDocument, PlannedTask } from "@ef-harness/planner";
import {
  MAX_GATE_REPAIR_ATTEMPTS,
  gateTaskIds,
  leafResponsibilities,
  offendingFeatureIds,
  repairRequirementLinks,
} from "../../src/pipeline/planning-gate-repair.js";

function task(id: string, over: Partial<PlannedTask> = {}): PlannedTask {
  return {
    id,
    goal: `Do ${id}`,
    writeScope: [`src/${id}.ts`],
    files: [`src/${id}.ts`],
    touches: [],
    requirementIds: [],
    dependsOn: [],
    level: "Junior",
    behaviors: ["a", "b", "c", "d", "e"],
    taskType: "leaf",
    integrationSlot: null,
    contractIds: [],
    entityIds: [],
    checks: [],
    ...over,
  } as PlannedTask;
}

/** The shape the owner's F-Auth plan had: three tasks linked to the group, five with no requirement at all. */
function authPlan(): FeaturePlanDocument {
  return {
    schema: "feature-planner@1",
    featureId: "F-Auth",
    tasks: [
      task("auth-firebase-admin", { requirementIds: ["LEAFGROUP-005"] }),
      task("auth-session-cookie", { dependsOn: ["auth-firebase-admin"] }),
      task("auth-user-repository"),
      task("auth-magic-link-route", { requirementIds: ["LEAFGROUP-005"] }),
      task("auth-verify-route", { dependsOn: ["auth-magic-link-route"] }),
    ],
    integration: task("feature-integration-auth-journey", { taskType: "feature_integration", requirementIds: ["LEAFGROUP-005"] }),
    journeyCheck: {} as never,
  } as FeaturePlanDocument;
}

describe("a task with several behaviors is still one responsibility", () => {
  it("declares exactly one responsibility however many behaviors it lists", () => {
    const many = task("auth-firebase-admin");
    expect(many.behaviors).toHaveLength(5);
    expect(leafResponsibilities(many)).toEqual(["Do auth-firebase-admin"]);
  });

  it("falls back to the task id for an empty goal", () => {
    expect(leafResponsibilities(task("t1", { goal: "  " }))).toEqual(["t1"]);
  });
});

describe("repairRequirementLinks", () => {
  it("links every requirement-less task to what it already serves, and never leaves one empty", () => {
    const { plans, repaired } = repairRequirementLinks([authPlan()]);
    const [plan] = plans;
    for (const item of [...plan!.tasks, plan!.integration]) expect(item.requirementIds.length).toBeGreaterThan(0);
    expect(repaired.map((item) => item.taskId).sort()).toEqual(["auth-session-cookie", "auth-user-repository", "auth-verify-route"]);
    // A task inherits from its dependency first; a task with no links at all falls back to the integration task.
    expect(plan!.tasks.find((item) => item.id === "auth-session-cookie")!.requirementIds).toEqual(["LEAFGROUP-005"]);
    expect(plan!.tasks.find((item) => item.id === "auth-user-repository")!.requirementIds).toEqual(["LEAFGROUP-005"]);
  });

  it("claims no requirement the feature plan does not already use", () => {
    const original = authPlan();
    const used = new Set([...original.tasks, original.integration].flatMap((item) => item.requirementIds));
    const { plans } = repairRequirementLinks([original]);
    for (const item of [...plans[0]!.tasks, plans[0]!.integration]) {
      for (const id of item.requirementIds) expect(used.has(id)).toBe(true);
    }
  });

  it("leaves a plan that is already linked untouched, and does not change the input", () => {
    const linked = { ...authPlan(), tasks: authPlan().tasks.map((item) => ({ ...item, requirementIds: ["R1"] })) } as FeaturePlanDocument;
    const result = repairRequirementLinks([linked]);
    expect(result.repaired).toEqual([]);
    expect(result.plans[0]).toBe(linked);
    const raw = authPlan();
    repairRequirementLinks([raw]);
    expect(raw.tasks[1]!.requirementIds).toEqual([]);
  });
});

describe("gate failure repair is bounded and targeted", () => {
  const completed = { "F-Auth": { featurePlan: authPlan() }, "F-Core": { featurePlan: { ...authPlan(), featureId: "F-Core", tasks: [task("core-a")], integration: task("core-int") } as FeaturePlanDocument } };

  it("names only the features that own the failing tasks", () => {
    expect(offendingFeatureIds(["auth-session-cookie", "unknown-task"], completed)).toEqual(["F-Auth"]);
    expect(offendingFeatureIds([], completed)).toEqual([]);
  });

  it("collects task ids from orphans and compiler diagnostics without duplicates", () => {
    expect(
      gateTaskIds({
        traceability: { orphanTasks: ["a", "b"] },
        compilation: { diagnostics: [{ taskIds: ["b", "c"] }, {}] },
      }).sort(),
    ).toEqual(["a", "b", "c"]);
    expect(gateTaskIds({ traceability: null, compilation: null })).toEqual([]);
  });

  it("allows a small, fixed number of automatic repairs before the failure stands", () => {
    expect(MAX_GATE_REPAIR_ATTEMPTS).toBeGreaterThanOrEqual(1);
    expect(MAX_GATE_REPAIR_ATTEMPTS).toBeLessThanOrEqual(3);
  });
});
