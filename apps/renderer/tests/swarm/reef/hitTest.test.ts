import { describe, expect, it } from "vitest";
import type { SceneSnapshot, WorkerSnapshot } from "../../../src/swarm/reef/director/SceneDirector.js";
import { hitTest } from "../../../src/swarm/reef/interaction/hitTest.js";
import { BOTTLE_SPRITE, HEAD_CENTER } from "../../../src/swarm/reef/layout/slots.js";

function worker(overrides: Partial<WorkerSnapshot>): WorkerSnapshot {
  return {
    id: "w-1",
    handle: "h",
    role: "builder",
    hueSlot: 0,
    phase: "idle",
    x: 114,
    y: 68,
    targetX: 114,
    targetY: 68,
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

describe("hitTest (spec §3.9 interaction)", () => {
  it("hits a worker sprite centred on its position, and the topmost worker wins", () => {
    const snap = snapshot([worker({ id: "under", x: 100, y: 100 }), worker({ id: "over", x: 104, y: 100 })]);
    expect(hitTest(snap, { x: 102, y: 100 })).toEqual({ kind: "worker", id: "over" });
    expect(hitTest(snap, { x: 84, y: 100 })).toEqual({ kind: "worker", id: "under" });
    expect(hitTest(snap, { x: 84 - 1, y: 100 })).toEqual({ kind: "empty" });
  });

  it("ignores standby and gone workers, which are not drawn on the bench", () => {
    const snap = snapshot([worker({ id: "queued", phase: "standby", x: 100, y: 100 }), worker({ id: "gone", phase: "gone", x: 120, y: 100 })]);
    expect(hitTest(snap, { x: 100, y: 100 })).toEqual({ kind: "empty" });
  });

  it("hits the Head and the bottle, and reports empty space otherwise", () => {
    const snap = snapshot([]);
    expect(hitTest(snap, { x: HEAD_CENTER.x, y: HEAD_CENTER.y })).toEqual({ kind: "head" });
    expect(hitTest(snap, { x: BOTTLE_SPRITE.x + 4, y: BOTTLE_SPRITE.y + 4 })).toEqual({ kind: "bottle" });
    expect(hitTest(snap, { x: 2, y: 2 })).toEqual({ kind: "empty" });
  });
});
