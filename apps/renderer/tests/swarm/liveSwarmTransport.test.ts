import { describe, expect, it } from "vitest";
import {
  createLiveSwarmTransport,
  isSinceResult,
  liveBatchesFrom,
  SWARM_EVENTS_SINCE_METHOD,
  type SwarmLivePort,
} from "../../src/swarm/liveSwarmTransport.js";
import type { SwarmEventsSinceResult } from "@ef-harness/shared-contracts";
import { PROJECT } from "./fixtures.js";

/**
 * A named test double for the renderer's LivePreloadPort. It records what the transport posts, lets the test
 * deliver replies through the same `rpcTaps` hook the real port uses, and emits `events.batch` messages to
 * `onMessage` listeners. It is a double of the port, not of the daemon.
 */
class LivePortDouble implements SwarmLivePort {
  readonly projectId = PROJECT;
  readonly rpcTaps = new Set<(method: string, body: unknown, id: number) => void>();
  readonly sent: { jsonrpc: string; id: number; method: string; params: unknown }[] = [];
  private readonly listeners = new Set<(message: unknown) => void>();

  postMessage(message: unknown): void {
    this.sent.push(message as LivePortDouble["sent"][number]);
  }

  onMessage(listener: (message: unknown) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Delivers a reply for a forwarded RPC method, as LivePreloadPort does. The id defaults to the most recent request,
   * and a test passes another id to deliver a late or foreign reply.
   */
  reply(method: string, body: unknown, id: number | undefined = this.sent.at(-1)?.id): void {
    for (const tap of [...this.rpcTaps]) tap(method, body, id as number);
  }

  emit(message: unknown): void {
    for (const listener of [...this.listeners]) listener(message);
  }

  listenerCount(): number {
    return this.listeners.size;
  }
}

const PAGE: SwarmEventsSinceResult = {
  projectId: PROJECT,
  events: [],
  skipped: [],
  nextAfterSeq: 0,
  latestSeq: 0,
  hasMore: false,
};

describe("liveSwarmTransport: swarm.events.since over the port", () => {
  it("posts a JSON-RPC request with a numeric id in the Reef range and the since params", async () => {
    const port = new LivePortDouble();
    const transport = createLiveSwarmTransport(port);
    const pending = transport.eventsSince({ projectId: PROJECT, afterSeq: 12, limit: 200 });
    expect(port.sent).toHaveLength(1);
    expect(port.sent[0]).toMatchObject({
      jsonrpc: "2.0",
      method: SWARM_EVENTS_SINCE_METHOD,
      params: { projectId: PROJECT, afterSeq: 12, limit: 200 },
    });
    expect(port.sent[0]?.id).toBeGreaterThanOrEqual(7_400_000);
    transport.cancelInFlight?.();
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
  });

  it("resolves with the page when the reply is a since result", async () => {
    const port = new LivePortDouble();
    const transport = createLiveSwarmTransport(port);
    const pending = transport.eventsSince({ projectId: PROJECT, afterSeq: 0, limit: 10 });
    port.reply(SWARM_EVENTS_SINCE_METHOD, PAGE);
    await expect(pending).resolves.toEqual(PAGE);
  });

  it("rejects as rpc_error with the daemon's message when the reply is an error", async () => {
    const port = new LivePortDouble();
    const transport = createLiveSwarmTransport(port);
    const pending = transport.eventsSince({ projectId: PROJECT, afterSeq: 0, limit: 10 });
    port.reply(SWARM_EVENTS_SINCE_METHOD, { message: "project not found" });
    await expect(pending).rejects.toMatchObject({ code: "rpc_error", message: "project not found" });
  });

  it("rejects as rpc_error with a default message when the error has no message", async () => {
    const port = new LivePortDouble();
    const transport = createLiveSwarmTransport(port);
    const pending = transport.eventsSince({ projectId: PROJECT, afterSeq: 0, limit: 10 });
    port.reply(SWARM_EVENTS_SINCE_METHOD, { code: 500 });
    await expect(pending).rejects.toMatchObject({ code: "rpc_error", message: "swarm.events.since failed" });
  });

  it("a reply that is not a since result is an error, never a success", async () => {
    const port = new LivePortDouble();
    const transport = createLiveSwarmTransport(port);
    const pending = transport.eventsSince({ projectId: PROJECT, afterSeq: 0, limit: 10 });
    port.reply(SWARM_EVENTS_SINCE_METHOD, { projectId: PROJECT, events: "nope" });
    await expect(pending).rejects.toMatchObject({ code: "rpc_error" });
  });

  it("ignores replies for other methods, and keeps waiting for its own", async () => {
    const port = new LivePortDouble();
    const transport = createLiveSwarmTransport(port);
    const pending = transport.eventsSince({ projectId: PROJECT, afterSeq: 0, limit: 10 });
    port.reply("project.list", PAGE);
    port.reply(SWARM_EVENTS_SINCE_METHOD, PAGE);
    await expect(pending).resolves.toEqual(PAGE);
  });

  it("times out as timeout when no reply arrives, so a stuck request reads as reconnecting", async () => {
    const port = new LivePortDouble();
    const transport = createLiveSwarmTransport(port, { timeoutMs: 10 });
    await expect(transport.eventsSince({ projectId: PROJECT, afterSeq: 0, limit: 10 })).rejects.toMatchObject({
      code: "timeout",
    });
  });

  it("after a timeout, the next request is allowed and gets a fresh id", async () => {
    const port = new LivePortDouble();
    const transport = createLiveSwarmTransport(port, { timeoutMs: 10 });
    await expect(transport.eventsSince({ projectId: PROJECT, afterSeq: 0, limit: 10 })).rejects.toMatchObject({ code: "timeout" });
    const retry = transport.eventsSince({ projectId: PROJECT, afterSeq: 0, limit: 10 });
    port.reply(SWARM_EVENTS_SINCE_METHOD, PAGE);
    await expect(retry).resolves.toEqual(PAGE);
    expect(port.sent).toHaveLength(2);
    expect(port.sent[1]?.id).toBe((port.sent[0]?.id ?? 0) + 1);
  });

  it("a second request while one is pending is rejected as busy, and nothing extra is posted", async () => {
    const port = new LivePortDouble();
    const transport = createLiveSwarmTransport(port);
    const first = transport.eventsSince({ projectId: PROJECT, afterSeq: 0, limit: 10 });
    await expect(transport.eventsSince({ projectId: PROJECT, afterSeq: 0, limit: 10 })).rejects.toMatchObject({ code: "busy" });
    expect(port.sent).toHaveLength(1);
    port.reply(SWARM_EVENTS_SINCE_METHOD, PAGE);
    await expect(first).resolves.toEqual(PAGE);
  });
});

describe("liveSwarmTransport: replies are matched by request id", () => {
  it("a reply that arrives after its request timed out is dropped and never resolves the next request", async () => {
    const port = new LivePortDouble();
    const transport = createLiveSwarmTransport(port, { timeoutMs: 50 });
    const first = transport.eventsSince({ projectId: PROJECT, afterSeq: 0, limit: 10 });
    await expect(first).rejects.toMatchObject({ code: "timeout" });
    const lateId = port.sent[0]?.id;

    const second = transport.eventsSince({ projectId: "p2", afterSeq: 0, limit: 10 });
    const secondId = port.sent[1]?.id;
    let settled = false;
    second.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    // The timed-out request's reply shows up now, carrying its own (old) id and a different project's page.
    port.reply(SWARM_EVENTS_SINCE_METHOD, { ...PAGE, projectId: PROJECT }, lateId);
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);

    port.reply(SWARM_EVENTS_SINCE_METHOD, { ...PAGE, projectId: "p2" }, secondId);
    await expect(second).resolves.toMatchObject({ projectId: "p2" });
  });

  it("a reply whose id matches no pending request is dropped", async () => {
    const port = new LivePortDouble();
    const transport = createLiveSwarmTransport(port, { timeoutMs: 2_000 });
    const pending = transport.eventsSince({ projectId: PROJECT, afterSeq: 0, limit: 10 });
    const requestId = port.sent[0]?.id ?? 0;

    port.reply(SWARM_EVENTS_SINCE_METHOD, PAGE, requestId + 999);
    port.reply(SWARM_EVENTS_SINCE_METHOD, PAGE, requestId);
    await expect(pending).resolves.toEqual(PAGE);
  });

  it("a reply for a cancelled request is dropped, and the next request keeps its own reply", async () => {
    const port = new LivePortDouble();
    const transport = createLiveSwarmTransport(port, { timeoutMs: 2_000 });
    const abandoned = transport.eventsSince({ projectId: "p1", afterSeq: 0, limit: 10 });
    const abandonedId = port.sent[0]?.id;
    transport.cancelInFlight?.();
    await expect(abandoned).rejects.toMatchObject({ code: "cancelled" });

    const next = transport.eventsSince({ projectId: "p2", afterSeq: 0, limit: 10 });
    port.reply(SWARM_EVENTS_SINCE_METHOD, { ...PAGE, projectId: "p1" }, abandonedId);
    port.reply(SWARM_EVENTS_SINCE_METHOD, { ...PAGE, projectId: "p2" }, port.sent[1]?.id);
    await expect(next).resolves.toMatchObject({ projectId: "p2" });
  });
});

describe("liveSwarmTransport: cancelling an abandoned page", () => {
  it("cancelInFlight rejects the abandoned request as cancelled and frees the slot for the next one", async () => {
    const port = new LivePortDouble();
    const transport = createLiveSwarmTransport(port);
    const abandoned = transport.eventsSince({ projectId: "p1", afterSeq: 0, limit: 10 });
    transport.cancelInFlight?.();
    await expect(abandoned).rejects.toMatchObject({ code: "cancelled" });

    const next = transport.eventsSince({ projectId: "p2", afterSeq: 0, limit: 10 });
    expect(port.sent).toHaveLength(2);
    expect(port.sent[1]?.params).toMatchObject({ projectId: "p2" });
    port.reply(SWARM_EVENTS_SINCE_METHOD, { ...PAGE, projectId: "p2" });
    await expect(next).resolves.toMatchObject({ projectId: "p2" });
  });

  it("cancelInFlight with nothing in flight does nothing", () => {
    const transport = createLiveSwarmTransport(new LivePortDouble());
    expect(() => transport.cancelInFlight?.()).not.toThrow();
  });
});

describe("liveSwarmTransport: the live stream", () => {
  it("subscribeLive forwards swarm.event items from events.batch and nothing else", () => {
    const port = new LivePortDouble();
    const transport = createLiveSwarmTransport(port);
    const seen: { projectId: string; seq: number; event: unknown }[] = [];
    const unsubscribe = transport.subscribeLive((batch) => seen.push(batch));

    port.emit({
      method: "events.batch",
      params: {
        events: [
          { type: "swarm.event", payload: { projectId: PROJECT, seq: 3, event: { t: "phase.completed" } } },
          { type: "other.event", payload: { projectId: PROJECT, seq: 4 } },
        ],
      },
    });
    port.emit({ method: "something.else", params: {} });
    expect(seen).toEqual([{ projectId: PROJECT, seq: 3, event: { t: "phase.completed" } }]);

    unsubscribe();
    expect(port.listenerCount()).toBe(0);
  });

  it("liveBatchesFrom ignores malformed messages and malformed items", () => {
    expect(liveBatchesFrom(null)).toEqual([]);
    expect(liveBatchesFrom({ method: "events.batch", params: { events: "not-a-list" } })).toEqual([]);
    expect(
      liveBatchesFrom({
        method: "events.batch",
        params: {
          events: [
            { type: "swarm.event", payload: { projectId: PROJECT } },
            { type: "swarm.event", payload: { seq: 1, projectId: 7 } },
            { type: "swarm.event", payload: null },
            { type: "swarm.event", payload: { projectId: PROJECT, seq: 9, event: {} } },
          ],
        },
      }),
    ).toEqual([{ projectId: PROJECT, seq: 9, event: {} }]);
  });

  it("isSinceResult requires every field of the daemon reply", () => {
    expect(isSinceResult(PAGE)).toBe(true);
    expect(isSinceResult({ ...PAGE, hasMore: "yes" })).toBe(false);
    expect(isSinceResult({ ...PAGE, skipped: undefined })).toBe(false);
    expect(isSinceResult(null)).toBe(false);
    expect(isSinceResult([])).toBe(false);
  });
});
