import { describe, expect, it } from "vitest";
import {
  BENCHES,
  BENCH_SIZE,
  DOCK_SLOTS,
  HEAD_EXCLUSION,
  MAX_ROOM_WORKERS,
  STAGE_HEIGHT,
  STAGE_WIDTH,
  benchAt,
  dockOrderFor,
  firstFreeBench,
  inHeadZone,
  pickDock,
  sideOfBench,
} from "../../../src/swarm/reef/layout/slots.js";

describe("slots: benches and docks", () => {
  it("defines 10 benches (3 far-left, 2 near-left, 3 far-right, 2 near-right) and 5 docks", () => {
    expect(BENCHES).toHaveLength(10);
    expect(MAX_ROOM_WORKERS).toBe(10);
    expect(DOCK_SLOTS).toHaveLength(5);

    const count = (side: "left" | "right", row: "far" | "near"): number =>
      BENCHES.filter((b) => b.side === side && b.row === row).length;

    expect(count("left", "far")).toBe(3);
    expect(count("left", "near")).toBe(2);
    expect(count("right", "far")).toBe(3);
    expect(count("right", "near")).toBe(2);
  });

  it("has no overlapping bench footprints", () => {
    for (let i = 0; i < BENCHES.length; i += 1) {
      for (let j = i + 1; j < BENCHES.length; j += 1) {
        const a = BENCHES[i]!;
        const b = BENCHES[j]!;
        const overlapX = Math.abs(a.seat.x - b.seat.x) < BENCH_SIZE.w;
        const overlapY = Math.abs(a.seat.y - b.seat.y) < BENCH_SIZE.h;
        expect(overlapX && overlapY).toBe(false);
      }
    }
  });

  it("keeps every bench and dock inside the stage and outside HEAD_EXCLUSION", () => {
    for (const bench of BENCHES) {
      expect(bench.seat.x).toBeGreaterThanOrEqual(0);
      expect(bench.seat.x).toBeLessThan(STAGE_WIDTH);
      expect(bench.seat.y).toBeGreaterThanOrEqual(0);
      expect(bench.seat.y).toBeLessThan(STAGE_HEIGHT);
      expect(inHeadZone(bench.seat)).toBe(false);
    }
    for (const dock of DOCK_SLOTS) {
      expect(dock.x).toBeGreaterThanOrEqual(0);
      expect(dock.x).toBeLessThan(STAGE_WIDTH);
      expect(dock.y).toBeGreaterThanOrEqual(0);
      expect(dock.y).toBeLessThan(STAGE_HEIGHT);
      expect(inHeadZone(dock)).toBe(false);
      expect(dock.y).toBeGreaterThanOrEqual(HEAD_EXCLUSION.y + HEAD_EXCLUSION.h);
    }
  });

  it("maintains left/right mirror symmetry about stage centre x = 240", () => {
    const left = BENCHES.filter((b) => b.side === "left");
    const right = BENCHES.filter((b) => b.side === "right");
    for (const l of left) {
      const mirror = right.find((r) => r.row === l.row && r.seat.y === l.seat.y && r.seat.x + l.seat.x === STAGE_WIDTH);
      expect(mirror).toBeDefined();
    }
  });

  it("picks free benches and side-preferred docks cleanly", () => {
    expect(benchAt(0)?.index).toBe(0);
    expect(benchAt(99)).toBeNull();
    expect(sideOfBench(1)).toBe("right");
    expect(dockOrderFor("left")).toHaveLength(5);
    expect(pickDock("left", new Set([1, 3]))).toBe(0);
    expect(pickDock("right", new Set([0, 1, 2, 3, 4]))).toBeNull();
    expect(firstFreeBench(new Set([0, 1]))).toBe(2);
  });
});
