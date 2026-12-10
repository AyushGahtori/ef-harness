import { describe, expect, it } from "vitest";
import type { SceneSnapshot, WorkerSnapshot } from "../../../src/swarm/reef/director/SceneDirector.js";
import { BENCH_SPRITE_PX, hitTest } from "../../../src/swarm/reef/interaction/hitTest.js";
import { BENCHES } from "../../../src/swarm/reef/layout/slots.js";

function worker(overrides: Partial<WorkerSnapshot>): WorkerSnapshot {
  return {
    id: "w-1",
    handle: "h",
    role: "builder",
    hueSlot: 0,
    phase: "idle",
    x: 0,
    y: 0,
    targetX: 0,
    targetY: 0,
    benchIndex: 0,
    dockSlot: null,
    standbyIndex: null,
    screen: "off",
    dimmed: true,
    sleepingZ: false,
    waitingOn: null,
    handoffBeatId: null,
    handoffProgress: 0,
    poofCount: 0,
    phaseAgeMs: 0,
    ...overrides,
  };
}

function snapshot(workers: readonly WorkerSnapshot[]): SceneSnapshot {
  return { workers } as unknown as SceneSnapshot;
}

describe("hitTest round 2: bench hover (spec §3.9)", () => {
  const bench = BENCHES[0];
  if (bench === undefined) throw new Error("bench 0 missing");
  // A point on the bench body that is outside the worker sprite (the sprite is 32 px wide, the bench 40 px).
  const onBench = { x: bench.seat.x + 18, y: bench.seat.y };

  it("reports the bench, and the worker seated at it, when the pointer is on the bench outside the worker", () => {
    const snap = snapshot([worker({ id: "seated", benchIndex: 0, x: bench.seat.x, y: bench.seat.y })]);
    expect(hitTest(snap, onBench)).toEqual({ kind: "bench", benchIndex: 0, workerId: "seated" });
  });

  it("reports an empty bench with no worker", () => {
    expect(hitTest(snapshot([]), onBench)).toEqual({ kind: "bench", benchIndex: 0, workerId: null });
  });

  it("does not report a standby or gone worker as seated at the bench", () => {
    const snap = snapshot([worker({ id: "queued", phase: "standby", benchIndex: 0, x: bench.seat.x, y: bench.seat.y })]);
    expect(hitTest(snap, onBench)).toEqual({ kind: "bench", benchIndex: 0, workerId: null });
  });

  it("keeps the worker sprite ahead of the bench under it", () => {
    const snap = snapshot([worker({ id: "seated", benchIndex: 0, x: bench.seat.x, y: bench.seat.y })]);
    expect(hitTest(snap, { x: bench.seat.x, y: bench.seat.y })).toEqual({ kind: "worker", id: "seated" });
  });

  it("covers the full bench footprint and nothing beyond it", () => {
    const left = bench.seat.x - 20;
    const top = bench.seat.y - 16;
    expect(BENCH_SPRITE_PX).toEqual({ w: 40, h: 32 });
    expect(hitTest(snapshot([]), { x: left, y: top })).toMatchObject({ kind: "bench" });
    expect(hitTest(snapshot([]), { x: left + 39, y: top + 31 })).toMatchObject({ kind: "bench" });
    expect(hitTest(snapshot([]), { x: left + 40, y: top })).not.toMatchObject({ kind: "bench", benchIndex: 0 });
  });
});
