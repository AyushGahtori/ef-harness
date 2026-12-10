// covers: AREA-WORKTREE — includes an earlier integrator commit, not only the tip commit
import fs from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitWorkspace } from "../../src/sequential-runner/git-workspace.js";

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root === undefined) continue;
    // A detached attempt removal may still be deleting under this root: retry while it finishes.
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});

describe("feature tip diff", () => {
  // The test checks out a real worktree: `git worktree add` alone takes 5 to 6 s on this host, so the 5 s default is too
  // tight. The 20 s budget covers that cost and nothing else.
  it("includes an earlier integrator commit, not only the tip commit", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "ef-range-"));
    roots.push(root);
    const git = new GitWorkspace(path.join(root, "repo"), path.join(root, "slots"));
    git.init();
    const base = git.head("HEAD");
    git.branch("harness/f/F-Range", "HEAD");
    const slot = await git.checkout("harness/f/F-Range", "range");
    fs.mkdirSync(path.join(slot, "src"), { recursive: true });
    fs.writeFileSync(path.join(slot, "src", "integrator.ts"), "export const fromIntegrator = 1;\n");
    expect(git.commitAll(slot, "integrator wiring")).toBeTruthy();
    fs.writeFileSync(path.join(slot, "src", "leaf.ts"), "export const leaf = 1;\n");
    const tip = git.commitAll(slot, "leaf");
    expect(tip).toBeTruthy();
    const range = git.changedPathsBetween(base, tip ?? "");
    expect(range).toEqual(expect.arrayContaining(["src/integrator.ts", "src/leaf.ts"]));
    expect(git.changedPaths(tip ?? "")).toEqual(["src/leaf.ts"]);
    expect(git.showRangePatch(base, tip ?? "")).toContain("fromIntegrator");
    git.removeSlot(slot);
    git.dispose();
  });
});
