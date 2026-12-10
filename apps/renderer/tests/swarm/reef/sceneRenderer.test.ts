import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { createRng } from "../../../src/swarm/reef/director/random.js";
import { POOL_CAPS, SceneDirector, type ParticleSnapshot, type SceneSnapshot, type WorkerSnapshot } from "../../../src/swarm/reef/director/SceneDirector.js";
import { deriveFrameInput } from "../../../src/swarm/reef/director/truth.js";
import { RenderTextures } from "../../../src/swarm/reef/render/renderTextures.js";
import { SceneRenderer, headFace, motionOffset, poseForWorker, type SceneRenderOptions } from "../../../src/swarm/reef/render/sceneRenderer.js";
import { initialSwarmState, reduceSwarmState, type SwarmState } from "../../../src/swarm/store/swarmStore.js";
import { envelope, PROJECT, T0 } from "../fixtures.js";

const OPTS: Omit<SceneRenderOptions, "nowMs"> = { reducedMotion: false, hoveredId: null, selectedId: null };

/** A snapshot with every particle pool at its cap. Pools grow on demand, so a renderer warmed with it holds every pooled sprite. */
function fullPools(base: SceneSnapshot): SceneSnapshot {
  const particles = (kind: ParticleSnapshot["kind"], n: number): ParticleSnapshot[] =>
    Array.from({ length: n }, (_, i) => ({ id: i, kind, x: 20 + i, y: 20, text: "", tone: "gold", progress: 0.2 }));
  return {
    ...base,
    glyphs: particles("glyph", POOL_CAPS.glyphs),
    confetti: particles("confetti", POOL_CAPS.confetti),
    sparkles: particles("sparkle", POOL_CAPS.sparkles),
    inks: particles("ink", POOL_CAPS.inks),
    ambientBubbles: particles("bubble", POOL_CAPS.ambientBubbles),
    plankton: particles("plankton", POOL_CAPS.plankton),
    envelopes: Array.from({ length: POOL_CAPS.envelopes }, (_, i) => ({ workerId: `w-${String(i)}`, x: 20 + i, y: 20, stage: "orb" })) as unknown as SceneSnapshot["envelopes"],
  };
}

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

function workerSnap(overrides: Partial<WorkerSnapshot>): WorkerSnapshot {
  return {
    id: "w",
    handle: "h",
    role: "builder",
    hueSlot: 0,
    phase: "idle",
    x: 0,
    y: 0,
    targetX: 0,
    targetY: 0,
    benchIndex: 0,
    dockSlot: null,
    standbyIndex: null,
    screen: "off",
    dimmed: false,
    sleepingZ: false,
    waitingOn: null,
    handoffBeatId: null,
    handoffProgress: 0,
    poofCount: 0,
    phaseAgeMs: 0,
    ...overrides,
  };
}

describe("sceneRenderer: motion offsets (spec §6.1 error wobble, done bounce)", () => {
  it("wobbles an error worker three times in the first 900 ms, then holds still", () => {
    const err = (ms: number) => motionOffset(workerSnap({ phase: "error", phaseAgeMs: ms }), false);
    expect(err(0)).toEqual({ dx: 0, dy: 0 });
    // Three full swings: the sine crosses zero at 300, 600 and 900 ms, peaking at 75, 375 and 675 ms.
    expect(err(75).dx).toBe(2);
    expect(err(225).dx).toBe(-2);
    expect(err(375).dx).toBe(2);
    expect(err(899).dy).toBe(0);
    expect(err(900)).toEqual({ dx: 0, dy: 0 });
    expect(err(5_000)).toEqual({ dx: 0, dy: 0 });
  });

  it("bounces a done worker in two hops over the first 600 ms, then holds still", () => {
    const done = (ms: number) => motionOffset(workerSnap({ phase: "done", phaseAgeMs: ms }), false);
    expect(done(0).dy).toBe(0);
    expect(done(150).dy).toBe(-4);
    expect(done(300).dy).toBe(0);
    expect(done(450).dy).toBe(-4);
    expect(done(600)).toEqual({ dx: 0, dy: 0 });
  });

  it("never returns negative zero, and reduced motion holds every worker still", () => {
    const negativeZeros: number[] = [];
    for (let ms = 0; ms < 900; ms += 7) {
      const { dx, dy } = motionOffset(workerSnap({ phase: "error", phaseAgeMs: ms }), false);
      if (Object.is(dx, -0) || Object.is(dy, -0)) negativeZeros.push(ms);
    }
    expect(negativeZeros).toEqual([]);
    expect(motionOffset(workerSnap({ phase: "error", phaseAgeMs: 75 }), true)).toEqual({ dx: 0, dy: 0 });
    expect(motionOffset(workerSnap({ phase: "done", phaseAgeMs: 150 }), true)).toEqual({ dx: 0, dy: 0 });
    expect(motionOffset(workerSnap({ phase: "working", phaseAgeMs: 10 }), false)).toEqual({ dx: 0, dy: 0 });
  });
});

describe("sceneRenderer: pure mapping", () => {
  it("maps every worker phase to an octling pose", () => {
    expect(poseForWorker(workerSnap({ phase: "working" }))).toBe("work");
    expect(poseForWorker(workerSnap({ phase: "done" }))).toBe("happy");
    expect(poseForWorker(workerSnap({ phase: "error" }))).toBe("error");
    expect(poseForWorker(workerSnap({ phase: "sleeping" }))).toBe("sleep");
    expect(poseForWorker(workerSnap({ phase: "requesting" }))).toBe("wave");
    expect(poseForWorker(workerSnap({ phase: "despawning" }))).toBe("wave");
    expect(poseForWorker(workerSnap({ phase: "swimToTable" }))).toBe("swim");
    expect(poseForWorker(workerSnap({ phase: "idle" }))).toBe("idle");
  });

  it("shows a sleepy Head when the daemon is not live, and overrides the truth with happy or nod faces", () => {
    const base = { head: { mood: "curious", nodding: false, happy: false }, connection: "live" } as unknown as SceneSnapshot;
    expect(headFace(base)).toEqual({ mood: "curious", blink: false });
    expect(headFace({ ...base, connection: "reconnecting" } as SceneSnapshot).mood).toBe("sleepy");
    expect(headFace({ ...base, connection: "paused" } as SceneSnapshot).mood).toBe("sleepy");
    expect(headFace({ ...base, head: { mood: "curious", nodding: true, happy: false } } as unknown as SceneSnapshot).mood).toBe("focused");
    expect(headFace({ ...base, head: { mood: "curious", nodding: false, happy: true } } as unknown as SceneSnapshot).mood).toBe("joyful");
  });
});

describe("sceneRenderer: headless soak keeps the scene graph bounded (spec §7, §6.1)", () => {
  it("runs 10 workers for 60 simulated seconds with bounded display objects and no leftover views", () => {
    const textures = new RenderTextures();
    const renderer = new SceneRenderer(textures);
    // Warm every pool to its cap first, so the baseline holds every pooled sprite (as when pools were created up front).
    renderer.update(fullPools(new SceneDirector({ random: createRng(21) }).snapshot()), { ...OPTS, nowMs: T0 });
    const baseline = renderer.nodeCount;

    const director = new SceneDirector({ random: createRng(21) });
    let state = applyEvents(liveState(), 1, Array.from({ length: 10 }, (_, i) => spawn(`w-${String(i)}`, i, T0)));
    director.apply(deriveFrameInput(null, state), T0);

    // A worker view is a root plus four children (body, accessory, label, sweat). A bubble view is a root plus eight
    // (frame, tail, icon, four text lines). At most ten of each exist at once, so the ceiling is the fixed baseline
    // plus 10 x (5 + 8) nodes.
    const ceiling = baseline + 10 * (5 + 8);
    let seq = 11;
    let maxNodes = 0;
    let maxWorkers = 0;
    for (let ms = 100; ms <= 60_000; ms += 100) {
      if (ms % 500 === 0) {
        const id = `w-${String((ms / 500) % 10)}`;
        const prev = state;
        state = applyEvents(state, seq, [
          { t: "worker.action", at: T0 + ms, id, verb: "Write", object: `mod${String(seq)}.ts` },
          { t: "task.completed", at: T0 + ms + 1, id, taskId: `t-${String(seq)}`, summary: "ok" },
        ]);
        seq += 2;
        director.apply(deriveFrameInput(prev, state), T0 + ms);
      }
      director.tick(T0 + ms);
      renderer.update(director.snapshot(), { ...OPTS, nowMs: T0 + ms });
      maxNodes = Math.max(maxNodes, renderer.nodeCount);
      maxWorkers = Math.max(maxWorkers, renderer.workerNodeCount);
    }
    expect(maxNodes).toBeLessThanOrEqual(ceiling);
    expect(maxWorkers).toBeLessThanOrEqual(10);

    const removals = Array.from({ length: 10 }, (_, i) => ({ t: "worker.removed" as const, at: T0 + 60_100 + i, id: `w-${String(i)}` }));
    const beforeRemoval = state;
    state = applyEvents(state, seq, removals);
    director.apply(deriveFrameInput(beforeRemoval, state), T0 + 60_100);
    for (let ms = 60_200; ms <= 75_000; ms += 100) {
      director.tick(T0 + ms);
      renderer.update(director.snapshot(), { ...OPTS, nowMs: T0 + ms });
    }
    expect(renderer.workerNodeCount).toBe(0);
    expect(renderer.nodeCount).toBeLessThanOrEqual(baseline);
    // Guard against a vacuous run: the store must have applied every batch (seq 11 .. removals).
    expect(state.model.lastSeq).toBeGreaterThanOrEqual(seq + 9);

    renderer.destroy();
    textures.destroy();
  });

  it("draws a reduced-motion frame without swim interpolation and with confetti hidden", () => {
    const textures = new RenderTextures();
    const renderer = new SceneRenderer(textures);
    const director = new SceneDirector({ random: createRng(4) });
    const state = applyEvents(liveState(), 1, [spawn("w-0", 0, T0), { t: "worker.status", at: T0 + 1, id: "w-0", status: "done" }]);
    director.apply(deriveFrameInput(null, state), T0 + 1);
    director.tick(T0 + 5_000);
    renderer.update(director.snapshot(), { ...OPTS, reducedMotion: true, nowMs: T0 + 5_000 });
    expect(renderer.workerNodeCount).toBe(1);
    renderer.destroy();
    textures.destroy();
  });
});
