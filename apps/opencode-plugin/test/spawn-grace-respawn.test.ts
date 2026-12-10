// covers: AREA-PLUGIN — a daemon still booting past its deadline keeps the spawn lock for the boot grace (boot + 30 s), and join mode after a held pipe respawns at most once, and only when no pid is live and the pipe reads free twice
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BOOT_GRACE_MS, bootGraceMs, startAndAwaitDaemon, tryAcquireSpawnLock, type SpawnLock, type StartDeps } from "../src/server/harnessd/spawn-guard.js";

let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-grace-respawn-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const PIPE_HELD = "named pipe is already in use: \\\\.\\pipe\\efharness-test";

describe("the boot grace at the default budget", () => {
  it("is the boot budget plus 30 s: 120 s at the default 90 s boot", () => {
    expect(bootGraceMs(90_000)).toBe(120_000);
    expect(BOOT_GRACE_MS).toBe(120_000);
  });

  it("a daemon still booting at the 90 s deadline keeps the lock: it is handed to the live pid, not released", async () => {
    const clock = { t: 1_000_000 };
    const state = { spawns: 0, spawnedAt: -1, released: 0, handed: [] as Array<[number, number]> };
    const lock: SpawnLock = {
      release: () => {
        state.released += 1;
      },
      handTo: (pid, ts) => {
        state.handed.push([pid, ts]);
      },
    };
    const deps: StartDeps = {
      spawn: async () => {
        state.spawns += 1;
        state.spawnedAt = clock.t;
      },
      // The daemon would answer at 100 s; the default boot deadline is 90 s.
      probe: async () => (clock.t >= state.spawnedAt + 100_000 ? { pid: 7, daemonVersion: "v" } : null),
      readFatal: () => null,
      sleep: async (ms) => {
        clock.t += ms;
      },
      now: () => clock.t,
      acquire: () => lock,
      isWanted: () => true,
      launchTimeoutMs: 30_000,
      bootTimeoutMs: 90_000,
      livePid: () => (state.spawns > 0 ? 4242 : null),
      log: () => undefined,
      logsDir: "logs",
    };
    await expect(startAndAwaitDaemon(deps)).rejects.toThrow(/did not become ready within 90000 ms/);
    expect(state.spawns).toBe(1);
    expect(state.released).toBe(0);
    expect(state.handed).toEqual([[4242, state.spawnedAt]]);
  });

  it("a handed-over lock stays held for the grace while its pid lives, and is replaced after it", () => {
    const now = 1_000_000;
    (tryAcquireSpawnLock(dir, now, () => true) as SpawnLock).handTo?.(4242, now);
    expect(tryAcquireSpawnLock(dir, now + 100_000, (pid) => pid === 4242)).toBeNull();
    expect(tryAcquireSpawnLock(dir, now + BOOT_GRACE_MS + 1, (pid) => pid === 4242)).not.toBeNull();
  });
});

interface JoinScenario {
  /** Spawn counts (1-based) during which the pipe reads "already in use". */
  readonly heldDuringSpawns: readonly number[];
  /** The pid the profile's daemon files name once a spawn happened, or null. */
  readonly livePidAfterSpawn: number | null;
  /** Answer of each pipe-free probe, in call order; the last value repeats. */
  readonly pipeFreeAnswers: readonly boolean[];
  /** The spawn count whose daemon answers the hello, or null for never. */
  readonly readySpawn: number | null;
}

/** Join mode with a clock: a daemon whose spawn count is `readySpawn` answers 3 s after that spawn. */
async function joinRun(scenario: JoinScenario): Promise<{ result: { pid: number } | Error; spawns: number; elapsedMs: number }> {
  const clock = { t: 1_000_000 };
  const start = clock.t;
  const state = { spawns: 0, spawnTimes: new Map<number, number>(), freeCalls: 0 };
  const deps: StartDeps = {
    spawn: async () => {
      state.spawns += 1;
      state.spawnTimes.set(state.spawns, clock.t);
    },
    probe: async () => {
      if (scenario.readySpawn === null) return null;
      const at = state.spawnTimes.get(scenario.readySpawn);
      return at !== undefined && clock.t >= at + 3_000 ? { pid: 9, daemonVersion: "v" } : null;
    },
    readFatal: () => (scenario.heldDuringSpawns.includes(state.spawns) ? { ts: clock.t, message: PIPE_HELD } : null),
    sleep: async (ms) => {
      clock.t += ms;
    },
    now: () => clock.t,
    acquire: () => ({ release: () => undefined }),
    isWanted: () => true,
    launchTimeoutMs: 30_000,
    bootTimeoutMs: 60_000,
    livePid: () => (state.spawns > 0 ? scenario.livePidAfterSpawn : null),
    pipeFree: async () => {
      const index = Math.min(state.freeCalls, scenario.pipeFreeAnswers.length - 1);
      state.freeCalls += 1;
      return scenario.pipeFreeAnswers[index] ?? false;
    },
    log: () => undefined,
    logsDir: "logs",
  };
  try {
    const result = await startAndAwaitDaemon(deps);
    return { result, spawns: state.spawns, elapsedMs: clock.t - start };
  } catch (error) {
    return { result: error as Error, spawns: state.spawns, elapsedMs: clock.t - start };
  }
}

describe("join mode after a held pipe", () => {
  it("respawns once when no pid is live and the pipe reads free twice, then joins the new daemon", async () => {
    const run = await joinRun({ heldDuringSpawns: [1], livePidAfterSpawn: null, pipeFreeAnswers: [true], readySpawn: 2 });
    expect(run.result).toEqual({ pid: 9, daemonVersion: "v" });
    expect(run.spawns).toBe(2);
    expect(run.elapsedMs).toBeLessThan(10_000);
  });

  it("does not respawn while a daemon pid is live", async () => {
    const run = await joinRun({ heldDuringSpawns: [1], livePidAfterSpawn: 55, pipeFreeAnswers: [true], readySpawn: null });
    expect(run.result).toBeInstanceOf(Error);
    expect((run.result as Error).message).toMatch(/did not become ready within 60000 ms/);
    expect(run.spawns).toBe(1);
  });

  it("does not respawn while the pipe is taken", async () => {
    const run = await joinRun({ heldDuringSpawns: [1], livePidAfterSpawn: null, pipeFreeAnswers: [false], readySpawn: null });
    expect(run.result).toBeInstanceOf(Error);
    expect(run.spawns).toBe(1);
  });

  it("needs two free reads a second apart: a pipe that frees then takes again does not respawn", async () => {
    const run = await joinRun({ heldDuringSpawns: [1], livePidAfterSpawn: null, pipeFreeAnswers: [true, false], readySpawn: null });
    expect(run.result).toBeInstanceOf(Error);
    expect(run.spawns).toBe(1);
  });

  it("respawns at most once even if the pipe is still held by the new daemon", async () => {
    const run = await joinRun({ heldDuringSpawns: [1, 2, 3], livePidAfterSpawn: null, pipeFreeAnswers: [true], readySpawn: null });
    expect(run.result).toBeInstanceOf(Error);
    expect(run.spawns).toBe(2);
  });
});
