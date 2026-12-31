/**
 * Pointer hit-testing for the Reef (spec §3.9). Pure: the canvas converts a pointer position into stage coordinates,
 * then asks this module what is under it. Workers are checked first (they draw on top), then the Head, then the bottle.
 */
import type { SceneSnapshot } from "../director/SceneDirector.js";
import { DEFAULT_LAYOUT, pointInRect, type Point, type StageLayout } from "../layout/slots.js";

/** Worker sprites are 32x32 and centred on the worker's (x, y). */
export const WORKER_SPRITE_PX = 32;
/** A bench is 40 x 32, drawn with its top-left at (seat.x - 20, seat.y - 16) (spec §3.5). */
export const BENCH_SPRITE_PX = { w: 40, h: 32 } as const;

export type ReefHit =
  | { readonly kind: "worker"; readonly id: string }
  /** The bench under the pointer, and the worker seated at it (null for an empty bench). */
  | { readonly kind: "bench"; readonly benchIndex: number; readonly workerId: string | null }
  | { readonly kind: "head" }
  | { readonly kind: "bottle" }
  | { readonly kind: "empty" };

export function hitTest(snapshot: SceneSnapshot, point: Point, layout: StageLayout = DEFAULT_LAYOUT): ReefHit {
  const half = WORKER_SPRITE_PX / 2;
  for (let i = snapshot.workers.length - 1; i >= 0; i -= 1) {
    const worker = snapshot.workers[i];
    if (worker === undefined || worker.phase === "standby" || worker.phase === "gone") continue;
    const rect = { x: worker.x - half, y: worker.y - half, w: WORKER_SPRITE_PX, h: WORKER_SPRITE_PX };
    if (pointInRect(point, rect)) return { kind: "worker", id: worker.id };
  }
  if (pointInRect(point, layout.headRect)) return { kind: "head" };
  if (pointInRect(point, layout.bottle)) return { kind: "bottle" };
  for (let i = 0; i < layout.benches.length; i += 1) {
    const bench = layout.benches[i];
    if (bench === undefined) continue;
    const rect = { x: bench.seat.x - 20, y: bench.seat.y - 16, w: BENCH_SPRITE_PX.w, h: BENCH_SPRITE_PX.h };
    if (!pointInRect(point, rect)) continue;
    const seated = snapshot.workers.find((w) => w.benchIndex === i && w.phase !== "standby" && w.phase !== "gone");
    return { kind: "bench", benchIndex: i, workerId: seated?.id ?? null };
  }
  return { kind: "empty" };
}
