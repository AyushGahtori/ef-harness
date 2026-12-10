import { describe, expect, it } from "vitest";
import type { SceneSnapshot, WorkerSnapshot } from "../../../src/swarm/reef/director/SceneDirector.js";
import { ActivityClock, drawsThisTick, isFastMotion, QUIET_AFTER_MS, TRIM_AFTER_MS } from "../../../src/swarm/reef/render/frameCap.js";

function worker(overrides: Partial<WorkerSnapshot> = {}): WorkerSnapshot {
  return { id: "w", x: 10, y: 10, targetX: 10, targetY: 10, phase: "working", phaseAgeMs: 5000, ...overrides } as unknown as WorkerSnapshot;
}

function snapshot(overrides: Partial<SceneSnapshot> = {}): SceneSnapshot {
  return {
    workers: [worker()],
    head: { mood: "curious", nodding: false, happy: false },
    bubbleRequests: [],
    glyphs: [],
    confetti: [],
    sparkles: [],
    inks: [],
    envelopes: [],
    ...overrides,
  } as unknown as SceneSnapshot;
}

describe("frame cap: what counts as fast motion", () => {
  it("a calm scene (workers at their seats, no bursts, no pops) is slow", () => {
    expect(isFastMotion(snapshot())).toBe(false);
  });

  it("a swimming worker is fast until it reaches its target", () => {
    expect(isFastMotion(snapshot({ workers: [worker({ x: 40 })] }))).toBe(true);
    expect(isFastMotion(snapshot({ workers: [worker({ y: 40 })] }))).toBe(true);
  });

  it("a bubble that is popping is fast; a settled bubble is not", () => {
    const bubble = { popAgeMs: 50 } as never;
    expect(isFastMotion(snapshot({ bubbleRequests: [bubble] }))).toBe(true);
    expect(isFastMotion(snapshot({ bubbleRequests: [{ popAgeMs: null } as never] }))).toBe(false);
  });

  it("bursts (confetti, sparkles, inks, envelopes) and a nod are fast; the rising glyph filler is slow", () => {
    const one = [{}] as never;
    expect(isFastMotion(snapshot({ glyphs: one }))).toBe(false);
    expect(isFastMotion(snapshot({ confetti: one }))).toBe(true);
    expect(isFastMotion(snapshot({ sparkles: one }))).toBe(true);
    expect(isFastMotion(snapshot({ inks: one }))).toBe(true);
    expect(isFastMotion(snapshot({ envelopes: one }))).toBe(true);
    expect(isFastMotion(snapshot({ head: { mood: "curious", nodding: true, happy: false } }))).toBe(true);
  });

  it("a young error or done worker is wobbling or bouncing, so it is fast; an old one is not", () => {
    expect(isFastMotion(snapshot({ workers: [worker({ phase: "error", phaseAgeMs: 200 })] }))).toBe(true);
    expect(isFastMotion(snapshot({ workers: [worker({ phase: "done", phaseAgeMs: 200 })] }))).toBe(true);
    expect(isFastMotion(snapshot({ workers: [worker({ phase: "error", phaseAgeMs: 60_000 })] }))).toBe(false);
  });
});

describe("frame cap: which ticks draw", () => {
  it("a slow scene draws every second tick and keeps the frame on the others", () => {
    const drawn = [1, 2, 3, 4, 5, 6].filter((tick) => drawsThisTick(tick, false, false));
    expect(drawn).toEqual([2, 4, 6]);
  });

  it("a fast scene draws every tick", () => {
    const drawn = [1, 2, 3, 4].filter((tick) => drawsThisTick(tick, true, false));
    expect(drawn).toEqual([1, 2, 3, 4]);
  });

  it("a forced redraw (first frame, resize) draws even on a skipped tick of a slow scene", () => {
    expect(drawsThisTick(3, false, true)).toBe(true);
  });
});

describe("activity clock: quiet after 10 s with no store event or hover", () => {
  it("is quiet only once the window has passed, and a touch wakes it at once", () => {
    const clock = new ActivityClock(1000);
    expect(clock.isQuiet(1000 + QUIET_AFTER_MS - 1)).toBe(false);
    expect(clock.isQuiet(1000 + QUIET_AFTER_MS)).toBe(true);
    clock.touch(1000 + QUIET_AFTER_MS);
    expect(clock.isQuiet(1000 + QUIET_AFTER_MS + 1)).toBe(false);
  });

  it("isIdleFor measures any window, for the 30 s pool trim", () => {
    const clock = new ActivityClock(0);
    expect(clock.isIdleFor(TRIM_AFTER_MS - 1, TRIM_AFTER_MS)).toBe(false);
    expect(clock.isIdleFor(TRIM_AFTER_MS, TRIM_AFTER_MS)).toBe(true);
  });

  it("an older touch never moves the clock backwards", () => {
    const clock = new ActivityClock(0);
    clock.touch(20_000);
    clock.touch(5_000);
    expect(clock.isQuiet(25_000)).toBe(false);
  });
});
