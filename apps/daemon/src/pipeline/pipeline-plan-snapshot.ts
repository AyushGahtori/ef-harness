import type { WiringEntry } from "../execution/merge-agent.js";
/** Persisted plan snapshots and empty plan sections for the pipeline orchestrator. */

import type { ProjectStateDb } from "@ef-harness/db";
import { inVersionOne, planChangeLines, type ProductPlan, type ProductPlanRecord } from "@ef-harness/planner";
import type { PlanPreviewSnapshotSection, PlanProductSummary, PlanSnapshotSection } from "@ef-harness/shared-contracts";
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
  product: ProductPlanRecord | null = null,
  reviewNotes: readonly string[] = [],
  changes: readonly string[] = [],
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
    ...(product ? { product: productSummary(product, changes) } : {}),
    ...(reviewNotes.length > 0 ? { reviewNotes: [...reviewNotes] } : {}),
    error: null,
    updatedAt,
  };
}

/** Version 1, what waits and what was assumed, shortened to what a preview card can hold. */
export function productSummary({ plan, problems }: ProductPlanRecord, changes: readonly string[] = []): PlanProductSummary {
  const short = (value: string): string => value.slice(0, 400);
  return {
    version1: plan.capabilities.filter((item) => inVersionOne(item.priority)).slice(0, 60).map((item) => short(item.title)),
    later: plan.capabilities.filter((item) => item.priority === "later").slice(0, 60).map((item) => ({ title: short(item.title), reason: short(item.reason) })),
    assumptions: plan.assumptions.slice(0, 60).map((item) => ({ text: short(item.text), ifWrong: short(item.if_wrong) })),
    openPoints: problems.slice(0, 60).map(short),
    ...(changes.length > 0 ? { changes: changes.slice(0, 10).map(short) } : {}),
  };
}

/** The plan the person was last shown, and what it had changed against the one shown before it. */
const META_PLAN_SHOWN = "product_plan_shown";

/** What is different from the plan the person saw before. Remembers this one as seen. */
export function noteShownPlan(stateDb: ProjectStateDb, record: ProductPlanRecord | null): readonly string[] {
  if (record === null) return [];
  type Shown = { readonly plan: ProductPlan; readonly changes: readonly string[] } | null;
  let shown = null as Shown;
  try {
    shown = JSON.parse(stateDb.getMeta(META_PLAN_SHOWN) || "null") as Shown;
  } catch {
    // An unreadable note counts as none.
  }
  // The same plan made ready again says the same as before.
  const changes = shown === null ? [] : JSON.stringify(shown.plan) === JSON.stringify(record.plan) ? shown.changes : planChangeLines(shown.plan, record.plan);
  stateDb.setMeta(META_PLAN_SHOWN, JSON.stringify({ plan: record.plan, changes }));
  return changes;
}

/** What the chat says about the product plan and the review when the plan is ready. Empty without either. */
export function productText(record: ProductPlanRecord | null, reviewNotes: readonly string[] = [], changes: readonly string[] = []): string {
  const list = (title: string, lines: readonly string[]): string => (lines.length === 0 ? "" : `\n\n${title}\n${lines.map((line) => `- ${line}`).join("\n")}`);
  const notes = list("Weaker parts of this plan:", [
    ...reviewNotes.slice(0, 3).map((note) => note.slice(0, 200)),
    ...(reviewNotes.length > 3 ? [`${String(reviewNotes.length - 3)} more in the plan preview.`] : []),
  ]);
  if (!record) return notes;
  const { version1, later, assumptions } = productSummary(record);
  return [
    // After a change the person wants to know what it did, not to read the whole plan again.
    changes.length > 0
      ? list("What your change does:", changes)
      : list("Version 1 does this:", version1.slice(0, 12)) + list("This comes later:", later.slice(0, 5).map((item) => `${item.title}: ${item.reason}`)),
    list("I assumed:", assumptions.slice(0, 6).map((item) => item.text)),
    assumptions.length === 0 ? "" : "\nTell me if one of these is wrong.",
    notes,
  ].join("");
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
