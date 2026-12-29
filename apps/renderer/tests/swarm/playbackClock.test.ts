import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { runningPlaybackClocks, startPlaybackClock, type FrameScheduler } from "../../src/swarm/store/playbackClock.js";
import { createSwarmStore } from "../../src/swarm/store/swarmStore.js";
import { envelope, PROJECT, T0 } from "./fixtures.js";

const NOW = T0 + 60_000;

/** A frame scheduler the test steps by hand, so each frame is a deliberate call with a chosen time. */
function manualFrames() {
  let next = 1;
  const queued = new Map<number, (time: number) => void>();
  const frames: FrameScheduler = {
    request: (callback) => {
      const id = next;
      next += 1;
      queued.set(id, callback);
      return id;
    },
    cancel: (id) => {
      queued.delete(id);
    },
  };
  return {
    frames,
    pending: () => queued.size,
    /** Runs the frames queued so far, each at `time`. Frames they request run on the next step. */
    step(time: number) {
      const callbacks = [...queued.values()];
      queued.clear();
      for (const callback of callbacks) callback(time);
    },
  };
}

/** A run of one spawn and then one status per second, so event time and seq agree in one-second steps. */
function playableStore(count: number) {
  const store = createSwarmStore({ now: () => NOW });
  store.dispatch({ type: "reset", projectId: PROJECT, now: NOW });
  const events: SwarmEvent[] = [
    { t: "worker.spawned", at: T0, worker: { id: "w1", handle: "w1", hueSlot: 1, role: "builder", model: "m", threadId: null } },
  ];
  for (let index = 1; index < count; index += 1) {
    events.push({ t: "worker.status", at: T0 + index * 1_000, id: "w1", status: index % 2 === 0 ? "working" : "idle" });
  }
  store.dispatch({ type: "events", origin: "backfill", items: events.map((event, index) => envelope(index + 1, event)) });
  return store;
}

describe("playback clock", () => {
  it("runs one frame at a time, and advances event time at the chosen speed", () => {
    const store = playableStore(20);
    store.dispatch({ type: "replaySpeed", speed: 4 });
    store.dispatch({ type: "replayPlay" });
    const frames = manualFrames();
    const stop = startPlaybackClock(store, frames.frames);
    expect(runningPlaybackClocks()).toBe(1);
    expect(frames.pending()).toBe(1);

    // The first frame only starts the clock; the second moves four event-seconds, as in the replay tests.
    frames.step(NOW + 1_000);
    expect(frames.pending()).toBe(1);
    frames.step(NOW + 2_000);
    expect(store.getState().ui.replay?.seq).toBe(4);
    expect(frames.pending()).toBe(1);

    stop();
    expect(runningPlaybackClocks()).toBe(0);
    expect(frames.pending()).toBe(0);
  });

  it("pausing stops the clock on its next frame, and requests no more frames", () => {
    const store = playableStore(20);
    store.dispatch({ type: "replayPlay" });
    const frames = manualFrames();
    const stop = startPlaybackClock(store, frames.frames);
    frames.step(NOW + 1_000);
    store.dispatch({ type: "replayPause" });
    frames.step(NOW + 2_000);
    expect(runningPlaybackClocks()).toBe(0);
    expect(frames.pending()).toBe(0);
    stop();
    expect(runningPlaybackClocks()).toBe(0);
  });

  it("the stop function cancels the queued frame at once, and is safe to call twice", () => {
    const store = playableStore(20);
    store.dispatch({ type: "replayPlay" });
    const frames = manualFrames();
    const stop = startPlaybackClock(store, frames.frames);
    expect(frames.pending()).toBe(1);
    stop();
    expect(frames.pending()).toBe(0);
    expect(runningPlaybackClocks()).toBe(0);
    stop();
    expect(runningPlaybackClocks()).toBe(0);
  });

  it("Go live ends the clock on its next frame, and the view does not see the replay again", () => {
    const store = playableStore(20);
    store.dispatch({ type: "replayPlay" });
    const frames = manualFrames();
    const stop = startPlaybackClock(store, frames.frames);
    frames.step(NOW + 1_000);
    store.dispatch({ type: "goLive" });
    frames.step(NOW + 2_000);
    expect(store.getState().ui.replay).toBeNull();
    expect(runningPlaybackClocks()).toBe(0);
    expect(frames.pending()).toBe(0);
    stop();
  });

  it("playback reaches the newest event and stops by itself, leaving nothing queued", () => {
    const store = playableStore(12);
    store.dispatch({ type: "replaySpeed", speed: 16 });
    store.dispatch({ type: "replayPlay" });
    const frames = manualFrames();
    const stop = startPlaybackClock(store, frames.frames);
    frames.step(NOW + 1_000);
    frames.step(NOW + 2_000);
    expect(store.getState().ui.replay).toMatchObject({ seq: 12, playing: false });
    expect(runningPlaybackClocks()).toBe(0);
    expect(frames.pending()).toBe(0);
    stop();
  });

  it("each start is a clock of its own, and each stop takes one away", () => {
    const store = playableStore(20);
    store.dispatch({ type: "replayPlay" });
    const frames = manualFrames();
    const first = startPlaybackClock(store, frames.frames);
    const second = startPlaybackClock(store, frames.frames);
    expect(runningPlaybackClocks()).toBe(2);
    first();
    expect(runningPlaybackClocks()).toBe(1);
    second();
    expect(runningPlaybackClocks()).toBe(0);
    expect(frames.pending()).toBe(0);
  });

  it("the view re-renders at each position change, not at each frame", () => {
    // Ten events one event-second apart: playing at 1x runs about 540 frames at 60 fps, and the view should only be told
    // about the ten positions and the end of the run.
    const store = playableStore(10);
    store.dispatch({ type: "replayPlay" });
    let renders = 0;
    store.subscribe(() => {
      renders += 1;
    });
    const frames = manualFrames();
    const stop = startPlaybackClock(store, frames.frames);
    let time = NOW;
    let steps = 0;
    while (frames.pending() > 0 && steps < 1_000) {
      time += 1_000 / 60;
      frames.step(time);
      steps += 1;
    }
    expect(store.getState().ui.replay).toMatchObject({ seq: 10, playing: false });
    expect(steps).toBeGreaterThan(500);
    expect(renders).toBeGreaterThanOrEqual(10);
    expect(renders).toBeLessThanOrEqual(12);
    expect(runningPlaybackClocks()).toBe(0);
    stop();
  });

  it("a change of speed settles the time played so far at the old speed", () => {
    const store = playableStore(40);
    store.dispatch({ type: "replayPlay" });
    store.dispatch({ type: "tick", now: NOW });
    const start = store.getState().ui.replay?.clock ?? 0;
    // Three seconds at 1x, then the speed changes; one second at 4x after that.
    store.dispatch({ type: "replaySpeed", speed: 4, now: NOW + 3_000 });
    expect(store.getState().ui.replay?.clock).toBe(start + 3_000);
    store.dispatch({ type: "tick", now: NOW + 4_000 });
    expect(store.getState().ui.replay?.clock).toBe(start + 3_000 + 4_000);
  });

  it("wall-clock mood ticks (Date.now) do not jump or stop replay driven by performance.now frames", () => {
    const store = playableStore(40);
    store.dispatch({ type: "replaySpeed", speed: 16 });
    store.dispatch({ type: "replayPlay" });
    const frames = manualFrames();
    const stop = startPlaybackClock(store, frames.frames);

    // First rAF frame uses monotonic performance.now() (~1s since page load).
    frames.step(1_000);
    // The 1s mood interval fires with Date.now() (decades larger than performance.now()).
    store.dispatch({ type: "tick", now: Date.now(), source: "mood" });
    // Next rAF frame 250ms later at 16x should advance 4 seconds (seq ~4), NOT jump to seq 40 and stop.
    frames.step(1_250);

    const replay = store.getState().ui.replay;
    expect(replay?.playing).toBe(true);
    expect(replay?.seq).toBeGreaterThan(0);
    expect(replay?.seq).toBeLessThan(10);
    stop();
  });
});
