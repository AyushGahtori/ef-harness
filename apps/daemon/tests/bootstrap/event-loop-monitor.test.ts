// covers: AREA-DAEMON — a block of the daemon event loop longer than 2 s in one 5 s window is logged once as loop.stall with max and p99 in ms, the window is reset, and the timer never keeps the process alive
import { describe, expect, it } from "vitest";
import { LOOP_CHECK_MS, LOOP_STALL_MS, startEventLoopMonitor, type LoopHistogram } from "../../src/bootstrap/harnessd-main.js";

function fakeHistogram(maxNs: number, p99Ns: number) {
  const state = { enabled: false, resets: 0, disables: 0 };
  const histogram: LoopHistogram = {
    max: maxNs,
    percentile: (p) => (p === 99 ? p99Ns : 0),
    reset: () => {
      state.resets += 1;
    },
    enable: () => {
      state.enabled = true;
      return true;
    },
    disable: () => {
      state.disables += 1;
      state.enabled = false;
      return true;
    },
  };
  return { histogram, state };
}

function fakeTimers() {
  const timers: Array<{ fn: () => void; ms: number; unrefCalls: number; cleared: boolean; handle: object }> = [];
  return {
    timers,
    setIntervalFn: (fn: () => void, ms: number) => {
      const entry = { fn, ms, unrefCalls: 0, cleared: false, handle: {} as object };
      timers.push(entry);
      return {
        unref() {
          entry.unrefCalls += 1;
          return this;
        },
        handle: entry.handle,
      } as { unref(): unknown };
    },
    clearIntervalFn: (timer: { unref(): unknown }) => {
      const found = timers.find((t) => (timer as { handle?: object }).handle === t.handle);
      if (found) found.cleared = true;
    },
  };
}

describe("startEventLoopMonitor", () => {
  it("logs loop.stall with max and p99 in ms when the window max exceeds 2 s, then resets", () => {
    const { histogram, state } = fakeHistogram(3_500_000_000, 2_700_000_000);
    const timers = fakeTimers();
    const lines: string[] = [];
    startEventLoopMonitor("unused", {
      createHistogram: () => histogram,
      setIntervalFn: timers.setIntervalFn,
      clearIntervalFn: timers.clearIntervalFn,
      log: (message) => lines.push(message),
    });
    expect(state.enabled).toBe(true);
    expect(timers.timers[0]?.ms).toBe(LOOP_CHECK_MS);
    expect(timers.timers[0]?.unrefCalls).toBe(1);

    timers.timers[0]?.fn();
    expect(lines).toEqual(["max_ms=3500 p99_ms=2700"]);
    expect(state.resets).toBe(1);
  });

  it("stays silent for a window under the stall threshold, and still resets", () => {
    const { histogram, state } = fakeHistogram(LOOP_STALL_MS * 1e6 - 1, 10e6);
    const timers = fakeTimers();
    const lines: string[] = [];
    startEventLoopMonitor("unused", {
      createHistogram: () => histogram,
      setIntervalFn: timers.setIntervalFn,
      clearIntervalFn: timers.clearIntervalFn,
      log: (message) => lines.push(message),
    });
    timers.timers[0]?.fn();
    expect(lines).toEqual([]);
    expect(state.resets).toBe(1);
  });

  it("stop function clears the timer and disables the histogram", () => {
    const { histogram, state } = fakeHistogram(0, 0);
    const timers = fakeTimers();
    const stop = startEventLoopMonitor("unused", {
      createHistogram: () => histogram,
      setIntervalFn: timers.setIntervalFn,
      clearIntervalFn: timers.clearIntervalFn,
      log: () => undefined,
    });
    stop();
    expect(timers.timers[0]?.cleared).toBe(true);
    expect(state.disables).toBe(1);
  });
});
