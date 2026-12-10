/**
 * Cubic Bezier routing for swimming octlings (spec §3.5). Pure math: no Pixi, no DOM, so every route can be sampled
 * and checked in Node.
 *
 * Head avoidance is structural, not sampled at runtime. A cubic Bezier lies inside the convex hull of its four
 * control points, so the routes below choose control points that keep the whole curve clear of the Head zone:
 *   - near-row benches sit below the zone and their controls stay at y >= 167;
 *   - far-row benches go out through a same-side waypoint (x stays outside the Head x-band) and then along y >= 184.
 * The tests sample every bench-to-dock pair to confirm the guarantee.
 */
import { BENCHES, DOCK_SLOTS, PIPES, WAYPOINTS, type Point, type Side, type Row } from "../layout/slots.js";

/** Walking speed in logical px per second (spec §3.5, ~60 px/s). */
export const SWIM_SPEED_PX_PER_S = 60;
/** Arc-length samples per segment. Enough for smooth speed at 60 fps. */
export const ARC_SAMPLES = 16;
/** Vertical bob amplitude in logical px. */
export const BOB_AMPLITUDE_PX = 2;

export interface CubicSegment {
  readonly p0: Point;
  readonly p1: Point;
  readonly p2: Point;
  readonly p3: Point;
}

interface MeasuredSegment {
  readonly segment: CubicSegment;
  /** Cumulative arc length at each sample, length ARC_SAMPLES + 1, starting at 0. */
  readonly cumulative: readonly number[];
  readonly length: number;
}

export interface RoutedPath {
  readonly segments: readonly MeasuredSegment[];
  readonly lengthPx: number;
}

export class PathError extends Error {
  readonly code = "REEF_PATH" as const;

  constructor(message: string) {
    super(message);
    this.name = "PathError";
  }
}

export function cubicPoint(segment: CubicSegment, t: number): Point {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * segment.p0.x + b * segment.p1.x + c * segment.p2.x + d * segment.p3.x,
    y: a * segment.p0.y + b * segment.p1.y + c * segment.p2.y + d * segment.p3.y,
  };
}

function measure(segment: CubicSegment): MeasuredSegment {
  const cumulative: number[] = [0];
  let previous = segment.p0;
  let total = 0;
  for (let i = 1; i <= ARC_SAMPLES; i += 1) {
    const point = cubicPoint(segment, i / ARC_SAMPLES);
    total += Math.hypot(point.x - previous.x, point.y - previous.y);
    cumulative.push(total);
    previous = point;
  }
  return { segment, cumulative, length: total };
}

/** Builds a path from one or more cubic segments. Empty paths and non-finite points are rejected. */
export function buildPath(segments: readonly CubicSegment[]): RoutedPath {
  if (segments.length === 0) throw new PathError("a path needs at least one segment");
  for (const segment of segments) {
    for (const point of [segment.p0, segment.p1, segment.p2, segment.p3]) {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new PathError("path points must be finite");
    }
  }
  const measured = segments.map(measure);
  const lengthPx = measured.reduce((sum, item) => sum + item.length, 0);
  return { segments: measured, lengthPx };
}

/** Point at a distance along the path. Distances are clamped to [0, length]. */
export function pointAtDistance(path: RoutedPath, distancePx: number): Point {
  if (!Number.isFinite(distancePx)) throw new PathError("distance must be finite");
  const target = Math.min(path.lengthPx, Math.max(0, distancePx));
  let remaining = target;
  for (const item of path.segments) {
    if (remaining <= item.length || item === path.segments[path.segments.length - 1]) {
      const local = Math.min(item.length, Math.max(0, remaining));
      return cubicPoint(item.segment, tAtLength(item, local));
    }
    remaining -= item.length;
  }
  const last = path.segments[path.segments.length - 1];
  if (last === undefined) throw new PathError("unreachable: path has no segments");
  return last.segment.p3;
}

/** Inverts the arc-length table: which curve parameter t sits at this distance inside one segment. */
function tAtLength(item: MeasuredSegment, distance: number): number {
  const cum = item.cumulative;
  let lo = 0;
  let hi = ARC_SAMPLES;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((cum[mid] ?? 0) <= distance) lo = mid;
    else hi = mid;
  }
  const a = cum[lo] ?? 0;
  const b = cum[hi] ?? a;
  const frac = b === a ? 0 : (distance - a) / (b - a);
  return (lo + frac) / ARC_SAMPLES;
}

/** Time to swim a path at the walking speed. Never negative. */
export function travelTimeMs(lengthPx: number, speedPxPerS: number = SWIM_SPEED_PX_PER_S): number {
  if (!Number.isFinite(lengthPx) || lengthPx < 0) throw new PathError("length must be a finite non-negative number");
  if (!(speedPxPerS > 0)) throw new PathError("speed must be positive");
  return (lengthPx / speedPxPerS) * 1000;
}

/** Sine bob in whole logical pixels, always within +/- BOB_AMPLITUDE_PX. */
export function bobOffsetPx(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs)) return 0;
  return Math.round(BOB_AMPLITUDE_PX * Math.sin(elapsedMs * 0.008));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Keeps a control x on the side's own half of the stage so routes never cross the Head band. */
function sideClampX(x: number, side: Side): number {
  return side === "left" ? Math.min(150, x) : Math.max(330, x);
}

/**
 * Route from a bench seat to a dock slot. Near-row seats are already below the Head zone, so one cubic is enough.
 * Far-row seats go out through the same-side waypoint first, so the curve never crosses the Head.
 */
export function routeBenchToDock(seat: Point, side: Side, row: Row, dock: Point): RoutedPath {
  if (row === "near") {
    const y = Math.max(seat.y, dock.y);
    return buildPath([
      {
        p0: seat,
        p1: { x: lerp(seat.x, dock.x, 1 / 3), y },
        p2: { x: lerp(seat.x, dock.x, 2 / 3), y },
        p3: dock,
      },
    ]);
  }
  const waypoint = WAYPOINTS[side];
  const low = Math.max(waypoint.y, dock.y);
  return buildPath([
    {
      p0: seat,
      p1: { x: sideClampX(lerp(seat.x, waypoint.x, 1 / 3), side), y: lerp(seat.y, waypoint.y, 1 / 3) },
      p2: { x: sideClampX(lerp(seat.x, waypoint.x, 2 / 3), side), y: lerp(seat.y, waypoint.y, 2 / 3) },
      p3: waypoint,
    },
    {
      p0: waypoint,
      p1: { x: lerp(waypoint.x, dock.x, 1 / 3), y: low },
      p2: { x: lerp(waypoint.x, dock.x, 2 / 3), y: low },
      p3: dock,
    },
  ]);
}

/** Route from a stage pipe (off-screen top) to a bench seat, for arrivals. Controls stay on the side's half. */
export function routeFromPipe(side: Side, seat: Point): RoutedPath {
  const pipe = PIPES[side];
  const dy = seat.y - pipe.y;
  const p1 = { x: sideClampX(pipe.x, side), y: pipe.y + dy / 3 };
  const p2 = { x: sideClampX(seat.x, side), y: pipe.y + (2 * dy) / 3 };
  return buildPath([{ p0: pipe, p1, p2, p3: seat }]);
}

/** Route from a bench seat back up out of the pipe, for despawns. */
export function routeToPipe(side: Side, seat: Point): RoutedPath {
  return reversePath(routeFromPipe(side, seat));
}

/** Route from the standby door to a bench seat, for promotions out of the queue. */
export function routeFromDoor(door: Point, side: Side, seat: Point): RoutedPath {
  if (side === "right" && seat.y < WAYPOINTS.right.y) {
    // Far-row right seats sit above the Head band, so the door route goes along the bottom through the waypoint.
    const wp = WAYPOINTS.right;
    const floor = Math.max(door.y, wp.y);
    return buildPath([
      { p0: door, p1: { x: lerp(door.x, wp.x, 1 / 3), y: floor }, p2: { x: lerp(door.x, wp.x, 2 / 3), y: floor }, p3: wp },
      {
        p0: wp,
        p1: { x: sideClampX(wp.x, side), y: lerp(wp.y, seat.y, 1 / 3) },
        p2: { x: sideClampX(seat.x, side), y: lerp(wp.y, seat.y, 2 / 3) },
        p3: seat,
      },
    ]);
  }
  const low = Math.max(door.y, seat.y);
  return buildPath([
    {
      p0: door,
      p1: { x: sideClampX(lerp(door.x, seat.x, 1 / 3), side), y: low },
      p2: { x: sideClampX(lerp(door.x, seat.x, 2 / 3), side), y: lerp(door.y, seat.y, 2 / 3) },
      p3: seat,
    },
  ]);
}

/** The same path walked in reverse. Segment order and control points are mirrored. */
export function reversePath(path: RoutedPath): RoutedPath {
  const reversed: CubicSegment[] = [];
  for (let i = path.segments.length - 1; i >= 0; i -= 1) {
    const item = path.segments[i];
    if (item === undefined) continue;
    const s = item.segment;
    reversed.push({ p0: s.p3, p1: s.p2, p2: s.p1, p3: s.p0 });
  }
  return buildPath(reversed);
}

/** Orb arc for beat 3 of the hand-off: from the bottle mouth, high over the Head, down onto the pad. */
export function orbArcPath(from: Point, pad: Point): RoutedPath {
  return buildPath([
    {
      p0: from,
      p1: { x: 322, y: 0 },
      p2: { x: 322, y: 150 },
      p3: pad,
    },
  ]);
}

/** Every bench-to-dock route, for tests and for building the director's lookup table. */
export function allBenchDockRoutes(): { readonly bench: number; readonly dock: number; readonly path: RoutedPath }[] {
  const routes: { readonly bench: number; readonly dock: number; readonly path: RoutedPath }[] = [];
  for (const bench of BENCHES) {
    DOCK_SLOTS.forEach((dock, dockIndex) => {
      routes.push({ bench: bench.index, dock: dockIndex, path: routeBenchToDock(bench.seat, bench.side, bench.row, dock) });
    });
  }
  return routes;
}
