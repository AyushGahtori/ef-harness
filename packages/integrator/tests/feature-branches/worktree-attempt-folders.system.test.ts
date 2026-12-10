// covers: AREA-VERIFY — opens a feature worktree inside a sealed attempt folder
import fs from "node:fs";
import path from "node:path";
import { ATTEMPT_MARKER_SUFFIX, ATTEMPT_ROOT_SENTINEL } from "@ef-harness/sandbox";
import { afterEach, describe, expect, it } from "vitest";
import { revParse } from "../../src/feature-branches/git.js";
import { createHarness, type Harness } from "./fixture.js";

const open: Harness[] = [];

afterEach(() => {
  for (const harness of open.splice(0)) harness.close();
});

/** Every feature and sync worktree is an attempt folder: prepared empty, filled by git, then sealed. */
function expectSealedAttemptFolder(worktree: string): void {
  const attemptRoot = path.dirname(worktree);
  expect(path.basename(attemptRoot)).toBe("attempts");
  expect(fs.existsSync(path.join(attemptRoot, ATTEMPT_ROOT_SENTINEL))).toBe(true);
  expect(fs.existsSync(`${worktree}${ATTEMPT_MARKER_SUFFIX}`)).toBe(true);
  expect(fs.existsSync(path.join(worktree, ".git"))).toBe(true);
}

describe("feature and sync worktrees are attempt folders", () => {
  it("opens a feature worktree inside a sealed attempt folder", async () => {
    const harness = createHarness();
    open.push(harness);
    const record = await harness.manager.openFeature({ featureId: "F-Menu", featureSlug: "F-Menu", waveId: "wave-b2" });
    expect(record.worktreePath).toBeDefined();
    expectSealedAttemptFolder(record.worktreePath as string);
  });

  it("checks out a detached sync slot through the same sealed helper", async () => {
    const harness = createHarness();
    open.push(harness);
    const sha = revParse(harness.repo, "refs/heads/harness/integration");
    // The sync and lockfile applies draw their detached slots from the manager's private LocalWorktreeSlotPool.
    const pool = (harness.manager as unknown as {
      readonly pool: { acquireDetached(input: { slotId: string; sha: string; featureId: null }): Promise<{ path: string }> };
    }).pool;
    const slot = await pool.acquireDetached({ slotId: "sync-b2", sha, featureId: null });
    expectSealedAttemptFolder(slot.path);
    expect(revParse(slot.path, "HEAD")).toBe(sha);
  });
});
