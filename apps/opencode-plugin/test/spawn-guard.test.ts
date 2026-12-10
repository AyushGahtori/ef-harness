import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFatalSince, startAndAwaitDaemon, tryAcquireSpawnLock, type StartDeps } from "../src/server/harnessd/spawn-guard.js";
import { classifyLaunchError } from "../src/server/harnessd/supervisor.js";

let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-spawn-guard-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("spawn lock", () => {
  it("lets one spawner in at a time and frees the lock on release", () => {
    const first = tryAcquireSpawnLock(dir);
    expect(first).not.toBeNull();
    expect(tryAcquireSpawnLock(dir)).toBeNull();
    first?.release();
    expect(tryAcquireSpawnLock(dir)).not.toBeNull();
  });
  it("replaces a lock whose owner is dead, or that is stale", () => {
    fs.writeFileSync(path.join(dir, "harnessd-spawn.lock"), JSON.stringify({ pid: 999999, ts: Date.now() }));
    expect(tryAcquireSpawnLock(dir, Date.now(), () => false)).not.toBeNull();
    fs.rmSync(path.join(dir, "harnessd-spawn.lock"));
    fs.writeFileSync(path.join(dir, "harnessd-spawn.lock"), JSON.stringify({ pid: process.pid, ts: Date.now() - 120_000 }));
    expect(tryAcquireSpawnLock(dir)).not.toBeNull();
  });
});

function deps(over: Partial<StartDeps> & { clock: { t: number } }): StartDeps {
  const { clock, ...rest } = over;
  return {
    spawn: async () => undefined,
    probe: async () => null,
    readFatal: () => null,
    sleep: async (ms) => void (clock.t += ms),
    now: () => clock.t,
    acquire: () => ({ release: () => undefined }),
    isWanted: () => true,
    launchTimeoutMs: 30_000,
    livePid: () => null,
    log: () => undefined,
    logsDir: "logs",
    ...rest,
  };
}

describe("startAndAwaitDaemon", () => {
  it("never spawns again when the pipe is held: it joins the live owner with backoff and succeeds", async () => {
    const start = 1_000_000;
    const clock = { t: start };
    let spawns = 0;
    const waits: number[] = [];
    const result = await startAndAwaitDaemon(
      deps({
        clock,
        spawn: async () => void (spawns += 1),
        sleep: async (ms) => {
          waits.push(ms);
          clock.t += ms;
        },
        readFatal: () => (clock.t < start + 5_000 ? { ts: clock.t, message: "named pipe is already in use: X" } : null),
        probe: async () => (clock.t >= start + 5_000 ? { pid: 7, daemonVersion: "v" } : null),
      }),
    );
    expect(result.pid).toBe(7);
    expect(spawns).toBe(1);
    expect(waits.filter((ms) => ms >= 500)).toEqual([500, 1_000, 2_000, 2_000]);
  });
  it("fails at once with the real reason for any other fatal start error", async () => {
    const clock = { t: 5 };
    await expect(startAndAwaitDaemon(deps({ clock, readFatal: () => ({ ts: 5, message: "global broker single-writer lock is held" }) }))).rejects.toThrow(/harnessd failed to start: global broker/);
  });
  it("keeps joining without a second spawn until the boot deadline, then fails with the pipe reason", async () => {
    const clock = { t: 5 };
    let spawns = 0;
    await expect(
      startAndAwaitDaemon(deps({ clock, spawn: async () => void (spawns += 1), readFatal: () => ({ ts: clock.t, message: "named pipe is already in use: X" }) })),
    ).rejects.toThrow(/already in use/);
    expect(spawns).toBe(1);
    expect(clock.t).toBeGreaterThanOrEqual(5 + 30_000);
  });
  it("does not spawn when another launcher holds the lock; it waits for that daemon", async () => {
    const clock = { t: 0 };
    let spawns = 0;
    let probes = 0;
    const result = await startAndAwaitDaemon(
      deps({ clock, acquire: () => null, spawn: async () => void (spawns += 1), probe: async () => (++probes > 3 ? { pid: 9, daemonVersion: "v" } : null) }),
    );
    expect(result.pid).toBe(9);
    expect(spawns).toBe(0);
  });
  it("readFatalSince ignores an older record", () => {
    fs.writeFileSync(path.join(dir, "harnessd-last-fatal.json"), JSON.stringify({ ts: 100, message: "old" }));
    expect(readFatalSince(dir, 200)).toBeNull();
    expect(readFatalSince(dir, 50)?.message).toBe("old");
  });
});

describe("classifyLaunchError banner reasons", () => {
  const config = { daemonEntry: "x", pipePath: "\\.\pipe\p", profileDir: "C:/prof", launchTimeoutMs: 1000, nodePath: "node" } as never;
  it("shows the daemon's real start reason", () => {
    const out = classifyLaunchError(new Error("harnessd failed to start: named pipe is already in use: \\.\pipe\p"), config);
    expect(out.code).toBe("port_busy");
    expect(out.reason).toContain("named pipe is already in use");
    expect(out.reason).toContain("harnessd.jsonl");
  });
  it("tells an admin-shell user to use a normal PowerShell", () => {
    expect(classifyLaunchError(new Error("unauthorized"), config).reason).toMatch(/non-admin/);
  });
});
