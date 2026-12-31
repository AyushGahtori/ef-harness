import { describe, expect, it } from "vitest";
import { MAX_STAGE_SCALE, StageScaleError, computeStageFit, type StageFit } from "../../../src/swarm/reef/layout/scale.js";
import type { Rect } from "../../../src/swarm/reef/layout/geometry.js";

const SIZES: readonly (readonly [number, number])[] = [
  [600, 400],
  [700, 500],
  [1040, 830],
  [1900, 1000],
  [2560, 1400],
  [600, 900],
  [2560, 400],
  [613, 407],
];
const RATIOS = [1, 1.25, 1.5, 2];

function overlap(a: Rect, b: Rect): boolean {
  const e = 1e-6;
  return a.x + e < b.x + b.w && b.x + e < a.x + a.w && a.y + e < b.y + b.h && b.y + e < a.y + a.h;
}

function every(check: (fit: StageFit, width: number, height: number, ratio: number) => string | null): string[] {
  const failures: string[] = [];
  for (const [width, height] of SIZES) {
    for (const ratio of RATIOS) {
      const problem = check(computeStageFit(width, height, ratio), width, height, ratio);
      if (problem !== null) failures.push(`${String(width)}x${String(height)}@${String(ratio)}: ${problem}`);
    }
  }
  return failures;
}

describe("computeStageFit: the stage takes the host's shape", () => {
  it("covers the whole host at every size, clipping less than one logical pixel", () => {
    expect(
      every((fit, width, height) =>
        fit.cssWidth >= width - 1e-6 && fit.cssHeight >= height - 1e-6 && fit.cssWidth - width < fit.scale && fit.cssHeight - height < fit.scale
          ? null
          : `${String(fit.cssWidth)}x${String(fit.cssHeight)}`,
      ),
    ).toEqual([]);
  });

  it("uses a whole number of device pixels per logical pixel, also at 1.25 and 1.5", () => {
    expect(every((fit, _w, _h, ratio) => (Number.isInteger(fit.devicePerLogical) && Math.abs(fit.scale * ratio - fit.devicePerLogical) < 1e-9 ? null : "fractional"))).toEqual([]);
  });

  it("keeps every label inside the stage and clear of every other label", () => {
    expect(
      every((fit) => {
        const { layout } = fit;
        const labels = [...layout.benches.map((b) => b.label), layout.coordinatorLabel];
        for (const [i, a] of labels.entries()) {
          if (a.x < -1e-6 || a.y < -1e-6 || a.x + a.w > layout.width + 1e-6 || a.y + a.h > layout.height + 1e-6) return `label ${String(i)} outside`;
          for (const [j, b] of labels.entries()) if (j > i && overlap(a, b)) return `labels ${String(i)} and ${String(j)} overlap`;
        }
        return null;
      }),
    ).toEqual([]);
  });

  it("gives all ten desks their own place", () => {
    expect(
      every((fit) => (new Set(fit.layout.benches.map((b) => `${String(b.seat.x)},${String(b.seat.y)}`)).size === 10 ? null : "shared seat")),
    ).toEqual([]);
  });

  it("caps the scale on very large hosts and never goes below one device pixel", () => {
    expect(computeStageFit(10_000, 10_000).scale).toBe(MAX_STAGE_SCALE);
    expect(computeStageFit(120, 80).scale).toBe(1);
    expect(computeStageFit(0, 0).scale).toBe(1);
  });

  it("throws StageScaleError on non-finite or negative sizes and a bad pixel ratio", () => {
    expect(() => computeStageFit(-1, 500)).toThrow(StageScaleError);
    expect(() => computeStageFit(500, -1)).toThrow(StageScaleError);
    expect(() => computeStageFit(Number.NaN, 500)).toThrow(StageScaleError);
    expect(() => computeStageFit(500, Number.POSITIVE_INFINITY)).toThrow(StageScaleError);
    expect(() => computeStageFit(960, 540, 0)).toThrow(StageScaleError);
  });
});
