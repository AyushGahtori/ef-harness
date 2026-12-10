import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { attemptLayout, checkoutAttemptFolder, disposeAttemptFolder } from "@ef-harness/sandbox";
import { GitCommandError } from "./errors.js";
import { gitOk, runGit } from "./git.js";
import type { FeatureBranchStore } from "./state-db.js";

const ATTEMPTS_DIR = "attempts";
const ATTEMPT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
type SealedWorktree = Awaited<ReturnType<typeof checkoutAttemptFolder>>;

/** A slot id the sandbox accepts is used as is. Any other id gets a sanitized prefix and a short hash suffix. */
function toAttemptId(slotId: string): string {
  if (ATTEMPT_ID.test(slotId)) return slotId;
  const base = slotId.replace(/[^A-Za-z0-9_-]/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 55) || "slot";
  return `${base}-${createHash("sha256").update(slotId).digest("hex").slice(0, 8)}`;
}

export interface SlotHandle {
  readonly slotId: string;
  readonly path: string;
  readonly ref: string;
  readonly role: "feature" | "detached";
  readonly featureId: string | null;
}

/**
 * Local port of Task 038 `WorktreeSlotPool`. Feature branches get one checked-out slot.
 * Sync and lockfile applies use detached slots so a running feature worktree is not the merge target.
 */
export class LocalWorktreeSlotPool {
  private readonly owned = new Set<string>();

  constructor(
    private readonly repo: string,
    private readonly root: string,
    private readonly store: FeatureBranchStore,
  ) {
    fs.mkdirSync(this.root, { recursive: true });
  }

  async acquireFeature(input: { readonly slotId: string; readonly featureId: string; readonly branch: string }): Promise<SlotHandle> {
    const sealed = await this.checkout(toAttemptId(input.slotId), (worktree) => {
      const added = runGit({
        repo: this.repo,
        args: ["worktree", "add", worktree, input.branch],
      });
      if (added.status !== 0) {
        throw new GitCommandError("worktree add", added.status, added.stderr || added.stdout);
      }
    });
    const handle: SlotHandle = {
      slotId: input.slotId,
      path: sealed.worktreePath,
      ref: `refs/heads/${input.branch}`,
      role: "feature",
      featureId: input.featureId,
    };
    this.owned.add(handle.slotId);
    this.store.upsertSlot(handle);
    return handle;
  }

  /**
   * Prepares an EMPTY attempt folder, fills it with `git worktree add`, and seals it. A stale folder left under the same
   * id by an earlier run is disposed first, as the pool used to delete its destination. A failed fill is cleaned up.
   */
  private async checkout(attemptId: string, fill: (worktree: string) => void): Promise<SealedWorktree> {
    const attemptRoot = path.join(this.root, ATTEMPTS_DIR);
    const layout = attemptLayout(attemptRoot, attemptId);
    disposeAttemptFolder(layout);
    runGit({ repo: this.repo, args: ["worktree", "prune"] });
    try {
      return await checkoutAttemptFolder({
        attemptRoot,
        attemptId,
        fill: async (worktree) => fill(worktree),
      });
    } catch (error) {
      runGit({ repo: this.repo, args: ["worktree", "prune"] });
      disposeAttemptFolder(layout);
      throw error;
    }
  }
  async acquireDetached(input: { readonly slotId: string; readonly sha: string; readonly featureId: string | null }): Promise<SlotHandle> {
    const sealed = await this.checkout(toAttemptId(input.slotId), (worktree) => {
      gitOk({ repo: this.repo, args: ["worktree", "add", "--detach", worktree, input.sha] });
    });
    const handle: SlotHandle = {
      slotId: input.slotId,
      path: sealed.worktreePath,
      ref: input.sha,
      role: "detached",
      featureId: input.featureId,
    };
    this.owned.add(handle.slotId);
    this.store.upsertSlot(handle);
    return handle;
  }

  release(slotId: string): void {
    const slot = this.store.slots().find((item) => item.slotId === slotId);
    if (!slot) return;
    const removed = runGit({ repo: this.repo, args: ["worktree", "remove", "--force", slot.path] });
    if (removed.status !== 0) {
      runGit({ repo: this.repo, args: ["worktree", "prune"] });
    }
    // The slot is `<attempts>/<id>`. Dispose its temp, marker and lock siblings and the folder, releasing Tier C marks.
    disposeAttemptFolder(attemptLayout(path.dirname(slot.path), path.basename(slot.path)));
    this.store.removeSlot(slotId);
    this.owned.delete(slotId);
  }

  pointingAtRef(ref: string): SlotHandle[] {
    return this.handles().filter((slot) => slot.ref === ref || slot.ref === ref.replace(/^refs\/heads\//, ""));
  }

  forFeature(featureId: string): SlotHandle[] {
    return this.handles().filter((slot) => slot.featureId === featureId);
  }

  handles(): SlotHandle[] {
    return this.store.slots().map((slot) => ({
      slotId: slot.slotId,
      path: slot.path,
      ref: slot.ref,
      role: slot.role === "feature" ? "feature" : "detached",
      featureId: slot.featureId,
    }));
  }

  close(): void {
    for (const slotId of [...this.owned]) this.release(slotId);
    runGit({ repo: this.repo, args: ["worktree", "prune"] });
  }
}
