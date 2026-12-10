import { describe, expect, it } from "vitest";
import {
  MAX_STAGE_SCALE,
  STAGE_HEIGHT,
  STAGE_WIDTH,
  StageScaleError,
  computeStageFit,
} from "../../../src/swarm/reef/layout/scale.js";

describe("computeStageFit", () => {
  it("picks the largest integer scale that fits and centres the letterbox", () => {
    const exact2x = computeStageFit(960, 540);
    expect(exact2x).toEqual({
      scale: 2,
      width: 960,
      height: 540,
      offsetX: 0,
      offsetY: 0,
      clipped: false,
    });

    const letterboxed = computeStageFit(1500, 900);
    expect(letterboxed.scale).toBe(3);
    expect(letterboxed.width).toBe(STAGE_WIDTH * 3);
    expect(letterboxed.height).toBe(STAGE_HEIGHT * 3);
    expect(letterboxed.offsetX).toBe(Math.floor((1500 - 1440) / 2));
    expect(letterboxed.offsetY).toBe(Math.floor((900 - 810) / 2));
    expect(letterboxed.clipped).toBe(false);
    expect(Number.isInteger(letterboxed.scale)).toBe(true);
  });

  it("caps scale at maxScale", () => {
    const capped = computeStageFit(10_000, 10_000);
    expect(capped.scale).toBe(MAX_STAGE_SCALE);
    expect(capped.width).toBe(STAGE_WIDTH * MAX_STAGE_SCALE);
    expect(capped.height).toBe(STAGE_HEIGHT * MAX_STAGE_SCALE);

    const customCap = computeStageFit(2000, 2000, 2);
    expect(customCap.scale).toBe(2);
    expect(customCap.clipped).toBe(false);
  });

  it("returns scale 1 with clipped: true when host is smaller than 480x270", () => {
    const narrow = computeStageFit(320, 400);
    expect(narrow.scale).toBe(1);
    expect(narrow.clipped).toBe(true);
    expect(narrow.offsetX).toBe(0);
    expect(narrow.offsetY).toBe(Math.floor((400 - STAGE_HEIGHT) / 2));

    const zero = computeStageFit(0, 0);
    expect(zero).toEqual({
      scale: 1,
      width: STAGE_WIDTH,
      height: STAGE_HEIGHT,
      offsetX: 0,
      offsetY: 0,
      clipped: true,
    });
  });

  it("throws StageScaleError on non-finite, negative, or invalid maxScale inputs", () => {
    expect(() => computeStageFit(-1, 500)).toThrow(StageScaleError);
    expect(() => computeStageFit(500, -1)).toThrow(StageScaleError);
    expect(() => computeStageFit(Number.NaN, 500)).toThrow(StageScaleError);
    expect(() => computeStageFit(500, Number.POSITIVE_INFINITY)).toThrow(StageScaleError);
    expect(() => computeStageFit(960, 540, 0)).toThrow(StageScaleError);
    expect(() => computeStageFit(960, 540, 1.5)).toThrow(StageScaleError);
  });
});
