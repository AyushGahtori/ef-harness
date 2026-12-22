import { describe, expect, it } from "vitest";
import {
  decodeSwarmEvent,
  type SwarmEvent,
  type SwarmEventEnvelope,
  type SwarmEventsSinceResult,
  type SwarmEventsSinceSkipped,
} from "@ef-harness/shared-contracts/swarm-events.js";
import { createSwarmStore, type SwarmStore } from "../../src/swarm/store/swarmStore.js";
import {
  envelopeFromLive,
  pageItems,
  SwarmSource,
  SwarmTransportError,
  type LiveSwarmBatch,
  type Scheduler,
  type SwarmSinceParams,
  type SwarmTransport,
} from "../../src/swarm/swarmSource.js";
import { T0 } from "./fixtures.js";

const NOW = T0 + 500_000;
const PROJECT = "proj-source";

interface LogRow {
  readonly seq: number;
  /** The raw event as the daemon stores it. It may be unreadable: the double reports those as skipped. */
  readonly event: unknown;
}

/**
 * A named test double for the daemon side of the swarm source. It speaks the real protocol shapes:
 * `swarm.events.since` pages in the contract's `SwarmEventsSinceResult` form (rows that the contract decoder
 * cannot read come back in `skipped`, as the daemon reports them), and a live stream the test publishes into.
 * It is a double, not the daemon: it keeps its log in memory.
 */
class SwarmTransportDouble implements SwarmTransport {
  readonly calls: SwarmSinceParams[] = [];
  /** Ordered record of what the source asked for, for the "subscribe before backfill" assertion. */
  readonly log: string[] = [];
  maxConcurrent = 0;
  private concurrent = 0;
  private readonly logs = new Map<string, LogRow[]>();
  private readonly listeners = new Set<(batch: LiveSwarmBatch) => void>();
  private readonly failures: SwarmTransportError[] = [];
  private hold: Promise<void> | null = null;
  private override: SwarmEventsSinceResult | null = null;

  append(projectId: string, seq: number, event: unknown): void {
    const rows = this.logs.get(projectId) ?? [];
    rows.push({ seq, event });
    this.logs.set(projectId, rows);
  }

  failNext(error: SwarmTransportError): void {
    this.failures.push(error);
  }

  /** The next page waits until the returned function is called. */
  holdNextPage(): () => void {
    let release: () => void = () => undefined;
    this.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    return release;
  }

  /** The next page is exactly this object (for malformed-page tests). */
  respondNextWith(page: SwarmEventsSinceResult): void {
    this.override = page;
  }

  listenerCount(): number {
    return this.listeners.size;
  }

  publishLive(projectId: string, seq: number, event: unknown): void {
    const batch: LiveSwarmBatch = { projectId, seq, event };
    for (const listener of [...this.listeners]) listener(batch);
  }

  async eventsSince(params: SwarmSinceParams): Promise<SwarmEventsSinceResult> {
    this.calls.push(params);
    this.log.push(`eventsSince:${String(params.afterSeq)}`);
    this.concurrent += 1;
    this.maxConcurrent = Math.max(this.maxConcurrent, this.concurrent);
    try {
      const hold = this.hold;
      this.hold = null;
      if (hold !== null) await hold;
      const failure = this.failures.shift();
      if (failure !== undefined) throw failure;
      if (this.override !== null) {
        const page = this.override;
        this.override = null;
        return page;
      }
      return this.page(params);
    } finally {
      this.concurrent -= 1;
    }
  }

  subscribeLive(listener: (batch: LiveSwarmBatch) => void): () => void {
    this.log.push("subscribe");
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      this.log.push("unsubscribe");
    };
  }

  cancelInFlight(): void {
    this.log.push("cancel");
  }

  private page(params: SwarmSinceParams): SwarmEventsSinceResult {
    const rows = this.logs.get(params.projectId) ?? [];
    const remaining = rows.filter((row) => row.seq > params.afterSeq);
    const taken = remaining.slice(0, params.limit);
    const events: SwarmEventEnvelope[] = [];
    const skipped: SwarmEventsSinceSkipped[] = [];
    for (const row of taken) {
      const decoded = decodeSwarmEvent(row.event);
      if (decoded.ok) {
        events.push({ seq: row.seq, projectId: params.projectId, event: decoded.event });
      } else {
        const t = decoded.reason === "unknown" ? decoded.t : rawType(row.event);
        skipped.push({ seq: row.seq, t, reason: decoded.reason });
      }
    }
    const last = taken[taken.length - 1];
    return {
      projectId: params.projectId,
      events,
      skipped,
      nextAfterSeq: last === undefined ? params.afterSeq : last.seq,
      latestSeq: rows.reduce((max, row) => Math.max(max, row.seq), 0),
      hasMore: remaining.length > taken.length,
    };
  }
}

function rawType(event: unknown): string {
  if (typeof event === "object" && event !== null && typeof (event as { t?: unknown }).t === "string") {
    return (event as { t: string }).t;
  }
  return "invalid";
}

/** A deterministic scheduler: callbacks wait until the test fires them. */
interface ScheduledCall {
  readonly delayMs: number;
  readonly run: () => void;
  state: "pending" | "cancelled" | "fired";
}

class ManualSchedulerDouble {
  readonly calls: ScheduledCall[] = [];

  readonly schedule: Scheduler = (callback, delayMs) => {
    const entry: ScheduledCall = { delayMs, run: callback, state: "pending" };
    this.calls.push(entry);
    return () => {
      if (entry.state === "pending") entry.state = "cancelled";
    };
  };

  pendingDelays(): number[] {
    return this.calls.filter((entry) => entry.state === "pending").map((entry) => entry.delayMs);
  }

  fireNext(): void {
    const entry = this.calls.find((call) => call.state === "pending");
    if (entry === undefined) throw new Error("no scheduled retry to fire");
    entry.state = "fired";
    entry.run();
  }
}

function budgetEvent(seq: number): SwarmEvent {
  return { t: "budget.updated", at: T0 + seq, usedUsd: seq, limitUsd: 0, tokens: seq };
}

function harness(pageLimit = 10) {
  const transport = new SwarmTransportDouble();
  const scheduler = new ManualSchedulerDouble();
  const store: SwarmStore = createSwarmStore({ now: () => NOW });
  const source = new SwarmSource({
    store,
    transport,
    clock: () => NOW,
    schedule: scheduler.schedule,
    pageLimit,
    retryBaseMs: 1_000,
    retryMaxMs: 4_000,
  });
  return { transport, scheduler, store, source };
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

describe("swarmSource: backfill", () => {
  it("pages swarm.events.since from the cursor until hasMore is false, then reads as live", async () => {
    const { transport, store, source } = harness(10);
    for (let seq = 1; seq <= 25; seq += 1) transport.append(PROJECT, seq, budgetEvent(seq));
    source.start(PROJECT);
    await settle();

    expect(transport.calls.map((call) => call.afterSeq)).toEqual([0, 10, 20]);
    expect(transport.calls.every((call) => call.limit === 10)).toBe(true);
    const state = store.getState();
    expect(state.model.lastSeq).toBe(25);
    expect(state.model.appliedCount).toBe(25);
    expect(state.ui.connection).toBe("live");
    expect(state.ui.hydrating).toBe(false);
  });

  it("is hydrating while it replays stored events and not after", async () => {
    const { transport, store, source } = harness(10);
    transport.append(PROJECT, 1, budgetEvent(1));
    const release = transport.holdNextPage();
    source.start(PROJECT);
    await settle();
    expect(store.getState().ui.hydrating).toBe(true);
    expect(store.getState().ui.connection).toBe("reconnecting");

    release();
    await settle();
    expect(store.getState().ui.hydrating).toBe(false);
    expect(store.getState().ui.connection).toBe("live");
  });

  it("subscribes to the live stream before the first page is requested", async () => {
    const { transport, source } = harness();
    transport.append(PROJECT, 1, budgetEvent(1));
    source.start(PROJECT);
    await settle();
    expect(transport.log[0]).toBe("subscribe");
    expect(transport.log[1]).toBe("eventsSince:0");
  });

  it("a live event that outruns a held page is buffered, applied once, and never overlaps a page", async () => {
    const { transport, store, source } = harness(10);
    for (let seq = 1; seq <= 11; seq += 1) transport.append(PROJECT, seq, budgetEvent(seq));
    const release = transport.holdNextPage();
    source.start(PROJECT);
    await settle();

    // Live seq 11 arrives while the first page (seqs 1..10) is still held. It is ahead of the cursor, so it waits.
    transport.publishLive(PROJECT, 11, budgetEvent(11));
    release();
    await settle();

    const state = store.getState();
    expect(state.model.lastSeq).toBe(11);
    expect(state.model.appliedCount).toBe(11);
    expect(state.model.needsBackfill).toBe(false);
    expect(transport.maxConcurrent).toBe(1);
  });

  it("a gap in the live stream triggers a backfill from the cursor that fills it", async () => {
    const { transport, store, source } = harness();
    for (let seq = 1; seq <= 5; seq += 1) transport.append(PROJECT, seq, budgetEvent(seq));
    source.start(PROJECT);
    await settle();
    expect(store.getState().model.lastSeq).toBe(5);

    transport.append(PROJECT, 6, budgetEvent(6));
    transport.append(PROJECT, 7, budgetEvent(7));
    transport.publishLive(PROJECT, 7, budgetEvent(7));
    await settle();

    expect(transport.calls.at(-1)?.afterSeq).toBe(5);
    expect(store.getState().model.lastSeq).toBe(7);
    expect(store.getState().model.needsBackfill).toBe(false);
  });

  it("a duplicate live event is idempotent and does not notify subscribers", async () => {
    const { transport, store, source } = harness();
    transport.append(PROJECT, 1, budgetEvent(1));
    source.start(PROJECT);
    await settle();
    const before = store.getState();
    transport.publishLive(PROJECT, 1, budgetEvent(1));
    expect(store.getState()).toBe(before);
  });

  it("a live event for another project is ignored", async () => {
    const { transport, store, source } = harness();
    transport.append(PROJECT, 1, budgetEvent(1));
    source.start(PROJECT);
    await settle();
    const before = store.getState();
    transport.publishLive("some-other-project", 2, budgetEvent(2));
    expect(store.getState()).toBe(before);
  });

  it("a hole the final page cannot fill is closed, so the log is not stuck behind it", async () => {
    const { transport, store, source } = harness();
    transport.append(PROJECT, 1, budgetEvent(1));
    transport.append(PROJECT, 2, budgetEvent(2));
    transport.append(PROJECT, 4, budgetEvent(4));
    source.start(PROJECT);
    await settle();
    const state = store.getState();
    expect(state.model.lastSeq).toBe(4);
    expect(state.model.appliedCount).toBe(3);
    expect(state.model.pending).toEqual([]);
    expect(state.model.needsBackfill).toBe(false);
  });

  it("a skipped row consumes its seq, so the cursor moves past an event the reader cannot read", async () => {
    const { transport, store, source } = harness();
    transport.append(PROJECT, 1, budgetEvent(1));
    transport.append(PROJECT, 2, { t: "future.kind", at: T0 });
    transport.append(PROJECT, 3, budgetEvent(3));
    source.start(PROJECT);
    await settle();
    const state = store.getState();
    expect(state.model.lastSeq).toBe(3);
    expect(state.model.appliedCount).toBe(2);
    expect(state.model.unknownCount).toBe(1);
  });
});

describe("swarmSource: failure, retry and malformed pages", () => {
  it("a failed page sets reconnecting and retries with exponential backoff, capped at the maximum", async () => {
    const { transport, scheduler, store, source } = harness();
    transport.append(PROJECT, 1, budgetEvent(1));
    for (let index = 0; index < 4; index += 1) transport.failNext(new SwarmTransportError("timeout", "no reply"));
    source.start(PROJECT);
    await settle();
    expect(store.getState().ui.connection).toBe("reconnecting");
    expect(scheduler.pendingDelays()).toEqual([1_000]);

    scheduler.fireNext();
    await settle();
    expect(scheduler.pendingDelays()).toEqual([2_000]);

    scheduler.fireNext();
    await settle();
    expect(scheduler.pendingDelays()).toEqual([4_000]);

    scheduler.fireNext();
    await settle();
    expect(scheduler.pendingDelays()).toEqual([4_000]);

    scheduler.fireNext();
    await settle();
    expect(store.getState().ui.connection).toBe("live");
    expect(store.getState().model.lastSeq).toBe(1);
    expect(scheduler.pendingDelays()).toEqual([]);
  });

  it("a page for another project is an error, and no event from it is applied", async () => {
    const { transport, scheduler, store, source } = harness();
    transport.respondNextWith({ projectId: "wrong", events: [], skipped: [], nextAfterSeq: 0, latestSeq: 0, hasMore: false });
    source.start(PROJECT);
    await settle();
    expect(store.getState().ui.connection).toBe("reconnecting");
    expect(store.getState().model.lastSeq).toBe(0);
    expect(scheduler.pendingDelays()).toEqual([1_000]);
  });

  it("a page that claims more rows but advances nothing is a stall, not a loop", async () => {
    const { transport, store, source } = harness();
    transport.respondNextWith({ projectId: PROJECT, events: [], skipped: [], nextAfterSeq: 0, latestSeq: 9, hasMore: true });
    source.start(PROJECT);
    await settle();
    expect(store.getState().ui.connection).toBe("reconnecting");
    expect(store.getState().model.appliedCount).toBe(0);
  });
});

describe("swarmSource: project lifecycle", () => {
  it("discards a page that arrives after the project has switched", async () => {
    const { transport, store, source } = harness();
    transport.append("proj-a", 1, budgetEvent(1));
    transport.append("proj-a", 2, budgetEvent(2));
    transport.append("proj-a", 3, budgetEvent(3));
    transport.append("proj-b", 1, budgetEvent(1));
    transport.append("proj-b", 2, budgetEvent(2));

    const release = transport.holdNextPage();
    source.start("proj-a");
    await settle();
    source.start("proj-b");
    await settle();
    release();
    await settle();

    const state = store.getState();
    expect(state.model.projectId).toBe("proj-b");
    expect(state.model.lastSeq).toBe(2);
    expect(state.model.appliedCount).toBe(2);
  });

  it("switching project cancels the abandoned page before the new project asks for its own", async () => {
    const { transport, source } = harness();
    transport.append("proj-a", 1, budgetEvent(1));
    transport.append("proj-b", 1, budgetEvent(1));
    transport.holdNextPage();
    source.start("proj-a");
    await settle();
    source.start("proj-b");
    await settle();

    const cancelAt = transport.log.indexOf("cancel");
    expect(cancelAt).toBeGreaterThan(-1);
    expect(transport.log.lastIndexOf("eventsSince:0")).toBeGreaterThan(cancelAt);
  });

  it("starting the same project twice keeps one live subscription", async () => {
    const { transport, source } = harness();
    source.start(PROJECT);
    await settle();
    source.start(PROJECT);
    await settle();
    expect(transport.log.filter((entry) => entry === "subscribe")).toHaveLength(1);
    expect(transport.listenerCount()).toBe(1);
  });

  it("keeps what it holds when the same project is started again and again", async () => {
    const { transport, store, source } = harness();
    transport.append(PROJECT, 1, budgetEvent(1));
    source.start(PROJECT);
    await settle();
    const held = store.getState().model;
    for (let beat = 0; beat < 100; beat += 1) source.start(PROJECT);
    await settle();
    expect(store.getState().model).toEqual(held);
    expect(transport.listenerCount()).toBe(1);
  });

  it("stop clears the project, unsubscribes, and ignores later live events", async () => {
    const { transport, store, source } = harness();
    transport.append(PROJECT, 1, budgetEvent(1));
    source.start(PROJECT);
    await settle();
    source.stop();
    expect(transport.listenerCount()).toBe(0);
    expect(store.getState().model.projectId).toBeNull();
    expect(store.getState().ui.connection).toBe("paused");
    const before = store.getState();
    transport.publishLive(PROJECT, 2, budgetEvent(2));
    expect(store.getState()).toBe(before);
  });

  it("pause ignores live events and resume catches up from the cursor", async () => {
    const { transport, store, source } = harness();
    for (let seq = 1; seq <= 3; seq += 1) transport.append(PROJECT, seq, budgetEvent(seq));
    source.start(PROJECT);
    await settle();

    source.pause();
    expect(store.getState().ui.connection).toBe("paused");
    transport.append(PROJECT, 4, budgetEvent(4));
    transport.publishLive(PROJECT, 4, budgetEvent(4));
    expect(store.getState().model.lastSeq).toBe(3);

    source.resume();
    await settle();
    expect(transport.calls.at(-1)?.afterSeq).toBe(3);
    expect(store.getState().model.lastSeq).toBe(4);
    expect(store.getState().ui.connection).toBe("live");
  });

  it("a live announcement is made for a phase completed live, never during backfill", async () => {
    const { transport, store, source } = harness();
    transport.append(PROJECT, 1, { t: "phase.completed", at: T0, phase: "discovery" });
    source.start(PROJECT);
    await settle();
    expect(store.getState().ui.announcement).toBeNull();

    transport.publishLive(PROJECT, 2, { t: "phase.completed", at: T0 + 1, phase: "spec" });
    expect(store.getState().ui.announcement?.text).toBe("Phase Spec complete");
  });

  it("a live failure with retrying announces the worker by handle", async () => {
    const { transport, store, source } = harness();
    source.start(PROJECT);
    await settle();
    transport.publishLive(PROJECT, 1, { t: "task.failed", at: T0, id: "w9", taskId: "t-1", error: "boom", retrying: true });
    expect(store.getState().ui.announcement?.text).toBe("Worker w9 failed, retrying");
  });
});

describe("swarmSource: pure page and live decoding", () => {
  it("pageItems decodes readable rows, keeps unreadable ones as opaque, and sorts by seq", () => {
    const page: SwarmEventsSinceResult = {
      projectId: PROJECT,
      events: [
        { seq: 3, projectId: PROJECT, event: budgetEvent(3) },
        { seq: 1, projectId: PROJECT, event: budgetEvent(1) },
      ],
      skipped: [{ seq: 2, t: "future.kind", reason: "unknown" }],
      nextAfterSeq: 3,
      latestSeq: 3,
      hasMore: false,
    };
    const items = pageItems(page, PROJECT);
    expect(items.map((item) => item.seq)).toEqual([1, 2, 3]);
    expect("opaque" in (items[1] ?? {})).toBe(true);
  });

  it("pageItems refuses a row whose seq is not a positive integer", () => {
    const page: SwarmEventsSinceResult = {
      projectId: PROJECT,
      events: [{ seq: 0, projectId: PROJECT, event: budgetEvent(1) }],
      skipped: [],
      nextAfterSeq: 0,
      latestSeq: 0,
      hasMore: false,
    };
    expect(() => pageItems(page, PROJECT)).toThrow(SwarmTransportError);
  });

  it("envelopeFromLive drops another project and an unusable seq, keeps a valid event, and marks an invalid one opaque", () => {
    expect(envelopeFromLive({ projectId: "other", seq: 1, event: budgetEvent(1) }, PROJECT)).toBeNull();
    expect(envelopeFromLive({ projectId: PROJECT, seq: 0, event: budgetEvent(1) }, PROJECT)).toBeNull();
    expect(envelopeFromLive({ projectId: PROJECT, seq: 2, event: budgetEvent(2) }, PROJECT)).toMatchObject({ seq: 2 });
    const invalid = envelopeFromLive({ projectId: PROJECT, seq: 5, event: "not an object" }, PROJECT);
    expect(invalid).toMatchObject({ seq: 5, opaque: true, t: "invalid" });
  });
});

describe("swarmSource: resync after a daemon restart", () => {
  it("backfills from the store's cursor, and a live seq the store already holds is not applied twice", async () => {
    const { transport, store, source } = harness(10);
    for (let seq = 1; seq <= 5; seq += 1) transport.append(PROJECT, seq, budgetEvent(seq));
    source.start(PROJECT);
    await settle();
    expect(store.getState().model.lastSeq).toBe(5);

    // The daemon was down: it kept publishing 6 to 8 to its log, and re-sends seq 5 on the live stream once it is back.
    for (let seq = 6; seq <= 8; seq += 1) transport.append(PROJECT, seq, budgetEvent(seq));
    transport.publishLive(PROJECT, 5, budgetEvent(5));
    source.resync();
    await settle();

    expect(transport.calls.at(-1)?.afterSeq).toBe(5);
    const model = store.getState().model;
    expect(model.lastSeq).toBe(8);
    expect(model.appliedCount).toBe(8);
    expect(model.needsBackfill).toBe(false);
  });

  it("does nothing while the source is stopped", async () => {
    const { transport, source } = harness();
    transport.append(PROJECT, 1, budgetEvent(1));
    source.start(PROJECT);
    await settle();
    source.stop();
    const before = transport.calls.length;
    source.resync();
    await settle();
    expect(transport.calls.length).toBe(before);
  });
});
