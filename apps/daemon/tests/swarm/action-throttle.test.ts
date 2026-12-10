// covers: AREA-SWARM — swarm action throttle limits how fast actions are emitted
import { describe, expect, it } from "vitest";
import { ActionThrottle } from "../../src/swarm/action-throttle.js";
import { fakeClock } from "./support.js";

interface Fired {
  readonly workerId: string;
  readonly at: number;
  readonly object: string;
}

function throttleFor(clock: ReturnType<typeof fakeClock>, fired: Fired[]): ActionThrottle {
  return new ActionThrottle({
    now: clock.now,
    timers: clock.timers,
    onFire: (workerId, action) => fired.push({ workerId, at: clock.now(), object: action.object }),
  });
}

describe("ActionThrottle (swarm worker.action limit)", () => {
  it("emits at most 4 actions per worker in any 1000 ms window during a burst", () => {
    const clock = fakeClock(10_000);
    const fired: Fired[] = [];
    const throttle = throttleFor(clock, fired);
    for (let i = 0; i < 100; i += 1) {
      clock.advance(5);
      throttle.submit("build:t-001", { verb: "Edit", object: `f${i}.ts`, at: clock.now() });
    }
    clock.advance(2_000);

    expect(fired.length).toBeGreaterThan(1);
    for (const sample of fired) {
      const inWindow = fired.filter((other) => other.at >= sample.at && other.at < sample.at + 1000).length;
      expect(inWindow).toBeLessThanOrEqual(4);
    }
  });

  it("always emits the last action of a burst (trailing flush)", () => {
    const clock = fakeClock(10_000);
    const fired: Fired[] = [];
    const throttle = throttleFor(clock, fired);
    for (let i = 0; i < 20; i += 1) {
      clock.advance(1);
      throttle.submit("build:t-001", { verb: "Read", object: i === 19 ? "final.ts" : `early-${i}.ts`, at: clock.now() });
    }
    clock.advance(1_000);

    expect(fired.at(-1)?.object).toBe("final.ts");
    expect(throttle.pendingCount()).toBe(0);
    expect(clock.pendingTimers()).toBe(0);
  });

  it("flush() emits the pending action now and cancels its timer", () => {
    const clock = fakeClock(10_000);
    const fired: Fired[] = [];
    const throttle = throttleFor(clock, fired);
    throttle.submit("build:t-001", { verb: "Read", object: "a.ts", at: clock.now() });
    throttle.submit("build:t-001", { verb: "Edit", object: "b.ts", at: clock.now() });
    expect(throttle.pendingCount()).toBe(1);

    throttle.flush("build:t-001");

    expect(fired.map((item) => item.object)).toEqual(["a.ts", "b.ts"]);
    expect(throttle.pendingCount()).toBe(0);
    expect(clock.pendingTimers()).toBe(0);
  });

  it("throttles each worker independently", () => {
    const clock = fakeClock(10_000);
    const fired: Fired[] = [];
    const throttle = throttleFor(clock, fired);
    throttle.submit("build:t-001", { verb: "Read", object: "a.ts", at: clock.now() });
    throttle.submit("build:t-002", { verb: "Read", object: "b.ts", at: clock.now() });

    expect(fired.map((item) => item.workerId).sort()).toEqual(["build:t-001", "build:t-002"]);
  });

  it("dispose() drops pending actions and clears their timers", () => {
    const clock = fakeClock(10_000);
    const fired: Fired[] = [];
    const throttle = throttleFor(clock, fired);
    throttle.submit("build:t-001", { verb: "Read", object: "a.ts", at: clock.now() });
    throttle.submit("build:t-001", { verb: "Read", object: "b.ts", at: clock.now() });

    throttle.dispose();
    clock.advance(1_000);

    expect(fired.map((item) => item.object)).toEqual(["a.ts"]);
    expect(clock.pendingTimers()).toBe(0);
  });
});
