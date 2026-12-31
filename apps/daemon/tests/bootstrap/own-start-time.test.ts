// covers: AREA-BOOT — one start asks the OS for its own start time once; a seeded identity is what the owner row holds; other owners are judged as before
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openProjectStateDb, resolveOwnProcessStartTime, seedProcessIdentity } from "@ef-harness/db";
import {
  classifyOwner,
  currentProcessIdentity,
  resetProcessIdentityForTests,
  setProcessStartTimeReaderForTests,
  // The state database's own identity functions are not on the package barrel.
  // eslint-disable-next-line ef/layer-boundary
} from "@ef-harness/db/state-db/process-identity.js";
import { uniquePipe } from "@ef-harness/test-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { DICTATION_WARM_DELAY_MS, optionsFromEnv, scheduleDictationWarmStart } from "../../src/bootstrap/harnessd-main.js";
import { globalDatabasePath, lockFilePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { createDaemonLockExclusive, readDaemonLock, resolveDaemonLockStartTime } from "../../src/bootstrap/process-lock.js";
import { runStartupProbeJobInline } from "../../src/bootstrap/startup-probe-job.js";

const OWN = "1796813782408";
let dir = "";

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-own-start-"));
  resetProcessIdentityForTests();
});

afterEach(() => {
  setProcessStartTimeReaderForTests(undefined);
  resetProcessIdentityForTests();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** A reader that answers `OWN` for this process and `other` for any other pid. */
function reader(own: string | null = OWN, other: string | null = "1796800000000") {
  const fake = vi.fn((pid: number) => (pid === process.pid ? own : other));
  setProcessStartTimeReaderForTests(fake);
  return fake;
}

const ownQueries = (fake: ReturnType<typeof reader>): number => fake.mock.calls.filter(([pid]) => pid === process.pid).length;

const ownerRow = (file: string): { pid: number; processStartTime: string } | null => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'owner'").get() as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as { pid: number; processStartTime: string }) : null;
  } finally {
    db.close();
  }
};

describe("own start time", () => {
  it("is asked once for the daemon lock and every later reader", async () => {
    const fake = reader();
    const lockFile = path.join(dir, "harnessd.lock");
    const early = resolveOwnProcessStartTime();
    expect(createDaemonLockExclusive(lockFile)).toBe(true);
    await resolveDaemonLockStartTime(lockFile);
    expect(seedProcessIdentity({ pid: process.pid, processStartTime: (await early)! })).toBe(true);
    expect(currentProcessIdentity().processStartTime).toBe(OWN);
    expect(readDaemonLock(lockFile)?.processStartTime).toBe(OWN);
    expect(ownQueries(fake)).toBe(1);
  });

  it("is asked once by a whole daemon start on existing databases", async () => {
    const env = { EF_HARNESS_PROFILE: dir, EF_HARNESS_PIPE: uniquePipe() };
    openProjectStateDb({ projectId: "m1", rootDir: dir }).close();
    resetProcessIdentityForTests();
    const fake = reader();
    const daemon = createHarnessDaemon({ ...optionsFromEnv(env), probeOnStartup: false });
    try {
      await daemon.start();
      expect(ownerRow(stateDatabasePath(dir))?.processStartTime).toBe(OWN);
      await vi.waitFor(() => expect(readDaemonLock(lockFilePath(dir))?.processStartTime).toBe(OWN));
      expect(ownQueries(fake)).toBe(1);
    } finally {
      await daemon.shutdown("test");
    }
  });

  it("is not asked by a worker that was sent the identity, and the owner row holds that value", async () => {
    openProjectStateDb({ projectId: "m1", rootDir: dir }).close();
    resetProcessIdentityForTests(); // A new thread knows nothing yet.
    const fake = reader("must-not-be-read");
    await runStartupProbeJobInline({
      job: "heal-m1",
      databasePath: stateDatabasePath(dir),
      prepare: { globalPath: globalDatabasePath(dir), appVersion: "0.0.0" },
      identity: { pid: process.pid, processStartTime: OWN },
    });
    expect(ownQueries(fake)).toBe(0);
    expect(ownerRow(stateDatabasePath(dir))).toMatchObject({ pid: process.pid, processStartTime: OWN });
  });

  it("refuses a bad seed", () => {
    reader();
    for (const bad of ["", "  ", `pending:${process.pid}`, "uptime:1:2", `local:${process.pid}:x`]) {
      expect(seedProcessIdentity({ pid: process.pid, processStartTime: bad })).toBe(false);
    }
    expect(seedProcessIdentity({ pid: process.pid + 1, processStartTime: OWN })).toBe(false);
    expect(currentProcessIdentity().processStartTime).toBe(OWN);
    // An identity already in use is never replaced.
    expect(seedProcessIdentity({ pid: process.pid, processStartTime: "1796900000000" })).toBe(false);
    expect(currentProcessIdentity().processStartTime).toBe(OWN);
  });

  it("falls back to the local token when the OS cannot answer, and asks again next time", async () => {
    const fake = reader(null);
    expect(await resolveOwnProcessStartTime()).toBeNull();
    expect(currentProcessIdentity().processStartTime).toMatch(new RegExp(`^local:${process.pid}:`));
    expect(await resolveOwnProcessStartTime()).toBeNull();
    expect(ownQueries(fake)).toBe(3);
  });
});

describe("another owner", () => {
  const owner = (pid: number, processStartTime: string) => ({ pid, processStartTime, epoch: 1, hostname: os.hostname(), acquiredAt: 1 });

  it("is refused while it lives, and a reused pid is detected", () => {
    reader();
    expect(classifyOwner(owner(process.ppid, "1796800000000"))).toEqual({ kind: "live-other" });
    expect(classifyOwner(owner(process.ppid, "1796700000000"))).toEqual({ kind: "reused", reason: "pid_reused" });
  });

  it("is dead without any query when its pid does not exist", () => {
    const fake = reader();
    // Above every Linux pid_max and not a multiple of four, so no Windows process has it either.
    expect(classifyOwner(owner(999_999_999, "1796800000000"))).toEqual({ kind: "dead", reason: "pid_dead" });
    expect(fake).not.toHaveBeenCalled();
  });
});

describe("dictation warm-up", () => {
  it("loads the tokenizer a little after listening, never on the start itself", () => {
    vi.useFakeTimers();
    try {
      const warm = vi.fn();
      scheduleDictationWarmStart(dir, warm);
      vi.advanceTimersByTime(DICTATION_WARM_DELAY_MS - 1);
      expect(warm).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(warm).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
