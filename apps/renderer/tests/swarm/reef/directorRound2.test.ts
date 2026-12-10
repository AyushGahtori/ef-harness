import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { createRng } from "../../../src/swarm/reef/director/random.js";
import { POOL_CAPS, SceneDirector } from "../../../src/swarm/reef/director/SceneDirector.js";
import { TOKEN_WINDOW_MS } from "../../../src/swarm/reef/director/tokenWindow.js";
import { deriveFrameInput } from "../../../src/swarm/reef/director/truth.js";
import { STAGE_MARGIN } from "../../../src/swarm/reef/fx/bubbleLayout.js";
import { STAGE_HEIGHT, STAGE_WIDTH } from "../../../src/swarm/reef/layout/scale.js";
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

function budget(at: number, tokens: number): SwarmEvent {
  return { t: "budget.updated", at, usedUsd: 0.1, limitUsd: 5, tokens };
}

/** Spawns one idle worker at its bench and hydrates the director. Returns the state and the director. */
function idleWorker(seed: number): { state: SwarmState; director: SceneDirector } {
  const state = applyEvents(liveState(), 1, [spawn("w-1", 0, NOW), { t: "worker.status", at: NOW + 1, id: "w-1", status: "idle" }]);
  const director = new SceneDirector({ random: createRng(seed) });
  director.apply(deriveFrameInput(null, state), NOW + 1);
  return { state, director };
}

describe("director round 2: arc load from token deltas (spec §3.4)", () => {
  it("lights the arc as tokens are used, and turns it off once the window is idle", () => {
    const director = new SceneDirector({ random: createRng(31) });
    const s1 = applyEvents(liveState(), 1, [spawn("w-1", 0, NOW), budget(NOW, 0)]);
    director.apply(deriveFrameInput(null, s1), NOW);
    expect(director.snapshot().bottle.arcLoad).toBe(0);

    const s2 = applyEvents(s1, 3, [budget(NOW + 1_000, 6_000)]);
    director.apply(deriveFrameInput(s1, s2), NOW + 1_000);
    director.tick(NOW + 1_000);
    expect(director.snapshot().bottle.arcLoad).toBe(3);

    director.tick(NOW + 1_000 + TOKEN_WINDOW_MS);
    expect(director.snapshot().bottle.arcLoad).toBe(0);
  });

  it("does not read the cumulative count on hydrate as use (a rebuilt store starts idle)", () => {
    const director = new SceneDirector({ random: createRng(36) });
    const s1 = applyEvents(liveState(), 1, [spawn("w-1", 0, NOW), budget(NOW, 900_000)]);
    director.apply(deriveFrameInput(null, s1), NOW);
    director.tick(NOW + 500);
    expect(director.snapshot().bottle.arcLoad).toBe(0);
  });
});

describe("director round 2: store-driven context request (spec §3.7)", () => {
  it("shows \"need: <topic>\" from a context request and sends the worker to the dock", () => {
    const { state, director } = idleWorker(32);
    const s2 = applyEvents(state, 3, [{ t: "context.request", at: NOW + 10, id: "w-1", topic: "auth schema", requestId: "r-1" }]);
    director.apply(deriveFrameInput(state, s2), NOW + 10);
    director.tick(NOW + 10);
    const need = director.snapshot().bubbleRequests.find((b) => b.id === "w-1");
    expect(need?.text).toBe("need: auth schema");
    expect(need?.icon).toBe("question");
    expect(director.snapshot().workers[0]?.phase).toBe("swimToTable");
  });

  it("sends the worker to the dock once when an Ask action and its context request both arrive", () => {
    const { state, director } = idleWorker(37);
    const s2 = applyEvents(state, 3, [
      { t: "worker.action", at: NOW + 10, id: "w-1", verb: "Ask", object: "auth schema" },
      { t: "context.request", at: NOW + 10, id: "w-1", topic: "auth schema", requestId: "r-1" },
    ]);
    director.apply(deriveFrameInput(state, s2), NOW + 10);

    // Nobody delivers, so the worker gives up (10 s), swims back, and must not be sent to the dock a second time.
    let trips = 0;
    let previous = "";
    for (let t = NOW + 10; t <= NOW + 30_000; t += 50) {
      director.tick(t);
      const phase = director.snapshot().workers[0]?.phase ?? "";
      if (phase === "swimToTable" && previous !== "swimToTable") trips += 1;
      previous = phase;
    }
    expect(trips).toBe(1);
  });

  it("pops the \"need\" bubble in as the worker reaches the dock, and the pop ends after 180 ms", () => {
    const { state, director } = idleWorker(38);
    const s2 = applyEvents(state, 3, [{ t: "context.request", at: NOW + 10, id: "w-1", topic: "auth schema", requestId: "r-1" }]);
    director.apply(deriveFrameInput(state, s2), NOW + 10);
    let t = NOW + 10;
    while (director.snapshot().workers[0]?.phase !== "requesting" && t < NOW + 10_000) {
      t += 25;
      director.tick(t);
    }
    expect(director.snapshot().workers[0]?.phase).toBe("requesting");
    expect(director.snapshot().bubbleRequests.find((b) => b.id === "w-1")?.popAgeMs).toBe(0);
    director.tick(t + 100);
    expect(director.snapshot().bubbleRequests.find((b) => b.id === "w-1")?.popAgeMs).toBe(100);
    director.tick(t + 200);
    expect(director.snapshot().bubbleRequests.find((b) => b.id === "w-1")?.popAgeMs).toBeNull();
  });

  it("answers a delivered hand-off with \"got it\" and a pixel sparkle", () => {
    const { state, director } = idleWorker(33);
    const s2 = applyEvents(state, 3, [{ t: "context.request", at: NOW + 10, id: "w-1", topic: "auth schema", requestId: "r-1" }]);
    director.apply(deriveFrameInput(state, s2), NOW + 10);
    let t = NOW + 10;
    while (director.snapshot().workers[0]?.phase !== "requesting" && t < NOW + 10_000) {
      t += 25;
      director.tick(t);
    }
    const s3 = applyEvents(s2, 4, [{ t: "context.deliver", at: t, id: "w-1", requestId: "r-1", itemIds: ["c-1"], kind: "spec" }]);
    director.apply(deriveFrameInput(s2, s3), t);
    director.tick(t);
    expect(director.snapshot().bubbleRequests.find((b) => b.id === "w-1")).toMatchObject({ text: "got it", icon: "sparkle", ephemeral: true });
  });
});

describe("director round 2: hover mini-card and plankton", () => {
  it("turns a hovered worker's bubble into a mini-card with the full text, task and @handle, inside the stage", () => {
    const events: SwarmEvent[] = [];
    for (let i = 0; i < 10; i += 1) events.push(spawn(`w-${String(i)}`, i, NOW));
    events.push({ t: "worker.action", at: NOW + 1, id: "w-0", verb: "Write", object: "a-very-long-file-name-for-the-card.ts" });
    const state = applyEvents(liveState(), 1, events);
    const director = new SceneDirector({ random: createRng(34) });
    director.apply(deriveFrameInput(null, state), NOW + 1);

    for (let i = 0; i < 10; i += 1) {
      director.setHoveredWorker(`w-${String(i)}`);
      director.tick(NOW + 1);
      for (const rect of director.snapshot().bubbles) {
        expect(rect.x).toBeGreaterThanOrEqual(STAGE_MARGIN);
        expect(rect.y).toBeGreaterThanOrEqual(STAGE_MARGIN);
        expect(rect.x + rect.w).toBeLessThanOrEqual(STAGE_WIDTH - STAGE_MARGIN);
        expect(rect.y + rect.h).toBeLessThanOrEqual(STAGE_HEIGHT - STAGE_MARGIN);
      }
    }

    director.setHoveredWorker("w-0");
    director.tick(NOW + 1);
    const card = director.snapshot().bubbleRequests.find((b) => b.id === "w-0");
    expect(card?.card).not.toBeNull();
    expect(card?.card).toContain("@h-w-0");
    expect(card?.card?.some((line) => line.startsWith("task"))).toBe(true);
    // The full action text is kept (the bubble text itself is clamped to 28 characters).
    expect(card?.card?.join(" ")).toContain("a-very-long-file");
  });

  it("has no card for an unhovered worker", () => {
    const { director } = idleWorker(39);
    director.setHoveredWorker(null);
    director.tick(NOW + 2);
    expect(director.snapshot().bubbleRequests.every((b) => b.card === null)).toBe(true);
  });

  it("keeps plankton pooled under its cap over a 60 s run", () => {
    const director = new SceneDirector({ random: createRng(35) });
    director.apply(deriveFrameInput(null, liveState()), NOW);
    let peak = 0;
    for (let t = NOW; t <= NOW + 60_000; t += 100) {
      director.tick(t);
      peak = Math.max(peak, director.snapshot().plankton.length);
    }
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(POOL_CAPS.plankton);
  });
});
