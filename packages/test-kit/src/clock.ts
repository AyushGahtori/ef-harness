// Fake time for fast tests. Timers and Date are faked; setImmediate and the I/O loop stay real so sockets still work.
import { vi } from "vitest";

export interface TestClock {
  /** The faked current time in milliseconds. */
  now(): number;
  /** Moves time forward and runs every timer that falls due, in order. */
  advance(ms: number): Promise<void>;
  /** Runs every pending timer. Throws when timers keep scheduling more timers. */
  runAll(): Promise<void>;
  /** Puts real timers back. The kit does this after every test, so a test rarely needs to call it. */
  restore(): void;
}

/** 2026-01-01T00:00:00Z: a fixed start keeps date arithmetic the same on every run. */
export const DEFAULT_CLOCK_START = Date.UTC(2026, 0, 1);

export function useTestClock(start: number = DEFAULT_CLOCK_START): TestClock {
  vi.useFakeTimers({
    now: start,
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  return {
    now: () => Date.now(),
    advance: async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
    },
    runAll: async () => {
      await vi.runAllTimersAsync();
    },
    restore: () => {
      vi.useRealTimers();
    },
  };
}
