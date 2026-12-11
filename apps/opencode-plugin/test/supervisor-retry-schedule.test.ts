// covers: AREA-PLUGIN — a backend that fails to start is retried after 1 s, 2 s, 5 s and 10 s, then stops after five tries with a Retry button (plan 24, item 4)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EfPluginConfig } from "../src/server/config.js";
import { DaemonSupervisor } from "../src/server/harnessd/supervisor.js";

const config = (): EfPluginConfig => ({
  pipePath: "\\\\.\\pipe\\efharness-retry-schedule",
  profileDir: "C:/tmp/ef-retry-schedule",
  tokenPath: "C:/tmp/ef-retry-schedule/session.token",
  autoLaunch: true,
  nodePath: "node",
  daemonEntry: "C:/tmp/harnessd-main.js",
  daemonVersion: "0.0.0+test",
  launchTimeoutMs: 100,
  bootTimeoutMs: 90_000,
  turnTimeoutMs: 1_000,
  logFile: undefined,
});

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1), toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("automatic retries of a backend that will not start", () => {
  it("waits 1 s, 2 s, 5 s and 10 s between the five tries, then stops with a Retry button", async () => {
    const launches: number[] = [];
    const supervisor = new DaemonSupervisor({
      resolve: config,
      isConnected: () => false,
      launch: async () => {
        launches.push(Date.now());
        throw new Error("harnessd exited with code 1");
      },
      log: () => undefined,
      daemonAlive: () => false,
    });
    await supervisor.retry();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(launches).toHaveLength(5);
    const gaps = launches.slice(1).map((at, index) => at - (launches[index] ?? 0));
    expect(gaps).toEqual([1_000, 2_000, 5_000, 10_000]);
    expect(supervisor.snapshot.state).toBe("failed");
    expect(supervisor.snapshot.autoRetry).toBe(false);
    expect(supervisor.snapshot.nextRetryAt).toBeNull();
  });
});
