// covers: AREA-PLUGIN — automatic retries go past the cap while a daemon pid is alive, and stop at the ten-minute ceiling or at the cap when no pid is alive
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EfPluginConfig } from "../src/server/config.js";
import { attemptBudgetMs, DaemonSupervisor } from "../src/server/harnessd/supervisor.js";
import { repoRoot } from "@ef-harness/test-kit";

let pipeSeq = 0;
const config = (): EfPluginConfig => {
  pipeSeq += 1;
  return {
    pipePath: `\\\\.\\pipe\\efharness-alive-retry-${String(pipeSeq)}`,
    profileDir: "C:/tmp/ef-alive-retry",
    tokenPath: "C:/tmp/ef-alive-retry/session.token",
    autoLaunch: true,
    nodePath: "node",
    daemonEntry: "C:/tmp/harnessd-main.js",
    daemonVersion: "0.0.0+test",
    launchTimeoutMs: 100,
    bootTimeoutMs: 90_000,
    turnTimeoutMs: 1_000,
    logFile: undefined,
  };
};

/** Fake timers and Date: the supervisor's backoff and its clock both run on them. */
const clock = {
  advance: async (ms: number): Promise<void> => {
    await vi.advanceTimersByTimeAsync(ms);
  },
};
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1), toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

function failingSupervisor(alive: () => boolean, extra: { aliveRetryCeilingMs?: number } = {}) {
  const fixed = config();
  const counter = { launches: 0 };
  const supervisor = new DaemonSupervisor({
    resolve: () => fixed,
    isConnected: () => false,
    launch: async () => {
      counter.launches += 1;
      throw new Error("harnessd did not become ready within 100 ms");
    },
    log: () => undefined,
    maxAutoAttempts: 2,
    baseBackoffMs: 5,
    maxBackoffMs: 10,
    daemonAlive: alive,
    ...extra,
  });
  return { supervisor, counter };
}

describe("automatic retries while a daemon pid is alive", () => {
  it("keeps retrying past the cap while the pid is alive, then stops at the ceiling", async () => {
    const { supervisor, counter } = failingSupervisor(() => true, { aliveRetryCeilingMs: 1_000 });
    await supervisor.ensureReady().catch(() => undefined);
    await clock.advance(200);
    expect(counter.launches).toBeGreaterThan(2);
    expect(supervisor.snapshot).toMatchObject({ state: "retrying", autoRetry: true });

    await clock.advance(2_000);
    expect(supervisor.snapshot).toMatchObject({ state: "failed", autoRetry: false });
    const stoppedAt = counter.launches;
    await clock.advance(500);
    expect(counter.launches).toBe(stoppedAt);
    supervisor.dispose();
  });

  it("stops at the automatic cap when no daemon pid is alive", async () => {
    const { supervisor, counter } = failingSupervisor(() => false);
    await supervisor.ensureReady().catch(() => undefined);
    await clock.advance(500);
    expect(counter.launches).toBe(2);
    expect(supervisor.snapshot).toMatchObject({ state: "failed", autoRetry: false });
    supervisor.dispose();
  });

  it("the default cap is 5 automatic attempts (plan 24, item 4)", async () => {
    const fixed = config();
    const counter = { launches: 0 };
    const supervisor = new DaemonSupervisor({
      resolve: () => fixed,
      isConnected: () => false,
      launch: async () => {
        counter.launches += 1;
        throw new Error("harnessd did not become ready within 100 ms");
      },
      log: () => undefined,
      baseBackoffMs: 1,
      maxBackoffMs: 1,
      daemonAlive: () => false,
    });
    await supervisor.ensureReady().catch(() => undefined);
    await clock.advance(200);
    expect(counter.launches).toBe(5);
    expect(supervisor.snapshot.maxAutoAttempts).toBe(5);
    supervisor.dispose();
  });

  it("a launch attempt may run for the boot wait plus the connect wait, not the old fixed two minutes", () => {
    expect(attemptBudgetMs({ bootTimeoutMs: 90_000, launchTimeoutMs: 30_000 })).toBe(180_000);
    expect(attemptBudgetMs({ bootTimeoutMs: 300_000, launchTimeoutMs: 30_000 })).toBe(390_000);
  });
});
