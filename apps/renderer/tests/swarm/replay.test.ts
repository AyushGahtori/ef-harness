import { describe, expect, it } from "vitest";
import { createSwarmStore } from "../../src/swarm/store/swarmStore.js";
import { EMPTY_HISTORY, modelAtSeq, SNAPSHOT_INTERVAL } from "../../src/swarm/store/history.js";
import { createSwarmModel, type ReducibleEnvelope } from "../../src/swarm/store/model.js";
import { envelope, PROJECT, T0 } from "./fixtures.js";
import { longRun } from "./replayRun.js";

const NOW = T0 + 60_000;

function started() {
  const store = createSwarmStore({ now: () => NOW });
  store.dispatch({ type: "reset", projectId: PROJECT, now: NOW });
  return store;
}

/** Feeds envelopes in pages, the way the backfill source does. */
function backfill(store: ReturnType<typeof started>, items: readonly ReducibleEnvelope[], page = 200): void {
  for (let start = 0; start < items.length; start += page) {
    store.dispatch({ type: "events", origin: "backfill", items: items.slice(start, start + page) });
  }
}

function spawn(seq: number, id: string): ReducibleEnvelope {
  return envelope(seq, { t: "worker.spawned", at: T0, worker: { id, handle: id, hueSlot: 1, role: "builder", model: "m", threadId: null } });
}

function status(seq: number, id: string, value: "idle" | "working" | "waiting", at = T0 + seq * 1_000): ReducibleEnvelope {
  return envelope(seq, { t: "worker.status", at, id, status: value });
}

describe("replay: the same state as live, at every point", () => {
  it("replay equals the live state at every 500th seq of a 5,000-event run", () => {
    const store = started();
    const liveAt = new Map<number, ReturnType<typeof createSwarmModel>>();
    for (const item of longRun(5_000)) {
      store.dispatch({ type: "events", origin: "live", items: [item] });
      if (item.seq % 500 === 0) liveAt.set(item.seq, store.getState().live);
    }
    expect(liveAt.size).toBe(10);
    const history = store.getState().history;
    for (const [seq, expected] of liveAt) {
      expect(modelAtSeq(history, PROJECT, seq)).toEqual(expected);
    }
    // Through the store, which is what the panel and the Reef read: a seek shows the same model.
    for (const [seq, expected] of liveAt) {
      store.dispatch({ type: "replaySeek", seq });
      expect(store.getState().model).toEqual(expected);
    }
  });

  it("snapshots are taken every SNAPSHOT_INTERVAL entries", () => {
    const store = started();
    backfill(store, longRun(2_000));
    expect(store.getState().history.log).toHaveLength(2_000);
    expect(store.getState().history.snapshots).toHaveLength(Math.floor(2_000 / SNAPSHOT_INTERVAL));
  });
});

describe("replay: seek performance", () => {
  it("a seek anywhere in a 5,000-event run takes under 50 ms", () => {
    const store = started();
    backfill(store, longRun(5_000));
    const seeks = Array.from({ length: 40 }, (_, index) => (index * 127 + 13) % 5_000);
    seeks.push(4_999, 1, 256, 257);
    let worst = 0;
    for (const seq of seeks) {
      const started = performance.now();
      store.dispatch({ type: "replaySeek", seq });
      worst = Math.max(worst, performance.now() - started);
    }
    expect(store.getState().ui.replay?.seq).toBe(257);
    expect(worst).toBeLessThan(50);
  });
});

describe("replay: announcements", () => {
  it("no announcement fires during a replay, and going live does not replay one", () => {
    const store = started();
    store.dispatch({ type: "events", origin: "live", items: [spawn(1, "w1")] });
    store.dispatch({
      type: "events",
      origin: "live",
      items: [envelope(2, { t: "phase.completed", at: T0 + 2_000, phase: "discovery" })],
    });
    const announced = store.getState().ui.announcement;
    expect(announced?.text).toBe("Phase Discovery complete");

    store.dispatch({ type: "replaySeek", seq: 1 });
    expect(store.getState().ui.announcement).toBe(announced);

    // A live phase completion that arrives while replaying is held back, and is not spoken.
    store.dispatch({
      type: "events",
      origin: "live",
      items: [envelope(3, { t: "phase.completed", at: T0 + 3_000, phase: "spec" })],
    });
    expect(store.getState().ui.announcement).toBe(announced);
    expect(store.getState().live.lastSeq).toBe(3);

    store.dispatch({ type: "goLive" });
    expect(store.getState().ui.announcement).toBe(announced);
    expect(store.getState().model.lastSeq).toBe(3);
  });
});

describe("replay: edge cases", () => {
  it("an empty log has nothing to replay, and every replay control is a no-op", () => {
    const store = started();
    store.dispatch({ type: "replayStart" });
    store.dispatch({ type: "replaySeek", seq: 5 });
    store.dispatch({ type: "replayPlay" });
    const state = store.getState();
    expect(state.ui.liveSeq).toBe(0);
    expect(state.ui.replay).toBeNull();
    expect(state.history.log).toHaveLength(0);
    expect(state.history.snapshots).toHaveLength(0);
    expect(modelAtSeq(EMPTY_HISTORY, PROJECT, 0)).toEqual(createSwarmModel(PROJECT));
  });

  it("a seq gap inside the replay range: seeks past the gap see the events after it once the gap closes", () => {
    const store = started();
    store.dispatch({ type: "events", origin: "backfill", items: [spawn(1, "w1"), status(2, "w1", "waiting")] });
    // Seq 3 never arrives. 4 and 5 wait behind the gap, so the view cannot show them yet.
    store.dispatch({ type: "events", origin: "backfill", items: [status(4, "w1", "idle"), status(5, "w1", "working")] });
    expect(store.getState().ui.liveSeq).toBe(2);
    expect(store.getState().history.log).toHaveLength(2);

    store.dispatch({ type: "closeGaps" });
    expect(store.getState().ui.liveSeq).toBe(5);
    expect(store.getState().history.log.map((entry) => entry.seq)).toEqual([1, 2, 4, 5]);

    store.dispatch({ type: "replaySeek", seq: 5 });
    expect(store.getState().model.lastSeq).toBe(5);
    expect(store.getState().model.workers["w1"]?.status).toBe("working");

    // Seq 3 is absent, so the state at 3 is the state after 2.
    store.dispatch({ type: "replaySeek", seq: 3 });
    expect(store.getState().model.lastSeq).toBe(2);
    expect(store.getState().model.workers["w1"]?.status).toBe("waiting");

    store.dispatch({ type: "replaySeek", seq: 4 });
    expect(store.getState().model.workers["w1"]?.status).toBe("idle");
  });

  it("live events that arrive during a replay are buffered and held back until Go live", () => {
    const store = started();
    backfill(store, longRun(20));
    store.dispatch({ type: "replaySeek", seq: 10 });
    expect(store.getState().model.lastSeq).toBe(10);

    const later = longRun(25).slice(20);
    for (const item of later) store.dispatch({ type: "events", origin: "live", items: [item] });

    const state = store.getState();
    expect(state.model.lastSeq).toBe(10);
    expect(state.ui.replay?.buffered).toBe(5);
    expect(state.live.lastSeq).toBe(25);
    expect(state.ui.liveSeq).toBe(25);

    store.dispatch({ type: "goLive" });
    expect(store.getState().model.lastSeq).toBe(25);
    expect(store.getState().ui.replay).toBeNull();
  });

  it("playback advances event time at the chosen speed and stops at the end of the run", () => {
    const store = started();
    // Event k happens k seconds after T0, so the event time and the seq agree in one-second steps.
    const items = [spawn(1, "w1"), ...Array.from({ length: 19 }, (_, index) => status(index + 2, "w1", "working", T0 + (index + 1) * 1_000))];
    backfill(store, items);
    store.dispatch({ type: "replaySpeed", speed: 4 });
    store.dispatch({ type: "replayPlay" });
    expect(store.getState().ui.replay?.seq).toBe(0);

    // The first tick only starts the clock. After one wall second at 4x, four event-seconds have passed.
    store.dispatch({ type: "tick", now: NOW + 1_000 });
    store.dispatch({ type: "tick", now: NOW + 2_000 });
    expect(store.getState().ui.replay?.seq).toBe(4);
    expect(store.getState().ui.replay?.playing).toBe(true);

    for (let step = 3; step <= 10; step += 1) store.dispatch({ type: "tick", now: NOW + step * 1_000 });
    expect(store.getState().ui.replay?.seq).toBe(20);
    expect(store.getState().ui.replay?.playing).toBe(false);
  });

  it("pausing stops the clock and seeking pauses playback", () => {
    const store = started();
    backfill(store, longRun(30));
    store.dispatch({ type: "replayPlay" });
    store.dispatch({ type: "replayPause" });
    expect(store.getState().ui.replay?.playing).toBe(false);
    store.dispatch({ type: "replaySeek", seq: 12 });
    expect(store.getState().ui.replay?.seq).toBe(12);
    expect(store.getState().ui.replay?.playing).toBe(false);
  });

  it("a replay that is already at the end of the run starts again from the beginning when played", () => {
    const store = started();
    backfill(store, longRun(30));
    store.dispatch({ type: "replaySeek", seq: 30 });
    store.dispatch({ type: "replayPlay" });
    expect(store.getState().ui.replay?.seq).toBe(0);
  });
});
