/**
 * Pure input bridge from SwarmState (store truth) to the Reef SceneDirector.
 * Reads selectors/models without mutation and emits delta Cues only when live (not hydrating).
 */
import {
  SWARM_PHASES,
  type ActionVerb,
  type BoardPostKind,
  type ContextKind,
  type PipelinePhase,
  type WorkerId,
  type WorkerRole,
} from "@ef-harness/shared-contracts/swarm-events.js";
import type { Mood } from "../../mood/moodEngine.js";
import type { BudgetState, SwarmModel, WorkerRecord } from "../../store/model.js";
import {
  budgetView,
  contextFill,
  openContextRequestFor,
  displayStatus,
  liveWorkers,
  taskTotals,
  workerTaskTitle,
  type BudgetLevel,
} from "../../store/selectors.js";
import type { ConnectionState, SwarmState } from "../../store/swarmStore.js";
import type { GlowName } from "../atlas/catalog.js";
import type { TruthPhase } from "./workerPhase.js";

export interface TruthWorker {
  readonly id: WorkerId;
  readonly handle: string;
  readonly hueSlot: number;
  readonly role: WorkerRole;
  readonly status: TruthPhase;
  readonly statusAt: number;
  readonly actionVerb: ActionVerb | null;
  readonly actionObject: string | null;
  readonly actionSeq: number;
  readonly taskTitle: string;
  readonly waitingOn: WorkerId | "user" | null;
  readonly order: number;
}

export interface TruthScene {
  readonly workers: readonly TruthWorker[];
  readonly mood: Mood;
  readonly fill: number;
  readonly openTasks: number;
  readonly questionsPending: number;
  readonly hydrating: boolean;
  readonly connection: ConnectionState;
  readonly selectedWorkerId: string | null;
  readonly budgetLevel: BudgetLevel;
  readonly budgetRatio: number | null;
  /** Cumulative tokens from budget.updated. The director turns the change over a window into the arc load. */
  readonly tokens: number;
  readonly glow: GlowName;
}

export type Cue =
  | {
      readonly kind: "handoff";
      readonly workerId: WorkerId;
      readonly requestId: string;
      readonly contextKind: ContextKind;
      readonly seq: number;
    }
  | {
      readonly kind: "action";
      readonly workerId: WorkerId;
      readonly verb: ActionVerb;
      readonly object: string;
      readonly seq: number;
    }
  | {
      readonly kind: "board";
      readonly from: string;
      readonly to: readonly string[];
      readonly postKind: BoardPostKind;
      readonly seq: number;
    }
  | { readonly kind: "taskDone"; readonly workerId: WorkerId; readonly seq: number }
  /** A new open context request from a worker. The topic is the request's own topic (openContextRequestFor). */
  | { readonly kind: "request"; readonly workerId: WorkerId; readonly topic: string; readonly seq: number }
  | { readonly kind: "taskFailed"; readonly workerId: WorkerId; readonly retrying: boolean; readonly seq: number }
  | { readonly kind: "phaseDone"; readonly phase: PipelinePhase; readonly seq: number }
  | { readonly kind: "question"; readonly seq: number }
  | { readonly kind: "budget"; readonly seq: number }
  | { readonly kind: "waiting"; readonly workerId: WorkerId; readonly on: WorkerId | "user"; readonly seq: number };

export interface FrameInput {
  readonly hydrate: boolean;
  readonly truth: TruthScene;
  readonly cues: readonly Cue[];
  readonly eventCount: number;
}

/** Maps a Head mood to the Context Bottle's glow colour (spec §3.4). */
export function glowForMood(mood: Mood): GlowName {
  switch (mood) {
    case "angry":
      return "red";
    case "joyful":
    case "proud":
    case "happy":
      return "gold";
    case "sleepy":
      return "dim";
    case "sad":
    case "curious":
    case "worried":
    case "focused":
    case "neutral":
      return "blue";
  }
}

/** Derives immutable scene truth and live delta cues from consecutive store states. */
export function deriveFrameInput(prev: SwarmState | null, next: SwarmState): FrameInput {
  const hydrate =
    prev === null ||
    next.ui.hydrating ||
    prev.model.projectId !== next.model.projectId ||
    prev.ui.projectId !== next.ui.projectId ||
    next.model.lastSeq < prev.model.lastSeq;

  const eventCount = prev === null ? 0 : Math.max(0, next.model.appliedCount - prev.model.appliedCount);
  const truth = buildTruthScene(next);
  const cues: readonly Cue[] = hydrate || prev === null ? [] : collectCues(prev.model, next.model);

  return { hydrate, truth, cues, eventCount };
}

function buildTruthScene(state: SwarmState): TruthScene {
  const { model, ui } = state;
  const totals = taskTotals(model);
  const budget = budgetView(model);
  const mood = ui.mood.mood;

  return {
    workers: liveWorkers(model).map((worker) => toTruthWorker(model, worker)),
    mood,
    fill: clampUnit(contextFill(model)),
    openTasks: Math.max(0, totals.total - totals.done),
    questionsPending: model.questions.length,
    hydrating: ui.hydrating,
    connection: ui.connection,
    selectedWorkerId: ui.selectedWorkerId,
    budgetLevel: budget.level,
    budgetRatio: budget.ratio,
    tokens: budget.tokens,
    glow: glowForMood(mood),
  };
}

function toTruthWorker(model: SwarmModel, worker: WorkerRecord): TruthWorker {
  return {
    id: worker.id,
    handle: worker.handle,
    hueSlot: worker.hueSlot,
    role: worker.role,
    status: displayStatus(worker),
    statusAt: worker.statusAt,
    actionVerb: worker.lastAction?.verb ?? null,
    actionObject: worker.lastAction?.object ?? null,
    actionSeq: worker.lastAction?.seq ?? 0,
    taskTitle: workerTaskTitle(model, worker),
    waitingOn: worker.waitingOn?.on ?? null,
    order: worker.order,
  };
}

/**
 * Known limits of store-derived cues (the store keeps no envelope seq for these, so they are approximate):
 *   - waiting, phaseDone, and budget are stamped with next.lastSeq, so their order inside one batch is approximate;
 *   - history caps (actions 20, handoffs 50) and a worker removed in the same batch can drop older cues.
 *   - a request cue is emitted once per new open context request (contextRequests, via openContextRequestFor). Its
 *     seq is the request's own seq, so it is exact.
 */
function collectCues(prev: SwarmModel, next: SwarmModel): Cue[] {
  const prevSeq = prev.lastSeq;
  if (next.lastSeq <= prevSeq) return [];

  const cues: Cue[] = [];

  for (const handoff of next.handoffs) {
    if (handoff.seq > prevSeq) {
      cues.push({
        kind: "handoff",
        workerId: handoff.workerId,
        requestId: handoff.requestId,
        contextKind: handoff.kind,
        seq: handoff.seq,
      });
    }
  }

  for (const worker of liveWorkers(next)) {
    for (const action of worker.actions) {
      if (action.seq > prevSeq) {
        cues.push({
          kind: "action",
          workerId: worker.id,
          verb: action.verb,
          object: action.object,
          seq: action.seq,
        });
      }
    }
    const open = openContextRequestFor(next, worker.id);
    if (open !== null && open.seq > prevSeq) {
      cues.push({ kind: "request", workerId: worker.id, topic: open.topic, seq: open.seq });
    }
    if (worker.waitingOn !== null && waitingChanged(prev.workers[worker.id]?.waitingOn, worker.waitingOn)) {
      cues.push({
        kind: "waiting",
        workerId: worker.id,
        on: worker.waitingOn.on,
        seq: next.lastSeq,
      });
    }
  }

  for (const entry of next.board) {
    if (entry.envelopeSeq > prevSeq) {
      cues.push({
        kind: "board",
        from: entry.from,
        to: [...entry.to],
        postKind: entry.kind,
        seq: entry.envelopeSeq,
      });
    }
  }

  for (const done of next.completed) {
    if (done.seq > prevSeq) {
      cues.push({ kind: "taskDone", workerId: done.workerId, seq: done.seq });
    }
  }

  for (const failed of next.failures) {
    if (failed.seq > prevSeq) {
      cues.push({ kind: "taskFailed", workerId: failed.workerId, retrying: failed.retrying, seq: failed.seq });
    }
  }

  for (const phase of SWARM_PHASES) {
    if (!Object.hasOwn(prev.phasesDone, phase) && Object.hasOwn(next.phasesDone, phase)) {
      cues.push({ kind: "phaseDone", phase, seq: next.lastSeq });
    }
  }

  for (const question of next.questions) {
    if (question.seq > prevSeq) {
      cues.push({ kind: "question", seq: question.seq });
    }
  }

  if (next.budget !== null && budgetChanged(prev.budget, next.budget)) {
    cues.push({ kind: "budget", seq: next.lastSeq });
  }

  cues.sort((a, b) => a.seq - b.seq);
  return cues;
}

function waitingChanged(
  prevWaiting: WorkerRecord["waitingOn"] | undefined,
  nextWaiting: NonNullable<WorkerRecord["waitingOn"]>,
): boolean {
  if (prevWaiting === undefined || prevWaiting === null) return true;
  return (
    prevWaiting.on !== nextWaiting.on ||
    prevWaiting.reason !== nextWaiting.reason ||
    prevWaiting.at !== nextWaiting.at
  );
}

function budgetChanged(prevBudget: BudgetState | null, nextBudget: BudgetState): boolean {
  if (prevBudget === null) return true;
  return (
    prevBudget.at !== nextBudget.at ||
    prevBudget.usedUsd !== nextBudget.usedUsd ||
    prevBudget.limitUsd !== nextBudget.limitUsd ||
    prevBudget.tokens !== nextBudget.tokens
  );
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
