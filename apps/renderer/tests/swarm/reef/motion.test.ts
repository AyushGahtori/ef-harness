import { describe, expect, it } from "vitest";
import { createRng } from "../../../src/swarm/reef/director/random.js";
import {
  ARC_PERIOD_MS,
  BLINK_LENGTH_MS,
  BLINK_MAX_GAP_MS,
  BLINK_MIN_GAP_MS,
  BlinkClock,
  POP_MS,
  TELEPORT_FADE_MS,
  arcIntervalMs,
  breathFrame,
  popScale,
  teleportFade,
} from "../../../src/swarm/reef/render/motion.js";

describe("motion: Head breathing (spec §3.3, 1 px every 2 s, off under reduced motion)", () => {
  it("lifts the Head for the second half of each 2 s cycle", () => {
    expect(breathFrame(0, false)).toBe(0);
    expect(breathFrame(999, false)).toBe(0);
    expect(breathFrame(1_000, false)).toBe(1);
    expect(breathFrame(1_999, false)).toBe(1);
    expect(breathFrame(2_000, false)).toBe(0);
    expect(breathFrame(3_000, false)).toBe(1);
  });

  it("holds still under reduced motion", () => {
    for (let t = 0; t < 10_000; t += 333) expect(breathFrame(t, true)).toBe(0);
  });
});

describe("motion: reduced-motion teleport fade (spec §8)", () => {
  it("starts at 0 at the jump, is half way at half the fade, and reaches 1 once the fade is over", () => {
    expect(teleportFade(1_000, 1_000)).toBe(0);
    expect(teleportFade(1_000, 1_000 + TELEPORT_FADE_MS / 2)).toBeCloseTo(0.5, 6);
    expect(teleportFade(1_000, 1_000 + TELEPORT_FADE_MS)).toBe(1);
    expect(teleportFade(1_000, 9_000)).toBe(1);
    expect(teleportFade(1_000, 500)).toBe(0);
  });
});

describe("motion: hand-off bubble pop (spec §3.7 beat 1, scale 0 to 1.15 to 1 in 180 ms)", () => {
  it("runs 0, then 1.15 at the midpoint, then 1 at the end", () => {
    expect(popScale(0)).toBe(0);
    expect(popScale(POP_MS / 2)).toBeCloseTo(1.15, 9);
    expect(popScale(POP_MS / 4)).toBeCloseTo(0.575, 9);
    expect(popScale(POP_MS * 0.75)).toBeCloseTo(1.075, 9);
    expect(popScale(POP_MS)).toBe(1);
  });

  it("is 1 outside the pop, before and after", () => {
    expect(popScale(-10)).toBe(1);
    expect(popScale(POP_MS + 500)).toBe(1);
  });
});

describe("motion: bottle arc rate from the arc load (spec §3.4)", () => {
  it("draws no arc at load 0", () => {
    expect(arcIntervalMs(0)).toBeNull();
    expect(arcIntervalMs(-3)).toBeNull();
    expect(arcIntervalMs(Number.NaN)).toBeNull();
  });

  it("gets faster as the load rises, and is capped at four steps", () => {
    expect(arcIntervalMs(1)).toBe(ARC_PERIOD_MS);
    expect(arcIntervalMs(2)).toBe(ARC_PERIOD_MS / 2);
    expect(arcIntervalMs(4)).toBe(ARC_PERIOD_MS / 4);
    expect(arcIntervalMs(9)).toBe(ARC_PERIOD_MS / 4);
  });
});

describe("motion: blink clock (spec §3.3, random every 3 to 6 s, seeded so it can be replayed)", () => {
  const STEP = 16;
  const SIXTY_S = 60_000;

  function closedFrames(seed: number): boolean[] {
    const clock = new BlinkClock(createRng(seed));
    const frames: boolean[] = [];
    for (let t = 1_000; t <= 1_000 + SIXTY_S; t += STEP) frames.push(clock.isClosed(t));
    return frames;
  }

  it("replays the same schedule for the same seed, and a different one for another seed", () => {
    expect(closedFrames(7)).toEqual(closedFrames(7));
    expect(closedFrames(7)).not.toEqual(closedFrames(8));
  });

  it("blinks at random gaps between 3 and 6 s, each lasting about BLINK_LENGTH_MS", () => {
    const frames = closedFrames(11);
    const starts: number[] = [];
    frames.forEach((closed, i) => {
      if (closed && !frames[i - 1]) starts.push(i * STEP);
    });
    expect(starts.length).toBeGreaterThanOrEqual(10);
    for (let i = 1; i < starts.length; i += 1) {
      const gap = (starts[i] ?? 0) - (starts[i - 1] ?? 0);
      expect(gap).toBeGreaterThanOrEqual(BLINK_MIN_GAP_MS - STEP);
      expect(gap).toBeLessThanOrEqual(BLINK_MAX_GAP_MS + STEP);
    }
    const closedCount = frames.filter(Boolean).length;
    expect(closedCount / starts.length).toBeGreaterThanOrEqual((BLINK_LENGTH_MS - STEP) / STEP - 1);
    expect(closedCount / starts.length).toBeLessThanOrEqual((BLINK_LENGTH_MS + STEP) / STEP + 1);
  });

  it("does not replay the blinks missed during a long jump (a hidden tab)", () => {
    const clock = new BlinkClock(createRng(3));
    expect(clock.isClosed(0)).toBe(false);
    const tenMinutes = 600_000;
    expect(clock.isClosed(tenMinutes)).toBe(false);
    // The next blink is scheduled from the jump, so nothing closes within one minimum gap of it.
    for (let t = tenMinutes + 1; t < tenMinutes + BLINK_MIN_GAP_MS; t += STEP) expect(clock.isClosed(t)).toBe(false);
  });
});
