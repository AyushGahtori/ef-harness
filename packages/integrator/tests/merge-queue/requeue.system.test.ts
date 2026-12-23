// covers: AREA-VERIFY — a feature can come back to the queue: new work after it landed, a restart, a second build after an escalation
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { gitOk, runGit } from "../../src/merge-queue/git.js";
import { addFeature, ancestor, cleanupRoots, featureTree, request, show, withQueue, write } from "./support.js";

afterEach(() => {
  cleanupRoots();
});

function addCommit(repo: string, featureId: string, relative: string, text: string): void {
  const slot = mkdtempSync(path.join(tmpdir(), "ef-feature-"));
  try {
    gitOk(repo, ["worktree", "add", slot, `harness/f/${featureId}`]);
    write(slot, relative, text);
    gitOk(slot, ["add", "-A"]);
    gitOk(slot, ["commit", "-m", `more ${featureId}`]);
  } finally {
    runGit(repo, ["worktree", "remove", "--force", slot]);
    rmSync(slot, { recursive: true, force: true });
  }
}

describe("a feature that comes back to the merge queue", () => {
  it("lands the new work added after it had already landed", async () => {
    await withQueue(undefined, undefined, async ({ repo, queue }) => {
      addFeature(repo, "F-One", featureTree("F-One"));
      queue.enqueue(request("F-One"));
      expect((await queue.drain()).landed.map((item) => item.featureId)).toEqual(["F-One"]);
      // Nothing new on the branch: still refused as landed.
      expect(() => queue.enqueue(request("F-One"))).toThrow(/already landed/);

      addCommit(repo, "F-One", "features/F-One/extra.txt", "second build\n");
      queue.enqueue(request("F-One"));
      const second = await queue.drain();

      expect(second.landed.map((item) => item.featureId)).toEqual(["F-One"]);
      expect(show(repo, "harness/integration:features/F-One/extra.txt")).toBe("second build\n");
      expect(ancestor(repo, "refs/heads/harness/f/F-One", "harness/integration")).toBe(true);
    });
  }, 120_000);

  it("takes the newer request when a restart left the feature queued", async () => {
    await withQueue(undefined, undefined, async ({ repo, queue }) => {
      addFeature(repo, "F-One", featureTree("F-One"));
      const first = queue.enqueue(request("F-One"));
      // The process died here. The next build enqueues the same feature again.
      expect(queue.enqueue({ ...request("F-One"), priority: 3 })).toBe(first);
      expect((await queue.drain()).landed.map((item) => item.featureId)).toEqual(["F-One"]);
    });
  }, 120_000);

  it("queues an escalated feature again on a later build instead of failing the build", async () => {
    await withQueue(undefined, undefined, async ({ root, repo, queue }) => {
      addFeature(repo, "F-One", featureTree("F-One"));
      queue.enqueue(request("F-One"));
      const db = new DatabaseSync(path.join(root, "state.db"));
      db.exec("UPDATE merge_queue_items SET status = 'ESCALATED', eviction_count = 2");
      db.close();

      queue.enqueue(request("F-One"));
      expect((await queue.drain()).landed.map((item) => item.featureId)).toEqual(["F-One"]);
    });
  }, 120_000);
});
