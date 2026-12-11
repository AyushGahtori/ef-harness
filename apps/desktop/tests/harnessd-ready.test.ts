// covers: AREA-DESKTOP — ready-file pid check: a dead daemon pid never blocks teardown
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasLiveReadyFile, isProcessAlive } from "../src/harnessd-ready.js";

let profile: string;

beforeEach(() => {
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-desktop-ready-"));
});

afterEach(() => {
  fs.rmSync(profile, { recursive: true, force: true });
});

function writeReady(pid: number): void {
  fs.writeFileSync(path.join(profile, "harnessd.ready.json"), JSON.stringify({ pid, pipe: "p", readers: 0 }));
}

describe("desktop teardown reads the ready file only when its pid is alive", () => {
  it("a dead-pid ready file (a crashed daemon) does not block job-object teardown", () => {
    // A fixed pid and an injected liveness check stand in for a daemon that already exited. No child process is spawned.
    writeReady(4242);
    expect(hasLiveReadyFile(profile, () => false)).toBe(false);
  });

  it("a ready file naming a live pid still blocks teardown", () => {
    writeReady(process.pid);
    expect(hasLiveReadyFile(profile)).toBe(true);
  });

  it("a missing ready file does not block teardown", () => {
    expect(hasLiveReadyFile(profile)).toBe(false);
  });

  it("a malformed ready file does not block teardown", () => {
    fs.writeFileSync(path.join(profile, "harnessd.ready.json"), "{not json");
    expect(hasLiveReadyFile(profile)).toBe(false);
  });

  it("the liveness check is injectable", () => {
    writeReady(4242);
    expect(hasLiveReadyFile(profile, () => false)).toBe(false);
    expect(hasLiveReadyFile(profile, () => true)).toBe(true);
  });

  it("isProcessAlive rejects non-positive pids", () => {
    expect(isProcessAlive(0)).toBe(false);
    expect(isProcessAlive(-5)).toBe(false);
  });
});
