import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ActionThrottleTimers } from "../../src/swarm/index.js";

/** A clock and timer pair the swarm code runs on. Time moves only when a test calls advance(). */
export interface FakeClock {
  readonly timers: ActionThrottleTimers;
  now(): number;
  advance(ms: number): void;
  pendingTimers(): number;
}

export function fakeClock(start: number): FakeClock {
  let current = start;
  let nextHandle = 1;
  const scheduled = new Map<number, { readonly at: number; readonly run: () => void }>();
  return {
    timers: {
      setTimeout: (run, ms) => {
        const handle = nextHandle;
        nextHandle += 1;
        scheduled.set(handle, { at: current + ms, run });
        return handle;
      },
      clearTimeout: (handle) => {
        scheduled.delete(handle as number);
      },
    },
    now: () => current,
    advance(ms) {
      const target = current + ms;
      for (;;) {
        let due: { readonly handle: number; readonly at: number; readonly run: () => void } | null = null;
        for (const [handle, entry] of scheduled) {
          if (entry.at <= target && (due === null || entry.at < due.at)) due = { handle, at: entry.at, run: entry.run };
        }
        if (due === null) break;
        scheduled.delete(due.handle);
        current = due.at;
        due.run();
      }
      current = target;
    },
    pendingTimers: () => scheduled.size,
  };
}

export interface TempRoot {
  readonly rootDir: string;
  cleanup(): void;
}

export function tempRoot(prefix: string): TempRoot {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { rootDir, cleanup: () => fs.rmSync(rootDir, { recursive: true, force: true }) };
}
