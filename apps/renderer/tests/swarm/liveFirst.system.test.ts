import type { SwarmEventsSinceResult } from "@ef-harness/shared-contracts";
import { describe, expect, it, vi } from "vitest";
import { createSwarmStore } from "../../src/swarm/store/swarmStore.js";
import { SwarmSource, SwarmTransportError, type SwarmSinceParams, type SwarmTransport } from "../../src/swarm/swarmSource.js";
import { PROJECT, T0 } from "./fixtures.js";

/**
 * Live goes first. A back-load (a history page) must never make a live backfill wait or retry, and the single-flight
 * transport must never refuse a live page. The double below enforces the single-flight rule the real transport has.
 */

/** A daemon log with single-flight `eventsSince`: a second request while one is in flight is refused as busy. */
class SingleFlightDaemon implements SwarmTransport {
  readonly rows: { seq: number; event: unknown }[] = [];
  busyRefusals = 0;
  private inFlight = false;

  append(count: number, from: number): void {
    for (let seq = from; seq < from + count; seq++) {
      this.rows.push({ seq, event: { t: "worker.action", at: T0 + seq * 1_000, id: "w-0", verb: "Read", object: "routes.ts" } });
    }
  }

  eventsSince(params: SwarmSinceParams): Promise<SwarmEventsSinceResult> {
    if (this.inFlight) {
      this.busyRefusals += 1;
      return Promise.reject(new SwarmTransportError("busy", "a swarm request is already in flight"));
    }
    this.inFlight = true;
    return new Promise((resolve) => {
      setImmediate(() => {
        this.inFlight = false;
        const rows = this.rows.filter((row) => row.seq > params.afterSeq).slice(0, params.limit);
        const last = rows.length > 0 ? rows[rows.length - 1]!.seq : params.afterSeq;
        resolve({
          projectId: params.projectId,
          events: rows,
          skipped: [],
          hasMore: last < this.rows.length,
          nextAfterSeq: last,
        } as unknown as SwarmEventsSinceResult);
      });
    });
  }

  subscribeLive(): () => void {
    return () => undefined;
  }
}

describe("live first: history pages never block a live backfill", () => {
  it("a live backfill that arrives during a back-load completes with no busy refusal and no reconnect", async () => {
    const daemon = new SingleFlightDaemon();
    daemon.append(100_000, 1);
    const store = createSwarmStore({ now: () => T0 });
    const source = new SwarmSource({ store, transport: daemon, pageLimit: 5_000, retryBaseMs: 1, retryMaxMs: 1 });
    const connections: string[] = [];
    store.subscribe(() => connections.push(store.getState().ui.connection));
    source.start(PROJECT);
    await vi.waitFor(() => expect(store.getState().ui.connection).toBe("live"), { timeout: 4_000 });
    expect(daemon.busyRefusals).toBe(0);

    // The daemon gets five more events. A seek back starts a history load from genesis, which holds the transport.
    daemon.append(5, 100_001);
    store.dispatch({ type: "replaySeek", seq: 1_000 });
    expect(store.getState().ui.replay?.loadSeq).toBe(1_000);

    // The live backfill arrives while that history page is in flight.
    const before = connections.length;
    source.resync();
    await vi.waitFor(() => expect(store.getState().ui.liveSeq).toBe(100_005), { timeout: 4_000 });
    await vi.waitFor(() => expect(store.getState().ui.replay?.loadSeq ?? null).toBeNull(), { timeout: 4_000 });

    expect(connections.slice(before)).not.toContain("reconnecting");
    expect(store.getState().ui.connection).toBe("live");
    expect(daemon.busyRefusals).toBe(0);
    expect(store.getState().history.log.at(-1)?.seq).toBe(100_005);
    source.stop();
  });
});
