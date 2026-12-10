import type { SwarmModel } from "./model.js";
import { liveWorkers, workerById } from "./selectors.js";

/**
 * Graph edges between workers, derived from the model. Pure, so the same events always give the same edges, in the
 * same order.
 *
 * - `handoff`: context moved between two workers. A `context.deliver` names a worker (`workerId`), and the
 *   `context.request` with the same request id names the requester. The edge runs from the named worker to the
 *   requester, weighted by how many hand-offs used that pair.
 * - `waiting`: a worker's open `waiting.on` names another worker. Waiting on the user is not a worker edge.
 */
export interface GraphEdge {
  readonly kind: "handoff" | "waiting";
  readonly from: string;
  readonly to: string;
  readonly count: number;
}

/** Hand-off edges. Self-hand-offs and hand-offs to or from workers that are gone are skipped. */
export function handoffEdges(model: SwarmModel): GraphEdge[] {
  const requesters = new Map<string, string>();
  for (const request of model.contextRequests) requesters.set(request.requestId, request.requester);
  const pairs: { from: string; to: string }[] = [];
  for (const handoff of model.handoffs) {
    const requester = requesters.get(handoff.requestId);
    if (requester === undefined || requester === handoff.workerId) continue;
    pairs.push({ from: handoff.workerId, to: requester });
  }
  return aggregate(model, "handoff", pairs);
}

/** Waiting edges: one per worker whose `waiting.on` names another worker. */
export function waitingEdges(model: SwarmModel): GraphEdge[] {
  const pairs: { from: string; to: string }[] = [];
  for (const id of model.workerOrder) {
    const worker = workerById(model, id);
    const waitingOn = worker?.waitingOn ?? null;
    if (waitingOn === null || waitingOn.on === "user" || waitingOn.on === id) continue;
    pairs.push({ from: id, to: waitingOn.on });
  }
  return aggregate(model, "waiting", pairs);
}

/** Hive shows hand-offs only. Mentions shows hand-offs and who waits on whom. */
export function mentionEdges(model: SwarmModel): GraphEdge[] {
  return [...handoffEdges(model), ...waitingEdges(model)];
}

/** The live workers that graph nodes stand for, in first-spawn order. */
export function graphNodeIds(model: SwarmModel): string[] {
  return liveWorkers(model).map((worker) => worker.id);
}

/** Sums repeated pairs, keeps the first-seen order, and drops any edge whose end is not a live worker. */
function aggregate(model: SwarmModel, kind: GraphEdge["kind"], pairs: readonly { from: string; to: string }[]): GraphEdge[] {
  const counts = new Map<string, GraphEdge>();
  for (const pair of pairs) {
    if (workerById(model, pair.from) === null || workerById(model, pair.to) === null) continue;
    const key = `${pair.from}\u0000${pair.to}`;
    const existing = counts.get(key);
    counts.set(key, { kind, from: pair.from, to: pair.to, count: (existing?.count ?? 0) + 1 });
  }
  return [...counts.values()];
}
