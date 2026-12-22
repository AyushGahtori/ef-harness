/**
 * Plan-wide normalisation that the per-feature planner cannot do on its own.
 *
 * A feature plan is written without knowing the other feature plans. Two things therefore need a
 * global pass over the completed plans before dependency wiring and compilation:
 *
 * - Integration task ids must be unique across the project. The planner may give several features
 *   the same generic id (`feature-integration`), and the compiler then reports `duplicate_task_id`.
 * - A synthetic leaf-group id (`LEAFGROUP-nnn`) is planner bookkeeping. It must never reach a task
 *   id, title or file path. The task author correctly rejects it, and the completeness gate blocks
 *   it as G3. Existing plans are repaired here; new plans also get a neutral file hint and prompt
 *   rule so the problem is not created again.
 */
import type { FeaturePlanDocument, PlannedTask } from "@ef-harness/planner";

function safeSegment(text: string): string {
  const cleaned = text.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned : "feature";
}

function featureSlug(featureId: string): string {
  return safeSegment(featureId.replace(/^F-/, "").toLowerCase()).toLowerCase();
}

function uniqueId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) {
    taken.add(base);
    return base;
  }
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  const id = `${base}-${suffix}`;
  taken.add(id);
  return id;
}

export interface IntegrationIdRename {
  readonly featureId: string;
  readonly from: string;
  readonly to: string;
}

/**
 * Renames integration task ids that collide with another task id in the project. Unique ids are kept,
 * so meaningful planner-chosen ids survive. A later task that consumed an export from the renamed
 * feature gets its dependency moved to the new id; an unrelated ambiguous reference is left alone
 * and the compiler reports the dangling edge instead of guessing.
 */
export function dedupeIntegrationTaskIds(plans: readonly FeaturePlanDocument[]): {
  readonly plans: FeaturePlanDocument[];
  readonly renames: IntegrationIdRename[];
} {
  const counts = new Map<string, number>();
  const bump = (id: string): void => {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  };
  for (const plan of plans) {
    for (const task of plan.tasks) bump(task.id);
    bump(plan.integration.id);
  }
  if (![...counts.values()].some((count) => count > 1)) return { plans: [...plans], renames: [] };

  const taken = new Set(counts.keys());
  const renames: IntegrationIdRename[] = [];
  const originalIntegrationIds = new Map<string, string>();
  for (const plan of plans) {
    originalIntegrationIds.set(plan.featureId, plan.integration.id);
  }
  const renamedByFeature = new Map<string, string>();

  const renamed = plans.map((plan) => {
    const from = plan.integration.id;
    if ((counts.get(from) ?? 0) <= 1) return plan;
    const to = uniqueId(`integration-${safeSegment(plan.featureId)}`, taken);
    renames.push({ featureId: plan.featureId, from, to });
    renamedByFeature.set(plan.featureId, to);
    return { ...plan, integration: { ...plan.integration, id: to } };
  });

  if (renames.length === 0) return { plans: [...plans], renames };

  const out = renamed.map((plan) => {
    let changed = false;
    const fix = (task: PlannedTask): PlannedTask => {
      if (task.dependsOn.length === 0) return task;
      const consumed = new Set((task.consumes ?? []).map((item) => item.feature));
      const dependsOn = task.dependsOn.map((dependency) => {
        const colliding = renames.filter((rename) => rename.from === dependency);
        if (colliding.length === 0) return dependency;
        const ownFrom = originalIntegrationIds.get(plan.featureId);
        if (ownFrom === dependency) return renamedByFeature.get(plan.featureId) ?? dependency;
        // A consumption names the owning feature explicitly. Without that evidence, leave the edge to the
        // compiler rather than guess which colliding task the old id meant.
        return colliding.find((rename) => consumed.has(rename.featureId))?.to ?? dependency;
      });
      if (dependsOn.every((id, index) => id === task.dependsOn[index])) return task;
      changed = true;
      return { ...task, dependsOn };
    };
    const tasks = plan.tasks.map(fix);
    const integration = fix(plan.integration);
    return changed ? { ...plan, tasks, integration } : plan;
  });
  return { plans: out, renames };
}

export interface LeafGroupRepair {
  readonly featureId: string;
  readonly from: string;
  readonly to: string;
}

/**
 * Removes planner-internal leaf-group names from tasks. A task that still stands for a group keeps its
 * behaviour and checks; only its id, goal and file paths become descriptive. Every dependency on the
 * old id (including the integration task) is rewritten in the same pass.
 */
export function repairLeafGroupTasks(plans: readonly FeaturePlanDocument[]): {
  readonly plans: FeaturePlanDocument[];
  readonly renames: LeafGroupRepair[];
} {
  const taken = new Set<string>();
  for (const plan of plans) {
    for (const task of plan.tasks) taken.add(task.id);
    taken.add(plan.integration.id);
  }
  const idMapByFeature = new Map<string, Map<string, string>>();
  const globalCounts = new Map<string, number>();
  const globalIdMap = new Map<string, string>();
  const renames: LeafGroupRepair[] = [];
  let changed = false;

  const cleanGoal = (goal: string): string =>
    goal
      .replace(/\s+from\s+LEAFGROUP-\d+\b/gi, "")
      .replace(/\bLEAFGROUP-\d+\b/gi, "the feature rules")
      .replace(/\bLEAFGROUP\b/gi, "the feature rules")
      .replace(/\s+([.;:,])/g, "$1")
      .replace(/\s{2,}/g, " ")
      .trim();

  const cleanPath = (file: string): string =>
    file.replace(
      /leafgroup-?(\d*)/gi,
      (_match, digits: string) => `rules${digits.length > 0 ? `-${digits}` : ""}`,
    );

  // Behaviors and checks are read by the task author and the coding worker too; only strings that name a group change.
  const scrub = (text: string): string => (/leafgroup/i.test(text) ? cleanGoal(text) : text);
  const proseHasGroup = (task: PlannedTask): boolean =>
    [...task.behaviors, ...task.checks.flatMap((check) => [check.example.input, check.example.expected, check.example.assertion])].some((text) =>
      /leafgroup/i.test(text),
    );

  const repairTask = (featureId: string, task: PlannedTask): PlannedTask => {
    const idHasGroup = /leafgroup/i.test(task.id);
    const goalHasGroup = /leafgroup/i.test(task.goal);
    const files = task.files.map(cleanPath);
    const writeScope = task.writeScope.map(cleanPath);
    const pathHasGroup =
      files.some((file, index) => file !== task.files[index]) ||
      writeScope.some((file, index) => file !== task.writeScope[index]);
    if (!idHasGroup && !goalHasGroup && !pathHasGroup && !proseHasGroup(task)) return task;
    changed = true;
    let id = task.id;
    if (idHasGroup) {
      const digits = /leafgroup-?(\d+)/i.exec(task.id)?.[1] ?? "";
      const prefix = task.id.replace(/leafgroup-?\d+/i, "").replace(/[-_.]+$/g, "");
      const base =
        digits.length > 0
          ? `${prefix || featureSlug(featureId)}-rules-${digits}`
          : `${prefix || featureSlug(featureId)}-rules`;
      id = uniqueId(base, taken);
      if (id !== task.id) {
        let featureMap = idMapByFeature.get(featureId);
        if (featureMap === undefined) {
          featureMap = new Map<string, string>();
          idMapByFeature.set(featureId, featureMap);
        }
        featureMap.set(task.id, id);
        globalCounts.set(task.id, (globalCounts.get(task.id) ?? 0) + 1);
        globalIdMap.set(task.id, id);
        renames.push({ featureId, from: task.id, to: id });
      }
    }
    return {
      ...task,
      id,
      goal: cleanGoal(task.goal),
      files,
      writeScope,
      behaviors: task.behaviors.map(scrub),
      checks: task.checks.map((check) => ({
        ...check,
        example: { input: scrub(check.example.input), expected: scrub(check.example.expected), assertion: scrub(check.example.assertion) },
      })),
    };
  };

  const repaired = plans.map((plan) => {
    const tasks = plan.tasks.map((task) => repairTask(plan.featureId, task));
    const integration = repairTask(plan.featureId, plan.integration);
    return { ...plan, tasks, integration };
  });

  if (!changed) return { plans: [...plans], renames };
  const remap = (featureId: string, task: PlannedTask): PlannedTask => {
    if (task.dependsOn.length === 0) return task;
    const ownMap = idMapByFeature.get(featureId);
    const dependsOn = task.dependsOn.map((id) => {
      const local = ownMap?.get(id);
      if (local !== undefined) return local;
      return globalCounts.get(id) === 1 ? (globalIdMap.get(id) ?? id) : id;
    });
    return dependsOn.every((id, index) => id === task.dependsOn[index])
      ? task
      : { ...task, dependsOn };
  };
  return {
    plans: repaired.map((plan) => ({
      ...plan,
      tasks: plan.tasks.map((task) => remap(plan.featureId, task)),
      integration: remap(plan.featureId, plan.integration),
    })),
    renames,
  };
}
