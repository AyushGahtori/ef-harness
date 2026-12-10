// covers: AREA-WORKTREE — checks the ref out at the attempt-folder worktree path, sealed, with HEAD at the requested commit
import { runGit } from "@ef-harness/test-kit";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ATTEMPT_ROOT_SENTINEL, attemptLayout } from "@ef-harness/sandbox";
import { attemptIdForSlot } from "../../src/sequential-runner/git-workspace.js";
import { lab, type Lab } from "./helpers.js";

/*
 * The ACP session and task worktree is checked out through the sandbox attempt-folder helper: prepared empty, filled
 * by `git worktree add`, then sealed. Real git and the real helper, as in the cleanup test.
 */
describe("GitWorkspace.checkout (ACP and task worktrees are sealed attempt folders)", () => {
  let current: Lab | null = null;

  afterEach(() => {
    current?.cleanup();
    current = null;
  });

  it("checks the ref out at the attempt-folder worktree path, sealed, with HEAD at the requested commit", async () => {
    current = lab();
    const env = current;
    const worktree = await env.git.checkout("harness/integration", "task-b2");
    const attemptsRoot = path.join(env.git.slotRoot, "attempts");
    const layout = attemptLayout(attemptsRoot, attemptIdForSlot("task-b2"));

    expect(worktree).toBe(layout.worktreePath);
    expect(fs.existsSync(path.join(attemptsRoot, ATTEMPT_ROOT_SENTINEL))).toBe(true);
    expect(fs.existsSync(layout.markerPath)).toBe(true);
    expect(fs.existsSync(path.join(worktree, ".git"))).toBe(true);

    const expected = runGit(env.repo, ["rev-parse", "harness/integration"]);
    const head = runGit(worktree, ["rev-parse", "HEAD"]);
    expect(head).toBe(expected);
  });
});
