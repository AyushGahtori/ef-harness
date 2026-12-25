/**
 * Applies a model's repair patch to a finished feature plan, and refuses anything that is not a well-formed patch.
 * A repair is `{ addTasks, changeTasks, removeTaskIds, reasons }`. A full plan (`schema`) or a JSON-patch (`patch`) is
 * rejected here: only the first design may replace a plan. The result is checked before it is saved, so a malformed
 * answer costs the call and nothing else.
 */
import {
  assertDisjointWriteScopes,
  assertTaskBounds,
  expectsProse,
  impossibleSteps,
  journeyGaps,
  parseJourneySteps,
  isTouchTag,
  type ContractInput,
  type FeaturePlanDocument,
  type PlannedCheck,
  type PlannedTask,
} from "@ef-harness/planner";
import { applySemanticRepair, isSemanticRepair } from "./planning-stage-support.js";

const LEVELS = new Set(["Junior", "Mid", "Senior", "Principal"]);
const CHECK_KINDS = new Set(["api", "ui", "unit"]);

/** The instruction the repair calls send. The planner prompt documents the same shape for in-call repairs. */
export const REPAIR_PATCH_GUIDE = [
  "You are repairing a finished feature plan. Change as little as possible.",
  "Return one JSON object and nothing else: { \"addTasks\": [], \"changeTasks\": [], \"removeTaskIds\": [], \"reasons\": [] }.",
  "Never return the whole plan and never return a JSON patch.",
  "A task is { id, goal, files, writeScope, touches, requirementIds, delivers, dependsOn, level, behaviors, exports, checks }.",
  "Use a descriptive task id, goal and file path. Never put LEAFGROUP, a requirement id or a slice label in them; a requirement id belongs only in requirementIds.",
  "The feature_integration id is globally unique (for example <feature-slug>-feature-integration); never reuse the shared id feature-integration.",
  "A changeTasks entry carries the task id and only the fields that change.",
  "An addTasks entry carries every field above. files and writeScope are the same 1 to 5 paths and must not overlap any other task.",
  "A check is { id, kind: api|ui|unit, requirementIds, visibility: \"visible\", entryPoint, example: { input, expected, assertion } }.",
  "expected is a value or shape ({ ok: true }, 200, [], throws BudgetError), never a sentence.",
  "When a gap is in the journey itself (a click, a typed value or an expected text that is missing or wrong), add \"journey\": the whole list of steps, in the same step shapes as the journey you were given. Add \"proves\" when the acceptance cases it shows change.",
  "removeTaskIds may only name tasks that the gaps name. Each gap lists what is missing; fix exactly those.",
].join("\n");

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function strings(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.every((item) => typeof item === "string" && item.length > 0) ? (value as string[]) : null;
}

function materializeCheck(raw: unknown, taskId: string): PlannedCheck | string {
  if (!isRecord(raw) || typeof raw.id !== "string" || raw.id.length === 0) return `task ${taskId} has a check with no id`;
  const example = raw.example;
  const requirementIds = strings(raw.requirementIds ?? []);
  if (
    requirementIds === null ||
    typeof raw.kind !== "string" ||
    !CHECK_KINDS.has(raw.kind) ||
    raw.visibility !== "visible" ||
    typeof raw.entryPoint !== "string" ||
    raw.entryPoint.length === 0 ||
    !isRecord(example) ||
    typeof example.input !== "string" ||
    typeof example.expected !== "string" ||
    typeof example.assertion !== "string"
  ) {
    return `check ${raw.id} of task ${taskId} is malformed`;
  }
  if (expectsProse(example.expected)) return `check ${raw.id} expected is a sentence, not a value or shape`;
  return {
    id: raw.id,
    kind: raw.kind as PlannedCheck["kind"],
    requirementIds,
    visibility: "visible",
    entryPoint: raw.entryPoint,
    ...(typeof raw.exportName === "string" ? { exportName: raw.exportName } : {}),
    example: { input: example.input, expected: example.expected, assertion: example.assertion },
  };
}

/** A task the model wrote or changed, with defaults for what a patch may leave out. */
export function materializeTask(raw: Record<string, unknown>, previous: PlannedTask | undefined): PlannedTask | string {
  const id = raw.id;
  if (typeof id !== "string" || id.length === 0) return "a task has no id";
  const goal = raw.goal;
  if (typeof goal !== "string" || goal.trim().length === 0) return `task ${id} has no goal`;
  const files = strings(raw.files);
  if (files === null || files.length === 0) return `task ${id} lists no files`;
  const writeScope = strings(raw.writeScope ?? files);
  const touches = strings(raw.touches ?? previous?.touches ?? ["route"]);
  const requirementIds = strings(raw.requirementIds ?? previous?.requirementIds ?? []);
  const dependsOn = strings(raw.dependsOn ?? previous?.dependsOn ?? []);
  const behaviors = strings(raw.behaviors ?? previous?.behaviors ?? [goal]);
  const exports = strings(raw.exports ?? previous?.exports ?? []);
  const contractIds = strings(raw.contractIds ?? previous?.contractIds ?? []);
  const entityIds = strings(raw.entityIds ?? previous?.entityIds ?? []);
  if (
    writeScope === null ||
    touches === null ||
    requirementIds === null ||
    dependsOn === null ||
    behaviors === null ||
    exports === null ||
    contractIds === null ||
    entityIds === null
  ) {
    return `task ${id} has a field that is not a list of strings`;
  }
  const delivers = strings(raw.delivers ?? previous?.delivers ?? []) ?? [];
  if (!touches.every((tag) => isTouchTag(tag))) return `task ${id} has an unknown touch tag`;
  const level = raw.level ?? previous?.level ?? "Junior";
  if (typeof level !== "string" || !LEVELS.has(level)) return `task ${id} has an unknown level`;
  const rawChecks = raw.checks ?? previous?.checks ?? [];
  if (!Array.isArray(rawChecks)) return `task ${id} checks is not a list`;
  const checks: PlannedCheck[] = [];
  for (const item of rawChecks) {
    const check = materializeCheck(item, id);
    if (typeof check === "string") return check;
    checks.push(check);
  }
  return {
    id,
    goal,
    writeScope,
    files,
    touches: touches as PlannedTask["touches"],
    requirementIds,
    ...(delivers.length > 0 ? { delivers } : {}),
    dependsOn,
    level: level as PlannedTask["level"],
    behaviors,
    taskType: previous?.taskType ?? "leaf",
    integrationSlot: previous?.integrationSlot ?? null,
    contractIds,
    entityIds,
    exports,
    consumes: previous?.consumes ?? [],
    checks,
  };
}

type Steps = NonNullable<FeaturePlanDocument["journey"]>;

/** The repaired steps, or why they cannot be used: they run, none can never pass, and they prove no less than before. */
function changedJourney(plan: FeaturePlanDocument, raw: unknown, checks: Parameters<typeof applyValidatedPatch>[4] & object): Steps | string {
  const steps = parseJourneySteps(raw);
  if (steps.length === 0) return "the journey has a step that cannot be run, or expects nothing";
  const before = plan.journey ?? [];
  const contracts = checks.contracts ?? [];
  const known = new Set(impossibleSteps(before, contracts));
  const never = impossibleSteps(steps, contracts).filter((problem) => !known.has(problem));
  if (never.length > 0) return `the journey has steps that can never pass: ${never.join(" ")}`;
  const open = new Set(journeyGaps(checks.requirements ?? [], before).map((gap) => gap.phrase));
  const lost = journeyGaps(checks.requirements ?? [], steps).filter((gap) => !open.has(gap.phrase));
  return lost.length > 0 ? `the journey no longer proves: ${lost.map((gap) => gap.phrase).join("; ")}` : steps;
}

export interface PatchedFeature {
  readonly plan: FeaturePlanDocument;
  /** Tasks that were added or whose content changed. Everything else is byte-identical to the plan before. */
  readonly changedIds: readonly string[];
}

/**
 * Applies and checks a repair. Returns the new plan, or the reason the patch cannot be used.
 * Unchanged tasks keep their original objects, so their stored task text is still reused.
 */
export function applyValidatedPatch(
  plan: FeaturePlanDocument,
  response: Record<string, unknown> | undefined,
  removableTaskIds: readonly string[],
  knownTaskIds?: ReadonlySet<string>,
  /** What a changed journey is checked against, as that of a new plan. */
  journeyChecks: { readonly requirements?: readonly { readonly id: string; readonly title: string; readonly text: string }[]; readonly contracts?: readonly ContractInput[] } = {},
): PatchedFeature | string {
  if (response === undefined) return "the response was not JSON";
  if ("schema" in response || "patch" in response) return "a repair must be { addTasks, changeTasks, removeTaskIds, reasons }, not a whole plan";
  if (!isSemanticRepair(response)) return "the response has none of addTasks, changeTasks, removeTaskIds";
  const merged = applySemanticRepair(response, { ...plan, tasks: [...plan.tasks] }, { removableTaskIds });
  if (typeof merged === "string") return merged;
  const before = new Map(plan.tasks.map((task) => [task.id, task] as const));
  const tasks: PlannedTask[] = [];
  const changedIds: string[] = [];
  for (const item of merged.tasks as unknown[]) {
    if (!isRecord(item)) return "a task is not an object";
    const id = typeof item.id === "string" ? item.id : "";
    const previous = before.get(id);
    if (previous !== undefined && (item as unknown) === (previous as unknown)) {
      tasks.push(previous);
      continue;
    }
    const task = materializeTask(item, previous);
    if (typeof task === "string") return task;
    if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(task)) {
      tasks.push(previous);
      continue;
    }
    tasks.push(task);
    changedIds.push(task.id);
  }
  const ids = new Set([...tasks.map((task) => task.id), plan.integration.id]);
  if (ids.size !== tasks.length + 1) return "a task id is used twice";
  const removed = plan.tasks.filter((task) => !tasks.some((next) => next.id === task.id)).map((task) => task.id);
  for (const task of tasks) {
    if (task.dependsOn.includes(task.id)) return `task ${task.id} depends on itself`;
    const missing = task.dependsOn.find((dependency) => !ids.has(dependency) && !(knownTaskIds?.has(dependency) === true));
    if (missing !== undefined) return `task ${task.id} depends on missing task ${missing}`;
    if (task.dependsOn.includes(plan.integration.id)) return `task ${task.id} cannot depend on the integration slot`;
  }
  const rawIntegration = isRecord(merged.integration) ? merged.integration : null;
  let nextIntegrationBase: PlannedTask = plan.integration;
  if (rawIntegration !== null && (rawIntegration as unknown) !== (plan.integration as unknown)) {
    const materializedIntegration = materializeTask(rawIntegration, plan.integration);
    if (typeof materializedIntegration === "string") return materializedIntegration;
    nextIntegrationBase = {
      ...materializedIntegration,
      id: plan.integration.id,
      taskType: plan.integration.taskType,
      integrationSlot: plan.integration.integrationSlot,
    };
  }
  const integration: PlannedTask = {
    ...nextIntegrationBase,
    dependsOn: [...new Set([...plan.integration.dependsOn.filter((id) => !removed.includes(id)), ...tasks.map((task) => task.id)])],
  };
  const integrationChanged = JSON.stringify(integration) !== JSON.stringify(plan.integration);
  if (integrationChanged && !changedIds.includes(integration.id) && JSON.stringify(nextIntegrationBase) !== JSON.stringify(plan.integration)) {
    changedIds.push(integration.id);
  }
  try {
    for (const task of tasks) assertTaskBounds(task);
    assertDisjointWriteScopes([...tasks, integration]);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const journey = response.journey === undefined ? undefined : changedJourney(plan, response.journey, journeyChecks);
  if (typeof journey === "string") return journey;
  const newJourney = journey !== undefined && JSON.stringify(journey) !== JSON.stringify(plan.journey);
  if (changedIds.length === 0 && removed.length === 0 && !integrationChanged && !newJourney) return "the patch changed nothing";
  // The task that runs the journey is written again, so the new steps reach it.
  if (newJourney && !changedIds.includes(integration.id)) changedIds.push(integration.id);
  const proves = strings(response.proves);
  return {
    plan: { ...plan, tasks, integration: integrationChanged ? integration : plan.integration, ...(newJourney ? { journey } : {}), ...(newJourney && proves ? { proves } : {}) },
    changedIds,
  };
}
