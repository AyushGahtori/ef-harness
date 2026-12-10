// covers: AREA-WORKTREE — acquire and release a slot; a slot is reused after release
import fs from "node:fs/promises";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gitRepo, tempDir } from "@ef-harness/test-kit";
import { WorktreeSlotManager, readSlotOwnerMarker } from "../../src/worktrees/index.js";
import { createProcessGitRunner, type GitRunner } from "../../src/worktrees/git-runner.js";
import { CHEAP_GIT_ENV, stopBeforeReset } from "./helpers.js";

const PROJECT = "kitchen";

function gitRunner(): GitRunner {
  const inner = createProcessGitRunner();
  return {
    resolveGitBinary: () => inner.resolveGitBinary(),
    async execGit(args, options) {
      return inner.execGit(args, {
        ...options,
        env: { ...CHEAP_GIT_ENV, ...options.env },
      });
    },
  };
}

function slotWorkspace(repoDir: string): { readonly wtRoot: string; readonly git: GitRunner } {
  const wtRoot = path.join(tempDir("slot-pool-wt"), "wt");
  mkdirSync(wtRoot, { recursive: true });
  return { wtRoot, git: gitRunner() };
}

describe("worktree slot pool (system core)", () => {
  it("acquires and releases a worktree slot", async () => {
    const repo = gitRepo("one-commit");
    const base = repo.git("rev-parse", "HEAD");
    const { wtRoot, git } = slotWorkspace(repo.dir);
    const slots = new WorktreeSlotManager({ wtRoot, git });

    const handle = await slots.acquireSlot({
      projectId: PROJECT,
      mainRepoPath: repo.dir,
      baseCommit: base,
      taskId: "t-slot",
      attempt: 1,
    });

    expect(handle.reused).toBe(false);
    expect(handle.headMode).toBe("detached");
    expect(handle.attemptBranchState).toBe("created");
    expect(handle.branch).toBe("harness/t/t-slot/1");
    expect(path.resolve(handle.slotPath).toLowerCase().startsWith(path.resolve(wtRoot).toLowerCase())).toBe(true);

    const marker = await readSlotOwnerMarker(handle.slotPath);
    expect(marker?.projectId).toBe(PROJECT);
    expect(marker?.kind).toBe("attempt");

    await expect(fs.readFile(path.join(handle.slotPath, "README.md"), "utf8")).resolves.toContain("one commit");

    const symbolic = await git.execGit(["symbolic-ref", "-q", "HEAD"], { cwd: handle.slotPath });
    expect(symbolic.exitCode).not.toBe(0);

    await expect(
      slots.releaseSlot({
        projectId: PROJECT,
        mainRepoPath: repo.dir,
        slotId: handle.slotId,
        outcome: "merged",
      }),
    ).resolves.toBeUndefined();
  });

  it("reuses a released worktree slot on the next acquire", async () => {
    const repo = gitRepo("one-commit");
    const base = repo.git("rev-parse", "HEAD");
    const { wtRoot, git } = slotWorkspace(repo.dir);
    const slots = new WorktreeSlotManager({ wtRoot, git });

    const first = await slots.acquireSlot({
      projectId: PROJECT,
      mainRepoPath: repo.dir,
      baseCommit: base,
      taskId: "t-slot",
      attempt: 1,
    });
    const firstPath = first.slotPath;
    await slots.releaseSlot({
      projectId: PROJECT,
      mainRepoPath: repo.dir,
      slotId: first.slotId,
      outcome: "merged",
    });

    const second = await slots.acquireSlot({
      projectId: PROJECT,
      mainRepoPath: repo.dir,
      baseCommit: base,
      taskId: "t-slot",
      attempt: 2,
      beforeSlotReset: stopBeforeReset,
    });

    expect(second.reused).toBe(true);
    expect(second.slotPath).toBe(firstPath);
    expect((await readSlotOwnerMarker(second.slotPath))?.projectId).toBe(PROJECT);
  });
});