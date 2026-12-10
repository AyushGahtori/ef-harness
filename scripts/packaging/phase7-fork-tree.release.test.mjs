// covers: AREA-RELEASE — a patched OpenCode v2.4.5 fork tree verifies against the real upstream anchors and flags cache lowering regressions
// Release tier: needs the sibling fork clone (<repo>/../ef-harness-app) and real git. A missing clone is a failure, not a skip.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { applyForkPatches } from "../opencode-fork/apply-patches.mjs";
import { makeUpstreamFixture } from "../opencode-fork/fixture.mjs";
import { FORK_PATCHES } from "../opencode-fork/patches.mjs";
import { verifyUpstreamSync } from "./verify-upstream-sync.mjs";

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

describe("fork tree against upstream (release)", () => {
  // Uses the real v2.4.5 HEAD files of the sibling clone.
  it("verifies a patched OpenCode v2.4.5 fork tree and flags cache lowering regressions", () => {
    const forkDir = makeUpstreamFixture(() => makeTempDir("ef-sync-fork-"));
    applyForkPatches(forkDir);

    const okRes = verifyUpstreamSync({ forkDir });
    expect(okRes.ok, JSON.stringify(okRes.issues, null, 2)).toBe(true);
    expect(okRes.forkVerify?.checkedPatches).toBe(FORK_PATCHES.length);

    const regressed = verifyUpstreamSync({
      forkDir,
      measuredBaselines: {
        "apps/daemon/tests/models/cache-replay-baseline.json": {
          discoveryPrimary: 0.01,
          planner: 0.01,
          worker: 0.01,
        },
      },
    });
    expect(regressed.ok).toBe(false);
    expect(regressed.issues.some((issue) => issue.includes("[cache-lowering]"))).toBeTruthy();
  });
});

// Whole-repo branding scan and every baseline: slow by nature, so it lives in the release tier.
describe("verify-upstream-sync (release)", () => {
  it("verifies repo branding, F1-FN patch kit, and cache lowering baselines", () => {
    const res = verifyUpstreamSync();
    expect(res.ok, JSON.stringify(res.issues, null, 2)).toBe(true);
    expect(res.patchKit.count).toBe(FORK_PATCHES.length);
    expect(res.cacheLowering.checkedBaselines >= 3).toBeTruthy();
  });
});
