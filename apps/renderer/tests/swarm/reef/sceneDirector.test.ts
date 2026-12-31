import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { EPHEMERAL_BUBBLE_MS, HANDOFF_GIVE_UP_MS, HANDOFF_TOTAL_MS, REVERSE_TOTAL_MS } from "../../../src/swarm/reef/director/handoff.js";
import { createRng } from "../../../src/swarm/reef/director/random.js";
import {
  BIG_TICK_GAP_MS,
  MAX_SCENE_LAG_MS,
  POOL_CAPS,
  SceneDirector,
} from "../../../src/swarm/reef/director/SceneDirector.js";
import { deriveFrameInput } from "../../../src/swarm/reef/director/truth.js";
import { initialSwarmState, reduceSwarmState, type SwarmState } from "../../../src/swarm/store/swarmStore.js";
import { envelope, PROJECT, T0 } from "../fixtures.js";

const NOW = T0;

function liveState(): SwarmState {
  let state = reduceSwarmState(initialSwarmState(NOW), { type: "reset", projectId: PROJECT, now: NOW });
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

function advance(director: SceneDirector, startMs: number, durationMs: number, stepMs: number): void {
  for (let t = startMs + stepMs; t <= startMs + durationMs; t += stepMs) director.tick(t);
}

describe("SceneDirector: cold open and no-replay", () => {
  it("hydrates straight to benches with zero swims, zero cues, and zero lag", () => {
    const state = applyEvents(liveState(), 1, [
      spawn("w-1", 0, T0),
      { t: "worker.status", at: T0 + 1, id: "w-1", status: "working" },
      { t: "worker.action", at: T0 + 2, id: "w-1", verb: "Write", object: "app.ts" },
      { t: "context.updated", at: T0 + 3, fill: 0.5, items: [] },
    ]);
    const frame = deriveFrameInput(null, state);
    const director = new SceneDirector({ random: createRng(7) });
    director.apply(frame, T0 + 3);
    const snap = director.snapshot();
    const worker = snap.workers[0];

    expect(frame.hydrate).toBe(true);
    expect(snap.lagMs).toBe(0);
    expect(snap.bottle.fill).toBe(0.5);
    expect(snap.glyphs).toHaveLength(0);
    expect(snap.confetti).toHaveLength(0);
    expect(worker?.phase).toBe("working");
    expect(worker?.x).toBe(worker?.targetX);
    expect(worker?.y).toBe(worker?.targetY);
    expect(worker?.poofCount).toBe(0);
  });
});

describe("SceneDirector: burst coalescing and the 3000 ms lag bound", () => {
  it("coalesces a 200-event burst into one poof per worker and stays within the lag bound", () => {
    const prev = liveState();
    const director = new SceneDirector({ random: createRng(1) });
    director.apply(deriveFrameInput(null, prev), T0);

    const events: SwarmEvent[] = [spawn("w-1", 1, T0), { t: "worker.status", at: T0 + 1, id: "w-1", status: "working" }];
    for (let i = 0; i < 198; i += 1) {
      events.push({ t: "worker.action", at: T0 + 2 + i, id: "w-1", verb: "Edit", object: `file-${String(i + 1)}.ts` });
    }
    const next = applyEvents(prev, 1, events);
    director.apply(deriveFrameInput(prev, next), T0 + 200);
    director.tick(T0 + 250);

    const snap = director.snapshot();
    expect(snap.lagMs).toBeLessThanOrEqual(MAX_SCENE_LAG_MS);
    expect(snap.workers[0]?.poofCount).toBeGreaterThanOrEqual(1);
    expect(snap.workers[0]?.phase).toBe("working");
    expect(snap.bubbleRequests).toHaveLength(1);
    expect(snap.bubbleRequests[0]?.text).toBe("Edit file-198.ts");
  });

  it("does not poof a dock trip that is still swimming (a trip longer than 3 s is not lag)", () => {
    // Nine earlier workers take the desks nearer the table, so the tenth sits in a far corner with a long swim.
    const events = Array.from({ length: 10 }, (_, i) => spawn(`w-${String(i)}`, i, T0));
    const s1 = applyEvents(liveState(), 1, [...events, { t: "worker.status", at: T0 + 1, id: "w-9", status: "idle" }]);
    const director = new SceneDirector({ random: createRng(8) });
    director.apply(deriveFrameInput(null, s1), T0 + 1);
    const last = () => director.snapshot().workers.find((w) => w.id === "w-9");

    director.requestContext("w-9", "auth schema", T0 + 100);
    advance(director, T0 + 100, MAX_SCENE_LAG_MS + 100, 100);
    expect(last()?.phase).toBe("swimToTable");
    expect(last()?.poofCount).toBe(0);
    expect(director.snapshot().lagMs).toBe(0);
  });
});

describe("SceneDirector: handoff beats, reverse flow, and the 10 s give-up", () => {
  it("walks the 7 hand-off beats within 1560 ms, then runs the reverse flow on task completion", () => {
    const s1 = applyEvents(liveState(), 1, [spawn("w-1", 0, T0), { t: "worker.status", at: T0 + 1, id: "w-1", status: "idle" }]);
    const director = new SceneDirector({ random: createRng(2) });
    director.apply(deriveFrameInput(null, s1), T0 + 1);

    const s2 = applyEvents(s1, 3, [{ t: "context.deliver", at: T0 + 10, id: "w-1", requestId: "r-1", itemIds: ["c-1"], kind: "spec" }]);
    director.apply(deriveFrameInput(s1, s2), T0 + 10);

    const seen = new Set<string>();
    let sawDip = false;
    for (let t = T0 + 20; t <= T0 + 8_000; t += 50) {
      director.tick(t);
      const snap = director.snapshot();
      const beat = snap.workers[0]?.handoffBeatId;
      if (beat) seen.add(beat);
      if (snap.bottle.dipPx === 1) sawDip = true;
    }
    expect([...seen].sort()).toEqual(
      ["bottleDip", "dockPop", "envelopeSnap", "headNod", "orbArc", "padFold", "returnLaunch"].sort(),
    );
    expect(sawDip).toBe(true);
    expect(HANDOFF_TOTAL_MS).toBeLessThanOrEqual(1_600);
    // The return swim runs on the path clock, so wait for it to finish rather than assume a fixed time.
    let t = T0 + 8_000;
    while (director.snapshot().workers[0]?.phase !== "idle" && t < T0 + 30_000) {
      t += 100;
      director.tick(t);
    }
    expect(director.snapshot().workers[0]?.phase).toBe("idle");

    const s3 = applyEvents(s2, 4, [{ t: "task.completed", at: T0 + 8_100, id: "w-1", taskId: "t-1", summary: "done" }]);
    director.apply(deriveFrameInput(s2, s3), T0 + 8_100);
    let sawHappy = false;
    for (let t = T0 + 8_150; t <= T0 + 8_100 + REVERSE_TOTAL_MS + 4_000; t += 50) {
      director.tick(t);
      if (director.snapshot().head.happy) sawHappy = true;
    }
    expect(sawHappy).toBe(true);
    expect(director.snapshot().head.happy).toBe(false);
    expect(director.snapshot().workers[0]?.dockSlot).toBeNull();
  });

  it("gives up after HANDOFF_GIVE_UP_MS when no delivery arrives and returns to the bench", () => {
    const s1 = applyEvents(liveState(), 1, [spawn("w-1", 0, T0), { t: "worker.status", at: T0 + 1, id: "w-1", status: "idle" }]);
    const director = new SceneDirector({ random: createRng(3) });
    director.apply(deriveFrameInput(null, s1), T0 + 1);

    director.requestContext("w-1", "auth schema", T0 + 100);
    // Find the moment the worker docks and starts waiting for context.
    let t = T0 + 100;
    while (director.snapshot().workers[0]?.phase !== "requesting" && t < T0 + 20_000) {
      t += 50;
      director.tick(t);
    }
    expect(director.snapshot().workers[0]?.phase).toBe("requesting");
    const docked = t;

    // Still waiting just before the 10 s give-up window closes; gives up right after it.
    advance(director, docked, HANDOFF_GIVE_UP_MS - 500, 100);
    expect(director.snapshot().workers[0]?.phase).toBe("requesting");
    advance(director, docked + HANDOFF_GIVE_UP_MS - 500, 1_000, 100);
    const after = director.snapshot().workers[0];
    expect(after?.phase).toBe("swimToBench");
    expect(after?.dockSlot).toBeNull();
  });
});

describe("SceneDirector: edge cases", () => {
  it("finishes removal of a worker via despawning and promotes the queued 11th worker", () => {
    const events = Array.from({ length: 11 }, (_, i) => spawn(`w-${String(i)}`, i, T0 + i));
    const s1 = applyEvents(liveState(), 1, events);
    const director = new SceneDirector({ random: createRng(4) });
    director.apply(deriveFrameInput(liveState(), s1), T0 + 20);

    expect(director.snapshot().standbyCount).toBe(1);
    expect(director.snapshot().workers.find((w) => w.phase === "standby")?.id).toBe("w-10");

    const s2 = applyEvents(s1, 12, [{ t: "worker.removed", at: T0 + 50, id: "w-0" }]);
    director.apply(deriveFrameInput(s1, s2), T0 + 50);
    expect(director.snapshot().workers.find((w) => w.id === "w-0")?.phase).toBe("despawning");

    advance(director, T0 + 50, 8_000, 100);
    const final = director.snapshot();
    expect(final.workers.find((w) => w.id === "w-0")).toBeUndefined();
    expect(final.workers.find((w) => w.id === "w-10")?.phase).not.toBe("standby");
    expect(final.standbyCount).toBe(0);
  });

  it("jumps to the current truth after a one-hour hidden-tab gap with no catch-up storm", () => {
    const prev = liveState();
    const director = new SceneDirector({ random: createRng(5) });
    const s1 = applyEvents(prev, 1, [spawn("w-1", 0, T0), { t: "worker.status", at: T0 + 1, id: "w-1", status: "working" }]);
    director.apply(deriveFrameInput(prev, s1), T0 + 1);
    director.tick(T0 + 2);

    director.tick(T0 + 2 + 3_600_000 + BIG_TICK_GAP_MS);
    const snap = director.snapshot();
    expect(snap.lagMs).toBe(0);
    expect(snap.workers[0]?.phase).toBe("working");
    expect(snap.glyphs.length).toBeLessThanOrEqual(POOL_CAPS.glyphs);
  });

  it("bounds every pool and the worker list across a 10-worker x 60 s headless run", () => {
    const spawns = Array.from({ length: 10 }, (_, i) => spawn(`w-${String(i)}`, i, T0));
    let state = applyEvents(liveState(), 1, spawns);
    const director = new SceneDirector({ random: createRng(99) });
    director.apply(deriveFrameInput(null, state), T0);

    let seq = 11;
    let maxGlyphs = 0;
    let maxConfetti = 0;
    let maxSparkles = 0;
    let maxInks = 0;
    let maxBubbles = 0;
    let maxEnvelopes = 0;
    let maxWorkers = 0;
    let maxLag = 0;
    for (let ms = 100; ms <= 60_000; ms += 100) {
      if (ms % 500 === 0) {
        const w = `w-${String((ms / 500) % 10)}`;
        const prev = state;
        state = applyEvents(state, seq, [
          { t: "worker.action", at: T0 + ms, id: w, verb: "Write", object: `mod${String(seq)}.ts` },
          { t: "task.completed", at: T0 + ms + 1, id: w, taskId: `t-${String(seq)}`, summary: "ok" },
        ]);
        seq += 2;
        director.apply(deriveFrameInput(prev, state), T0 + ms);
      }
      director.tick(T0 + ms);
      const snap = director.snapshot();
      maxGlyphs = Math.max(maxGlyphs, snap.glyphs.length);
      maxConfetti = Math.max(maxConfetti, snap.confetti.length);
      maxSparkles = Math.max(maxSparkles, snap.sparkles.length);
      maxInks = Math.max(maxInks, snap.inks.length);
      maxBubbles = Math.max(maxBubbles, snap.ambientBubbles.length);
      maxEnvelopes = Math.max(maxEnvelopes, snap.envelopes.length);
      maxWorkers = Math.max(maxWorkers, snap.workers.length);
      maxLag = Math.max(maxLag, snap.lagMs);
    }
    expect(maxGlyphs).toBeLessThanOrEqual(POOL_CAPS.glyphs);
    expect(maxConfetti).toBeLessThanOrEqual(POOL_CAPS.confetti);
    expect(maxSparkles).toBeLessThanOrEqual(POOL_CAPS.sparkles);
    expect(maxInks).toBeLessThanOrEqual(POOL_CAPS.inks);
    expect(maxBubbles).toBeLessThanOrEqual(POOL_CAPS.ambientBubbles);
    expect(maxEnvelopes).toBeLessThanOrEqual(POOL_CAPS.envelopes);
    expect(maxWorkers).toBeLessThanOrEqual(10);
    expect(maxLag).toBeLessThanOrEqual(MAX_SCENE_LAG_MS);
    // Guard against a vacuous run: every batch must actually have been applied by the store.
    expect(state.model.lastSeq).toBe(seq - 1);
  });
});

describe("SceneDirector: status bubbles (spec §6.1)", () => {
  it("shows a red bang bubble on error, and the action bubble returns once the worker recovers", () => {
    const director = new SceneDirector({ random: createRng(9) });
    let state = applyEvents(liveState(), 1, [spawn("w-1", 0, NOW), { t: "worker.action", at: NOW + 1, id: "w-1", verb: "Write", object: "app.ts" }]);
    director.apply(deriveFrameInput(null, state), NOW + 1);

    const beforeError = state;
    state = applyEvents(state, 3, [{ t: "worker.status", at: NOW + 2, id: "w-1", status: "error" }]);
    director.apply(deriveFrameInput(beforeError, state), NOW + 2);
    director.tick(NOW + 2);
    expect(director.snapshot().bubbleRequests).toEqual([expect.objectContaining({ id: "w-1", icon: "bang", alert: true, ephemeral: false })]);

    director.tick(NOW + 60_000);
    expect(director.snapshot().bubbleRequests[0]?.icon).toBe("bang");

    const beforeRecover = state;
    state = applyEvents(state, 4, [{ t: "worker.status", at: NOW + 61_000, id: "w-1", status: "working" }]);
    director.apply(deriveFrameInput(beforeRecover, state), NOW + 61_000);
    director.tick(NOW + 61_000);
    const recovered = director.snapshot().bubbleRequests[0];
    expect(recovered?.alert).toBe(false);
    expect(recovered?.icon).not.toBe("bang");
    expect(recovered?.text).toContain("app.ts");
  });

  it("shows a green check on done for EPHEMERAL_BUBBLE_MS, then the action bubble returns", () => {
    const director = new SceneDirector({ random: createRng(11) });
    const s1 = applyEvents(liveState(), 1, [spawn("w-1", 0, NOW), { t: "worker.action", at: NOW + 1, id: "w-1", verb: "Write", object: "app.ts" }]);
    director.apply(deriveFrameInput(null, s1), NOW + 1);

    const s2 = applyEvents(s1, 3, [{ t: "worker.status", at: NOW + 2, id: "w-1", status: "done" }]);
    director.apply(deriveFrameInput(s1, s2), NOW + 2);
    director.tick(NOW + 2);
    expect(director.snapshot().bubbleRequests[0]).toMatchObject({ icon: "check", alert: false, ephemeral: true });

    director.tick(NOW + 2 + EPHEMERAL_BUBBLE_MS - 1);
    expect(director.snapshot().bubbleRequests[0]?.icon).toBe("check");

    director.tick(NOW + 2 + EPHEMERAL_BUBBLE_MS);
    expect(director.snapshot().bubbleRequests[0]?.icon).not.toBe("check");
  });

  it("exposes the phase age so the renderer can time the wobble and bounce", () => {
    const director = new SceneDirector({ random: createRng(13) });
    const s1 = applyEvents(liveState(), 1, [spawn("w-1", 0, NOW)]);
    director.apply(deriveFrameInput(null, s1), NOW);
    const s2 = applyEvents(s1, 2, [{ t: "worker.status", at: NOW + 1, id: "w-1", status: "error" }]);
    director.apply(deriveFrameInput(s1, s2), NOW + 1_000);
    director.tick(NOW + 1_250);
    expect(director.snapshot().workers[0]?.phaseAgeMs).toBe(250);
  });
});
