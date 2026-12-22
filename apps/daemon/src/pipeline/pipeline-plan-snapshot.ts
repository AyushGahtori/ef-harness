import type { WiringEntry } from "../execution/merge-agent.js";
/** Persisted plan snapshots and empty plan sections for the pipeline orchestrator. */

import type { ProjectStateDb } from "@ef-harness/db";
import type { PlanPreviewSnapshotSection, PlanSnapshotSection } from "@ef-harness/shared-contracts";
import { type PlanningStageSuccess } from "./planning-stage.js";
import type { PersistedPlanSnapshot } from "./pipeline-orchestrator.js";

export const META_PIPELINE_PLAN = "pipeline_plan_snapshot";
/** The chat thread whose developer turns feed the product brief; kept so a Retry after a restart reads the same thread. */
export const META_PIPELINE_THREAD = "pipeline_thread_id";

export function toPersistedPlanSnapshot(
  plan: PlanningStageSuccess,
  workItemId: string,
  projectKind: string,
  updatedAt: number,
): PersistedPlanSnapshot {
  const cost = estimateCostMicroUsd(plan);
  return {
    status: "ready",
    planId: plan.masterPlan.planId,
    workItemId,
    projectKind,
    stage: "plan_preview",
    features: plan.dependencyGraph.features.map((f) => ({
      id: f.id,
      title: f.title,
      dependsOn: [...f.dependsOn],
    })),
    ...wiringOf(plan),
    tasks: plan.compiledTasks.map((t) => ({
      taskId: t.taskId,
      featureId: t.featureId,
      title: t.title,
      band: t.band,
      level: t.level,
      writeScope: [...t.writeScope],
      dependsOn: [...t.dependsOn],
      implementsRequirementIds: [...t.implementsRequirementIds],
      sliceSha256: t.sliceSha256,
    })),
    traceabilityPassed: plan.traceability.passed,
    exportedFiles: [...plan.exportedFiles.all],
    planPreview: plan.planPreview,
    estimatedCostMicroUsd: cost.toString(),
    error: null,
    updatedAt,
  };
}

/** Every task's wiring needs, with the feature and the files that hold what is to be registered. */
function wiringOf(plan: PlanningStageSuccess): { readonly wiringNeeds?: readonly WiringEntry[] } {
  const wiringNeeds = plan.featurePlans.flatMap((feature) =>
    [...feature.tasks, feature.integration].flatMap((task) =>
      (task.wiringNeeds ?? []).map((need) => ({ ...need, featureId: feature.featureId, files: [...task.files] })),
    ),
  );
  return wiringNeeds.length === 0 ? {} : { wiringNeeds };
}

export function estimateCostMicroUsd(plan: PlanningStageSuccess): bigint {
  const perTask = BigInt(plan.compiledTasks.length) * 30_000n;
  return perTask > 0n ? perTask : 30_000n;
}

export function readPersistedPlan(stateDb: ProjectStateDb): PersistedPlanSnapshot {
  const raw = stateDb.getMeta(META_PIPELINE_PLAN);
  if (!raw) return emptyPlanSnapshot();
  try {
    return JSON.parse(raw) as PersistedPlanSnapshot;
  } catch (error) {
    if (error instanceof SyntaxError) return emptyPlanSnapshot();
    throw error;
  }
}

export function emptyPlanSnapshot(): PersistedPlanSnapshot {
  return {
    status: "idle",
    planId: null,
    workItemId: null,
    projectKind: null,
    stage: "discovering",
    features: [],
    tasks: [],
    traceabilityPassed: null,
    exportedFiles: [],
    planPreview: null,
    estimatedCostMicroUsd: "0",
    error: null,
    updatedAt: null,
  };
}

export function emptyPlanSection(): PlanSnapshotSection {
  return {
    status: "idle",
    planId: null,
    workItemId: null,
    projectKind: null,
    approved: false,
    approvedAt: null,
    stage: "discovering",
    features: [],
    tasks: [],
    traceabilityPassed: null,
    exportedFiles: [],
    error: null,
    updatedAt: null,
  };
}

export function emptyPlanPreviewSection(): PlanPreviewSnapshotSection {
  return {
    available: false,
    approved: false,
    waitingForExplicitStart: true,
    isFirstBuild: true,
    message: "Needs approval: first build waits for Start build",
    preset: null,
    peakWorkers: null,
    plannedCostLabel: null,
    projectedCostLabel: null,
    wallClockLabel: null,
    criticalPathMinutes: null,
    sequentialMinutes: null,
    parallelSpeedupFactor: null,
    paperworkCapPercent: null,
    estimatedCrewCounts: {},
    taskCount: 0,
    estimatedCostMicroUsd: "0",
    preview: null,
  };
}
