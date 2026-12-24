// covers: AREA-QUICK — a quick fix cut off by EF stopping leaves no copy and no branch behind after the next one
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GitWorkspace } from "@ef-harness/planner";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import { sweepQuickLeftovers } from "../../src/chat/quick-change.js";

describe("what a cut-off quick fix left", () => {
  // Git lists a worktree by its real path. The data folder may be spelled another way: a short Windows name
  // (RUNNER~1), or here a junction.
  it.each(["as git lists it", "under another spelling"])("is removed, and other branches and worktrees stay (%s)", (spelling) => {
    const repo = tempDir("ef-quick-repo");
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { encoding: "utf8" });
    git("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(repo, "a.txt"), "a");
    git("add", "-A");
    git("commit", "-qm", "base");
    let slotRoot = tempDir("ef-quick-slots");
    if (spelling === "under another spelling") {
      const alias = path.join(tempDir("ef-quick-alias"), "slots");
      fs.symlinkSync(slotRoot, alias, "junction");
      slotRoot = alias;
    }
    const left = path.join(slotRoot, "attempts", "quick-abc-123");
    const theirs = path.join(tempDir("ef-quick-other"), "mine");
    git("worktree", "add", "-q", "-b", "harness/quick/abc", left, "main");
    git("worktree", "add", "-q", "-b", "feature/mine", theirs, "main");

    sweepQuickLeftovers(repo, new GitWorkspace(repo, slotRoot), slotRoot);

    expect(git("worktree", "list")).not.toContain("quick-abc");
    expect(fs.existsSync(left)).toBe(false);
    expect(git("branch", "--list")).not.toContain("harness/quick");
    expect(git("branch", "--list")).toContain("feature/mine");
    expect(fs.existsSync(theirs)).toBe(true);
  });
});
