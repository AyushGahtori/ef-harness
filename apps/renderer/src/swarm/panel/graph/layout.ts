/**
 * Deterministic graph layout. Every function is pure: the same inputs in the same order always give the same
 * positions, and nothing depends on timing, randomness or the host. Coordinates are in a square of GRAPH_SIZE units.
 */

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** The square the graph is drawn in. The panel scales it to its width. */
export const GRAPH_SIZE = 640;
/** Radius of one node button, in layout units. */
export const NODE_RADIUS = 14;
/** Centre to centre distance that keeps two node buttons apart, with a clear gap between them. */
export const NODE_SPACING = 2 * NODE_RADIUS + 8;
/** Space kept clear around the edge of the square. */
export const GRAPH_MARGIN = 12;
/** Space kept clear at the centre for the coordinator (Inko). No worker node sits inside it. */
export const CENTER_CLEAR = 44;

const CENTER = GRAPH_SIZE / 2;
const SQRT3 = Math.sqrt(3);
/** Hex lattice scale: neighbouring lattice points are NODE_SPACING apart. */
const HEX_SCALE = NODE_SPACING / SQRT3;
/** Golden angle in radians, for the sunflower (phyllotaxis) layout. */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/**
 * Distance scale of the sunflower points. The closest pair of sunflower points is 1.546 of these units apart at every
 * count from 5 up, so 24 keeps every pair at least NODE_SPACING (36) apart. The outermost point of n nodes is
 * 24 * sqrt(n - 0.5) from the middle, which stays inside the square for up to 150 nodes.
 */
const SUNFLOWER_SCALE = 24;

export const UNASSIGNED_GROUP = "unassigned";

export interface HiveGroup {
  /** The thread id, or UNASSIGNED_GROUP for workers with no thread. */
  readonly key: string;
  readonly label: string;
  readonly done: boolean;
  readonly center: Point;
  /** Distance from the group centre to its furthest node centre. Drawn as the group outline, plus the node radius. */
  readonly extent: number;
  readonly members: readonly string[];
}

export interface GraphLayout {
  /** Node centres by worker id. */
  readonly positions: Readonly<Record<string, Point>>;
  /** Hive only. Empty for Mentions and for a Hive that did not fit (see `fit`). */
  readonly groups: readonly HiveGroup[];
  /** False when the thread clusters did not fit in the square, so the nodes fell back to the sunflower layout. */
  readonly fit: boolean;
}

/** Centre-to-centre offsets of the first `count` points of a hex lattice, ring by ring from the middle. */
export function hexOffsets(count: number): Point[] {
  if (count <= 0) return [];
  const points: Point[] = [];
  for (let ring = 0; points.length < count; ring += 1) {
    for (let q = -ring; q <= ring; q += 1) {
      for (let r = -ring; r <= ring; r += 1) {
        if (Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) !== ring) continue;
        points.push({ x: HEX_SCALE * (SQRT3 * q + (SQRT3 / 2) * r), y: HEX_SCALE * 1.5 * r });
      }
    }
  }
  return points.slice(0, count);
}

/** How far the furthest of `count` hex-lattice nodes sits from the cluster centre. */
export function clusterExtent(count: number): number {
  const offsets = hexOffsets(count);
  let furthest = 0;
  for (const point of offsets) furthest = Math.max(furthest, Math.hypot(point.x, point.y));
  return furthest;
}

/** Sunflower (phyllotaxis) layout for any number of nodes: point k is at a golden-angle turn and a square-root radius. */
export function sunflowerLayout(ids: readonly string[]): Record<string, Point> {
  const positions: Record<string, Point> = {};
  ids.forEach((id, index) => {
    const radius = SUNFLOWER_SCALE * Math.sqrt(index + 0.5);
    const angle = index * GOLDEN_ANGLE;
    positions[id] = { x: CENTER + radius * Math.cos(angle), y: CENTER + radius * Math.sin(angle) };
  });
  return positions;
}

/** Mentions layout: the sunflower over the workers in their spawn order. */
export function mentionsLayout(ids: readonly string[]): GraphLayout {
  return { positions: sunflowerLayout(ids), groups: [], fit: true };
}

export interface HiveThread {
  readonly id: string;
  readonly title: string;
  readonly done: boolean;
}

export interface HiveWorker {
  readonly id: string;
  readonly threadId: string | null;
}

/**
 * Hive layout: one hex cluster per thread, the clusters on a ring around a clear centre. A worker with no thread goes
 * in an "unassigned" cluster. If the clusters cannot fit in the square without touching, the layout falls back to the
 * sunflower over all workers, and `fit` is false.
 */
export function hiveLayout(workers: readonly HiveWorker[], threads: readonly HiveThread[]): GraphLayout {
  const threadIds = new Set(threads.map((thread) => thread.id));
  const membersByThread = new Map<string, string[]>();
  const unassigned: string[] = [];
  for (const worker of workers) {
    if (worker.threadId !== null && threadIds.has(worker.threadId)) {
      const list = membersByThread.get(worker.threadId) ?? [];
      list.push(worker.id);
      membersByThread.set(worker.threadId, list);
    } else {
      unassigned.push(worker.id);
    }
  }

  const clusters: { key: string; label: string; done: boolean; members: string[] }[] = [];
  for (const thread of threads) {
    const members = membersByThread.get(thread.id);
    if (members !== undefined && members.length > 0) {
      clusters.push({ key: thread.id, label: thread.title, done: thread.done, members });
    }
  }
  if (unassigned.length > 0) clusters.push({ key: UNASSIGNED_GROUP, label: "Unassigned", done: false, members: unassigned });

  if (clusters.length === 0) return { positions: {}, groups: [], fit: true };

  const extent = Math.max(...clusters.map((cluster) => clusterExtent(cluster.members.length)));
  const count = clusters.length;
  // Clusters on the ring stay NODE_SPACING apart at their closest, once both reach out to their furthest nodes.
  const chordRadius = count >= 2 ? (2 * extent + NODE_SPACING) / (2 * Math.sin(Math.PI / count)) : 0;
  const clearRadius = extent + NODE_RADIUS + CENTER_CLEAR;
  const ring = Math.max(chordRadius, clearRadius);
  if (ring + extent + NODE_RADIUS > CENTER - GRAPH_MARGIN) {
    const everyone = clusters.flatMap((cluster) => cluster.members);
    return { positions: sunflowerLayout(everyone), groups: [], fit: false };
  }

  const positions: Record<string, Point> = {};
  const groups: HiveGroup[] = clusters.map((cluster, index) => {
    const angle = count === 1 ? -Math.PI / 2 : -Math.PI / 2 + (2 * Math.PI * index) / count;
    const center = { x: CENTER + ring * Math.cos(angle), y: CENTER + ring * Math.sin(angle) };
    const offsets = hexOffsets(cluster.members.length);
    cluster.members.forEach((id, slot) => {
      const offset = offsets[slot] ?? { x: 0, y: 0 };
      positions[id] = { x: center.x + offset.x, y: center.y + offset.y };
    });
    return {
      key: cluster.key,
      label: cluster.label,
      done: cluster.done,
      center,
      extent: clusterExtent(cluster.members.length),
      members: cluster.members,
    };
  });
  return { positions, groups, fit: true };
}
