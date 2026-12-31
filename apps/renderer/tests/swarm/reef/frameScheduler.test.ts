import { describe, expect, it } from "vitest";
import { QUIET_AFTER_MS, TRIM_AFTER_MS } from "../../../src/swarm/reef/render/frameCap.js";
import {
  FrameScheduler,
  paceFor,
  QUIET_INTERVAL_MS,
  REDUCED_FREEZE_AFTER_MS,
  SceneClock,
  type FrameHost,
} from "../../../src/swarm/reef/render/frameScheduler.js";

const STEP_MS = 1000 / 60;

/**
 * Records what the scheduler starts, stops and draws. A second ticker or timer throws, so a double start fails the test.
 * Each draw records the scene time it was given, so continuity across a freeze can be checked.
 */
class FakeHost implements FrameHost {
  ticker = false;
  timer: { ms: number; fn: () => void; next: number } | null = null;
  draws = 0;
  drawTimes: number[] = [];
  trims = 0;
  fast = false;
  reduced = false;
  private readonly wall: () => number;

  constructor(wall: () => number) {
    this.wall = wall;
  }

  startTicker(): void {
    if (this.ticker) throw new Error("ticker started twice");
    this.ticker = true;
  }

  stopTicker(): void {
    this.ticker = false;
  }

  startTimer(intervalMs: number, onTimer: () => void): void {
    if (this.timer !== null) throw new Error("timer started twice");
    this.timer = { ms: intervalMs, fn: onTimer, next: this.wall() + intervalMs };
  }

  stopTimer(): void {
    this.timer = null;
  }

  draw(sceneMs: number): boolean {
    this.draws += 1;
    this.drawTimes.push(sceneMs);
    return this.fast;
  }

  trim(): void {
    this.trims += 1;
  }

  reducedMotion(): boolean {
    return this.reduced;
  }
}

/** A 60 Hz display clock drives the ticker, and the fake timer fires at its interval, as a browser would. */
function harness(hidden = false) {
  let now = 10_000;
  const wall = (): number => now;
  const host = new FakeHost(wall);
  const scheduler = new FrameScheduler(host, wall, hidden);
  const run = (ms: number): void => {
    const end = now + ms;
    while (now < end) {
      now += STEP_MS;
      if (host.ticker) scheduler.tick();
      const timer = host.timer;
      if (timer !== null && now >= timer.next) {
        timer.next += timer.ms;
        timer.fn();
      }
    }
  };
  return { host, scheduler, run };
}

describe("frame scheduler: which pace the state calls for", () => {
  it("is stopped while hidden, the ticker while busy, the timer while still, and never frozen with motion on", () => {
    const base = { hidden: false, reducedMotion: false, fast: false };
    expect(paceFor({ ...base, hidden: true, idleMs: 0 })).toBe("stopped");
    expect(paceFor({ ...base, fast: true, idleMs: 0 })).toBe("ticker");
    expect(paceFor({ ...base, idleMs: 0 })).toBe("ticker");
    expect(paceFor({ ...base, idleMs: QUIET_AFTER_MS })).toBe("timer");
    // A visible scene keeps its ambient life however long it has been quiet.
    expect(paceFor({ ...base, idleMs: 24 * 60 * 60_000 })).toBe("timer");
  });

  it("under reduced motion the scene freezes after 10 s", () => {
    const reduced = { hidden: false, reducedMotion: true, fast: false };
    expect(paceFor({ ...reduced, idleMs: REDUCED_FREEZE_AFTER_MS })).toBe("frozen");
    expect(paceFor({ ...reduced, idleMs: REDUCED_FREEZE_AFTER_MS - 1 })).toBe("ticker");
  });
});

describe("frame scheduler: draw rates", () => {
  it("a busy slow scene draws at 30 Hz on the ticker, and a fast one at 60 Hz", () => {
    const { host, scheduler, run } = harness();
    scheduler.start();
    run(1000); // inside the first 10 s, so not idle
    expect(scheduler.currentPace).toBe("ticker");
    expect(host.draws).toBeGreaterThanOrEqual(29);
    expect(host.draws).toBeLessThanOrEqual(32);

    host.fast = true;
    host.draws = 0;
    run(1000);
    expect(host.draws).toBeGreaterThanOrEqual(59);
    expect(host.draws).toBeLessThanOrEqual(61);
  });

  it("a still scene stops the ticker and draws at 12 Hz from one timer", () => {
    const { host, scheduler, run } = harness();
    scheduler.start();
    run(QUIET_AFTER_MS + 1000);
    expect(scheduler.currentPace).toBe("timer");
    expect(host.ticker).toBe(false);
    expect(host.timer?.ms).toBe(QUIET_INTERVAL_MS);
    host.draws = 0;
    run(1000);
    expect(host.draws).toBeGreaterThanOrEqual(11);
    expect(host.draws).toBeLessThanOrEqual(13);
  });
});

describe("frame scheduler: freeze (reduced motion only)", () => {
  it("after 10 s idle there is no ticker, no timer and no draw, and scene time stands still", () => {
    const { host, scheduler, run } = harness();
    host.reduced = true;
    scheduler.start();
    run(REDUCED_FREEZE_AFTER_MS + 1000);
    expect(scheduler.currentPace).toBe("frozen");
    expect(host.ticker).toBe(false);
    expect(host.timer).toBeNull();

    const frozenAt = scheduler.sceneNow();
    host.draws = 0;
    run(30_000);
    expect(host.draws).toBe(0);
    expect(scheduler.sceneNow()).toBe(frozenAt);
  });

  it("with motion on, a long-quiet scene is still drawing", () => {
    const { host, scheduler, run } = harness();
    scheduler.start();
    run(600_000);
    expect(scheduler.currentPace).toBe("timer");
    host.draws = 0;
    run(1000);
    expect(host.draws).toBeGreaterThan(0);
  });

  it("a wake from frozen restarts the ticker at once, and the next tick draws", () => {
    const { host, scheduler, run } = harness();
    host.reduced = true;
    scheduler.start();
    run(REDUCED_FREEZE_AFTER_MS + 1000);
    host.draws = 0;

    scheduler.wake();
    expect(scheduler.currentPace).toBe("ticker");
    expect(host.ticker).toBe(true);
    expect(host.timer).toBeNull();
    run(100);
    expect(host.draws).toBeGreaterThan(0);
  });

  it("resume continuity: the first frame after a wake continues from the last frame before the freeze", () => {
    const { host, scheduler, run } = harness();
    host.reduced = true;
    scheduler.start();
    run(QUIET_AFTER_MS + 500); // still, drawing at 12 Hz
    run(REDUCED_FREEZE_AFTER_MS); // the idle time runs into the freeze
    expect(scheduler.currentPace).toBe("frozen");
    const lastBeforeFreeze = host.drawTimes[host.drawTimes.length - 1] ?? Number.NaN;
    const drawsWhileFrozen = host.drawTimes.length;

    run(30_000); // frozen for 30 s of wall time
    expect(host.drawTimes.length).toBe(drawsWhileFrozen);

    scheduler.wake();
    run(100);
    const firstAfterWake = host.drawTimes[drawsWhileFrozen] ?? Number.NaN;
    expect(host.drawTimes.length).toBeGreaterThan(drawsWhileFrozen);
    // The scene time gap is about one 12 Hz interval, not the 30 s of wall time the scene was frozen for.
    expect(firstAfterWake - lastBeforeFreeze).toBeGreaterThan(0);
    expect(firstAfterWake - lastBeforeFreeze).toBeLessThan(QUIET_INTERVAL_MS * 2);
  });

  it("after a wake the scene is awake again, and freezes only after another full idle spell", () => {
    const { host, scheduler, run } = harness();
    host.reduced = true;
    scheduler.start();
    run(REDUCED_FREEZE_AFTER_MS + 1000);
    scheduler.wake();
    run(REDUCED_FREEZE_AFTER_MS - 2000);
    expect(scheduler.currentPace).not.toBe("frozen");
    run(3000);
    expect(scheduler.currentPace).toBe("frozen");
  });

  it("hidden from frozen to visible: scene time is unchanged while hidden, and visible resumes from it", () => {
    const { host, scheduler, run } = harness();
    host.reduced = true;
    scheduler.start();
    run(REDUCED_FREEZE_AFTER_MS + 1000);
    const frozenAt = scheduler.sceneNow();

    scheduler.setHidden(true);
    expect(scheduler.currentPace).toBe("stopped");
    run(5000);
    expect(scheduler.sceneNow()).toBe(frozenAt);

    scheduler.setHidden(false);
    expect(scheduler.currentPace).toBe("ticker");
    expect(scheduler.sceneNow()).toBe(frozenAt);
    expect(host.ticker).toBe(true);
  });
});

describe("frame scheduler: transitions", () => {
  it("quiet to event: a store event restarts the ticker at once, and the timer stops", () => {
    const { host, scheduler, run } = harness();
    scheduler.start();
    run(QUIET_AFTER_MS + 1000);
    expect(scheduler.currentPace).toBe("timer");

    scheduler.wake();
    expect(scheduler.currentPace).toBe("ticker");
    expect(host.ticker).toBe(true);
    expect(host.timer).toBeNull();

    host.draws = 0;
    run(100);
    expect(host.draws).toBeGreaterThan(0); // the wake forces a draw on the next tick
  });

  it("quiet to hidden to visible: hidden stops both drivers and draws nothing; visible wakes the scene", () => {
    const { host, scheduler, run } = harness();
    scheduler.start();
    run(QUIET_AFTER_MS + 1000);
    expect(scheduler.currentPace).toBe("timer");

    scheduler.setHidden(true);
    expect(scheduler.currentPace).toBe("stopped");
    expect(host.ticker).toBe(false);
    expect(host.timer).toBeNull();

    host.draws = 0;
    run(2000);
    expect(host.draws).toBe(0);

    scheduler.setHidden(false);
    expect(scheduler.currentPace).toBe("ticker");
    expect(host.ticker).toBe(true);
    expect(host.timer).toBeNull();
  });

  it("hidden to event to visible: an event while hidden never starts the ticker, and becoming visible does", () => {
    const { host, scheduler, run } = harness();
    scheduler.start();
    run(1000);

    scheduler.setHidden(true);
    expect(scheduler.currentPace).toBe("stopped");
    scheduler.wake();
    expect(scheduler.currentPace).toBe("stopped");
    expect(host.ticker).toBe(false);
    expect(host.timer).toBeNull();

    scheduler.setHidden(false);
    expect(scheduler.currentPace).toBe("ticker");
    expect(host.ticker).toBe(true);
  });

  it("mounting hidden starts neither driver until the tab is visible", () => {
    const { host, scheduler, run } = harness(true);
    scheduler.start();
    run(500);
    expect(host.ticker).toBe(false);
    expect(host.timer).toBeNull();
    expect(host.draws).toBe(0);

    scheduler.setHidden(false);
    expect(host.ticker).toBe(true);
  });

  it("still to fast: a timer draw that finds fast motion hands the draws back to the ticker", () => {
    const { host, scheduler, run } = harness();
    scheduler.start();
    run(QUIET_AFTER_MS + 1000);
    expect(scheduler.currentPace).toBe("timer");

    host.fast = true;
    run(QUIET_INTERVAL_MS * 2);
    expect(scheduler.currentPace).toBe("ticker");
    expect(host.timer).toBeNull();

    host.fast = false;
    run(1000);
    expect(scheduler.currentPace).toBe("timer");
  });

  it("trims the pools once per idle spell, and a wake re-arms the trim", () => {
    const { host, scheduler, run } = harness();
    scheduler.start();
    run(TRIM_AFTER_MS + 1000);
    expect(host.trims).toBe(1);
    run(3000);
    expect(host.trims).toBe(1);

    scheduler.wake();
    run(TRIM_AFTER_MS + 1000);
    expect(host.trims).toBe(2);
  });

  it("stop halts both drivers, so nothing draws afterwards", () => {
    const { host, scheduler, run } = harness();
    scheduler.start();
    run(QUIET_AFTER_MS + 1000);
    scheduler.stop();
    expect(host.ticker).toBe(false);
    expect(host.timer).toBeNull();

    host.draws = 0;
    run(1000);
    expect(host.draws).toBe(0);
  });
});

describe("scene clock: stands still while paused, and resumes without the gap", () => {
  it("adds no time for the paused stretch", () => {
    let wall = 0;
    const clock = new SceneClock(() => wall);
    wall = 1000;
    expect(clock.now()).toBe(1000);
    clock.pause();
    wall = 5000;
    expect(clock.now()).toBe(1000);
    clock.resume();
    expect(clock.now()).toBe(1000);
    wall = 5100;
    expect(clock.now()).toBe(1100);
  });
});
