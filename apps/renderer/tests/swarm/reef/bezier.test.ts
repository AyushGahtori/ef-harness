import { describe, expect, it } from "vitest";
import {
  BOB_AMPLITUDE_PX,
  PathError,
  SWIM_SPEED_PX_PER_S,
  allBenchDockRoutes,
  bobOffsetPx,
  buildPath,
  pointAtDistance,
  reversePath,
  routeFromDoor,
  routeFromPipe,
  routeToPipe,
  travelTimeMs,
} from "../../../src/swarm/reef/paths/bezier.js";
import { BENCHES, STAGE_HEIGHT, STAGE_WIDTH, inHeadZone } from "../../../src/swarm/reef/layout/slots.js";

describe("bezier: Head avoidance and stage bounds", () => {
  it("routes all 10 bench-to-5 dock pairs completely outside HEAD_EXCLUSION and inside the stage", () => {
    const routes = allBenchDockRoutes();
    expect(routes).toHaveLength(50);

    const samples = 200;
    const violations: string[] = [];
    for (const { path } of routes) {
      for (let i = 0; i <= samples; i += 1) {
        const pt = pointAtDistance(path, (path.lengthPx * i) / samples);
        if (inHeadZone(pt) || pt.x < 0 || pt.x >= STAGE_WIDTH || pt.y < 0 || pt.y >= STAGE_HEIGHT) {
          violations.push(`${String(pt.x)},${String(pt.y)}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps pipe arrival and despawn routes outside HEAD_EXCLUSION", () => {
    const violations: string[] = [];
    for (const bench of BENCHES) {
      for (const path of [routeFromPipe(bench.side, bench.seat), routeToPipe(bench.side, bench.seat)]) {
        for (let i = 0; i <= 100; i += 1) {
          const pt = pointAtDistance(path, (path.lengthPx * i) / 100);
          if (inHeadZone(pt)) violations.push(`${bench.side}:${String(bench.seat)}:${String(pt.x)},${String(pt.y)}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps standby door routes outside HEAD_EXCLUSION for every bench", () => {
    const door = { x: 8, y: 252 };
    const violations: string[] = [];
    for (const bench of BENCHES) {
      const path = routeFromDoor(door, bench.side, bench.seat);
      for (let i = 0; i <= 100; i += 1) {
        const pt = pointAtDistance(path, (path.lengthPx * i) / 100);
        if (inHeadZone(pt)) violations.push(`${bench.side}:${String(bench.seat)}:${String(pt.x)},${String(pt.y)}`);
      }
    }
    expect(violations).toEqual([]);
  });
});

describe("bezier: kinematics, endpoints, reversePath, and bob", () => {
  it("computes travelTimeMs as length / 60 * 1000 and rejects invalid inputs", () => {
    expect(travelTimeMs(120)).toBe((120 / SWIM_SPEED_PX_PER_S) * 1000);
    expect(travelTimeMs(0)).toBe(0);
    expect(() => travelTimeMs(-1)).toThrow(PathError);
    expect(() => travelTimeMs(10, 0)).toThrow(PathError);
  });

  it("clamps pointAtDistance to exact endpoints and reverses paths cleanly", () => {
    const path = buildPath([
      { p0: { x: 10, y: 20 }, p1: { x: 40, y: 20 }, p2: { x: 40, y: 80 }, p3: { x: 90, y: 80 } },
    ]);
    expect(pointAtDistance(path, -10)).toEqual({ x: 10, y: 20 });
    expect(pointAtDistance(path, 0)).toEqual({ x: 10, y: 20 });
    expect(pointAtDistance(path, path.lengthPx + 100)).toEqual({ x: 90, y: 80 });

    const rev = reversePath(path);
    expect(rev.lengthPx).toBeCloseTo(path.lengthPx, 6);
    expect(pointAtDistance(rev, 0)).toEqual({ x: 90, y: 80 });
    expect(pointAtDistance(rev, rev.lengthPx)).toEqual({ x: 10, y: 20 });
  });

  it("rejects a non-finite distance instead of returning NaN coordinates", () => {
    const path = buildPath([
      { p0: { x: 10, y: 20 }, p1: { x: 40, y: 20 }, p2: { x: 40, y: 80 }, p3: { x: 90, y: 80 } },
    ]);
    expect(() => pointAtDistance(path, Number.NaN)).toThrow(PathError);
    expect(() => pointAtDistance(path, Number.POSITIVE_INFINITY)).toThrow(PathError);
  });

  it("bounds bobOffsetPx within +/- BOB_AMPLITUDE_PX as whole pixels", () => {
    for (let ms = 0; ms <= 5_000; ms += 37) {
      const bob = bobOffsetPx(ms);
      expect(Number.isInteger(bob)).toBe(true);
      expect(Math.abs(bob)).toBeLessThanOrEqual(BOB_AMPLITUDE_PX);
    }
    expect(bobOffsetPx(Number.NaN)).toBe(0);
  });
});
