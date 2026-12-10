/**
 * Fixed stage geometry in 480 x 270 logical pixels (spec §3.2 to §3.5). Every position the scene uses comes from
 * here, so the layout can be tested without a renderer and re-tuned in one place.
 */
import { STAGE_HEIGHT, STAGE_WIDTH } from "./scale.js";

export { STAGE_HEIGHT, STAGE_WIDTH };

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Half-open rectangle: a point is inside when x in [x, x+w) and y in [y, y+h). */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export type Side = "left" | "right";
export type Row = "far" | "near";

export const WORKER_SIZE = 32;
export const HEAD_SIZE = 64;
export const BENCH_SIZE = { w: 40, h: 32 } as const;
export const BOTTLE_SIZE = { w: 48, h: 80 } as const;

/** Head is centred behind the table; he never moves (spec §3.3). */
export const HEAD_CENTER: Point = { x: 240, y: 118 };
export const HEAD_SPRITE: Rect = { x: HEAD_CENTER.x - 32, y: HEAD_CENTER.y - 32, w: HEAD_SIZE, h: HEAD_SIZE };

/** The Context Bottle sits behind and above the Head; its base is at y = 102. */
export const BOTTLE_SPRITE: Rect = { x: 216, y: 22, w: BOTTLE_SIZE.w, h: BOTTLE_SIZE.h };
/** Where the glowing orb leaves the bottle (its dome). */
export const BOTTLE_MOUTH: Point = { x: 240, y: 26 };

/**
 * Workers may not swim across the Head (spec §3.5). The zone is the Head's box plus a half-worker margin on each
 * side. Routing guarantees every path stays outside it; the tests check that by sampling.
 */
export const HEAD_EXCLUSION: Rect = { x: 188, y: 66, w: 104, h: 100 };

/** The 200-degree front table. Its top edge is at y = 131 and it covers the Head's lower body. */
export const TABLE: Rect = { x: 130, y: 131, w: 220, h: 70 };
/** Glowing hand-off pad, front-centre. */
export const PAD: Point = { x: 240, y: 186 };

/** Five docking slots on the outer rim. Index 0 is the centre slot. */
export const DOCK_SLOTS: readonly Point[] = [
  { x: 240, y: 218 },
  { x: 196, y: 214 },
  { x: 284, y: 214 },
  { x: 154, y: 204 },
  { x: 326, y: 204 },
];

/** Waypoints just outside the table ends. Far-row routes go through these so they never cross the Head. */
export const WAYPOINTS: Readonly<Record<Side, Point>> = {
  left: { x: 116, y: 184 },
  right: { x: 364, y: 184 },
};

/** Top-of-stage pipes where newcomers splash in. */
export const PIPES: Readonly<Record<Side, Point>> = {
  left: { x: 140, y: -16 },
  right: { x: 340, y: -16 },
};

export interface BenchSlot {
  /** 0..9. Stable: a bench keeps its index for the whole run. */
  readonly index: number;
  readonly side: Side;
  readonly row: Row;
  /** Worker seat (centre of the worker sprite while resting at the bench). */
  readonly seat: Point;
}

/**
 * Ten benches in a symmetric fan: 3 far-left, 2 near-left, 3 far-right, 2 near-right (spec §3.5). The order is the
 * assignment order, so the first workers spread across both sides instead of filling one wing.
 */
export const BENCHES: readonly BenchSlot[] = [
  { index: 0, side: "left", row: "far", seat: { x: 114, y: 68 } },
  { index: 1, side: "right", row: "far", seat: { x: 366, y: 68 } },
  { index: 2, side: "left", row: "near", seat: { x: 108, y: 232 } },
  { index: 3, side: "right", row: "near", seat: { x: 372, y: 232 } },
  { index: 4, side: "left", row: "far", seat: { x: 56, y: 76 } },
  { index: 5, side: "right", row: "far", seat: { x: 424, y: 76 } },
  { index: 6, side: "left", row: "far", seat: { x: 48, y: 134 } },
  { index: 7, side: "right", row: "far", seat: { x: 432, y: 134 } },
  { index: 8, side: "left", row: "near", seat: { x: 56, y: 198 } },
  { index: 9, side: "right", row: "near", seat: { x: 424, y: 198 } },
];

export const MAX_ROOM_WORKERS = BENCHES.length;

/** Standby queue at the door, bottom-left. Only the first few are drawn; the rest show as a count. */
export const STANDBY_VISIBLE = 4;
export function standbySlot(position: number): Point {
  return { x: 8 + position * 12, y: 252 };
}

/** Which dock slots a side prefers, nearest first. Every slot is used at most once at a time. */
export function dockOrderFor(side: Side): readonly number[] {
  return side === "left" ? [1, 3, 0, 2, 4] : [2, 4, 0, 1, 3];
}

export function pointInRect(point: Point, rect: Rect): boolean {
  return point.x >= rect.x && point.x < rect.x + rect.w && point.y >= rect.y && point.y < rect.y + rect.h;
}

export function inHeadZone(point: Point): boolean {
  return pointInRect(point, HEAD_EXCLUSION);
}

/** The bench for a stable index, or null when out of range. */
export function benchAt(index: number): BenchSlot | null {
  return BENCHES[index] ?? null;
}

export function sideOfBench(index: number): Side {
  return benchAt(index)?.side ?? "left";
}

/** Chooses the first free dock on the side's preference list. Null when all five are taken. */
export function pickDock(side: Side, taken: ReadonlySet<number>): number | null {
  for (const slot of dockOrderFor(side)) {
    if (!taken.has(slot)) return slot;
  }
  return null;
}

/** Bench order a new worker takes. Used when the store spawns a worker. */
export function firstFreeBench(taken: ReadonlySet<number>): number | null {
  for (const slot of BENCHES) {
    if (!taken.has(slot.index)) return slot.index;
  }
  return null;
}
