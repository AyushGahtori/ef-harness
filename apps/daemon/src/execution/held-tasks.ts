/**
 * The ways out of a task the build cannot finish (B9, B10, S5): try it again (with a stronger model when one is set up), or leave it out.
 * Also what a screen needs to draw them: which tasks wait and why, when a rate limit ends, and whether the cap is hit.
 */
import type { ProjectStateDb } from "@ef-harness/db";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import type { BuildCoordinator } from "./build-coordinator.js";
import { sqlAll, type PlannedTaskRow } from "./build-coordinator-support.js";
import { readBuildCrew } from "./build-crew.js";
import { workerRoleModel } from "./build-coordinator-runtime.js";
import { normalizeCrewLevel } from "./build-coordinator-task.js";

const LEFT_OUT = "build_left_out_tasks";
const TASK_MODELS = "build_task_models";
const DONE = new Set(["ACCEPTED", "MERGED_TO_FEATURE"]);
/** The last task, which connects everything: it depends on all the others but is still built without one of them. */
const WIRING_TASK = "FI-APP";

function readJson<T>(db: ProjectStateDb, key: string, fallback: T): T {
  try {
    const raw = db.getMeta?.(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function readLeftOut(db: ProjectStateDb): Set<string> {
  return new Set(readJson<string[]>(db, LEFT_OUT, []));
}

/** The model the person chose for one task, over the one its level would use. */
export function taskModelOverride(db: ProjectStateDb, taskId: string): string | undefined {
  return readJson<Record<string, string>>(db, TASK_MODELS, {})[taskId];
}

/** What the final check must not ask for: requirements and whole features that only left-out tasks would have built. */
export function leftOutScope(db: ProjectStateDb): { readonly requirementIds: Set<string>; readonly featureIds: Set<string> } {
  const out = readLeftOut(db);
  const requirementIds = new Set<string>();
  const featureIds = new Set<string>();
  if (out.size === 0) return { requirementIds, featureIds };
  const edges = sqlAll(db, "SELECT src, dst FROM edges WHERE type = 'implements' AND valid_to_rev IS NULL") as Array<{ src?: unknown; dst?: unknown }>;
  const kept = new Set(edges.filter((edge) => !out.has(String(edge.src))).map((edge) => String(edge.dst)));
  for (const edge of edges) if (out.has(String(edge.src)) && !kept.has(String(edge.dst))) requirementIds.add(String(edge.dst));
  const rows = sqlAll(db, "SELECT task, feature FROM task_runtime") as Array<{ task?: unknown; feature?: unknown }>;
  const stays = new Set(rows.filter((row) => !out.has(String(row.task))).map((row) => String(row.feature)));
  for (const row of rows) if (out.has(String(row.task)) && !stays.has(String(row.feature))) featureIds.add(String(row.feature));
  return { requirementIds, featureIds };
}

/** Every task, left out or not. */
function allTasks(self: BuildCoordinator, db: ProjectStateDb): PlannedTaskRow[] {
  return self.loadWaveTasks(db, { includeLeftOut: true });
}

function findTask(tasks: readonly PlannedTaskRow[], taskId: string): PlannedTaskRow {
  const task = tasks.find((row) => row.taskId === taskId);
  if (!task) throw new Error(`There is no task "${taskId}" in this plan.`);
  return task;
}

export interface TaskRef {
  readonly taskId: string;
  readonly title: string;
}

/** The task and everything that cannot be built without it. */
export function leaveOutList(self: BuildCoordinator, runtime: ActiveProjectRuntime, taskId: string): TaskRef[] {
  const tasks = allTasks(self, runtime.stateDb);
  const first = findTask(tasks, taskId);
  if (DONE.has(first.state)) throw new Error(`"${first.title}" is already built, so it cannot be left out.`);
  const gone = new Set([taskId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const task of tasks) {
      if (gone.has(task.taskId) || task.taskId.toUpperCase() === WIRING_TASK || DONE.has(task.state)) continue;
      if (!task.dependsOn.some((dep) => gone.has(dep))) continue;
      gone.add(task.taskId);
      grew = true;
    }
  }
  return tasks.filter((task) => gone.has(task.taskId)).map((task) => ({ taskId: task.taskId, title: task.title }));
}

export function leaveOutTask(self: BuildCoordinator, runtime: ActiveProjectRuntime, taskId: string): TaskRef[] {
  const list = leaveOutList(self, runtime, taskId);
  const busy = list.find((task) => self.runningTasks.has(task.taskId));
  if (busy) throw new Error(`"${busy.title}" is being built right now. Pause the build first.`);
  const out = readLeftOut(runtime.stateDb);
  for (const task of list) {
    out.add(task.taskId);
    self.heldNotes.delete(task.taskId);
    self.requeued.add(task.taskId);
  }
  runtime.stateDb.setMeta(LEFT_OUT, JSON.stringify([...out]));
  return list;
}

/** The senior level's model, when it is another one than this task has been getting. */
function modelUsed(self: BuildCoordinator, runtime: ActiveProjectRuntime, task: PlannedTaskRow): string | undefined {
  const crew = readBuildCrew(self.opts.getBroker?.());
  return taskModelOverride(runtime.stateDb, task.taskId) ?? crew.levels?.[normalizeCrewLevel(task.level)]?.model ?? workerRoleModel(self);
}

function strongerModel(self: BuildCoordinator, runtime: ActiveProjectRuntime, task: PlannedTaskRow): string | null {
  const used = modelUsed(self, runtime, task);
  const senior = readBuildCrew(self.opts.getBroker?.()).levels?.L3?.model;
  return senior !== undefined && senior !== used ? senior : null;
}

export interface Retried {
  readonly model: string;
  /** Said to the person when no stronger model is set up and the same one tries again. */
  readonly note?: string;
}

/** Puts a held, failed or left-out task back in line, on the given model, the senior level's one, or the same again. */
export function retryTask(self: BuildCoordinator, runtime: ActiveProjectRuntime, taskId: string, model?: string): Retried {
  const tasks = allTasks(self, runtime.stateDb);
  const task = findTask(tasks, taskId);
  if (DONE.has(task.state)) throw new Error(`"${task.title}" is already built.`);
  const asked = model ?? strongerModel(self, runtime, task);
  // A task the person left out never failed, so there is nothing to say about its model.
  const same = asked === null && !readLeftOut(runtime.stateDb).has(taskId);
  const chosen = asked ?? modelUsed(self, runtime, task) ?? "the same model";
  if (asked !== null) runtime.stateDb.setMeta(TASK_MODELS, JSON.stringify({ ...readJson<Record<string, string>>(runtime.stateDb, TASK_MODELS, {}), [taskId]: asked }));
  // Bringing a task back also brings back what it needs.
  const out = readLeftOut(runtime.stateDb);
  const back = [taskId];
  for (let next = back.pop(); next !== undefined; next = back.pop()) {
    out.delete(next);
    self.heldNotes.delete(next);
    self.requeued.add(next);
    back.push(...(tasks.find((row) => row.taskId === next)?.dependsOn.filter((dep) => out.has(dep)) ?? []));
  }
  runtime.stateDb.setMeta(LEFT_OUT, JSON.stringify([...out]));
  return { model: chosen, ...(same ? { note: "No stronger model is set up, so this task is tried again with the same model." } : {}) };
}

export interface WaitingState {
  readonly running: boolean;
  /** When the model's rate limit ends, in epoch milliseconds. Null when nothing is waiting on one. */
  readonly retryAt: number | null;
  readonly message: string | null;
  readonly cap: { readonly reached: boolean; readonly spentMicroUsd: number; readonly capMicroUsd: number };
  readonly held: readonly (TaskRef & { readonly reason: string; readonly message: string })[];
  readonly failed: readonly TaskRef[];
  readonly leftOut: readonly TaskRef[];
}

export function waitingState(self: BuildCoordinator, runtime: ActiveProjectRuntime): WaitingState {
  const tasks = allTasks(self, runtime.stateDb);
  const out = readLeftOut(runtime.stateDb);
  const ref = (task: PlannedTaskRow): TaskRef => ({ taskId: task.taskId, title: task.title });
  const cap = self.checkProjectSpendCap(runtime);
  const failed = new Set(self.lastRunResult?.failedTaskIds ?? []);
  return {
    running: self.isRunning,
    retryAt: self.retryAt !== null && self.retryAt > self.now() ? self.retryAt : null,
    message: self.modelNote,
    cap: { reached: !cap.allowed, spentMicroUsd: cap.spentMicroUsd, capMicroUsd: cap.capMicroUsd },
    held: tasks.flatMap((task) => {
      const note = self.heldNotes.get(task.taskId);
      return note && !out.has(task.taskId) ? [{ ...ref(task), ...note }] : [];
    }),
    failed: tasks.filter((task) => failed.has(task.taskId) && !out.has(task.taskId) && !DONE.has(task.state) && !self.requeued.has(task.taskId)).map(ref),
    leftOut: tasks.filter((task) => out.has(task.taskId)).map(ref),
  };
}
