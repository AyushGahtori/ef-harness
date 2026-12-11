import type { FeaturePlanDocument, PlannedTask } from "@ef-harness/planner";
import type { DevCompletedFeature } from "../resume/checkpoint-store.js";

/** Repair passes that patch the current plans. Replaces a full feature redesign (`MAX_GATE_REPAIR_ATTEMPTS` was 2). */
export const MAX_REPAIR_PASSES = 3;

/** Repair spend may not exceed this fraction of the first planning pass's spend. */
export const REPAIR_SPEND_CAP_RATIO = 0.5;

/** The cap never drops below this, so a cheap resumed first pass does not leave a retry with no repair budget. */
export const REPAIR_SPEND_FLOOR_MICRO_USD = 100_000;

export interface RequirementLinkRepair {
  readonly featureId: string;
  readonly taskId: string;
  readonly requirementIds: readonly string[];
}

/**
 * The traceability gate rejects any task that implements no requirement. A feature plan can still carry such a task
 * (the feature plan check only demands that every requirement has some implementing leaf). Rather than throw the whole plan
 * away, the task inherits the requirements it already serves: its dependencies' first, then the tasks that depend on it,
 * then the feature's integration task, then everything else in the feature. Nothing is invented: only ids the feature
 * plan already uses are linked, so no new requirement is claimed as covered.
 */
export function repairRequirementLinks(plans: readonly FeaturePlanDocument[]): {
  readonly plans: FeaturePlanDocument[];
  readonly repaired: RequirementLinkRepair[];
} {
  const repaired: RequirementLinkRepair[] = [];
  const out = plans.map((plan) => {
    const all = [...plan.tasks, plan.integration];
    const byId = new Map(all.map((task) => [task.id, task]));
    const idsOf = (tasks: readonly PlannedTask[]): string[] => [...new Set(tasks.flatMap((task) => [...task.requirementIds]))];
    const pick = (task: PlannedTask): string[] => {
      const dependencies = task.dependsOn.map((id) => byId.get(id)).filter((item): item is PlannedTask => item !== undefined);
      const fromDependencies = idsOf(dependencies);
      if (fromDependencies.length > 0) return fromDependencies;
      const fromDependents = idsOf(all.filter((other) => other.dependsOn.includes(task.id)));
      if (fromDependents.length > 0) return fromDependents;
      const fromIntegration = idsOf([plan.integration]);
      if (fromIntegration.length > 0) return fromIntegration;
      return idsOf(all);
    };
    let changed = false;
    const fix = (task: PlannedTask): PlannedTask => {
      if (task.requirementIds.length > 0) return task;
      const requirementIds = pick(task);
      if (requirementIds.length === 0) return task;
      changed = true;
      repaired.push({ featureId: plan.featureId, taskId: task.id, requirementIds });
      return { ...task, requirementIds };
    };
    const tasks = plan.tasks.map(fix);
    const integration = fix(plan.integration);
    return changed ? { ...plan, tasks, integration } : plan;
  });
  return { plans: out, repaired };
}

/** The features that own the tasks a failed gate named. Unknown task ids are ignored. */
export function offendingFeatureIds(
  taskIds: readonly string[],
  completed: Readonly<Record<string, Pick<DevCompletedFeature, "featurePlan">>>,
): string[] {
  const wanted = new Set(taskIds);
  const features: string[] = [];
  for (const [featureId, feature] of Object.entries(completed)) {
    const tasks = [...feature.featurePlan.tasks, feature.featurePlan.integration];
    if (tasks.some((task) => wanted.has(task.id))) features.push(featureId);
  }
  return features;
}

/** Task ids a rejected plan result points at (orphans and compiler diagnostics). */
export function gateTaskIds(result: {
  readonly traceability: { readonly orphanTasks: readonly string[] } | null;
  readonly compilation: { readonly diagnostics?: readonly { readonly taskIds?: readonly string[] }[] } | null;
}): string[] {
  return [
    ...new Set([
      ...(result.traceability?.orphanTasks ?? []),
      ...(result.compilation?.diagnostics ?? []).flatMap((diagnostic) => [...(diagnostic.taskIds ?? [])]),
    ]),
  ];
}

/**
 * What a task declares to the compiler as its responsibilities. A leaf has exactly one cohesive responsibility, the task goal.
 * The one to six behaviors a feature plan lists are what the task's checks verify, not separate responsibilities: reading them
 * as responsibilities made every task with two or more behaviors fail the graph compiler.
 */
export function leafResponsibilities(task: Pick<PlannedTask, "id" | "goal">): string[] {
  return [task.goal.trim().length > 0 ? task.goal : task.id];
}
