// covers: AREA-LIFE — S2, S3: a stuck start is told from a slow one, and an unexplained end is reported
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BOOT_SILENCE_MS, stuckBoot } from "../../../opencode-plugin/src/server/harnessd/launch.js";
import { BOOT_FILE, readAlive, startAliveRecord, unexpectedEnd, writeBoot } from "../../src/lifecycle/beacon.js";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const folder = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-beacon-"));
  made.push(dir);
  return dir;
};

describe("the alive file", () => {
  it("reports a session that ended without saying why, and not a planned stop", () => {
    const profile = folder();
    expect(unexpectedEnd(readAlive(profile))).toBeNull();
    const stop = startAliveRecord(profile, () => "a build", 60_000);
    expect(unexpectedEnd(readAlive(profile))).toContain("during a build at ");
    stop("planned stop");
    expect(unexpectedEnd(readAlive(profile))).toBeNull();
  });
});

describe("a start that stops reporting", () => {
  it("is stuck only after the silence, while alive and before it listens", () => {
    const profile = folder();
    const before = Date.now();
    writeBoot(profile, "open_databases");
    const written = (JSON.parse(fs.readFileSync(path.join(profile, BOOT_FILE), "utf8")) as { at: number }).at;
    const alive = () => true;
    expect(stuckBoot(profile, before, written + 1_000, alive)).toBeNull();
    expect(stuckBoot(profile, before, written + BOOT_SILENCE_MS, alive)).toEqual({ pid: process.pid, phase: "open_databases" });
    expect(stuckBoot(profile, before, written + BOOT_SILENCE_MS, () => false)).toBeNull();
    // A file left by an earlier start is not this one.
    expect(stuckBoot(profile, written + 60_000, written + 120_000, alive)).toBeNull();
    writeBoot(profile, "listening");
    expect(stuckBoot(profile, before, Date.now() + BOOT_SILENCE_MS, alive)).toBeNull();
  });
});
