import { cleanHandle, looksLikeId } from "./words.js";
import {
  SWARM_EVENT_TYPES,
  SWARM_PHASES,
  type PipelinePhase,
  type SwarmEvent,
  type WorkerId,
} from "@ef-harness/shared-contracts/swarm-events.js";
import {
  ACTION_HISTORY_LIMIT,
  BUDGET_HISTORY_LIMIT,
  HANDOFF_LIMIT,
  PENDING_LIMIT,
  isOpaqueEnvelope,
  type BoardEntry,
  type ReducibleEnvelope,
  type SwarmModel,
  type TaskState,
  type WorkerRecord,
} from "./model.js";

/**
 * Pure reducer over the Reef event log: `reduce(model, envelope) -> model` (spec §6.1, §12).
 *
 * Rules, in order:
 *  - An envelope for another project, or with a malformed seq, is ignored and returns the same object.
 *  - `seq <= lastSeq` is a duplicate or an old event. It is ignored and returns the same object, so
 *    repeated delivery is idempotent.
 *  - `seq > lastSeq + 1` is a gap. The envelope is held in `pending` and `needsBackfill` is set. Nothing
 *    past the gap is applied yet, so the state never depends on arrival order.
 *  - `seq == lastSeq + 1` is applied, then any `pending` envelopes that are now contiguous drain in order.
 *  - Unknown `t` (or an opaque envelope from the decoder) consumes its seq and is counted, never thrown.
 *
 * The input is never mutated (tests freeze it and check it is unchanged).
 */
export function reduce(model: SwarmModel, envelope: ReducibleEnvelope): SwarmModel {
  if (!isWellFormed(envelope)) return model;
  if (envelope.projectId !== model.projectId) return model;
  if (envelope.seq <= model.lastSeq) return model;
  if (envelope.seq > model.lastSeq + 1) return buffer(model, envelope);
  return drain(applyNext(model, envelope));
}

/**
 * Closes every open gap by treating the missing seqs as absent from the log. Called only after a backfill
 * page ended with `hasMore = false`, when the server holds no rows in those gaps.
 */
export function closeGaps(model: SwarmModel): SwarmModel {
  let current = model;
  while (current.pending.length > 0) {
    const first = current.pending[0];
    if (first === undefined) break;
    current = drain({ ...current, lastSeq: first.seq - 1 });
  }
  return current;
}

function isWellFormed(envelope: ReducibleEnvelope): boolean {
  if (typeof envelope !== "object" || envelope === null) return false;
  if (!Number.isSafeInteger(envelope.seq) || envelope.seq <= 0) return false;
  if (typeof envelope.projectId !== "string") return false;
  if (isOpaqueEnvelope(envelope)) return typeof envelope.t === "string";
  const event = (envelope as { readonly event?: unknown }).event;
  return typeof event === "object" && event !== null && typeof (event as { t?: unknown }).t === "string";
}

function buffer(model: SwarmModel, envelope: ReducibleEnvelope): SwarmModel {
  if (model.pending.some((held) => held.seq === envelope.seq)) return model;
  let pending = [...model.pending, envelope].sort((a, b) => a.seq - b.seq);
  // Keep the envelopes nearest the cursor. Anything dropped comes back from the next backfill page.
  if (pending.length > PENDING_LIMIT) pending = pending.slice(0, PENDING_LIMIT);
  return { ...model, pending, needsBackfill: true };
}

function drain(model: SwarmModel): SwarmModel {
  let current = model;
  const pending = [...model.pending];
  while (pending.length > 0) {
    const head = pending[0];
    if (head === undefined) break;
    if (head.seq <= current.lastSeq) {
      pending.shift();
      continue;
    }
    if (head.seq !== current.lastSeq + 1) break;
    pending.shift();
    current = applyNext(current, head);
  }
  return { ...current, pending, needsBackfill: pending.length > 0 };
}

function applyNext(model: SwarmModel, envelope: ReducibleEnvelope): SwarmModel {
  const advanced: SwarmModel = { ...model, lastSeq: envelope.seq };
  if (isOpaqueEnvelope(envelope)) return { ...advanced, unknownCount: advanced.unknownCount + 1 };
  const event = envelope.event;
  if (!(SWARM_EVENT_TYPES as readonly string[]).includes(event.t)) {
    return { ...advanced, unknownCount: advanced.unknownCount + 1 };
  }
  const next = applyKnown(advanced, envelope.seq, event);
  return { ...next, appliedCount: next.appliedCount + 1, lastEventAt: event.at };
}

function applyKnown(model: SwarmModel, seq: number, event: SwarmEvent): SwarmModel {
  switch (event.t) {
    case "swarm.started":
      return {
        ...model,
        goal: { title: event.goal.title, summary: event.goal.summary },
        phases: event.phases.map((phase) => ({ phase: phase.phase, title: phase.title })),
      };

    case "thread.upserted": {
      const id = event.thread.id;
      const known = Object.hasOwn(model.threads, id);
      return {
        ...model,
        threads: { ...model.threads, [id]: event.thread },
        threadOrder: known ? model.threadOrder : [...model.threadOrder, id],
      };
    }

    case "worker.spawned":
      return spawnWorker(model, event.worker, event.at);

    case "worker.status":
      return updateWorker(model, event.id, (worker) => ({
        ...worker,
        status: event.status,
        statusAt: event.at,
        waitingOn: event.status === "waiting" ? worker.waitingOn : null,
      }));

    case "worker.action":
      return updateWorker(model, event.id, (worker) => {
        const action = { seq, at: event.at, verb: event.verb, object: event.object };
        return {
          ...worker,
          lastAction: action,
          actions: [...worker.actions, action].slice(-ACTION_HISTORY_LIMIT),
        };
      });

    case "context.request":
      return recordContextRequest(model, seq, event.at, event.id, event.requestId, event.topic);

    case "context.deliver": {
      const orphaned = noteWorkerRef(model, event.id);
      if (orphaned.orphanCount !== model.orphanCount) return orphaned;
      return {
        ...model,
        handoffs: [
          ...model.handoffs,
          { seq, at: event.at, workerId: event.id, requestId: event.requestId, kind: event.kind, itemIds: event.itemIds },
        ].slice(-HANDOFF_LIMIT),
        contextRequests: model.contextRequests.map((request) =>
          request.requestId === event.requestId && request.status === "open"
            ? { ...request, status: "delivered" as const }
            : request,
        ),
      };
    }

    case "context.updated":
      return {
        ...model,
        context: { fill: clampUnit(event.fill), items: event.items, at: event.at },
      };

    case "board.post": {
      const post = event.post;
      const entry: BoardEntry = {
        seq: post.seq,
        envelopeSeq: seq,
        at: event.at,
        from: post.from,
        to: post.to,
        body: post.body,
        kind: post.kind,
        phase: currentPhase(model),
      };
      return {
        ...model,
        board: [...model.board, entry],
        // An answer resolves the questions that were pending when it landed.
        questions: post.kind === "answer" ? [] : model.questions,
      };
    }

    case "task.completed": {
      const orphaned = noteWorkerRef(model, event.id);
      return {
        ...orphaned,
        taskStates: withTaskState(orphaned.taskStates, event.taskId, "completed"),
        completed: [
          ...orphaned.completed,
          { seq, at: event.at, workerId: event.id, taskId: event.taskId, summary: event.summary },
        ],
        lastTaskCompletedAt: event.at,
      };
    }

    case "task.failed": {
      const orphaned = noteWorkerRef(model, event.id);
      const state: TaskState = event.retrying ? "retrying" : "failed";
      return {
        ...orphaned,
        taskStates: withTaskState(orphaned.taskStates, event.taskId, state),
        failures: [
          ...orphaned.failures,
          { seq, at: event.at, workerId: event.id, taskId: event.taskId, error: event.error, retrying: event.retrying },
        ],
      };
    }

    case "waiting.on":
      return updateWorker(model, event.id, (worker) => ({
        ...worker,
        waitingOn: { on: event.on, reason: event.reason, at: event.at },
      }));

    case "phase.completed": {
      if (Object.hasOwn(model.phasesDone, event.phase)) return model;
      return {
        ...model,
        phasesDone: { ...model.phasesDone, [event.phase]: event.at },
        lastPhaseAt: event.at,
      };
    }

    case "budget.updated":
      return {
        ...model,
        budget: {
          usedUsd: event.usedUsd,
          limitUsd: event.limitUsd > 0 ? event.limitUsd : null,
          tokens: event.tokens,
          at: event.at,
        },
        budgetHistory: [
          ...model.budgetHistory,
          { seq, at: event.at, usedUsd: event.usedUsd, tokens: event.tokens },
        ].slice(-BUDGET_HISTORY_LIMIT),
      };

    case "question.pending": {
      if (model.questions.some((question) => question.questionId === event.questionId)) return model;
      return {
        ...model,
        questions: [...model.questions, { seq, questionId: event.questionId, text: event.text, at: event.at }],
      };
    }

    case "worker.removed":
      return updateWorker(model, event.id, (worker) => ({ ...worker, removed: true, waitingOn: null }));
  }
}

function spawnWorker(model: SwarmModel, info: Extract<SwarmEvent, { t: "worker.spawned" }>["worker"], at: number): SwarmModel {
  const existing = Object.hasOwn(model.workers, info.id) ? model.workers[info.id] : undefined;
  if (existing !== undefined && !existing.removed) {
    // A repeated spawn refreshes the identity fields and keeps status and history.
    return {
      ...model,
      workers: {
        ...model.workers,
        [info.id]: {
          ...existing,
          // An id-like handle keeps the name it was given at the first spawn.
          handle: looksLikeId(info.handle.replace(/^@+/, "")) ? existing.handle : info.handle.replace(/^@+/, ""),
          hueSlot: info.hueSlot,
          role: info.role,
          model: info.model,
          threadId: info.threadId,
        },
      },
    };
  }
  // A respawn after removal starts a fresh record in the same roster position.
  const record: WorkerRecord = {
    id: info.id,
    handle: cleanHandle(model, info.handle, info.role),
    hueSlot: info.hueSlot,
    role: info.role,
    model: info.model,
    threadId: info.threadId,
    order: existing?.order ?? model.workerOrder.length,
    status: "arriving",
    statusAt: at,
    lastAction: null,
    actions: [],
    waitingOn: null,
    removed: false,
  };
  return {
    ...model,
    workers: { ...model.workers, [info.id]: record },
    workerOrder: existing === undefined ? [...model.workerOrder, info.id] : model.workerOrder,
  };
}

/**
 * Applies a worker-scoped change. An unknown worker is counted as an orphan and otherwise ignored. A removed
 * worker is ignored quietly, because late events for a worker that has left are expected.
 */
function updateWorker(model: SwarmModel, id: WorkerId, update: (worker: WorkerRecord) => WorkerRecord): SwarmModel {
  if (!Object.hasOwn(model.workers, id)) return { ...model, orphanCount: model.orphanCount + 1 };
  const worker = model.workers[id];
  if (worker === undefined || worker.removed) return model;
  return { ...model, workers: { ...model.workers, [id]: update(worker) } };
}

/**
 * Stores an open context request from a known worker. An unknown requester is counted as an orphan and not stored,
 * the same as a hand-off from that worker. A repeated request id is ignored.
 */
function recordContextRequest(
  model: SwarmModel,
  seq: number,
  at: number,
  requester: WorkerId,
  requestId: string,
  topic: string,
): SwarmModel {
  const noted = noteWorkerRef(model, requester);
  if (noted.orphanCount !== model.orphanCount) return noted;
  if (model.contextRequests.some((request) => request.requestId === requestId)) return model;
  return {
    ...model,
    contextRequests: [...model.contextRequests, { seq, at, requester, requestId, topic, status: "open" as const }].slice(
      -HANDOFF_LIMIT,
    ),
  };
}

/** Records that an event named a worker, without changing that worker. Counts an orphan when the worker is unknown. */
function noteWorkerRef(model: SwarmModel, id: WorkerId): SwarmModel {
  return Object.hasOwn(model.workers, id) ? model : { ...model, orphanCount: model.orphanCount + 1 };
}

function withTaskState(states: Readonly<Record<string, TaskState>>, taskId: string, state: TaskState): Record<string, TaskState> {
  return { ...states, [taskId]: state };
}

/** The first pipeline phase not yet completed. Once all are done the run is in its last phase. */
export function currentPhase(model: SwarmModel): PipelinePhase {
  const open = SWARM_PHASES.find((phase) => !Object.hasOwn(model.phasesDone, phase));
  return open ?? SWARM_PHASES[SWARM_PHASES.length - 1] ?? "build";
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
