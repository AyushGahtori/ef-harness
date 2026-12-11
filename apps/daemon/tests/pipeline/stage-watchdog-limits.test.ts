import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StageStalledError, StageWatchdog, type StageTick } from "../../src/pipeline/stage-watchdog.js";
import { repoRoot } from "@ef-harness/test-kit";

describe("StageWatchdog soft limit and heartbeat", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("beats every interval with the elapsed time while the stage is open, and stops when it ends", async () => {
    const beats: StageTick[] = [];
    const watch = new StageWatchdog({ stage: "planning", stallMs: 600_000, heartbeatMs: 5_000, onHeartbeat: (tick) => beats.push(tick) });
    let finish!: () => void;
    const work = new Promise<void>((resolve) => (finish = resolve));
    const guarded = watch.guard(work);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(beats.map((tick) => tick.elapsedMs)).toEqual([5_000, 10_000, 15_000]);
    finish();
    await guarded;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(beats).toHaveLength(3);
  });

  it("says 'taking longer than usual' once after the soft limit of silence, long before the hard stall", async () => {
    const soft: StageTick[] = [];
    const watch = new StageWatchdog({ stage: "planning", stallMs: 600_000, softMs: 120_000, heartbeatMs: 5_000, onSoft: (tick) => soft.push(tick) });
    const guarded = watch.guard(new Promise<void>(() => undefined));
    guarded.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(119_000);
    expect(soft).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(soft).toHaveLength(1);
    expect(soft[0]!.silentMs).toBeGreaterThanOrEqual(120_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(soft).toHaveLength(1);
  });

  it("warns again after progress and a new quiet spell, and a touch keeps the hard stall away", async () => {
    const soft: StageTick[] = [];
    const watch = new StageWatchdog({ stage: "planning", stallMs: 600_000, softMs: 60_000, heartbeatMs: 5_000, onSoft: (tick) => soft.push(tick) });
    const guarded = watch.guard(new Promise<void>(() => undefined));
    guarded.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(soft).toHaveLength(1);
    watch.touch();
    await vi.advanceTimersByTimeAsync(65_000);
    expect(soft).toHaveLength(2);
  });

  it("still raises the hard stall after the full silent window", async () => {
    let stopped = false;
    const watch = new StageWatchdog({ stage: "planning", stallMs: 30_000, softMs: 10_000, heartbeatMs: 5_000, onSoft: () => undefined, onStall: () => (stopped = true) });
    const guarded = watch.guard(new Promise<void>(() => undefined));
    const outcome = guarded.then(() => "ok", (error) => error);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await outcome).toBeInstanceOf(StageStalledError);
    expect(stopped).toBe(true);
  });

  it("a failing report callback never changes the stage's outcome", async () => {
    const watch = new StageWatchdog({ stage: "planning", stallMs: 600_000, heartbeatMs: 1_000, onHeartbeat: () => { throw new Error("bus closed"); } });
    let finish!: () => void;
    const guarded = watch.guard(new Promise<string>((resolve) => (finish = () => resolve("done"))));
    await vi.advanceTimersByTimeAsync(3_000);
    finish();
    await expect(guarded).resolves.toBe("done");
  });
});
