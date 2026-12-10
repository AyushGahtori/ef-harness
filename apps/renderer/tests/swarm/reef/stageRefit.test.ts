import { describe, expect, it } from "vitest";
import { computeStageFit, STAGE_HEIGHT, STAGE_WIDTH } from "../../../src/swarm/reef/layout/scale.js";

/** A window resize drives ReefCanvas to refit the stage. Each refit is a fresh, stateless computation. */
describe("stage refit on window resize (spec §7, integer scaling)", () => {
  it("refits to a new largest integer scale at each host size, with the stage centred", () => {
    const sizes: ReadonlyArray<readonly [number, number, number]> = [
      [960, 540, 2],
      [1920, 1080, 4],
      [1000, 600, 2],
      [700, 1000, 1],
    ];
    for (const [width, height, scale] of sizes) {
      const fit = computeStageFit(width, height);
      expect(fit.scale).toBe(scale);
      expect(fit.width).toBe(STAGE_WIDTH * scale);
      expect(fit.height).toBe(STAGE_HEIGHT * scale);
      expect(fit.offsetX).toBeGreaterThanOrEqual(0);
      expect(fit.offsetY).toBeGreaterThanOrEqual(0);
      expect(fit.offsetX).toBe(Math.floor((width - fit.width) / 2));
      expect(fit.offsetY).toBe(Math.floor((height - fit.height) / 2));
      expect(fit.clipped).toBe(false);
    }
  });

  it("does not depend on the previous size: shrinking after growing gives the same fit as a cold start", () => {
    const grown = computeStageFit(1920, 1080);
    const shrunk = computeStageFit(960, 540);
    expect(shrunk).toEqual(computeStageFit(960, 540));
    expect(grown.scale).toBeGreaterThan(shrunk.scale);
  });

  it("clips rather than letterboxing when the host is smaller than the 1x stage", () => {
    const fit = computeStageFit(300, 200);
    expect(fit.scale).toBe(1);
    expect(fit.clipped).toBe(true);
  });
});
