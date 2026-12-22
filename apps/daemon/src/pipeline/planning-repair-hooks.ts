/**
 * The model-facing and state-facing hooks of the planning repair loop (`repairPlanning`).
 * R1 patches one task at effort `low`. R2 patches one feature at effort `high`. Both send the patch instruction
 * (`REPAIR_PATCH_GUIDE`), accept only a validated patch, and save the result only when it is valid.
 */
import type { DevCompletedFeature } from "../resume/checkpoint-store.js";
import { REPAIR_SPEND_CAP_RATIO as REPAIR_CAP_RATIO, REPAIR_SPEND_FLOOR_MICRO_USD as REPAIR_FLOOR } from "./planning-gate-repair.js";
import { acceptAllowed, applyFeatureRepairPatch, readPlanningSpend, type RepairGap, type RepairHooks, type RepairPassResult, type RepairSpend } from "./planning-repair.js";
import { REPAIR_PATCH_GUIDE, type PatchedFeature } from "./planning-repair-patch.js";
import type { PipelineOrchestrator } from "./pipeline-orchestrator.js";
import type { PlanningStage } from "./planning-stage.js";
import { draftFiles } from "./draft-files.js";

export interface RepairHookInput {
  readonly self: PipelineOrchestrator;
  readonly dev: Parameters<PipelineOrchestrator["noteDevFeature"]>[0];
  readonly planningStage: PlanningStage;
  readonly completedFeatures: Record<string, DevCompletedFeature>;
  /** Re-runs assembly, task writing for changed tasks, and the gate on the current plans. No feature is planned again. */
  readonly recheck: () => Promise<RepairPassResult>;
  readonly spend: () => RepairSpend;
}

/** The first-pass spend and a reader for the spend since then, from the project ledger. */
export function repairSpendReader(self: PipelineOrchestrator, firstPassMicroUsd: number | null): () => RepairSpend {
  const afterFirst = readPlanningSpend(() => self.modelGateway.spentMicroUsd());
  return () => {
    const now = readPlanningSpend(() => self.modelGateway.spentMicroUsd());
    if (firstPassMicroUsd === null || !now.known || now.value === null || !afterFirst.known || afterFirst.value === null) {
      return { known: false, firstPassMicroUsd: null, repairMicroUsd: null };
    }
    return { known: true, firstPassMicroUsd, repairMicroUsd: now.value - afterFirst.value };
  };
}

export function buildRepairHooks(input: RepairHookInput): RepairHooks {
  const { self, planningStage, completedFeatures } = input;
  const signal = planningStage.planningAbort?.signal;

  const modelReady = (): boolean => {
    try {
      return self.modelGateway.routingSummary().activeProvider !== null && signal?.aborted !== true;
    } catch {
      return false;
    }
  };

  /** Over the spend cap: no further model call starts. */
  const overCap = (): boolean => {
    const spend = input.spend();
    return spend.known && spend.firstPassMicroUsd !== null && spend.repairMicroUsd !== null
      ? spend.repairMicroUsd > Math.max(spend.firstPassMicroUsd * REPAIR_CAP_RATIO, REPAIR_FLOOR)
      : false;
  };

  /**
   * Every task id in the completed feature set. A task may depend on a task in another feature (the global
   * dependency pass creates those edges too), so the patch validator must know the whole plan, not only this feature.
   */
  const allTaskIds = (): Set<string> =>
    new Set(
      Object.values(completedFeatures).flatMap((feature) =>
        [...feature.featurePlan.tasks, feature.featurePlan.integration].map((task) => task.id),
      ),
    );

  /** Saves a validated patch. Worker briefs of changed tasks are dropped: they were written for the old task. */
  const save = (featureId: string, current: DevCompletedFeature, patched: PatchedFeature): void => {
    const stale = new Set(patched.changedIds);
    const saved: DevCompletedFeature = {
      ...current,
      featurePlan: patched.plan,
      workerBriefs: current.workerBriefs.filter(([taskId]) => !stale.has(taskId)),
    };
    completedFeatures[featureId] = saved;
    self.noteDevFeature(input.dev, featureId, saved);
    draftFiles(planningStage.workspaceDir).feature(patched.plan);
  };

  const ask = async (
    role: "taskAuthor" | "featurePlanner",
    effort: "low" | "high",
    featureId: string,
    label: string,
    body: unknown,
    taskId?: string,
  ): Promise<Record<string, unknown> | undefined> => {
    const result = await self.modelGateway.adapterForRole(role).completeJson({
      messages: [{ role: "user", text: JSON.stringify(body) }],
      stageGuide: REPAIR_PATCH_GUIDE,
      reasoningEffort: effort,
      stage: "planning",
      feature: featureId,
      ...(taskId !== undefined ? { taskId } : {}),
      activityLabel: label,
      taskProfile: { kind: "planning", criticality: role === "featurePlanner" ? "critical" : "normal", retryAttempt: 0 },
      ...(signal ? { signal } : {}),
    });
    return result.parsed;
  };

  const warn = (event: string, featureId: string, error: unknown, taskId?: string): void => {
    self.onLog?.("warn", event, {
      featureId,
      ...(taskId !== undefined ? { taskId } : {}),
      error: error instanceof Error ? error.message : String(error),
    });
  };

  return {
    recheck: input.recheck,
    spend: input.spend,
    ...(signal ? { signal } : {}),
    emit: (name, payload) => {
      const quiet = name === "planning.repair.no_progress" || name === "planning.repair.spend_unknown";
      self.onLog?.(quiet ? "warn" : "info", name, payload);
      if (name === "planning.repair.pass" || name === "planning.gap" || name === "planning.files_changed") {
        self.emit([{ type: name, payload }]);
      }
    },
    patchTask: async (featureId: string, taskId: string, gap: RepairGap) => {
      const current = completedFeatures[featureId];
      const task = current && [...current.featurePlan.tasks, current.featurePlan.integration].find((item) => item.id === taskId);
      if (!current || !task || !modelReady() || overCap()) return { authorCalls: 0 };
      try {
        const reply = await ask("taskAuthor", "low", featureId, `${taskId} · task repair`, { gap: gap.message, task }, taskId);
        const patched = applyFeatureRepairPatch(current.featurePlan, reply, [gap], allTaskIds());
        if (typeof patched === "string") {
          warn("planning.repair.task_patch_rejected", featureId, patched, taskId);
          return { authorCalls: 1 };
        }
        save(featureId, current, patched);
        return { authorCalls: 1 };
      } catch (error) {
        warn("planning.repair.task_patch_failed", featureId, error, taskId);
        return { authorCalls: 0 };
      }
    },
    patchFeature: async (featureId: string, gaps: readonly RepairGap[]) => {
      const current = completedFeatures[featureId];
      if (!current || !modelReady() || overCap()) return { plannerCalls: 0, authorCalls: 0 };
      try {
        const reply = await ask("featurePlanner", "high", featureId, `${featureId} · feature repair`, {
          featurePlan: current.featurePlan,
          gaps: gaps.map((gap) => ({ gapId: gap.gapId, message: gap.message })),
        });
        const patched = applyFeatureRepairPatch(current.featurePlan, reply, gaps, allTaskIds());
        if (typeof patched === "string") {
          warn("planning.repair.feature_patch_rejected", featureId, patched);
          return { plannerCalls: 1, authorCalls: 0 };
        }
        save(featureId, current, patched);
        return { plannerCalls: 1, authorCalls: patched.changedIds.length };
      } catch (error) {
        warn("planning.repair.feature_patch_failed", featureId, error);
        return { plannerCalls: 1, authorCalls: 0 };
      }
    },
  };
}

/** The `repairLeft` rows as the plan snapshot, the stopped event and the outcome carry them. */
export interface LeftGap {
  readonly gapId: string;
  readonly rule: string;
  readonly featureId: string;
  readonly label: string;
  readonly state: "left";
}

/** The `repairLeft` rows as the plan snapshot, the stopped event and the outcome carry them. */
export function leftGapsPayload(left: readonly RepairGap[]): { readonly gaps: readonly LeftGap[]; readonly acceptAllowed: boolean } | null {
  if (left.length === 0) return null;
  return {
    gaps: left.map((gap) => ({ gapId: gap.gapId, rule: gap.rule, featureId: gap.featureId, label: gap.label, state: "left" as const })),
    acceptAllowed: acceptAllowed(left),
  };
}
