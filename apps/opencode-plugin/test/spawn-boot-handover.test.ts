// covers: AREA-PLUGIN — a slow daemon boot is waited for under one spawn: the spawn lock is kept (handed to the booting pid) instead of released at the connect deadline, and a live daemon is joined, never spawned again
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BOOT_GRACE_MS, isAlive, liveDaemonPid, startAndAwaitDaemon, waitWhileOpening, tryAcquireSpawnLock, type SpawnLock, type StartDeps } from "../src/server/harnessd/spawn-guard.js";

let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-boot-handover-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("isAlive", () => {
  it("treats EPERM as alive: Windows reports a live process it cannot signal that way", () => {
    const denied = (): never => {
      throw Object.assign(new Error("denied"), { code: "EPERM" });
    };
    expect(isAlive(4242, denied)).toBe(true);
  });
  it("treats ESRCH as dead", () => {
    const gone = (): never => {
      throw Object.assign(new Error("gone"), { code: "ESRCH" });
    };
    expect(isAlive(4242, gone)).toBe(false);
  });
  it("treats a signal that goes through as alive, and a non-positive pid as dead", () => {
    expect(isAlive(4242, () => undefined)).toBe(true);
    expect(isAlive(0, () => undefined)).toBe(false);
    expect(isAlive(-3, () => undefined)).toBe(false);
  });
});

describe("the spawn lock hand-over", () => {
  it("writes the owner pid and spawn time in the same { pid, ts } shape, and a release leaves a handed-over lock alone", () => {
    const now = 1_000_000;
    const lock = tryAcquireSpawnLock(dir, now, () => true) as SpawnLock;
    lock.handTo?.(4242, now);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "harnessd-spawn.lock"), "utf8"))).toEqual({ pid: 4242, ts: now });
    lock.release();
    expect(fs.existsSync(path.join(dir, "harnessd-spawn.lock"))).toBe(true);
  });

  it("a launcher joins while the handed-over pid lives and the lock is young; it replaces the lock once either lapses", () => {
    const now = 1_000_000;
    (tryAcquireSpawnLock(dir, now, () => true) as SpawnLock).handTo?.(4242, now);
    expect(tryAcquireSpawnLock(dir, now + 1_000, (pid) => pid === 4242)).toBeNull();
    expect(tryAcquireSpawnLock(dir, now + 1_000, () => false)).not.toBeNull();
    fs.rmSync(path.join(dir, "harnessd-spawn.lock"));
    (tryAcquireSpawnLock(dir, now, () => true) as SpawnLock).handTo?.(4242, now);
    expect(tryAcquireSpawnLock(dir, now + BOOT_GRACE_MS + 1, (pid) => pid === 4242)).not.toBeNull();
  });
});

describe("startAndAwaitDaemon across a slow boot", () => {
  /**
   * A fake clock and a daemon that takes `bootMs` to answer after its spawn. Sleeps only move the clock. `owner` is the pid
   * the profile's daemon.lock names once the spawn happened (null: no daemon file).
   */
  function bootingDaemon(bootMs: number, over: { bootTimeoutMs?: number; owner?: number | null; probe?: StartDeps["probe"] } = {}) {
    const clock = { t: 1_000_000 };
    const state = { spawns: 0, spawnedAt: -1, bootAt: Number.POSITIVE_INFINITY, released: [] as number[], handed: [] as Array<[number, number]> };
    const owner = over.owner ?? null;
    const lock: SpawnLock = {
      release: () => {
        state.released.push(clock.t);
      },
      handTo: (pid, ts) => {
        state.handed.push([pid, ts]);
      },
    };
    const deps: StartDeps = {
      spawn: async () => {
        state.spawns += 1;
        state.spawnedAt = clock.t;
        state.bootAt = clock.t + bootMs;
      },
      probe: over.probe ?? (async () => (clock.t >= state.bootAt ? { pid: 7, daemonVersion: "v" } : null)),
      readFatal: () => null,
      sleep: async (ms) => {
        clock.t += ms;
      },
      now: () => clock.t,
      acquire: () => lock,
      isWanted: () => true,
      launchTimeoutMs: 30_000,
      ...(over.bootTimeoutMs !== undefined ? { bootTimeoutMs: over.bootTimeoutMs } : { bootTimeoutMs: 90_000 }),
      // Before a spawn nothing is alive; after it, the daemon's pid shows up (or not) in the profile files.
      livePid: () => (state.spawns > 0 ? owner : null),
      log: () => undefined,
      logsDir: "logs",
    };
    return { clock, state, deps };
  }

  it("a 35 s boot gets exactly one spawn, and the lock is released only once the daemon answers", async () => {
    const { state, deps } = bootingDaemon(35_000, { owner: 7 });
    const result = await startAndAwaitDaemon(deps);
    expect(result.pid).toBe(7);
    expect(state.spawns).toBe(1);
    expect(state.released).toHaveLength(1);
    expect(state.released[0]).toBeGreaterThanOrEqual(state.bootAt);
    expect(state.handed).toEqual([]);
  });

  it("does not call a daemon ready while it is still opening its databases, and reports why such a start failed", async () => {
    const { clock, deps } = bootingDaemon(0, { owner: 7, probe: async () => ({ pid: 7, daemonVersion: "v", starting: true }) });
    const began = clock.t;
    const fatal = { ts: began + 5_000, code: "NEWER_DATA", message: "This data was written by a newer EF." };
    await expect(startAndAwaitDaemon({ ...deps, readFatal: () => (clock.t >= began + 5_000 ? (fatal as never) : null) })).rejects.toThrow(/newer EF/);
  });

  it("waits past the boot limit while the daemon says it is still opening its databases", async () => {
    const { clock, state, deps } = bootingDaemon(0, { owner: 7, bootTimeoutMs: 20_000 });
    const began = clock.t;
    const result = await startAndAwaitDaemon({ ...deps, probe: async () => ({ pid: 7, daemonVersion: "v", ...(clock.t < began + 60_000 ? { starting: true } : {}) }) });
    expect(result.pid).toBe(7);
    expect(state.spawns).toBe(1);
  });

  it("gives the reason when a daemon that someone else started dies while opening its databases", async () => {
    let t = 0;
    const opening = { pid: 7, starting: true };
    const wait = (alive: boolean, fatal: unknown) =>
      waitWhileOpening(opening, { probe: async () => null, readFatal: () => fatal as never, alive: () => alive, sleep: async (ms) => { t += ms; }, now: () => t });
    await expect(wait(false, { message: "written by a newer EF" })).rejects.toThrow(/newer EF/);
    await expect(wait(false, null)).rejects.toThrow(/stopped while/);
    expect(await waitWhileOpening({ pid: 7 }, undefined as never)).toEqual({ pid: 7 });
  });

  it("at the deadline, a spawned daemon that is still alive keeps the lock: it goes to that pid, not released", async () => {
    const { state, deps } = bootingDaemon(Number.POSITIVE_INFINITY, { bootTimeoutMs: 20_000, owner: 4242 });
    await expect(startAndAwaitDaemon(deps)).rejects.toThrow(/did not become ready within 20000 ms/);
    expect(state.spawns).toBe(1);
    expect(state.released).toEqual([]);
    expect(state.handed).toEqual([[4242, state.spawnedAt]]);
  });

  it("at the deadline, a spawned daemon that is dead releases the lock", async () => {
    const { state, deps } = bootingDaemon(Number.POSITIVE_INFINITY, { bootTimeoutMs: 20_000, owner: null });
    await expect(startAndAwaitDaemon(deps)).rejects.toThrow(/did not become ready/);
    expect(state.released).toHaveLength(1);
    expect(state.handed).toEqual([]);
  });

  it("joins a daemon whose pid is already live, and never spawns", async () => {
    const { state, deps } = bootingDaemon(0, { owner: 77, probe: async () => ({ pid: 77, daemonVersion: "v" }) });
    const result = await startAndAwaitDaemon({ ...deps, livePid: () => 77 });
    expect(result.pid).toBe(77);
    expect(state.spawns).toBe(0);
  });
});

describe("liveDaemonPid", () => {
  it("reads the pid of daemon.lock, then of harnessd.ready.json, and only for a pid that is alive", () => {
    fs.writeFileSync(path.join(dir, "daemon.lock"), JSON.stringify({ pid: 11, processStartTime: "x" }));
    fs.writeFileSync(path.join(dir, "harnessd.ready.json"), JSON.stringify({ pid: 22 }));
    expect(liveDaemonPid(dir, { alive: (pid) => pid === 22 })).toBe(22);
    expect(liveDaemonPid(dir, { alive: (pid) => pid === 11 })).toBe(11);
    expect(liveDaemonPid(dir, { alive: () => false })).toBeNull();
  });

  it("ignores a file older than maxAgeMs, whose pid may have been reused", () => {
    const lock = path.join(dir, "daemon.lock");
    fs.writeFileSync(lock, JSON.stringify({ pid: 11, processStartTime: "x" }));
    const old = new Date(Date.now() - BOOT_GRACE_MS - 60_000);
    fs.utimesSync(lock, old, old);
    expect(liveDaemonPid(dir, { alive: () => true, maxAgeMs: BOOT_GRACE_MS })).toBeNull();
    expect(liveDaemonPid(dir, { alive: () => true })).toBe(11);
  });
});
