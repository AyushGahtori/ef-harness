import type {
  ContextItemSummary,
  ContextReadiness,
  PipelinePhase,
  SwarmEvent,
  ThreadInfo,
  WorkerInfo,
  WorkerStatus,
} from "@ef-harness/shared-contracts";

export interface SwarmWorkerState {
  readonly info: WorkerInfo;
  removed: boolean;
  /** Lifecycle status from the last persisted worker.status. A spawned worker starts as `arriving`. */
  status: WorkerStatus;
  /** Blocker of the open waiting.on (a worker id or `user`). Cleared by any status other than `waiting`. */
  waitingOn: string | null;
}

/** A context request that has not been delivered yet. Closed by its deliver or by the worker's removal. */
export interface OpenContextRequest {
  readonly requestId: string;
  readonly workerId: string;
  readonly topic: string;
}

/**
 * What the daemon knows about one project's swarm run. It is rebuilt from `swarm_events` on startup
 * (replay) and updated only after an event is persisted, so it never runs ahead of the log.
 */
export interface SwarmRunState {
  started: boolean;
  readonly workers: Map<string, SwarmWorkerState>;
  readonly threads: Map<string, ThreadInfo>;
  readonly phasesCompleted: Set<PipelinePhase>;
  readonly contextItems: Map<string, ContextItemSummary>;
  readonly questionIds: Set<string>;
  readonly assignedTaskIds: Set<string>;
  readonly completedTaskIds: Set<string>;
  readonly openRequests: Map<string, OpenContextRequest>;
  boardPosts: number;
  /** Output plus reasoning tokens observed from finished model calls. Mapper-owned, see bus-mapper. */
  observedTokens: number;
  budget: { readonly usedUsd: number; readonly limitUsd: number; readonly tokens: number } | null;
  /** Latest decision readiness carried on a persisted context.updated. Null until the first one. */
  readiness: ContextReadiness | null;
}

export function initialSwarmRunState(): SwarmRunState {
  return {
    started: false,
    workers: new Map(),
    threads: new Map(),
    phasesCompleted: new Set(),
    contextItems: new Map(),
    questionIds: new Set(),
    assignedTaskIds: new Set(),
    completedTaskIds: new Set(),
    openRequests: new Map(),
    boardPosts: 0,
    observedTokens: 0,
    budget: null,
    readiness: null,
  };
}

/** Applies one persisted event. Pure bookkeeping; no I/O and no ordering decisions. */
export function reduceSwarmEvent(state: SwarmRunState, event: SwarmEvent): void {
  switch (event.t) {
    case "swarm.started":
      state.started = true;
      return;
    case "thread.upserted":
      state.threads.set(event.thread.id, event.thread);
      return;
    case "worker.spawned": {
      const existing = state.workers.get(event.worker.id);
      if (!existing || existing.removed) {
        state.workers.set(event.worker.id, {
          info: event.worker,
          removed: false,
          status: "arriving",
          waitingOn: null,
        });
      }
      return;
    }
    case "worker.status": {
      const worker = state.workers.get(event.id);
      if (!worker) return;
      worker.status = event.status;
      if (event.status !== "waiting") worker.waitingOn = null;
      return;
    }
    case "waiting.on": {
      const worker = state.workers.get(event.id);
      if (worker) worker.waitingOn = event.on;
      return;
    }
    case "worker.removed": {
      const worker = state.workers.get(event.id);
      if (worker) {
        worker.removed = true;
        worker.waitingOn = null;
      }
      for (const [requestId, request] of state.openRequests) {
        if (request.workerId === event.id) state.openRequests.delete(requestId);
      }
      return;
    }
    case "context.request":
      state.openRequests.set(event.requestId, { requestId: event.requestId, workerId: event.id, topic: event.topic });
      return;
    case "context.deliver":
      state.openRequests.delete(event.requestId);
      return;
    case "board.post":
      state.boardPosts = Math.max(state.boardPosts, event.post.seq);
      if (event.post.kind === "brief") {
        for (const target of event.post.to) {
          if (target.startsWith("build:")) state.assignedTaskIds.add(target.slice("build:".length));
        }
      }
      return;
    case "task.completed":
      state.completedTaskIds.add(event.taskId);
      return;
    case "phase.completed":
      state.phasesCompleted.add(event.phase);
      return;
    case "context.updated":
      state.contextItems.clear();
      for (const item of event.items) state.contextItems.set(item.id, item);
      if (event.readiness) state.readiness = event.readiness;
      return;
    case "question.pending":
      state.questionIds.add(event.questionId);
      return;
    case "budget.updated":
      state.budget = { usedUsd: event.usedUsd, limitUsd: event.limitUsd, tokens: event.tokens };
      return;
    default:
      return;
  }
}

/** A worker that exists in the log and has not been removed. Only these may receive new events. */
export function isLiveWorker(state: SwarmRunState, workerId: string): boolean {
  const worker = state.workers.get(workerId);
  return worker !== undefined && !worker.removed;
}

/** Open context requests of one worker, in the order they were made. */
export function openRequestsOf(state: SwarmRunState, workerId: string): OpenContextRequest[] {
  return [...state.openRequests.values()].filter((request) => request.workerId === workerId);
}
