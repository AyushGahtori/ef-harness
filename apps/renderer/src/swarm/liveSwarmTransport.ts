import type { SwarmEventsSinceResult } from "@ef-harness/shared-contracts";
import { SwarmTransportError, type LiveSwarmBatch, type SwarmSinceParams, type SwarmTransport } from "./swarmSource.js";

/**
 * The slice of `LivePreloadPort` the Reef needs: send a JSON-RPC request, read the events stream, and see the
 * replies of forwarded RPC methods. `LivePreloadPort` satisfies it structurally.
 */
export interface SwarmLivePort {
  readonly projectId: string | null;
  postMessage(message: unknown): void;
  onMessage(listener: (message: unknown) => void): () => void;
  /** Each tap is handed the request id of the reply, so a reply is matched to its own request (see createLiveSwarmTransport). */
  readonly rpcTaps: Set<(method: string, body: unknown, id: number) => void>;
}

export const SWARM_EVENTS_SINCE_METHOD = "swarm.events.since";
export const SWARM_RPC_TIMEOUT_MS = 8_000;
/** LivePreloadPort only tracks numeric request ids, so the Reef draws its ids from a high range. */
const REQUEST_ID_BASE = 7_400_000;

interface PendingRequest {
  readonly id: number;
  readonly resolve: (page: SwarmEventsSinceResult) => void;
  readonly reject: (error: SwarmTransportError) => void;
  readonly cancelTimer: () => void;
}

/**
 * The real transport: `swarm.events.since` over the shell's JSON-RPC port, and live `swarm.event`s from the
 * `events.batch` stream (daemon: `publishBusEvents` with type `swarm.event`).
 *
 * The RPC is single-flight. The source already issues one page at a time, and a second request while one is
 * pending is rejected as `busy` rather than mismatched. A reply that never arrives rejects as `timeout`, so a
 * stuck request shows as "Reconnecting" and never as success.
 *
 * A reply is matched to its request by JSON-RPC id. A reply that arrives after its request timed out or was
 * cancelled has no matching pending request, so it is dropped and can never resolve the next one.
 */
export function createLiveSwarmTransport(
  port: SwarmLivePort,
  options: { readonly timeoutMs?: number } = {},
): SwarmTransport {
  const timeoutMs = options.timeoutMs ?? SWARM_RPC_TIMEOUT_MS;
  let nextId = REQUEST_ID_BASE;
  let pending: PendingRequest | null = null;

  port.rpcTaps.add((method, body, id) => {
    if (method !== SWARM_EVENTS_SINCE_METHOD) return;
    // Match by request id. A late reply (its request timed out or was cancelled) matches nothing and is dropped.
    if (pending === null || pending.id !== id) return;
    const current = pending;
    pending = null;
    current.cancelTimer();
    if (isSinceResult(body)) current.resolve(body);
    else current.reject(new SwarmTransportError("rpc_error", rpcErrorMessage(body)));
  });

  return {
    eventsSince(params: SwarmSinceParams): Promise<SwarmEventsSinceResult> {
      if (pending !== null) {
        return Promise.reject(new SwarmTransportError("busy", "a swarm backfill request is already in flight"));
      }
      return new Promise<SwarmEventsSinceResult>((resolve, reject) => {
        const id = nextId;
        nextId += 1;
        const timer = setTimeout(() => {
          if (pending === null || pending.id !== id) return;
          pending = null;
          reject(new SwarmTransportError("timeout", `${SWARM_EVENTS_SINCE_METHOD} did not answer within ${timeoutMs} ms`));
        }, timeoutMs);
        pending = { id, resolve, reject, cancelTimer: () => clearTimeout(timer) };
        port.postMessage({
          jsonrpc: "2.0",
          id,
          method: SWARM_EVENTS_SINCE_METHOD,
          params: { projectId: params.projectId, afterSeq: params.afterSeq, limit: params.limit },
        });
      });
    },

    cancelInFlight(): void {
      if (pending === null) return;
      const current = pending;
      pending = null;
      current.cancelTimer();
      current.reject(new SwarmTransportError("cancelled", "the swarm page request was cancelled"));
    },

    subscribeLive(listener: (batch: LiveSwarmBatch) => void): () => void {
      return port.onMessage((message) => {
        for (const batch of liveBatchesFrom(message)) listener(batch);
      });
    },
  };
}

/** Pulls the `swarm.event` items out of one `events.batch` message. Other messages yield nothing. */
export function liveBatchesFrom(message: unknown): LiveSwarmBatch[] {
  if (!isRecord(message) || message.method !== "events.batch" || !isRecord(message.params)) return [];
  const events = message.params.events;
  if (!Array.isArray(events)) return [];
  const batches: LiveSwarmBatch[] = [];
  for (const item of events) {
    if (!isRecord(item) || item.type !== "swarm.event" || !isRecord(item.payload)) continue;
    const payload = item.payload;
    if (typeof payload.projectId !== "string" || typeof payload.seq !== "number") continue;
    batches.push({ projectId: payload.projectId, seq: payload.seq, event: payload.event });
  }
  return batches;
}

/** The reply shape from `swarmEventsSince` on the daemon. Anything else is treated as an error reply. */
export function isSinceResult(value: unknown): value is SwarmEventsSinceResult {
  return (
    isRecord(value) &&
    typeof value.projectId === "string" &&
    Array.isArray(value.events) &&
    Array.isArray(value.skipped) &&
    typeof value.nextAfterSeq === "number" &&
    typeof value.latestSeq === "number" &&
    typeof value.hasMore === "boolean"
  );
}

function rpcErrorMessage(body: unknown): string {
  if (isRecord(body) && typeof body.message === "string") return body.message;
  return `${SWARM_EVENTS_SINCE_METHOD} failed`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
