// covers: AREA-BOOT — ready file: stale pid removed, live pid kept, malformed and missing files read as null
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isProcessAlive, readLiveReadyFile, removeStaleReadyFile } from "../../src/bootstrap/ready-file.js";
import { readyFilePath } from "../../src/bootstrap/paths.js";
import { tempDir, uniquePipe } from "@ef-harness/test-kit/temp.js";

let profile: string;

beforeEach(() => {
  profile = tempDir("ef-ready-file");
});

afterEach(() => {
  fs.rmSync(profile, { recursive: true, force: true });
});

function writeReady(pid: number): void {
  fs.writeFileSync(
    readyFilePath(profile),
    JSON.stringify({ pid, pipe: uniquePipe("test"), daemonVersion: "0.0.0", profile, electronRunAsNode: false, readers: 0 }),
  );
}

/** A pid no live process holds: the process table never reaches 2^31 - 2, so this is a pid that has exited. */
const DEAD_PID = 2_147_483_646;

describe("ready file trust", () => {
  it("a stale ready file with a dead pid is removed on startup and never read as live", () => {
    const pid = DEAD_PID;
    writeReady(pid);
    expect(isProcessAlive(pid)).toBe(false);
    expect(readLiveReadyFile(profile)).toBeNull();
    expect(removeStaleReadyFile(profile)).toBe("removed");
    expect(fs.existsSync(readyFilePath(profile))).toBe(false);
  });

  it("a ready file whose pid is alive is kept and read as live", () => {
    writeReady(process.pid);
    expect(removeStaleReadyFile(profile)).toBe("live");
    expect(fs.existsSync(readyFilePath(profile))).toBe(true);
    const body = readLiveReadyFile(profile);
    expect(body?.pid).toBe(process.pid);
  });

  it("a missing ready file is reported as missing and reads as null", () => {
    expect(fs.existsSync(readyFilePath(profile))).toBe(false);
    expect(removeStaleReadyFile(profile)).toBe("missing");
    expect(readLiveReadyFile(profile)).toBeNull();
  });

  it("a malformed ready file is removed on startup and reads as null", () => {
    fs.writeFileSync(readyFilePath(profile), "{not json");
    expect(readLiveReadyFile(profile)).toBeNull();
    expect(removeStaleReadyFile(profile)).toBe("removed");
  });

  it("the liveness check is injectable, so the three cases are deterministic", () => {
    writeReady(4242);
    expect(readLiveReadyFile(profile, () => false)).toBeNull();
    expect(removeStaleReadyFile(profile, () => false)).toBe("removed");
    writeReady(4242);
    expect(readLiveReadyFile(profile, () => true)?.pid).toBe(4242);
    expect(removeStaleReadyFile(profile, () => true)).toBe("live");
  });

  it("isProcessAlive rejects non-positive and non-integer pids", () => {
    expect(isProcessAlive(0)).toBe(false);
    expect(isProcessAlive(-1)).toBe(false);
    expect(isProcessAlive(1.5)).toBe(false);
  });
});
