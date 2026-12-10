import { describe, expect, it } from "vitest";
import {
  CENTER_CLEAR,
  GRAPH_MARGIN,
  GRAPH_SIZE,
  NODE_RADIUS,
  NODE_SPACING,
  UNASSIGNED_GROUP,
  clusterExtent,
  hexOffsets,
  hiveLayout,
  mentionsLayout,
  type HiveThread,
  type HiveWorker,
  type Point,
} from "../../src/swarm/panel/graph/layout.js";

const CENTER = GRAPH_SIZE / 2;
const TOLERANCE = 1e-6;
/** The furthest a node centre may sit from the middle and still keep its whole button inside the square. */
const REACH = CENTER - GRAPH_MARGIN - NODE_RADIUS;

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** The closest any two points sit to each other. */
function closestPair(points: readonly Point[]): number {
  let closest = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const a = points[i];
      const b = points[j];
      if (a !== undefined && b !== undefined) closest = Math.min(closest, distance(a, b));
    }
  }
  return closest;
}

function expectNoOverlap(points: readonly Point[]): void {
  expect(closestPair(points)).toBeGreaterThanOrEqual(NODE_SPACING - TOLERANCE);
}

function expectInsideSquare(points: readonly Point[]): void {
  for (const point of points) {
    expect(distance(point, { x: CENTER, y: CENTER })).toBeLessThanOrEqual(REACH + TOLERANCE);
  }
}

function at(positions: Readonly<Record<string, Point>>, id: string): Point {
  const point = positions[id];
  if (point === undefined) throw new Error(`no position for ${id}`);
  return point;
}

/** `threadCount` threads with `perThread` workers each, interleaved so neighbouring spawns sit in different threads. */
function team(threadCount: number, perThread: number): { workers: HiveWorker[]; threads: HiveThread[] } {
  const threads: HiveThread[] = Array.from({ length: threadCount }, (_, index) => ({
    id: `t${String(index)}`,
    title: `Thread ${String(index)}`,
    done: false,
  }));
  const workers: HiveWorker[] = [];
  for (let slot = 0; slot < perThread; slot += 1) {
    for (let index = 0; index < threadCount; index += 1) {
      workers.push({ id: `w${String(slot * threadCount + index)}`, threadId: `t${String(index)}` });
    }
  }
  return { workers, threads };
}

function ids(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `n${String(index)}`);
}

describe("hexOffsets and clusterExtent", () => {
  it("has no points for no nodes, and starts at the centre", () => {
    expect(hexOffsets(0)).toEqual([]);
    expect(hexOffsets(-2)).toEqual([]);
    const [origin] = hexOffsets(1);
    expect(hexOffsets(1)).toHaveLength(1);
    expect(origin?.x).toBeCloseTo(0, 9);
    expect(origin?.y).toBeCloseTo(0, 9);
  });

  it("gives as many points as asked for, no two closer than NODE_SPACING, at every size tried", () => {
    for (const count of [2, 3, 7, 19, 30, 61, 100]) {
      const points = hexOffsets(count);
      expect(points).toHaveLength(count);
      expectNoOverlap(points);
    }
  });

  it("the cluster reach is zero for one node, one spacing for a ring of six, and two spacings for nineteen", () => {
    expect(clusterExtent(1)).toBe(0);
    expect(clusterExtent(7)).toBeCloseTo(NODE_SPACING, 6);
    expect(clusterExtent(19)).toBeCloseTo(2 * NODE_SPACING, 6);
  });
});

describe("sunflower layout and mentions", () => {
  it("places every node, in the same spot every time", () => {
    const first = mentionsLayout(ids(60));
    expect(Object.keys(first.positions)).toHaveLength(60);
    expect(mentionsLayout(ids(60))).toEqual(first);
  });

  it("the mentions layout for 60, 100 and 150 nodes has no overlap and stays inside the square", () => {
    for (const count of [60, 100, 150]) {
      const layout = mentionsLayout(ids(count));
      expect(layout.fit).toBe(true);
      expect(layout.groups).toEqual([]);
      const points = Object.values(layout.positions);
      expect(points).toHaveLength(count);
      expectNoOverlap(points);
      expectInsideSquare(points);
    }
  });

  it("the sunflower keeps neighbours apart at every size from 2 to 150", () => {
    for (let count = 2; count <= 150; count += 1) {
      expectNoOverlap(Object.values(mentionsLayout(ids(count)).positions));
    }
  });
});

describe("hive layout", () => {
  it("is deterministic: the same workers and threads always give the same positions", () => {
    const { workers, threads } = team(10, 6);
    const first = hiveLayout(workers, threads);
    const second = hiveLayout(
      workers.map((worker) => ({ ...worker })),
      threads.map((thread) => ({ ...thread })),
    );
    expect(second).toEqual(first);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it("60 workers in 10 threads of 6 fit, with no overlap, inside the square, and the centre kept clear", () => {
    const { workers, threads } = team(10, 6);
    const layout = hiveLayout(workers, threads);
    expect(layout.fit).toBe(true);
    expect(layout.groups).toHaveLength(10);
    const points = Object.values(layout.positions);
    expect(points).toHaveLength(60);
    expectNoOverlap(points);
    expectInsideSquare(points);
    for (const point of points) {
      expect(distance(point, { x: CENTER, y: CENTER })).toBeGreaterThanOrEqual(CENTER_CLEAR);
    }
  });

  it("60 workers in 6 threads of 10 fit, with no overlap and inside the square", () => {
    const { workers, threads } = team(6, 10);
    const layout = hiveLayout(workers, threads);
    expect(layout.fit).toBe(true);
    expect(layout.groups).toHaveLength(6);
    const points = Object.values(layout.positions);
    expect(points).toHaveLength(60);
    expectNoOverlap(points);
    expectInsideSquare(points);
  });

  it("every member sits inside its group outline", () => {
    const { workers, threads } = team(6, 10);
    const layout = hiveLayout(workers, threads);
    for (const group of layout.groups) {
      expect(group.extent).toBeCloseTo(clusterExtent(group.members.length), 6);
      for (const id of group.members) {
        expect(distance(at(layout.positions, id), group.center)).toBeLessThanOrEqual(group.extent + TOLERANCE);
      }
    }
  });

  it("60 workers in one thread are too big to fit around the centre, so the layout falls back to the sunflower and says so", () => {
    const { workers, threads } = team(1, 60);
    const layout = hiveLayout(workers, threads);
    expect(layout.fit).toBe(false);
    expect(layout.groups).toEqual([]);
    expect(Object.keys(layout.positions)).toHaveLength(60);
    expectNoOverlap(Object.values(layout.positions));
  });

  it("20 threads of 3 do not fit, fall back to the sunflower, and still have no overlap", () => {
    const { workers, threads } = team(20, 3);
    const layout = hiveLayout(workers, threads);
    expect(layout.fit).toBe(false);
    expect(Object.keys(layout.positions)).toHaveLength(60);
    expectNoOverlap(Object.values(layout.positions));
  });

  it("a single worker in a single thread sits clear of the centre mark", () => {
    const layout = hiveLayout([{ id: "solo", threadId: "t1" }], [{ id: "t1", title: "One", done: false }]);
    expect(layout.fit).toBe(true);
    expect(distance(at(layout.positions, "solo"), { x: CENTER, y: CENTER })).toBeGreaterThanOrEqual(CENTER_CLEAR);
  });

  it("a worker with no thread, or with a thread that is not listed, goes in the unassigned group", () => {
    const layout = hiveLayout(
      [
        { id: "a", threadId: "t1" },
        { id: "b", threadId: null },
        { id: "c", threadId: "gone" },
      ],
      [{ id: "t1", title: "One", done: true }],
    );
    expect(layout.groups.map((group) => group.key)).toEqual(["t1", UNASSIGNED_GROUP]);
    expect(layout.groups[0]?.done).toBe(true);
    const unassigned = layout.groups[1];
    expect(unassigned?.label).toBe("Unassigned");
    expect(unassigned?.done).toBe(false);
    expect(unassigned?.members).toEqual(["b", "c"]);
    expect(Object.keys(layout.positions).sort()).toEqual(["a", "b", "c"]);
  });

  it("a thread with no workers has no group", () => {
    const layout = hiveLayout(
      [{ id: "a", threadId: "t1" }],
      [
        { id: "t1", title: "One", done: false },
        { id: "t2", title: "Two", done: false },
      ],
    );
    expect(layout.groups.map((group) => group.key)).toEqual(["t1"]);
  });

  it("no workers gives an empty layout that fits", () => {
    expect(hiveLayout([], [])).toEqual({ positions: {}, groups: [], fit: true });
  });
});
