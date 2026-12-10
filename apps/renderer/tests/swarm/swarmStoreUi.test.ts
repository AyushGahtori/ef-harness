import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import type { ReducibleEnvelope } from "../../src/swarm/store/model.js";
import {
  createSwarmStore,
  initialSwarmState,
  reduceSwarmState,
  type SwarmState,
} from "../../src/swarm/store/swarmStore.js";
import { envelope, PROJECT, T0 } from "./fixtures.js";

const NOW = T0 + 60_000;

function spawn(id: string, handle: string): ReducibleEnvelope {
  return envelope(1, { t: "worker.spawned", at: T0, worker: { id, handle, hueSlot: 1, role: "builder", model: "model-z", threadId: null } });
}

function connectedState(): SwarmState {
  const reset = reduceSwarmState(initialSwarmState(NOW), { type: "reset", projectId: PROJECT, now: NOW });
  return reduceSwarmState(reset, { type: "sync", connection: "live", hydrating: false });
}

function liveEvents(state: SwarmState, items: readonly ReducibleEnvelope[]): SwarmState {
  return reduceSwarmState(state, { type: "events", origin: "live", items });
}

function phaseDone(seq: number, phase: "discovery" | "spec"): ReducibleEnvelope {
  const event: SwarmEvent = { t: "phase.completed", at: T0 + seq, phase };
  return envelope(seq, event);
}

describe("swarmStore: hovered worker", () => {
  it("setHoveredWorker stores a live worker, and null clears it", () => {
    let state = liveEvents(connectedState(), [spawn("w1", "builder")]);
    state = reduceSwarmState(state, { type: "setHoveredWorker", workerId: "w1" });
    expect(state.ui.hoveredWorkerId).toBe("w1");
    state = reduceSwarmState(state, { type: "setHoveredWorker", workerId: null });
    expect(state.ui.hoveredWorkerId).toBeNull();
  });

  it("hovering an id that is not a live worker stores nothing, and the same hover returns the same state", () => {
    const state = liveEvents(connectedState(), [spawn("w1", "builder")]);
    const ghost = reduceSwarmState(state, { type: "setHoveredWorker", workerId: "ghost" });
    expect(ghost.ui.hoveredWorkerId).toBeNull();
    const hovered = reduceSwarmState(state, { type: "setHoveredWorker", workerId: "w1" });
    expect(reduceSwarmState(hovered, { type: "setHoveredWorker", workerId: "w1" })).toBe(hovered);
  });

  it("the hover is cleared when that worker is removed", () => {
    let state = liveEvents(connectedState(), [spawn("w1", "builder")]);
    state = reduceSwarmState(state, { type: "setHoveredWorker", workerId: "w1" });
    state = liveEvents(state, [envelope(2, { t: "worker.removed", at: T0 + 1, id: "w1" })]);
    expect(state.ui.hoveredWorkerId).toBeNull();
  });

  it("reset clears the hover", () => {
    let state = liveEvents(connectedState(), [spawn("w1", "builder")]);
    state = reduceSwarmState(state, { type: "setHoveredWorker", workerId: "w1" });
    state = reduceSwarmState(state, { type: "reset", projectId: PROJECT, now: NOW });
    expect(state.ui.hoveredWorkerId).toBeNull();
  });

  it("the store dispatch notifies subscribers for a real hover change only", () => {
    const store = createSwarmStore({ now: () => NOW });
    store.dispatch({ type: "reset", projectId: PROJECT, now: NOW });
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store.dispatch({ type: "setHoveredWorker", workerId: "nobody" });
    expect(calls).toBe(0);
  });
});

describe("swarmStore: announcements for events released from a gap", () => {
  it("a phase completion held behind a gap is announced when the gap fills, not when it arrives", () => {
    let state = connectedState();
    state = liveEvents(state, [phaseDone(2, "spec")]);
    expect(state.ui.announcement).toBeNull();
    state = liveEvents(state, [phaseDone(1, "discovery")]);
    // Both released events are announced in seq order, so the newest announcement is the Spec one.
    expect(state.ui.announcement).toEqual({ id: 2, text: "Phase Spec complete" });
  });

  it("events released by a backfill are not announced", () => {
    let state = connectedState();
    state = liveEvents(state, [phaseDone(2, "spec")]);
    state = reduceSwarmState(state, { type: "events", origin: "backfill", items: [phaseDone(1, "discovery")] });
    expect(state.ui.announcement).toBeNull();
    expect(state.model.lastSeq).toBe(2);
  });
});
