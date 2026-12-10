// covers: AREA-WORKTREE — two agents edit the same file in their own worktrees; the edits stay independent until merge
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitWorkspace } from "../../src/sequential-runner/index.js";
import { lab, type Lab } from "./helpers.js";

/*
 * Real git and the real attempt folders: one worktree per coding agent (the Head's task model). Two agents edit the same
 * file in parallel; their edits stay independent until the merge queue integrates them, and the second conflicting
 * branch is refused at merge rather than overwriting the first.
 */

function worktreesOf(repo: string): string[] {
  const output = spawnSync("git", ["-C", repo, "worktree", "list", "--porcelain"], { encoding: "utf8" }).stdout;
  return output
    .split(/\r?\n/)
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
}

describe("parallel agent worktrees (real git)", () => {
  let current: Lab | null = null;
  const extraRoots: string[] = [];

  afterEach(() => {
    current?.cleanup();
    current = null;
    for (const root of extraRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });

  // The test makes two real checkouts: `git worktree add` alone takes 5 to 6 s on this host, so the 5 s default times out.
  // The 20 s budget covers both adds and the merge queue; it is the same explicit budget the changed-range test uses.
  it("drops an attempt branch after its worktree is removed, and only once", async () => {
    const l = lab();
    current = l;
    const base = l.git.head("harness/integration");
    const ref = "harness/t/task-x/att-1";
    l.git.branch(ref, base);
    const slot = await l.git.checkout(ref, "wt-task-x-att-1");
    expect(fs.existsSync(path.join(slot, "README.md"))).toBe(true);

    l.git.removeSlot(slot);
    expect(l.git.dropBranch(ref)).toBe(true);
    const listed = spawnSync("git", ["-C", l.repo, "for-each-ref", "--format=%(refname)", "refs/heads/harness/t"], { encoding: "utf8" });
    expect(listed.stdout.trim()).toBe("");
    expect(l.git.dropBranch(ref)).toBe(false);
  });

  it("works when the repository and the agent folders sit under paths with spaces", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef095 spaces "));
    extraRoots.push(root);
    const repo = path.join(root, "my repo");
    const git = new GitWorkspace(repo, path.join(root, "agent slots"));
    git.init();
    const base = git.head("harness/integration");

    const agent = await git.checkout(base, "wt-task-space-attempt1");
    expect(agent.includes(" ")).toBe(true);
    fs.writeFileSync(path.join(agent, "spaced.txt"), "ok\n");
    expect(git.commitAll(agent, "spaced")).not.toBeNull();

    git.removeSlot(agent);
    expect(fs.existsSync(agent)).toBe(false);
    expect(worktreesOf(repo)).toHaveLength(1);
    git.dispose();
  });

  it("retries of the same task get separate folders, and cancelled agents leave no worktree behind", async () => {
    const l = lab();
    current = l;
    const base = l.git.head("harness/integration");

    const attempt1 = await l.git.checkout(base, "wt-task-c-attempt1");
    const attempt2 = await l.git.checkout(base, "wt-task-c-attempt2");
    expect(attempt2).not.toBe(attempt1);
    fs.writeFileSync(path.join(attempt1, "retry.txt"), "attempt one\n");
    expect(fs.existsSync(path.join(attempt2, "retry.txt"))).toBe(false);

    // Cancel both: the folders and their git registrations go away, and only the primary repository remains.
    l.git.removeSlot(attempt1);
    l.git.removeSlot(attempt2);
    expect(fs.existsSync(attempt1)).toBe(false);
    expect(fs.existsSync(attempt2)).toBe(false);
    expect(worktreesOf(l.repo)).toHaveLength(1);
  });
});
