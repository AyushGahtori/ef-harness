import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { createRng } from "../../../src/swarm/reef/director/random.js";
import { SceneDirector, type SceneSnapshot } from "../../../src/swarm/reef/director/SceneDirector.js";
import { deriveFrameInput } from "../../../src/swarm/reef/director/truth.js";
import { RenderTextures } from "../../../src/swarm/reef/render/renderTextures.js";
import { SceneRenderer, type SceneRenderOptions } from "../../../src/swarm/reef/render/sceneRenderer.js";
import { TELEPORT_FADE_MS } from "../../../src/swarm/reef/render/motion.js";
import { initialSwarmState, reduceSwarmState, type SwarmState } from "../../../src/swarm/store/swarmStore.js";
import { envelope, PROJECT, T0 } from "../fixtures.js";

const BASE: Omit<SceneRenderOptions, "nowMs" | "reducedMotion"> = { hoveredId: null, selectedId: null };

function liveState(): SwarmState {
  let state = reduceSwarmState(initialSwarmState(T0), { type: "reset", projectId: PROJECT, now: T0 });
  state = reduceSwarmState(state, { type: "sync", connection: "live", hydrating: false });
  return state;
}

function applyEvents(state: SwarmState, seqStart: number, events: readonly SwarmEvent[]): SwarmState {
  return reduceSwarmState(state, {
    type: "events",
    origin: "live",
    items: events.map((event, index) => envelope(seqStart + index, event, PROJECT)),
  });
}

function spawn(id: string, hueSlot: number, at: number): SwarmEvent {
  return {
    t: "worker.spawned",
    at,
    worker: { id, handle: `h-${id}`, hueSlot: hueSlot % 10, role: "builder", model: "m", threadId: null },
  };
}

describe("renderer round 2: reduced-motion teleport fade (spec §8)", () => {
  it("fades a teleported worker in over TELEPORT_FADE_MS instead of popping it in", () => {
    const state = applyEvents(liveState(), 1, [spawn("w-0", 0, T0), { t: "worker.status", at: T0 + 1, id: "w-0", status: "idle" }]);
    const director = new SceneDirector({ random: createRng(41) });
    director.apply(deriveFrameInput(null, state), T0 + 1);
    const textures = new RenderTextures();
    const renderer = new SceneRenderer(textures, createRng(41));

    renderer.update(director.snapshot(), { ...BASE, reducedMotion: true, nowMs: T0 + 1 });
    expect(renderer.workerAlpha("w-0")).toBe(0);
    renderer.update(director.snapshot(), { ...BASE, reducedMotion: true, nowMs: T0 + 1 + TELEPORT_FADE_MS / 2 });
    expect(renderer.workerAlpha("w-0")).toBeCloseTo(0.5, 6);
    renderer.update(director.snapshot(), { ...BASE, reducedMotion: true, nowMs: T0 + 1 + TELEPORT_FADE_MS });
    expect(renderer.workerAlpha("w-0")).toBe(1);

    renderer.destroy();
    textures.destroy();
  });

  it("does not fade under normal motion, where workers swim rather than teleport", () => {
    const state = applyEvents(liveState(), 1, [spawn("w-0", 0, T0), { t: "worker.status", at: T0 + 1, id: "w-0", status: "idle" }]);
    const director = new SceneDirector({ random: createRng(43) });
    director.apply(deriveFrameInput(null, state), T0 + 1);
    const textures = new RenderTextures();
    const renderer = new SceneRenderer(textures, createRng(43));

    renderer.update(director.snapshot(), { ...BASE, reducedMotion: false, nowMs: T0 + 1 });
    expect(renderer.workerAlpha("w-0")).toBe(1);

    renderer.destroy();
    textures.destroy();
  });
});

describe("renderer round 2: mood flips faster than the 2.5 s hold", () => {
  it("shows the newest mood, and cross-fades from the mood before it, not from a stale one", () => {
    const state = applyEvents(liveState(), 1, [spawn("w-0", 0, T0)]);
    const director = new SceneDirector({ random: createRng(42) });
    director.apply(deriveFrameInput(null, state), T0);
    const base = director.snapshot();
    const textures = new RenderTextures();
    const renderer = new SceneRenderer(textures, createRng(42));
    const withMood = (mood: SceneSnapshot["head"]["mood"]): SceneSnapshot => ({ ...base, head: { mood, nodding: false, happy: false } });

    renderer.update(withMood("curious"), { ...BASE, reducedMotion: false, nowMs: T0 });
    expect(renderer.headMoods).toEqual({ shown: "curious", fadingFrom: null });

    renderer.update(withMood("angry"), { ...BASE, reducedMotion: false, nowMs: T0 + 200 });
    expect(renderer.headMoods).toEqual({ shown: "angry", fadingFrom: "curious" });

    // 300 ms after the last flip, well inside the 2.5 s hold: the second flip must win, and the fade must start
    // from "angry" (the mood on screen), not from "curious".
    renderer.update(withMood("focused"), { ...BASE, reducedMotion: false, nowMs: T0 + 500 });
    expect(renderer.headMoods).toEqual({ shown: "focused", fadingFrom: "angry" });

    renderer.update(withMood("focused"), { ...BASE, reducedMotion: false, nowMs: T0 + 900 });
    expect(renderer.headMoods.shown).toBe("focused");

    renderer.destroy();
    textures.destroy();
  });
});
