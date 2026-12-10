import { describe, expect, it, vi } from "vitest";
import { DEFAULT_FRAME_BUDGET_MS, FrameMeter } from "../../../src/swarm/reef/runtime/frameMeter.js";
import { REDUCED_MOTION_QUERY, resolveReducedMotion } from "../../../src/swarm/reef/runtime/reducedMotion.js";
import { ReefSound, TONES } from "../../../src/swarm/reef/runtime/sound.js";
import { soundForCues } from "../../../src/swarm/reef/ReefCanvas.js";

describe("FrameMeter (spec §7 instrumentation)", () => {
  it("reports average, percentile, fps, and over-budget share over the recorded frames", () => {
    const meter = new FrameMeter(10);
    for (const ms of [10, 10, 10, 10, 10, 10, 10, 10, 10, 30]) meter.record(ms);
    expect(meter.size).toBe(10);
    expect(meter.averageMs()).toBeCloseTo(12, 6);
    expect(meter.percentileMs(0.9)).toBe(10);
    expect(meter.percentileMs(1)).toBe(30);
    expect(meter.fps()).toBeCloseTo(1000 / 12, 6);
    expect(meter.overBudgetRatio(DEFAULT_FRAME_BUDGET_MS)).toBeCloseTo(0.1, 6);
  });

  it("keeps a bounded ring, drops invalid samples, and resets cleanly", () => {
    const meter = new FrameMeter(3);
    meter.record(Number.NaN);
    meter.record(-5);
    expect(meter.size).toBe(0);
    expect(meter.averageMs()).toBe(0);
    expect(meter.fps()).toBe(0);
    for (let i = 1; i <= 10; i += 1) meter.record(i);
    expect(meter.size).toBe(3);
    expect(meter.averageMs()).toBeCloseTo(9, 6);
    meter.reset();
    expect(meter.size).toBe(0);
  });

  it("rejects an invalid capacity and an out-of-range percentile", () => {
    expect(() => new FrameMeter(0)).toThrow(RangeError);
    expect(() => new FrameMeter(2.5)).toThrow(RangeError);
    expect(() => new FrameMeter(4).percentileMs(0)).toThrow(RangeError);
  });
});

describe("resolveReducedMotion", () => {
  it("is on when the OS asks, or when the app toggle is on, and the toggle cannot switch the OS setting off", () => {
    expect(resolveReducedMotion({ matches: true }, false)).toBe(true);
    expect(resolveReducedMotion({ matches: false }, true)).toBe(true);
    expect(resolveReducedMotion({ matches: false }, false)).toBe(false);
    expect(resolveReducedMotion(null, false)).toBe(false);
    expect(resolveReducedMotion({ matches: true }, false)).toBe(true);
    expect(REDUCED_MOTION_QUERY).toBe("(prefers-reduced-motion: reduce)");
  });
});

describe("ReefSound (optional, off by default)", () => {
  it("is off by default and never touches the audio API while disabled", () => {
    const factory = vi.fn(() => {
      throw new Error("audio must not be created while disabled");
    });
    const sound = new ReefSound(false, factory);
    expect(sound.isEnabled).toBe(false);
    expect(sound.play("handoff")).toBe(false);
    expect(factory).not.toHaveBeenCalled();
  });

  it("schedules every tone of a cue through WebAudio once enabled, and the tone table covers all three cues", () => {
    const oscillators: { start: number; stop: number; freq: number }[] = [];
    const ctx = {
      currentTime: 2,
      destination: {},
      createOscillator: () => {
        const osc = {
          type: "sine",
          frequency: { value: 0 },
          start(at: number) {
            oscillators.push({ start: at, stop: 0, freq: osc.frequency.value });
          },
          stop(at: number) {
            const last = oscillators[oscillators.length - 1];
            if (last !== undefined) last.stop = at;
          },
          connect() {},
        };
        return osc;
      },
      createGain: () => ({ gain: { value: 0 }, connect() {} }),
      close: () => Promise.resolve(),
    };
    const sound = new ReefSound(true, () => ctx as unknown as AudioContext);
    expect(sound.play("phaseDone")).toBe(true);
    expect(oscillators).toHaveLength(TONES.phaseDone.length);
    expect(oscillators[0]?.start).toBe(2);
    expect(TONES.handoff.length).toBeGreaterThan(0);
    expect(TONES.error.length).toBeGreaterThan(0);
    sound.dispose();
  });

  it("maps frame cues to at most one sound with hand-off first", () => {
    expect(soundForCues([{ kind: "phaseDone" }, { kind: "handoff" }])).toBe("handoff");
    expect(soundForCues([{ kind: "phaseDone" }])).toBe("phaseDone");
    expect(soundForCues([{ kind: "taskFailed" }])).toBe("error");
    expect(soundForCues([{ kind: "board" }])).toBeNull();
  });
});

describe("FrameMeter draw counter", () => {
  it("counts draws apart from frame samples, and keeps counting across reset", () => {
    const meter = new FrameMeter(4);
    meter.recordDraw();
    meter.recordDraw();
    meter.record(16);
    expect(meter.draws).toBe(2);
    meter.reset();
    expect(meter.draws).toBe(2);
    meter.recordDraw();
    expect(meter.draws).toBe(3);
  });
});
