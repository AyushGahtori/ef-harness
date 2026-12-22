// covers: AREA-PLUGIN — S1, L2: after the plugin is closed there are no more attempts to start or reach the backend
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EfPluginConfig } from "../src/server/config.js";
import { HarnessdClient } from "../src/server/harnessd/client.js";
import { DaemonSupervisor } from "../src/server/harnessd/supervisor.js";

const config: EfPluginConfig = {
  pipePath: "\\\\.\\pipe\\efharness-disposed",
  profileDir: "C:/tmp/ef-disposed",
  tokenPath: "C:/tmp/ef-disposed/session.token",
  autoLaunch: true,
  nodePath: "node",
  daemonEntry: "C:/tmp/harnessd-main.js",
  daemonVersion: "0.0.0+test",
  launchTimeoutMs: 100,
  bootTimeoutMs: 90_000,
  turnTimeoutMs: 1_000,
  logFile: undefined,
};

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1), toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a closed plugin", () => {
  it("makes no more launch attempts, although one was waiting to be retried", async () => {
    let launches = 0;
    const supervisor = new DaemonSupervisor({
      resolve: () => config,
      isConnected: () => false,
      launch: async () => {
        launches += 1;
        throw new Error("harnessd did not become ready within 100 ms");
      },
      log: () => undefined,
      maxAutoAttempts: 5,
      baseBackoffMs: 50,
      maxBackoffMs: 100,
      daemonAlive: () => true,
    });
    await supervisor.ensureReady().catch(() => undefined);
    supervisor.dispose();
    const atClose = launches;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(launches).toBe(atClose);
    await expect(supervisor.ensureReady()).rejects.toThrow();
    expect(launches).toBe(atClose);
  });

  it("closes its client for good and logs nothing for it", async () => {
    const lines: string[] = [];
    const client = new HarnessdClient(config, (event) => lines.push(event));
    await client.close();
    client.resetPipe();
    await expect(client.waitConnected(5_000)).rejects.toThrow("harnessd client is closed");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lines).toEqual([]);
  });
});
