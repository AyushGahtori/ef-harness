import type {
  ActionVerb,
  BoardPostKind,
  ContextItemSummary,
  ContextKind,
  PhaseInfo,
  PipelinePhase,
  SwarmEventEnvelope,
  ThreadId,
  ThreadInfo,
  WorkerId,
  WorkerRole,
  WorkerStatus,
} from "@ef-harness/shared-contracts";

/** Recent actions kept per worker for the member drawer (spec §4.3: "last 20 actions"). */
export const ACTION_HISTORY_LIMIT = 20;
/** Context handoffs kept for the Context tab (Wave 4 reads them). */
export const HANDOFF_LIMIT = 50;
/** Out-of-order envelopes held while waiting for a gap to fill. Beyond this the newest are dropped and backfill refetches them. */
export const PENDING_LIMIT = 1_000;

export type TaskState = "completed" | "failed" | "retrying";

/**
 * An event the contract decoder could not read (unknown `t`, or a row that fails validation). It still
 * consumes its `seq`, so the cursor moves past it and the reader never stalls on a newer event type.
 */
export interface OpaqueSwarmEnvelope {
  readonly seq: number;
  readonly projectId: string;
  readonly opaque: true;
  readonly t: string;
}

export type ReducibleEnvelope = SwarmEventEnvelope | OpaqueSwarmEnvelope;

export interface ActionRecord {
  readonly seq: number;
  readonly at: number;
  readonly verb: ActionVerb;
  readonly object: string;
}

export interface WorkerRecord {
  readonly id: WorkerId;
  readonly handle: string;
  readonly hueSlot: number;
  readonly role: WorkerRole;
  readonly model: string;
  readonly threadId: ThreadId | null;
  /** First-spawn order. The team roster and the member sections keep this order. */
  readonly order: number;
  readonly status: WorkerStatus;
  readonly statusAt: number;
  readonly lastAction: ActionRecord | null;
  readonly actions: readonly ActionRecord[];
  readonly waitingOn: { readonly on: WorkerId | "user"; readonly reason: string; readonly at: number } | null;
  readonly removed: boolean;
}

export interface BoardEntry {
  /** The post's own sequence number (`BoardPost.seq`), shown as `#n`. */
  readonly seq: number;
  /** The envelope seq that carried it. */
  readonly envelopeSeq: number;
  readonly at: number;
  readonly from: string;
  readonly to: readonly string[];
  readonly body: string;
  readonly kind: BoardPostKind;
  /** The pipeline phase in effect when the post was made (derived; the contract does not carry it). */
  readonly phase: PipelinePhase;
}

export interface TaskCompletion {
  readonly seq: number;
  readonly at: number;
  readonly workerId: WorkerId;
  readonly taskId: string;
  readonly summary: string;
}

export interface TaskFailure {
  readonly seq: number;
  readonly at: number;
  readonly workerId: WorkerId;
  readonly taskId: string;
  readonly error: string;
  readonly retrying: boolean;
}

export interface PendingQuestion {
  readonly seq: number;
  readonly questionId: string;
  readonly text: string;
  readonly at: number;
}

export interface BudgetState {
  readonly usedUsd: number;
  /** null = no limit (the contract sends 0 for "no limit"). */
  readonly limitUsd: number | null;
  readonly tokens: number;
  readonly at: number;
}

/** One `budget.updated` as the sparkline sees it. */
export interface BudgetSample {
  readonly seq: number;
  readonly at: number;
  readonly usedUsd: number;
  readonly tokens: number;
}

/** Budget samples kept for the tokens sparkline. The newest are kept. */
export const BUDGET_HISTORY_LIMIT = 240;

export interface ContextState {
  /** 0..1, the share of the knowledge budget filled. */
  readonly fill: number;
  readonly items: readonly ContextItemSummary[];
  readonly at: number;
}

export interface ContextHandoff {
  readonly seq: number;
  readonly at: number;
  readonly workerId: WorkerId;
  readonly requestId: string;
  readonly kind: ContextKind;
  readonly itemIds: readonly string[];
}

/** `open` until a `context.deliver` with the same request id lands, then `delivered`. */
export type ContextRequestStatus = "open" | "delivered";

/** A worker asking the bottle for context on a topic. The hand-off bubble reads it as "need: <topic>". */
export interface ContextRequest {
  readonly seq: number;
  readonly at: number;
  /** The worker that asked (`context.request.id`). */
  readonly requester: WorkerId;
  readonly requestId: string;
  readonly topic: string;
  readonly status: ContextRequestStatus;
}

export interface GoalInfo {
  readonly title: string;
  readonly summary: string;
}

/**
 * The whole run as the panel sees it. Immutable: `reduce` returns a new object and never edits its input.
 * Field names mirror the contract where they exist. Derived views live in `selectors.ts`.
 */
export interface SwarmModel {
  readonly projectId: string | null;
  /** Highest seq applied, or consumed as a gap or unreadable row. The contiguous cursor. */
  readonly lastSeq: number;
  /** Envelopes received ahead of a gap, sorted by seq, applied once the gap fills. */
  readonly pending: readonly ReducibleEnvelope[];
  /** True while a gap is open (`pending` is non-empty). The source reacts by backfilling from `lastSeq`. */
  readonly needsBackfill: boolean;
  /** Known events applied. Zero means the empty state (Head curious). */
  readonly appliedCount: number;
  /** Events skipped because the decoder could not read them (unknown `t`, invalid row). */
  readonly unknownCount: number;
  /** Worker-scoped events that named a worker the run never spawned. */
  readonly orphanCount: number;
  readonly goal: GoalInfo | null;
  readonly phases: readonly PhaseInfo[];
  readonly threads: Readonly<Record<ThreadId, ThreadInfo>>;
  readonly threadOrder: readonly ThreadId[];
  readonly workers: Readonly<Record<WorkerId, WorkerRecord>>;
  readonly workerOrder: readonly WorkerId[];
  readonly board: readonly BoardEntry[];
  readonly completed: readonly TaskCompletion[];
  readonly failures: readonly TaskFailure[];
  readonly taskStates: Readonly<Record<string, TaskState>>;
  /** First completion time per pipeline phase. */
  readonly phasesDone: Readonly<Partial<Record<PipelinePhase, number>>>;
  /** Wall-clock `at` of the newest known event. */
  readonly lastEventAt: number | null;
  readonly lastPhaseAt: number | null;
  readonly lastTaskCompletedAt: number | null;
  readonly questions: readonly PendingQuestion[];
  readonly budget: BudgetState | null;
  /** Budget samples, oldest first, capped at BUDGET_HISTORY_LIMIT. Feeds the tokens sparkline. */
  readonly budgetHistory: readonly BudgetSample[];
  readonly context: ContextState | null;
  readonly handoffs: readonly ContextHandoff[];
  /** Context requests, oldest first, capped at HANDOFF_LIMIT. Each is marked delivered when its hand-off lands. */
  readonly contextRequests: readonly ContextRequest[];
}

export function createSwarmModel(projectId: string | null): SwarmModel {
  return Object.freeze({
    projectId,
    lastSeq: 0,
    pending: Object.freeze([]),
    needsBackfill: false,
    appliedCount: 0,
    unknownCount: 0,
    orphanCount: 0,
    goal: null,
    phases: Object.freeze([]),
    threads: Object.freeze({}),
    threadOrder: Object.freeze([]),
    workers: Object.freeze({}),
    workerOrder: Object.freeze([]),
    board: Object.freeze([]),
    completed: Object.freeze([]),
    failures: Object.freeze([]),
    taskStates: Object.freeze({}),
    phasesDone: Object.freeze({}),
    lastEventAt: null,
    lastPhaseAt: null,
    lastTaskCompletedAt: null,
    questions: Object.freeze([]),
    budget: null,
    budgetHistory: Object.freeze([]),
    context: null,
    handoffs: Object.freeze([]),
    contextRequests: Object.freeze([]),
  });
}

export function isOpaqueEnvelope(envelope: ReducibleEnvelope): envelope is OpaqueSwarmEnvelope {
  return (envelope as { readonly opaque?: unknown }).opaque === true;
}
