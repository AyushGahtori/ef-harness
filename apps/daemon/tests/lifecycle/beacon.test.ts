// covers: AREA-LIFE — S3: an unexplained end is reported
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readAlive, startAliveRecord, unexpectedEnd } from "../../src/lifecycle/beacon.js";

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
