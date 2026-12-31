/**
 * The default 480 x 270 stage (spec §3.2 to §3.5) and the slot rules shared by every stage size. The live scene takes
 * the shape of its host, so it builds its own layout with createLayout (geometry.ts); the constants here are that same
 * function at the default size, used where no layout is given.
 */
import { createLayout, type BenchSlot, type Point, type Rect, type Side, type StageLayout } from "./geometry.js";
import { STAGE_HEIGHT, STAGE_WIDTH } from "./scale.js";

export { STAGE_HEIGHT, STAGE_WIDTH };
export { BOTTLE_SIZE, HEAD_SIZE } from "./geometry.js";
export type { BenchSlot, Point, Rect, Row, Side, StageLayout } from "./geometry.js";

export const WORKER_SIZE = 32;
/** The pointer target of a desk, centred on its seat. */
export const BENCH_SIZE = { w: 40, h: 32 } as const;

export const DEFAULT_LAYOUT: StageLayout = createLayout(STAGE_WIDTH, STAGE_HEIGHT);

export const HEAD_CENTER: Point = DEFAULT_LAYOUT.head;
export const HEAD_SPRITE: Rect = DEFAULT_LAYOUT.headRect;
export const BOTTLE_SPRITE: Rect = DEFAULT_LAYOUT.bottle;
export const BOTTLE_MOUTH: Point = DEFAULT_LAYOUT.bottleMouth;
export const HEAD_EXCLUSION: Rect = DEFAULT_LAYOUT.headZone;
export const TABLE: Rect = DEFAULT_LAYOUT.table;
export const PAD: Point = DEFAULT_LAYOUT.pad;
export const DOCK_SLOTS: readonly Point[] = DEFAULT_LAYOUT.docks;
export const WAYPOINTS: Readonly<Record<Side, Point>> = DEFAULT_LAYOUT.waypoints;
export const PIPES: Readonly<Record<Side, Point>> = DEFAULT_LAYOUT.pipes;
export const BENCHES: readonly BenchSlot[] = DEFAULT_LAYOUT.benches;

export const MAX_ROOM_WORKERS = BENCHES.length;

/** Standby queue at the door, bottom-left. */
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
