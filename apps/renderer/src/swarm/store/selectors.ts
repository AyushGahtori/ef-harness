import {
  SWARM_PHASES,
  type BoardPostKind,
  type PipelinePhase,
  type ThreadInfo,
  type ThreadStatus,
  type WorkerRole,
  type WorkerStatus,
} from "@ef-harness/shared-contracts/swarm-events.js";
import { briefTitle, readableObject } from "./words.js";
import type { BoardEntry, ActionRecord, ContextRequest, SwarmModel, TaskCompletion, TaskFailure, WorkerRecord } from "./model.js";

/** Visible words. Status is always a dot plus a word, never colour alone (spec §1, §5). */
export const PHASE_LABEL: Readonly<Record<PipelinePhase, string>> = {
  discovery: "Discovery",
  spec: "Spec",
  architecture: "Architecture",
  planning: "Plan",
  build: "Build",
};

export const WORKER_STATUS_WORD: Readonly<Record<WorkerStatus | "waiting", string>> = {
  arriving: "Arriving",
  idle: "Idle",
  working: "Working",
  waiting: "Waiting",
  done: "Done",
  error: "Failed",
  sleeping: "Sleeping",
};

export const THREAD_STATUS_WORD: Readonly<Record<ThreadStatus, string>> = {
  moving: "Moving",
  done: "Done",
  waiting: "Waiting",
  failed: "Failed",
};

export const ROLE_LABEL: Readonly<Record<WorkerRole, string>> = {
  discovery: "Discovery",
  spec: "Spec",
  architect: "Architect",
  planner: "Planner",
  builder: "Builder",
  tester: "Tester",
};

export const COORDINATOR_HANDLE = "coordinator";
export const COORDINATOR_NAME = "Inko";

export type StatusTone = "blue" | "green" | "amber" | "red" | "grey";

export function workerTone(status: WorkerStatus | "waiting"): StatusTone {
  switch (status) {
    case "working":
    case "arriving":
      return "blue";
    case "done":
      return "green";
    case "waiting":
      return "amber";
    case "error":
      return "red";
    default:
      return "grey";
  }
}

export function threadTone(status: ThreadStatus): StatusTone {
  switch (status) {
    case "moving":
      return "blue";
    case "done":
      return "green";
    case "waiting":
      return "amber";
    case "failed":
      return "red";
  }
}

/**
 * The status a worker shows. An open `waiting.on` overrides the last status (except a failure or a finished
 * worker), so a blocked worker reads "Waiting" even when the daemon reported it as working.
 */
export function displayStatus(worker: WorkerRecord): WorkerStatus | "waiting" {
  if (worker.waitingOn !== null && worker.status !== "error" && worker.status !== "done") return "waiting";
  return worker.status;
}

export type MemberBucket = "active" | "waiting" | "standingBy" | "failed";

export const BUCKET_LABEL: Readonly<Record<MemberBucket, string>> = {
  active: "ACTIVE",
  waiting: "WAITING",
  standingBy: "STANDING BY",
  failed: "FAILED",
};

export const BUCKET_ORDER: readonly MemberBucket[] = ["active", "waiting", "standingBy", "failed"];

export function bucketOf(worker: WorkerRecord): MemberBucket {
  const status = displayStatus(worker);
  if (status === "error") return "failed";
  if (status === "waiting") return "waiting";
  if (status === "working" || status === "arriving") return "active";
  return "standingBy";
}

/** Idle and sleeping workers are dimmed to 70% and show a "z" (spec §4.3). */
export function isResting(worker: WorkerRecord): boolean {
  const status = displayStatus(worker);
  return status === "idle" || status === "sleeping";
}

/** The workers the run has spawned and not removed, in first-spawn order. */
export function liveWorkers(model: SwarmModel): WorkerRecord[] {
  const out: WorkerRecord[] = [];
  for (const id of model.workerOrder) {
    const worker = model.workers[id];
    if (worker !== undefined && !worker.removed) out.push(worker);
  }
  return out;
}

export function workerById(model: SwarmModel, id: string | null): WorkerRecord | null {
  if (id === null || !Object.hasOwn(model.workers, id)) return null;
  const worker = model.workers[id];
  return worker === undefined || worker.removed ? null : worker;
}

export function actionText(action: ActionRecord | null): string | null {
  if (action === null) return null;
  const object = readableObject(action.object);
  if (action.verb === "Test" && (object === null || object === "harness check")) return "Run tests";
  if (action.verb === "Run" && object === "candidate") return "Submit its work";
  if (object !== null) return `${action.verb} ${object}`;
  return action.verb === "Think" ? "Thinking" : action.verb;
}

export function threadTitle(model: SwarmModel, threadId: string | null): string | null {
  if (threadId === null || !Object.hasOwn(model.threads, threadId)) return null;
  return model.threads[threadId]?.title ?? null;
}

/** Bold title for a worker row: the task it was briefed with, else its thread's title, else its role. */
export function workerTaskTitle(model: SwarmModel, worker: WorkerRecord): string {
  return briefTitle(model, worker.id) ?? threadTitle(model, worker.threadId) ?? ROLE_LABEL[worker.role];
}

export interface RunningRow {
  readonly worker: WorkerRecord;
  readonly title: string;
  readonly now: string | null;
}

/** Workers that are working or arriving now. */
export function runningRows(model: SwarmModel, scopeWorkerId: string | null = null): RunningRow[] {
  return liveWorkers(model)
    .filter((worker) => displayStatus(worker) === "working" || displayStatus(worker) === "arriving")
    .filter((worker) => scopeWorkerId === null || worker.id === scopeWorkerId)
    .map((worker) => ({ worker, title: workerTaskTitle(model, worker), now: actionText(worker.lastAction) }));
}

export interface TaskTotals {
  readonly done: number;
  readonly total: number;
  readonly openThreads: number;
}

/** "X of Y tasks done" comes from the thread counts the daemon sends in `thread.upserted`. */
export function taskTotals(model: SwarmModel): TaskTotals {
  let done = 0;
  let total = 0;
  let openThreads = 0;
  for (const id of model.threadOrder) {
    const thread = model.threads[id];
    if (thread === undefined) continue;
    // Planning steps are not build tasks (histories saved before this fix still carry a count for them).
    if (!(thread.id.startsWith("phase:") && thread.phase !== "build")) {
      done += thread.done;
      total += thread.total;
    }
    if (thread.status !== "done") openThreads += 1;
  }
  return { done, total, openThreads };
}

export interface ThreadRow {
  readonly thread: ThreadInfo;
  readonly statusWord: string;
  readonly tone: StatusTone;
  readonly members: readonly WorkerRecord[];
  readonly now: string | null;
}

export function threadRows(model: SwarmModel, scopeWorkerId: string | null = null): ThreadRow[] {
  const rows: ThreadRow[] = [];
  for (const id of model.threadOrder) {
    const thread = model.threads[id];
    if (thread === undefined) continue;
    const members = liveWorkers(model).filter((worker) => worker.threadId === thread.id);
    if (scopeWorkerId !== null && !members.some((worker) => worker.id === scopeWorkerId)) continue;
    const working = members.find((worker) => displayStatus(worker) === "working");
    rows.push({
      thread,
      statusWord: THREAD_STATUS_WORD[thread.status],
      tone: threadTone(thread.status),
      members,
      now: actionText(working?.lastAction ?? null),
    });
  }
  return rows;
}

export function memberBuckets(model: SwarmModel, query = ""): Readonly<Record<MemberBucket, WorkerRecord[]>> {
  const buckets: Record<MemberBucket, WorkerRecord[]> = { active: [], waiting: [], standingBy: [], failed: [] };
  const needle = query.trim().toLowerCase();
  for (const worker of liveWorkers(model)) {
    if (needle.length > 0 && !matchesMember(model, worker, needle)) continue;
    buckets[bucketOf(worker)].push(worker);
  }
  return buckets;
}

function matchesMember(model: SwarmModel, worker: WorkerRecord, needle: string): boolean {
  const haystack = [
    worker.handle,
    ROLE_LABEL[worker.role],
    worker.model,
    workerTaskTitle(model, worker),
    actionText(worker.lastAction) ?? "",
  ];
  return haystack.some((text) => text.toLowerCase().includes(needle));
}

export interface CoordinatorView {
  readonly handle: string;
  readonly name: string;
  /** The coordinator's latest board post, or the goal when there is none yet. */
  readonly instruction: string | null;
  readonly instructionAt: number | null;
}

export function coordinatorView(model: SwarmModel): CoordinatorView {
  for (let index = model.board.length - 1; index >= 0; index -= 1) {
    const entry = model.board[index];
    if (entry !== undefined && entry.from === COORDINATOR_HANDLE) {
      return { handle: COORDINATOR_HANDLE, name: COORDINATOR_NAME, instruction: entry.body, instructionAt: entry.at };
    }
  }
  return {
    handle: COORDINATOR_HANDLE,
    name: COORDINATOR_NAME,
    instruction: model.goal?.summary ?? null,
    instructionAt: null,
  };
}

export interface BoardFilter {
  /** A board handle (a sender or a recipient), or "all". */
  readonly member: string | "all";
  readonly kind: BoardPostKind | "all";
  readonly phase: PipelinePhase | "all";
  readonly search: string;
}

export const ALL_BOARD_FILTER: BoardFilter = { member: "all", kind: "all", phase: "all", search: "" };

/** Board posts in chronological order (oldest first), filtered. */
export function boardFeed(model: SwarmModel, filter: BoardFilter = ALL_BOARD_FILTER): BoardEntry[] {
  const needle = filter.search.trim().toLowerCase();
  return model.board.filter((entry) => {
    if (filter.member !== "all" && entry.from !== filter.member && !entry.to.includes(filter.member)) return false;
    if (filter.kind !== "all" && entry.kind !== filter.kind) return false;
    if (filter.phase !== "all" && entry.phase !== filter.phase) return false;
    if (needle.length === 0) return true;
    return [entry.body, entry.from, entry.to.join(" ")].some((text) => text.toLowerCase().includes(needle));
  });
}

/** Every handle that appears on the board, for the member filter. */
export function boardHandles(model: SwarmModel): string[] {
  const handles = new Set<string>();
  for (const entry of model.board) {
    handles.add(entry.from);
    for (const to of entry.to) handles.add(to);
  }
  return [...handles].sort((a, b) => a.localeCompare(b));
}

export type PipelineStepState = "done" | "current" | "upcoming";

export interface PipelineStep {
  readonly phase: PipelinePhase;
  readonly label: string;
  readonly state: PipelineStepState;
}

export interface PipelineView {
  readonly steps: readonly PipelineStep[];
  /** The phase in progress, or null once every phase is done. */
  readonly currentPhase: PipelinePhase | null;
  readonly complete: boolean;
}

export function pipelineView(model: SwarmModel): PipelineView {
  const open = SWARM_PHASES.find((phase) => !Object.hasOwn(model.phasesDone, phase)) ?? null;
  const steps = SWARM_PHASES.map((phase): PipelineStep => {
    const done = Object.hasOwn(model.phasesDone, phase);
    const state: PipelineStepState = done ? "done" : phase === open ? "current" : "upcoming";
    return { phase, label: PHASE_LABEL[phase], state };
  });
  return { steps, currentPhase: open, complete: open === null };
}

export type BudgetLevel = "ok" | "amber" | "red";

export interface BudgetView {
  readonly level: BudgetLevel;
  readonly usedUsd: number;
  /** null when the run has no limit. */
  readonly limitUsd: number | null;
  /** used / limit, or null without a limit. */
  readonly ratio: number | null;
  readonly tokens: number;
}

/**
 * Warning states (spec §4.5, §3.6, coordinator brief): amber from 80% of the limit, red at 100% (reached or exceeded).
 * A limit of 0 means no limit, which is always "ok" with no ratio.
 */
export function budgetView(model: SwarmModel): BudgetView {
  const budget = model.budget;
  if (budget === null || budget.limitUsd === null || budget.limitUsd <= 0) {
    return {
      level: "ok",
      usedUsd: budget?.usedUsd ?? 0,
      limitUsd: null,
      ratio: null,
      tokens: budget?.tokens ?? 0,
    };
  }
  const ratio = budget.usedUsd / budget.limitUsd;
  const level: BudgetLevel =
    ratio + RATIO_EPSILON >= BUDGET_RED_RATIO ? "red" : ratio + RATIO_EPSILON >= BUDGET_AMBER_RATIO ? "amber" : "ok";
  return { level, usedUsd: budget.usedUsd, limitUsd: budget.limitUsd, ratio, tokens: budget.tokens };
}

/**
 * The whole percent a ratio has reached. The epsilon keeps binary floating point from losing a percent: 57 of 100 is
 * 0.57, and 0.57 times 100 is 56.99999999999999.
 */
export function budgetPercent(ratio: number): number {
  return Math.floor((ratio + RATIO_EPSILON) * 100);
}

export const BUDGET_AMBER_RATIO = 0.8;
export const BUDGET_RED_RATIO = 1;
/** Ratios this close to a threshold count as on it, so 2.4 of 3 (0.7999999999999999) is the 80% warning. */
const RATIO_EPSILON = 1e-9;

export function contextFill(model: SwarmModel): number {
  return model.context?.fill ?? 0;
}

export interface MemberDetail {
  readonly worker: WorkerRecord;
  /** Completed and failed tasks for this worker, newest first. */
  readonly tasks: readonly { readonly kind: "completed" | "failed"; readonly taskId: string; readonly text: string; readonly at: number }[];
  /** The last actions, newest first, capped by the reducer at 20. */
  readonly actions: readonly ActionRecord[];
  readonly handoffs: number;
}

export function memberDetail(model: SwarmModel, id: string): MemberDetail | null {
  const worker = workerById(model, id);
  if (worker === null) return null;
  const tasks: MemberDetail["tasks"][number][] = [];
  for (const done of model.completed) {
    if (done.workerId === id) tasks.push({ kind: "completed", taskId: done.taskId, text: done.summary, at: done.at });
  }
  for (const failed of model.failures) {
    if (failed.workerId === id) tasks.push({ kind: "failed", taskId: failed.taskId, text: failed.error, at: failed.at });
  }
  tasks.sort((a, b) => b.at - a.at);
  return {
    worker,
    tasks,
    actions: [...worker.actions].reverse(),
    handoffs: model.handoffs.filter((handoff) => handoff.workerId === id).length,
  };
}

/** Task completions and failures in arrival order, optionally limited to one worker. */
export function tasksDone(model: SwarmModel, scopeWorkerId: string | null = null): TaskCompletion[] {
  return model.completed.filter((done) => scopeWorkerId === null || done.workerId === scopeWorkerId);
}

export function failuresFor(model: SwarmModel): TaskFailure[] {
  return [...model.failures];
}

/** The spinner, the "Running" count, and the header pill all read this. */
export function runningCount(model: SwarmModel): number {
  return liveWorkers(model).filter((worker) => {
    const status = displayStatus(worker);
    return status === "working" || status === "arriving";
  }).length;
}

export function roleOf(role: WorkerRole): string {
  return ROLE_LABEL[role];
}

/** Context requests still waiting for their hand-off, oldest first. */
export function openContextRequests(model: SwarmModel): ContextRequest[] {
  return model.contextRequests.filter((request) => request.status === "open");
}

/** The newest open context request from one worker. The hand-off bubble shows its topic as "need: <topic>". */
export function openContextRequestFor(model: SwarmModel, workerId: string): ContextRequest | null {
  for (let index = model.contextRequests.length - 1; index >= 0; index -= 1) {
    const request = model.contextRequests[index];
    if (request !== undefined && request.requester === workerId && request.status === "open") return request;
  }
  return null;
}
