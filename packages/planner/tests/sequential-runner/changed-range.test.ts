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
    rmSync(root, { recursive: true, force: true });
  }
});

describe("feature tip diff", () => {
  it("includes an earlier integrator commit, not only the tip commit", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ef-range-"));
    roots.push(root);
    const git = new GitWorkspace(path.join(root, "repo"), path.join(root, "slots"));
    git.init();
    const base = git.head("HEAD");
    git.branch("harness/f/F-Range", "HEAD");
    const slot = git.checkout("harness/f/F-Range", "range");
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
