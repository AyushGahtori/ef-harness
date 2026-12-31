import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { createRng } from "../../../src/swarm/reef/director/random.js";
import { CELEBRATE_MS, SceneDirector } from "../../../src/swarm/reef/director/SceneDirector.js";
import { deriveFrameInput } from "../../../src/swarm/reef/director/truth.js";
import { initialSwarmState, reduceSwarmState, type SwarmState } from "../../../src/swarm/store/swarmStore.js";
import { envelope, PROJECT, T0 } from "../fixtures.js";

function apply(state: SwarmState, seqStart: number, events: readonly SwarmEvent[]): SwarmState {
  return reduceSwarmState(state, { type: "events", origin: "live", items: events.map((event, i) => envelope(seqStart + i, event, PROJECT)) });
}

function running(): SwarmState {
  let state = reduceSwarmState(initialSwarmState(T0), { type: "reset", projectId: PROJECT, now: T0 });
  state = reduceSwarmState(state, { type: "sync", connection: "live", hydrating: false });
  return apply(state, 1, [
    { t: "worker.spawned", at: T0, worker: { id: "w-0", handle: "h", hueSlot: 0, role: "builder", model: "m", threadId: null } },
    { t: "worker.status", at: T0 + 1, id: "w-0", status: "working" },
  ]);
}

describe("big moments come only from live events", () => {
  it("plays nothing for what was already true when the stage opened", () => {
    const state = apply(running(), 3, [{ t: "phase.completed", at: T0 + 2, phase: "build" }]);
    const director = new SceneDirector({ random: createRng(1) });
    director.apply(deriveFrameInput(null, state), T0);
    const moments = director.snapshot().moments;
    expect([moments?.celebrateAgeMs, moments?.stampAgeMs, moments?.rippleAgeMs, moments?.bellAgeMs]).toEqual([null, null, null, null]);
  });

  it("stamps and ripples for a finished task, and celebrates a finished build once", () => {
    const before = running();
    const director = new SceneDirector({ random: createRng(1) });
    director.apply(deriveFrameInput(null, before), T0);
    const after = apply(before, 3, [
      { t: "task.completed", at: T0 + 2, id: "w-0", taskId: "t", summary: "done" },
      { t: "phase.completed", at: T0 + 3, phase: "build" },
    ]);
    director.apply(deriveFrameInput(before, after), T0 + 100);
    expect(director.snapshot().moments).toMatchObject({ stampAgeMs: 0, rippleAgeMs: 0, celebrateAgeMs: 0 });

    director.tick(T0 + 100 + CELEBRATE_MS);
    expect(director.snapshot().moments).toMatchObject({ stampAgeMs: null, rippleAgeMs: null, celebrateAgeMs: null });
  });

  it("rings the bell when a worker needs the owner", () => {
    const before = running();
    const director = new SceneDirector({ random: createRng(1) });
    director.apply(deriveFrameInput(null, before), T0);
    const after = apply(before, 3, [{ t: "waiting.on", at: T0 + 2, id: "w-0", on: "user", reason: "answer" }]);
    director.apply(deriveFrameInput(before, after), T0 + 50);
    expect(director.snapshot().moments).toMatchObject({ bellAgeMs: 0, lookAtId: "w-0" });
  });
});
