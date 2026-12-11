// covers: AREA-RELEASE — every F-patch applies to the real v2.4.5 HEAD files, verifies cleanly and is idempotent
// Release tier: needs the sibling fork clone (<repo>/../ef-harness-app) and real git. A missing clone is a failure, not a skip.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { applyForkPatches } from "../opencode-fork/apply-patches.mjs";
import { makeUpstreamFixture } from "../opencode-fork/fixture.mjs";
import { FORK_PATCHES } from "../opencode-fork/patches.mjs";
import { verifyForkPatches } from "../opencode-fork/verify-patches.mjs";

const tempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("fork patch kit against upstream (release)", () => {
  // Uses the real v2.4.5 HEAD files of the sibling clone, so every anchor is checked against upstream.
  // Whole-tree branding scans are not used here: upstream keeps internal identifiers that the kit allows; verifyForkPatches
  // scans the lines the kit adds.
  it("applies every F-patch to the real v2.4.5 HEAD files, verifies cleanly, and is idempotent", () => {
    const forkDir = makeUpstreamFixture(() => makeTempDir("ef-opencode-fork-"));

    const first = applyForkPatches(forkDir);
    expect(first.ok).toBe(true);
    expect(fs.existsSync(first.receiptPath)).toBeTruthy();

    const verify = verifyForkPatches(forkDir);
    expect(verify.ok, verify.issues.join("\n")).toBe(true);
    expect(verify.checkedPatches).toBe(FORK_PATCHES.length);

    // Idempotent second run
    const second = applyForkPatches(forkDir);
    expect(second.changedFiles).toStrictEqual([]);
  });
});
