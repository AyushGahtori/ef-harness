/**
 * The walk through each feature's tasks (PRODUCT-PLAN-STAGE.md, section 5). What blocks a case is patched by the
 * existing task repair once, the plan is checked and compiled again, and only those cases are walked again.
 * A repair that does not pass every check is thrown away. It never stops planning.
 */
import type { FeaturePlanDocument, PlannedTask } from "@ef-harness/planner";
import type { ProjectStateDb } from "@ef-harness/db";
import type { ModelGateway } from "../models/model-gateway.js";
import { serializeForPrompt } from "../models/prompt-serialize.js";
import { TASK_WALK_PROMPT } from "../prompts/plan-review.js";
import type { DevCompletedFeature } from "../resume/checkpoint-store.js";
import { REPAIR_PATCH_GUIDE, applyValidatedPatch } from "./planning-repair-patch.js";
import type { PlanningContractSpec, PlanningRequirementSpec, PlanningStageResult, PlanningStageSuccess } from "./planning-stage.js";
import { savePlanReview, walkAsk, type WalkFinding } from "./plan-walk.js";

const AT_ONCE = 3;

export interface TaskReviewInput {
  readonly gateway: ModelGateway | undefined;
  readonly stateDb: ProjectStateDb;
  readonly result: PlanningStageSuccess;
  /** The saved plans the next planning run reuses; a repair is written here. */
  readonly completedFeatures: Record<string, DevCompletedFeature>;
  readonly requirements: readonly PlanningRequirementSpec[];
  readonly contracts: readonly PlanningContractSpec[];
  /** Saves a feature's plan where a later run reads it: the checkpoint and the plan file. */
  readonly keep: (featureId: string, feature: DevCompletedFeature) => void;
  /** Runs planning again from the saved plans: gates, records, task details and briefs. */
  readonly rerun: () => Promise<PlanningStageResult>;
  readonly signal?: AbortSignal;
  readonly say?: (text: string) => void;
}

const tasksOf = (plan: FeaturePlanDocument): readonly PlannedTask[] => [...plan.tasks, plan.integration];

function detailsOf(stateDb: ProjectStateDb): ReadonlyMap<string, string[]> {
  const rows = stateDb.writer.all("SELECT id, json_extract(fields, '$.detail') AS detail FROM nodes WHERE json_extract(fields, '$.detail') IS NOT NULL") as readonly Record<string, unknown>[];
  return new Map(
    rows.map((row) => {
      const detail = JSON.parse(String(row.detail)) as { scope_steps?: readonly { file: string; detail: string }[] };
      return [String(row.id), (detail.scope_steps ?? []).map((step) => `${step.file}: ${step.detail}`)] as const;
    }),
  );
}

/** What one feature's walk needs: its cases, its contracts, its task texts and its journey. */
export function featureForWalk(
  plan: FeaturePlanDocument,
  input: Pick<TaskReviewInput, "requirements" | "contracts">,
  details: ReadonlyMap<string, string[]>,
): Record<string, unknown> {
  const used = new Set(tasksOf(plan).flatMap((task) => task.contractIds));
  return {
    feature: plan.featureId,
    cases: input.requirements.filter((item) => item.featureId === plan.featureId).map((item) => ({ case: item.id, text: item.ears })),
    contracts: input.contracts
      .filter((item) => item.featureId === plan.featureId || used.has(item.id))
      .map((item) => ({
        id: item.id,
        method: item.method,
        route: item.route,
        request: item.requestType,
        response: item.responseType,
        statuses: item.statuses?.map((status) => `${String(status.code)} ${status.when}`),
      })),
    tasks: tasksOf(plan).map((task) => ({
      id: task.id,
      goal: task.goal,
      files: task.files,
      depends_on: task.dependsOn,
      behaviors: task.behaviors,
      checks: task.checks.map((check) => `${check.entryPoint} ${check.example.input} => ${check.example.expected}`),
      steps: details.get(task.id),
    })),
    journey: plan.journey,
  };
}

async function inBatches<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let start = 0; start < items.length; start += AT_ONCE) out.push(...(await Promise.all(items.slice(start, start + AT_ONCE).map(run))));
  return out;
}

/** The existing task repair for one feature: one patch call, refused unless it is a well-formed patch. */
async function patchFeature(
  input: TaskReviewInput,
  current: DevCompletedFeature,
  blocks: readonly WalkFinding[],
  knownTaskIds: ReadonlySet<string>,
): Promise<DevCompletedFeature | null> {
  const plan = current.featurePlan;
  try {
    const reply = await input.gateway!.adapterForRole("featurePlanner").completeJson({
      systemPrompt: REPAIR_PATCH_GUIDE,
      messages: [{ role: "user", text: serializeForPrompt({ gaps: blocks.map((item) => ({ task: item.section, problem: item.problem, change: item.change })), tasks: plan.tasks, feature_integration: plan.integration }) }],
      stage: "planning",
      feature: plan.featureId,
      activityLabel: `${plan.featureId} · walk repair`,
      taskProfile: { kind: "patch_repair" },
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const patched = applyValidatedPatch(plan, reply.parsed, [], knownTaskIds);
    if (typeof patched === "string") return null;
    // A patch rewrites what a task does, not where the app reaches it.
    const before = new Map(tasksOf(plan).map((task) => [task.id, task] as const));
    const keep = (task: PlannedTask): PlannedTask => {
      const wiring = before.get(task.id)?.wiringNeeds;
      return wiring === undefined || task.wiringNeeds !== undefined ? task : { ...task, wiringNeeds: wiring };
    };
    const stale = new Set(patched.changedIds);
    return {
      ...current,
      featurePlan: { ...patched.plan, tasks: patched.plan.tasks.map(keep), integration: keep(patched.plan.integration) },
      workerBriefs: current.workerBriefs.filter(([taskId]) => !stale.has(taskId)),
    };
  } catch (error) {
    if (input.signal?.aborted) throw error;
    return null;
  }
}

/** Walks every feature's tasks and returns the plan to show: the repaired one, or the one given. */
export async function reviewTasks(input: TaskReviewInput): Promise<PlanningStageSuccess> {
  const ask = walkAsk(input.gateway, TASK_WALK_PROMPT, "planning", input.signal);
  const features = Object.entries(input.completedFeatures);
  if (features.length === 0) {
    // Said, so that the notes of an earlier plan do not stand for this one.
    savePlanReview(input.stateDb, "tasks", { ran: false, reason: "no feature has a saved plan", repaired: 0, open: [], later: [] });
    return input.result;
  }
  input.say?.("Walking through each feature's tasks");
  const details = detailsOf(input.stateDb);
  const walks = await inBatches(features, async ([featureId, feature]) => ({
    featureId,
    found: await ask(featureForWalk(feature.featurePlan, input, details), `${featureId} · walk-through`),
  }));

  const failed = walks.flatMap((walk) => (Array.isArray(walk.found) ? [] : [{ featureId: walk.featureId, why: walk.found.failed }]));
  const found = walks.flatMap((walk) => (Array.isArray(walk.found) ? walk.found.map((item) => ({ featureId: walk.featureId, item })) : []));
  const later = found.filter(({ item }) => item.needsNewFeature).map(({ item }) => item);
  const now = found.filter(({ item }) => !item.needsNewFeature);
  let open = now.map(({ item }) => item);
  let repaired = 0;
  let result = input.result;
  const save = (): void =>
    savePlanReview(input.stateDb, "tasks", {
      ran: failed.length === 0,
      ...(failed.length > 0 ? { reason: `${failed[0]!.why} (${String(failed.length)} of ${String(walks.length)} features)` } : {}),
      repaired,
      open,
      later,
    });

  const blocked = new Map<string, WalkFinding[]>();
  for (const { featureId, item } of now) {
    if (item.severity === "blocks") blocked.set(featureId, [...(blocked.get(featureId) ?? []), item]);
  }
  if (blocked.size > 0 && !input.signal?.aborted) {
    input.say?.("Repairing the tasks that stop a case");
    const known = new Set(Object.values(input.completedFeatures).flatMap((feature) => tasksOf(feature.featurePlan).map((task) => task.id)));
    const originals = new Map<string, DevCompletedFeature>();
    for (const [featureId, blocks] of blocked) {
      const current = input.completedFeatures[featureId]!;
      const next = await patchFeature(input, current, blocks, known);
      if (next === null) continue;
      originals.set(featureId, current);
      input.completedFeatures[featureId] = next;
      // Saved at once: planning writes a reused plan nowhere, and a stop now must not lose the repair.
      input.keep(featureId, next);
    }
    if (originals.size > 0) {
      const again = await input.rerun();
      if (!again.ok) {
        // The repaired plan fails a check: go back, which costs no model call because everything is saved.
        for (const [featureId, feature] of originals) {
          input.completedFeatures[featureId] = feature;
          input.keep(featureId, feature);
        }
        const back = await input.rerun();
        if (back.ok) result = back;
      } else {
        result = again;
        const after = detailsOf(input.stateDb);
        const rechecked = await inBatches([...originals.keys()], async (featureId) => {
          const blocks = blocked.get(featureId)!;
          const named = new Set(blocks.map((item) => item.case));
          const feature = featureForWalk(input.completedFeatures[featureId]!.featurePlan, input, after);
          const found2 = await ask(
            {
              ...feature,
              cases: (feature.cases as { case: string }[]).filter((item) => named.has(item.case)),
              check_again: blocks.map((item) => ({ case: item.case, step: item.step, problem: item.problem })),
            },
            `${featureId} · walk-through again`,
          );
          // Without a second walk the repair is not proven: the findings stay.
          const still = Array.isArray(found2) ? found2.filter((item) => item.severity === "blocks" && !item.needsNewFeature && named.has(item.case)) : blocks;
          repaired += Math.max(0, blocks.length - still.length);
          return { featureId, still };
        });
        const stillBy = new Map(rechecked.map((item) => [item.featureId, item.still] as const));
        open = [
          ...rechecked.flatMap((item) => item.still),
          ...now.filter(({ featureId, item }) => item.severity === "weak" || !stillBy.has(featureId)).map(({ item }) => item),
        ];
      }
    }
  }
  save();
  return result;
}
