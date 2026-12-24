// covers: AREA-WORKTREE — checks the ref out at the attempt-folder worktree path, sealed, with HEAD at the requested commit
import { runGit } from "@ef-harness/test-kit";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ATTEMPT_ROOT_SENTINEL, attemptLayout } from "@ef-harness/sandbox";
import { attemptIdForSlot, GitWorkspace } from "../../src/sequential-runner/git-workspace.js";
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

  it("checks out worktrees whose checked-out files exceed 260 characters on Windows", async () => {
    current = lab();
    const env = current;
    const relPath = ".ef-harness/plans/docs/flow-add-a-task-and-verify-persistence-across-reload.md";
    const fullPath = path.join(env.repo, ...relPath.split("/"));
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, "# flow\n", "utf8");
    runGit(env.repo, ["add", relPath]);
    runGit(env.repo, ["commit", "-m", "add long plan doc"]);
    runGit(env.repo, ["branch", "-f", "harness/integration", "HEAD"]);

    // Pad slotRoot so worktreePath stays under 240 chars while worktreePath + relPath exceeds Windows MAX_PATH (260 chars).
    // The temp folder is short on some machines.
    const more = Math.max(0, 140 - env.git.slotRoot.length - 91);
    const deepSlotRoot = path.join(env.git.slotRoot, "a".repeat(45 + more), "b".repeat(45));
    const deepGit = new GitWorkspace(env.repo, deepSlotRoot);
    try {
      const worktree = await deepGit.checkout("harness/integration", "task-sqlite-store-att-1");
      const checkedOut = path.join(worktree, ...relPath.split("/"));
      expect(checkedOut.length).toBeGreaterThan(260);
      expect(fs.existsSync(checkedOut)).toBe(true);
      // Subsequent plain git commands in the worktree (like native-worker-driver's `git add -A`) must also succeed.
      expect(() => runGit(worktree, ["add", "-A"])).not.toThrow();
    } finally {
      deepGit.dispose();
    }
  });
});
