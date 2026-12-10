import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { soundForChange } from "../../src/swarm/reef/ReefCanvas.js";
import { deriveFrameInput } from "../../src/swarm/reef/director/truth.js";
import { createSwarmStore, type SwarmState } from "../../src/swarm/store/swarmStore.js";
import { envelope, PROJECT, T0 } from "./fixtures.js";

const NOW = T0 + 60_000;

const spawn = (id: string): SwarmEvent => ({
  t: "worker.spawned",
  at: T0,
  worker: { id, handle: id, hueSlot: 0, role: "builder", model: "model-z", threadId: null },
});
const ask = (id: string, requestId: string): SwarmEvent => ({ t: "context.request", at: T0, id, topic: "gateway", requestId });
const deliver = (id: string, requestId: string): SwarmEvent => ({
  t: "context.deliver",
  at: T0,
  id,
  requestId,
  itemIds: ["item-1"],
  kind: "spec",
});

/**
 * Four events: two spawns, a request, and then a hand-off from `a` to `b` at seq 4. The hand-off is what makes the sound.
 */
const HANDOFF = deliver("a", "r1");
const RUN: readonly SwarmEvent[] = [spawn("a"), spawn("b"), ask("b", "r1"), HANDOFF];

function storeWithBackfill(count: number) {
  const store = createSwarmStore({ now: () => NOW });
  store.dispatch({ type: "reset", projectId: PROJECT, now: NOW });
  store.dispatch({
    type: "events",
    origin: "backfill",
    items: RUN.slice(0, count).map((event, index) => envelope(index + 1, event)),
  });
  // As the app does once the backfill lands: the view is no longer hydrating, so changes produce cues.
  store.dispatch({ type: "sync", connection: "live", hydrating: false });
  return store;
}

/** The cues and sound for the change from `prev` to `next`, using the same frame input the canvas builds. */
function soundFor(prev: SwarmState | null, next: SwarmState): { cues: readonly string[]; sound: string | null } {
  const frame = deriveFrameInput(prev, next);
  return { cues: frame.cues.map((cue) => cue.kind), sound: soundForChange(prev, next, frame) };
}

describe("ReefCanvas sound: replay makes no sound", () => {
  it("a live hand-off plays its sound", () => {
    const store = storeWithBackfill(3);
    const prev = store.getState();
    store.dispatch({ type: "events", origin: "live", items: [envelope(4, HANDOFF)] });
    const result = soundFor(prev, store.getState());
    expect(result.cues).toContain("handoff");
    expect(result.sound).toBe("handoff");
  });

  it("stepping forward through a replay past a hand-off plays nothing, though the cue is there", () => {
    const store = storeWithBackfill(4);
    store.dispatch({ type: "replaySeek", seq: 3 });
    const prev = store.getState();
    store.dispatch({ type: "replaySeek", seq: 4 });
    const result = soundFor(prev, store.getState());
    expect(result.cues).toContain("handoff");
    expect(result.sound).toBeNull();
  });

  it("going live after a replay plays nothing for the events that arrived during it, though their cue is there", () => {
    const store = storeWithBackfill(3);
    store.dispatch({ type: "replaySeek", seq: 3 });
    const prev = store.getState();
    store.dispatch({ type: "events", origin: "live", items: [envelope(4, HANDOFF)] });
    store.dispatch({ type: "goLive" });
    const result = soundFor(prev, store.getState());
    expect(store.getState().ui.replay).toBeNull();
    expect(result.cues).toContain("handoff");
    expect(result.sound).toBeNull();
  });

  it("the first snapshot and a jump back make no sound", () => {
    const store = storeWithBackfill(4);
    expect(soundFor(null, store.getState()).sound).toBeNull();
    const prev = store.getState();
    store.dispatch({ type: "replaySeek", seq: 2 });
    expect(soundFor(prev, store.getState()).sound).toBeNull();
  });

  it("a live change that is not a hand-off makes no sound", () => {
    const store = storeWithBackfill(2);
    const prev = store.getState();
    store.dispatch({ type: "events", origin: "live", items: [envelope(3, ask("a", "r9"))] });
    expect(soundFor(prev, store.getState()).sound).toBeNull();
  });
});
