import { describe, expect, it } from "vitest";
import {
  TimelineError,
  activeBeat,
  clamp01,
  easeInOutSine,
  easeOutCubic,
  lerpClamped,
  linear,
  popScale,
  validateBeats,
  type Beat,
} from "../../../src/swarm/reef/time/easing.js";

describe("easing curves", () => {
  it("clamps and evaluates curves at endpoints and midpoints", () => {
    expect(clamp01(-0.5)).toBe(0);
    expect(clamp01(1.5)).toBe(1);
    expect(clamp01(Number.NaN)).toBe(0);
    expect(linear(0.25)).toBe(0.25);
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeInOutSine(0.5)).toBeCloseTo(0.5, 6);
    expect(popScale(0)).toBe(0);
    expect(popScale(0.5)).toBeCloseTo(1.15, 6);
    expect(popScale(1)).toBeCloseTo(1, 6);
    expect(lerpClamped(10, 20, 2)).toBe(20);
  });
});

describe("validateBeats and activeBeat", () => {
  const valid: readonly Beat[] = [
    { id: "a", startMs: 0, durationMs: 100 },
    { id: "b", startMs: 100, durationMs: 250 },
  ];

  it("returns total duration for contiguous beats and finds activeBeat", () => {
    expect(validateBeats(valid)).toBe(350);
    expect(activeBeat(valid, -1)).toBeNull();
    expect(activeBeat(valid, 0)).toEqual({ beat: valid[0], progress: 0 });
    expect(activeBeat(valid, 100)).toEqual({ beat: valid[1], progress: 0 });
    expect(activeBeat(valid, 225)).toEqual({ beat: valid[1], progress: 0.5 });
    expect(activeBeat(valid, 350)).toBeNull();
  });

  it("throws TimelineError on gaps, overlaps, duplicates, non-positive durations, and non-finite times", () => {
    expect(() => validateBeats([{ id: "a", startMs: 0, durationMs: 100 }, { id: "b", startMs: 120, durationMs: 50 }])).toThrow(
      TimelineError,
    );
    expect(() => validateBeats([{ id: "a", startMs: 0, durationMs: 100 }, { id: "b", startMs: 90, durationMs: 50 }])).toThrow(
      TimelineError,
    );
    expect(() => validateBeats([{ id: "a", startMs: 0, durationMs: 100 }, { id: "a", startMs: 100, durationMs: 50 }])).toThrow(
      TimelineError,
    );
    expect(() => validateBeats([{ id: "a", startMs: 0, durationMs: 0 }])).toThrow(TimelineError);
    expect(() => validateBeats([{ id: "a", startMs: 10, durationMs: 50 }])).toThrow(TimelineError);
    expect(() => validateBeats([{ id: "a", startMs: 0, durationMs: Number.POSITIVE_INFINITY }])).toThrow(TimelineError);
  });
});
