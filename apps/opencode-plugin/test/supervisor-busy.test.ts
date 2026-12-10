// covers: AREA-PLUGIN — a busy backend (its pid alive, pipe silent) is waited for and never respawned; after the hung threshold its verified harnessd pid is terminated and a fresh start follows; a dead daemon takes the normal failure path
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EfPluginConfig } from "../src/server/config.js";
import { profileDaemonPids, terminateHungDaemon } from "../src/server/harnessd/spawn-guard.js";
import { DaemonSupervisor } from "../src/server/harnessd/supervisor.js";

const BUSY = new Error("harnessd pid 8096 holds \\\\.\\pipe\\efharness-test but is not answering yet; it is busy, so no second daemon was started");
const TOKEN = new Error("a harnessd is already listening on \\\\.\\pipe\\efharness-test but did not accept this plugin's session token");

const config = (): EfPluginConfig => ({
  pipePath: "\\\\.\\pipe\\efharness-busy-test",
  profileDir: "C:/tmp/ef-busy",
  tokenPath: "C:/tmp/ef-busy/session.token",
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

async function advance(ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += 3_000) await vi.advanceTimersByTimeAsync(3_000);
}

describe("a busy backend is waited for, not respawned", () => {
  it("retries as busy for the whole threshold: no termination, no failure count, one busy reason", async () => {
    const counter = { launches: 0, terminated: 0 };
    const supervisor = new DaemonSupervisor({
      resolve: config,
      isConnected: () => false,
      launch: async () => {
        counter.launches += 1;
        throw BUSY;
      },
      log: () => undefined,
      daemonAlive: () => true,
      hungKillMs: 120_000,
      busyRetryMs: 3_000,
      terminateHung: async () => {
        counter.terminated += 1;
        return [];
      },
    });
    await supervisor.retry();
    await advance(60_000);
    expect(counter.terminated).toBe(0);
    expect(counter.launches).toBeGreaterThan(5);
    expect(supervisor.snapshot.state).toBe("retrying");
    expect(supervisor.snapshot.code).toBe("port_busy");
    expect(supervisor.snapshot.reason).toMatch(/^EF backend busy/);
  });

  it("after the threshold, terminates the hung pid once, then a fresh start reaches ready", async () => {
    const counter = { launches: 0, terminated: 0 };
    let killed = false;
    const supervisor = new DaemonSupervisor({
      resolve: config,
      isConnected: () => false,
      launch: async () => {
        counter.launches += 1;
        if (killed) return;
        throw BUSY;
      },
      log: () => undefined,
      daemonAlive: () => !killed,
      hungKillMs: 120_000,
      busyRetryMs: 3_000,
      terminateHung: async () => {
        counter.terminated += 1;
        killed = true;
        return [8096];
      },
    });
    await supervisor.retry();
    await advance(150_000);
    expect(counter.terminated).toBe(1);
    expect(supervisor.snapshot.state).toBe("ready");
  });

  it("a dead daemon (no live pid of this profile) is not treated as busy: normal failure path, nothing terminated", async () => {
    const counter = { terminated: 0 };
    const supervisor = new DaemonSupervisor({
      resolve: config,
      isConnected: () => false,
      launch: async () => {
        throw TOKEN;
      },
      log: () => undefined,
      daemonAlive: () => false,
      maxAutoAttempts: 2,
      baseBackoffMs: 5,
      maxBackoffMs: 10,
      hungKillMs: 120_000,
      terminateHung: async () => {
        counter.terminated += 1;
        return [];
      },
    });
    await supervisor.retry();
    expect(counter.terminated).toBe(0);
    expect(supervisor.snapshot.reason).not.toMatch(/^EF backend busy/);
  });
});

describe("terminateHungDaemon: only a verified harnessd pid is killed", () => {
  let profile: string;
  beforeEach(() => {
    profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-hung-"));
    fs.writeFileSync(path.join(profile, "daemon.lock"), JSON.stringify({ pid: 111, ts: 1 }));
    fs.writeFileSync(path.join(profile, "harnessd.ready.json"), JSON.stringify({ pid: 222, daemonVersion: "x" }));
  });
  afterEach(() => {
    fs.rmSync(profile, { recursive: true, force: true });
  });

  it("collects the profile's pids once each", () => {
    expect(profileDaemonPids(profile)).toEqual([111, 222]);
    fs.writeFileSync(path.join(profile, "harnessd.ready.json"), JSON.stringify({ pid: 111 }));
    expect(profileDaemonPids(profile)).toEqual([111]);
  });

  it("kills the alive pid whose command line is a harnessd, and leaves any other pid alone", async () => {
    const killed: number[] = [];
    const pids = await terminateHungDaemon(profile, {
      alive: () => true,
      commandLine: async (pid) => (pid === 111 ? "node C:/app/harnessd-main.js" : "notepad.exe"),
      kill: (pid) => killed.push(pid),
    });
    expect(pids).toEqual([111]);
    expect(killed).toEqual([111]);
  });

  it("never kills a pid whose command line cannot be read, or a pid that is not alive", async () => {
    const killed: number[] = [];
    await terminateHungDaemon(profile, {
      alive: (pid) => pid === 222,
      commandLine: async () => null,
      kill: (pid) => killed.push(pid),
    });
    expect(killed).toEqual([]);
  });
});
