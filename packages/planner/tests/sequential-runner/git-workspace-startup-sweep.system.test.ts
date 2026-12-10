// covers: AREA-WORKTREE — deletes a leftover removing tree when the workspace starts, and leaves a sibling folder outside it untouched
import { tempDir } from "@ef-harness/test-kit";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitWorkspace } from "../../src/sequential-runner/git-workspace.js";

/**
 * A crashed run leaves renamed attempt trees in `<slotRoot>-removing`. Starting a workspace must hand those trees to
 * the detached remover without waiting for it, and must not touch anything outside that one folder.
 */
describe("GitWorkspace startup sweep", () => {
  let root: string | null = null;

  afterEach(() => {
    if (root !== null) fs.rmSync(root, { recursive: true, force: true });
    root = null;
  });

  it(
    "deletes a leftover removing tree when the workspace starts, and leaves a sibling folder outside it untouched",
    async () => {
      root = tempDir("ef095-sweep");
      const slotRoot = path.join(root, "slots");
      const leftover = path.join(`${slotRoot}-removing`, "old-tree");
      fs.mkdirSync(path.join(leftover, "src"), { recursive: true });
      fs.writeFileSync(path.join(leftover, "src", "a.txt"), "left behind\n");

      const sibling = path.join(root, "sibling-untouched");
      fs.mkdirSync(sibling);
      fs.writeFileSync(path.join(sibling, "keep.txt"), "keep\n");

      const git = new GitWorkspace(path.join(root, "repo"), slotRoot);
      try {
        const deadline = Date.now() + 30_000;
        while (fs.existsSync(leftover) && Date.now() < deadline) {
          await new Promise((resolve) => {
            setTimeout(resolve, 250);
          });
        }
        expect(fs.existsSync(leftover)).toBe(false);
        expect(fs.existsSync(sibling)).toBe(true);
        expect(fs.readFileSync(path.join(sibling, "keep.txt"), "utf8")).toBe("keep\n");
      } finally {
        try {
          git.init();
          git.dispose();
        } catch {
          // Disk cleanup belongs to afterEach. The sweep must not need dispose to delete the leftover.
        }
      }
    }
  );
});
