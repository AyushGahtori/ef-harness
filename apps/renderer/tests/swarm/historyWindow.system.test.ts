import { describe, expect, it, vi } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { closeGaps, reduce } from "../../src/swarm/store/reducer.js";
import { createSwarmModel, type ReducibleEnvelope, type SwarmModel } from "../../src/swarm/store/model.js";
import { HISTORY_WINDOW_EVENTS, SNAPSHOT_INTERVAL } from "../../src/swarm/store/history.js";
import { createSwarmStore, type SwarmStore } from "../../src/swarm/store/swarmStore.js";
import { loadWindow, REPLAY_LOAD_WINDOW, type HistoryPage, type HistoryPager } from "../../src/swarm/store/historyLoader.js";
import { envelope, PROJECT, T0 } from "./fixtures.js";

/**
 * The history window: the cap holds, a seek before it loads from the source, the replay matches the uncapped history
 * (a reduce from genesis, the definition of the uncapped answer), and a live event during a back-load lands in order.
 */

const WORKERS = 10;
const VERBS = ["Read", "Write", "Edit", "Run", "Test", "Search", "Think", "Plan"] as const;
const OBJECTS = ["state.sql", "routes.ts", "gateway.ts", "schema.sql", "README.md", "build.log"] as const;

/** A run of `total` events: ten spawns, then a simulator-shaped mix of actions, budget samples and status flips. */
function runEvents(total: number): ReducibleEnvelope[] {
  const items: ReducibleEnvelope[] = [];
  for (let i = 0; i < WORKERS; i++) {
    const event: SwarmEvent = {
      t: "worker.spawned",
      at: T0 + 1_000 + i,
      worker: { id: `w-${i}`, handle: `h-${i}`, hueSlot: i % 10, role: "builder", model: "model-a", threadId: null },
    } as SwarmEvent;
    items.push(envelope(i + 1, event, PROJECT));
  }
  for (let seq = WORKERS + 1; seq <= total; seq++) {
    const k = seq;
    let event: SwarmEvent;
    if (k % 20 === 0) {
      event = { t: "budget.updated", at: T0 + k * 1_000, usedUsd: k / 1_000, limitUsd: 50, tokens: k * 10 } as SwarmEvent;
    } else if (k % 97 === 0) {
      event = { t: "worker.status", at: T0 + k * 1_000, id: `w-${k % WORKERS}`, status: k % 194 === 0 ? "waiting" : "working" } as SwarmEvent;
    } else {
      event = {
        t: "worker.action",
        at: T0 + k * 1_000,
        id: `w-${k % WORKERS}`,
        verb: VERBS[k % VERBS.length],
        object: OBJECTS[k % OBJECTS.length],
      } as SwarmEvent;
    }
    items.push(envelope(seq, event, PROJECT));
  }
  return items;
}

/** Built once: most cases need the full history-window cap (100k events). */
const ALL_100K: ReducibleEnvelope[] = runEvents(100_000);
const ALL_60K: ReducibleEnvelope[] = runEvents(60_000);
const ALL_2K: ReducibleEnvelope[] = runEvents(2_000);
const ALL_1K: ReducibleEnvelope[] = runEvents(1_000);
const ALL_100K_PLUS_3: ReducibleEnvelope[] = (() => {
  const items = [...ALL_100K];
  for (let seq = 100_001; seq <= 100_003; seq += 1) {
    const k = seq;
    let event: SwarmEvent;
    if (k % 20 === 0) {
      event = { t: "budget.updated", at: T0 + k * 1_000, usedUsd: k / 1_000, limitUsd: 50, tokens: k * 10 } as SwarmEvent;
    } else if (k % 97 === 0) {
      event = { t: "worker.status", at: T0 + k * 1_000, id: `w-${k % WORKERS}`, status: k % 194 === 0 ? "waiting" : "working" } as SwarmEvent;
    } else {
      event = {
        t: "worker.action",
        at: T0 + k * 1_000,
        id: `w-${k % WORKERS}`,
        verb: VERBS[k % VERBS.length],
        object: OBJECTS[k % OBJECTS.length],
      } as SwarmEvent;
    }
    items.push(envelope(seq, event, PROJECT));
  }
  return items;
})();

const uncappedCache = new WeakMap<readonly ReducibleEnvelope[], Map<number, SwarmModel>>();

/** The uncapped answer: every event at or below `seq`, reduced from genesis, exactly as the live path applies them. */
function uncappedAt(all: readonly ReducibleEnvelope[], seq: number): SwarmModel {
  let bySeq = uncappedCache.get(all);
  if (bySeq === undefined) {
    bySeq = new Map();
    uncappedCache.set(all, bySeq);
  }
  const hit = bySeq.get(seq);
  if (hit !== undefined) return hit;
  let startSeq = 0;
  let model = createSwarmModel(PROJECT);
  for (const prior of bySeq.keys()) {
    if (prior <= seq && prior > startSeq) {
      startSeq = prior;
      model = bySeq.get(prior)!;
    }
  }
  for (const item of all) {
    if (item.seq <= startSeq) continue;
    if (item.seq > seq) break;
    model = closeGaps(reduce(model, item));
  }
  bySeq.set(seq, model);
  return model;
}

/** A store fed by `all` in live batches, the way the source delivers them. */
function feedStore(all: readonly ReducibleEnvelope[], upTo: number = all.length): SwarmStore {
  const store = createSwarmStore({ now: () => T0 });
  store.dispatch({ type: "reset", projectId: PROJECT, projectTitle: "window", now: T0 });
  store.dispatch({ type: "sync", connection: "live", hydrating: false });
  for (let start = 0; start < upTo; start += 10_000) {
    store.dispatch({ type: "events", origin: "live", items: all.slice(start, Math.min(upTo, start + 10_000)) });
  }
  return store;
}

/** A pager over the run: the daemon's `swarm.events.since`, seqs are 1..n in order. */
function pagerOver(all: readonly ReducibleEnvelope[]): HistoryPager {
  return async (_projectId, afterSeq, limit): Promise<HistoryPage> => {
    const items = all.slice(afterSeq, afterSeq + limit);
    const nextAfterSeq = items.length > 0 ? (items[items.length - 1]?.seq ?? afterSeq) : afterSeq;
    return { items, hasMore: nextAfterSeq < all.length, nextAfterSeq };
  };
}

/** A small seeded generator, so the five random seqs are the same on every run. */
function seededSeqs(count: number, max: number, seed: number): number[] {
  let state = seed;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out.push(1 + (state % max));
  }
  return out;
}

describe("history window: the cap", () => {
  it("holds the log and the snapshots under the window with 100k events", () => {
    const total = 100_000;
    const all = ALL_100K;
    const store = feedStore(all);
    const history = store.getState().history;
    expect(history.log.length).toBeLessThanOrEqual(HISTORY_WINDOW_EVENTS + SNAPSHOT_INTERVAL);
    expect(history.log.length).toBeGreaterThanOrEqual(HISTORY_WINDOW_EVENTS);
    // Every event is counted, whether it is still in the window or dropped into the base.
    expect(history.offset + history.log.length).toBe(total);
    // The base snapshot sits at the window's start, and the snapshots kept are all inside it.
    expect(history.snapshots[0]?.count).toBe(history.offset);
    expect(history.snapshots.length).toBeLessThanOrEqual(Math.ceil((HISTORY_WINDOW_EVENTS + SNAPSHOT_INTERVAL) / SNAPSHOT_INTERVAL) + 1);
    // The base reflects everything dropped, so the window answers from its start onward.
    expect(history.baseSeq).toBeGreaterThan(0);
    expect(history.log[0]?.seq).toBe(history.baseSeq + 1);
  });
});

describe("history window: replay equivalence with the uncapped history", () => {
  it("answers five random seqs (live window and older) exactly as the uncapped replay does", async () => {
    const total = 100_000;
    const all = ALL_100K;
    const store = feedStore(all);
    const pager = pagerOver(all);
    store.setHistoryPager(pager);
    const seqs = seededSeqs(5, total, 0x5eed);
    for (const seq of seqs) {
      store.dispatch({ type: "replaySeek", seq });
      await vi.waitFor(() => expect(store.getState().ui.replay?.loadSeq ?? null).toBeNull());
      expect(store.getState().ui.replay?.seq).toBe(seq);
      expect(store.getState().model).toEqual(uncappedAt(all, seq));
    }
    store.dispatch({ type: "goLive" });
  });

  it("a seek inside the live window never calls the source", () => {
    const all = ALL_100K;
    const store = feedStore(all);
    let calls = 0;
    store.setHistoryPager(async (...args) => {
      calls += 1;
      return pagerOver(all)(...args);
    });
    const liveStart = store.getState().history.baseSeq + 1;
    const seq = liveStart + 500;
    store.dispatch({ type: "replaySeek", seq });
    expect(store.getState().ui.replay?.seq).toBe(seq);
    expect(store.getState().ui.replay?.loadSeq).toBeNull();
    expect(calls).toBe(0);
    expect(store.getState().model).toEqual(uncappedAt(all, seq));
  });
});

describe("history window: scrub-back loads from the source", () => {
  it("a seek before the window pages the events in, shows the uncapped answer, and never blocks the live view", async () => {
    const total = 100_000;
    const all = ALL_100K;
    const store = feedStore(all);
    const reads: string[] = [];
    const pager = pagerOver(all);
    store.setHistoryPager(async (projectId, afterSeq, limit) => {
      reads.push(`${afterSeq}:${limit}`);
      return pager(projectId, afterSeq, limit);
    });
    const seq = 1_000;
    store.dispatch({ type: "replaySeek", seq });
    // While the load runs the replay is waiting, and the live model is not held back.
    expect(store.getState().ui.replay?.loadSeq).toBe(seq);
    await vi.waitFor(() => expect(store.getState().ui.replay?.loadSeq ?? null).toBeNull());
    expect(reads[0]).toBe("0:200");
    expect(store.getState().ui.replay?.older).not.toBeNull();
    expect(store.getState().model).toEqual(uncappedAt(all, seq));
    // The loaded window is itself bounded.
    expect(store.getState().ui.replay?.older?.history.log.length ?? 0).toBeLessThanOrEqual(REPLAY_LOAD_WINDOW + SNAPSHOT_INTERVAL);
    store.dispatch({ type: "goLive" });
    expect(store.getState().ui.replay).toBeNull();
  });

  it("retries a page the transport refused as busy, then loads", async () => {
    const all = ALL_2K;
    const store = feedStore(all, 1_000);
    // A window that is short of the live cap: genesis read through the same pager.
    let busyOnce = true;
    const pager = pagerOver(all);
    store.setHistoryPager(async (projectId, afterSeq, limit) => {
      if (busyOnce) {
        busyOnce = false;
        throw Object.assign(new Error("a live backfill is in flight"), { code: "busy" });
      }
      return pager(projectId, afterSeq, limit);
    });
    store.dispatch({ type: "replaySeek", seq: 300 });
    await vi.waitFor(() => expect(store.getState().ui.replay?.loadSeq ?? null).toBeNull());
    expect(store.getState().model).toEqual(uncappedAt(all, 300));
  });
});

describe("history window: a live event during a back-load lands in the right place", () => {
  it("keeps the live window in seq order and the replay at its seq", async () => {
    const total = 100_000;
    const all = ALL_100K_PLUS_3;
    const store = feedStore(all, total);
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pager = pagerOver(all);
    store.setHistoryPager(async (projectId, afterSeq, limit) => {
      if (afterSeq === 0) await gate;
      return pager(projectId, afterSeq, limit);
    });
    store.dispatch({ type: "replaySeek", seq: 500 });
    expect(store.getState().ui.replay?.loadSeq).toBe(500);
    // Live events arrive while the back-load waits on its first page.
    store.dispatch({ type: "events", origin: "live", items: all.slice(total, total + 3) });
    expect(store.getState().ui.liveSeq).toBe(total + 3);
    release?.();
    await vi.waitFor(() => expect(store.getState().ui.replay?.loadSeq ?? null).toBeNull());
    const history = store.getState().history;
    const tail = history.log.slice(-3).map((entry) => entry.seq);
    expect(tail).toEqual([total + 1, total + 2, total + 3]);
    // No duplicate or out-of-order seqs in the live window.
    for (let index = 1; index < history.log.length; index += 1) {
      expect(history.log[index]!.seq).toBe(history.log[index - 1]!.seq + 1);
    }
    expect(store.getState().model).toEqual(uncappedAt(all, 500));
    expect(store.getState().live).toEqual(uncappedAt(all, total + 3));
  });
});

describe("history window: playback across windows", () => {
  it("plays from the start of the run through several loads and matches the uncapped answer at the end", async () => {
    const total = 100_000;
    const all = ALL_100K;
    const store = feedStore(all);
    const pager = pagerOver(all);
    store.setHistoryPager(pager);
    // Speed 16 and one event per second of event time: a 100 s wall step moves the clock 1600 s, about 1600 events per tick,
    // so the run crosses several loaded windows.
    store.dispatch({ type: "replaySpeed", speed: 16, now: 0 });
    store.dispatch({ type: "replayPlay" });
    let now = 0;
    for (let step = 0; step < 80; step += 1) {
      now += 500_000;
      store.dispatch({ type: "tick", now });
      const replay = store.getState().ui.replay;
      if (replay !== null && replay.loadSeq !== null) {
        await vi.waitFor(() => expect(store.getState().ui.replay?.loadSeq ?? null).toBeNull());
      }
      const current = store.getState().ui.replay;
      if (current !== null && !current.playing && current.loadSeq === null && current.seq >= total) break;
    }
    const final = store.getState().ui.replay;
    expect(final).not.toBeNull();
    expect(final?.seq).toBe(total);
    expect(store.getState().model).toEqual(uncappedAt(all, total));
  });
});

describe("history window: the loader on its own", () => {
  it("reads from genesis into a window whose base reflects the events before it", async () => {
    const all = ALL_60K;
    const window = await loadWindow(pagerOver(all), { projectId: PROJECT, seq: 40_000, window: 5_000, isCurrent: () => true });
    expect(window).not.toBeNull();
    const history = window!.history;
    expect(history.baseSeq).toBe(40_000 - 2_500);
    expect(history.log.length).toBe(5_000);
    expect(history.log[0]?.seq).toBe(history.baseSeq + 1);
    expect(window!.endSeq).toBe(history.log[history.log.length - 1]?.seq);
  });

  it("stops without a window when the load is no longer wanted", async () => {
    const all = ALL_1K;
    const window = await loadWindow(pagerOver(all), { projectId: PROJECT, seq: 500, isCurrent: () => false });
    expect(window).toBeNull();
  });
});
