import { deleteOwnedFolder } from "@ef-harness/db";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { attemptLayout, checkoutAttemptFolder, disposeAttemptFolder } from "@ef-harness/sandbox";
import { gitOk, revParse, runGit } from "./git.js";
import type { MergeQueueStateDb } from "./state-db.js";
import type { SlotHandle } from "./types.js";

/**
 * Local port of Task 038 `WorktreeSlotPool.acquireMergeWorktree`.
 * Fresh detached worktrees. Never the persistent integration worktree.
 *
 * The merge worktree is an attempt folder. The sandbox helper prepares it EMPTY and applies the Tier C marks while it
 * is empty, then this port fills it with `git worktree add`, and the helper seals it. Gate commands therefore only ever
 * run in a folder the app created, filled after preparation, and marked. A user repository is never handed over.
 */
export class MergeWorktreePort {
  constructor(
    private readonly db: MergeQueueStateDb,
    private readonly repo: string,
    private readonly now: () => number,
  ) {}

  async acquire(baseSha: string): Promise<SlotHandle> {
    const root = mkdtempSync(path.join(tmpdir(), "ef-mq-"));
    const sealed = await checkoutAttemptFolder({
      attemptRoot: path.join(root, "attempts"),
      attemptId: `merge-${randomBytes(8).toString("hex")}`,
      fill: async (worktree) => {
        gitOk(this.repo, ["worktree", "add", "--detach", worktree, baseSha]);
      },
    });
    const slotPath = sealed.worktreePath;
    this.db.run("INSERT INTO merge_queue_worktrees (path, created_at) VALUES (?, ?)", [slotPath, this.now()]);
    return {
      slotPath,
      baseCommit: revParse(slotPath, "HEAD"),
      headMode: "detached",
      kind: "merge",
    };
  }

  remove(slotPath: string): void {
    const removed = runGit(this.repo, ["worktree", "remove", "--force", slotPath]);
    if (removed.status !== 0) {
      runGit(this.repo, ["worktree", "prune"]);
    }
    // The slot lives in `<mkdtemp>/attempts/<id>`; dispose its siblings (temp, marker, lock), then the owned root.
    const attemptRoot = path.dirname(slotPath);
    disposeAttemptFolder(attemptLayout(attemptRoot, path.basename(slotPath)));
    deleteOwnedFolder(path.dirname(attemptRoot), path.dirname(path.dirname(attemptRoot)));
    // With packages in it, git cannot remove the tree while the marks are on, so it is forgotten here instead.
    if (removed.status !== 0) runGit(this.repo, ["worktree", "prune"]);
    this.db.run("DELETE FROM merge_queue_worktrees WHERE path = ?", [slotPath]);
  }

  recorded(): string[] {
    return this.db
      .all("SELECT path FROM merge_queue_worktrees ORDER BY path", [])
      .map((row) => (typeof row.path === "string" ? row.path : ""))
      .filter((value) => value.length > 0);
  }
}
