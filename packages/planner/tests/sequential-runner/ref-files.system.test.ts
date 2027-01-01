// covers: AREA-GIT — a branch's commit read from git's files is always what git says, or git is asked
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { afterEach, expect, it, vi } from "vitest";
import { branchFromFiles, noSuchBranch, revFromFiles } from "../../src/sequential-runner/ref-files.js";

afterEach(() => vi.unstubAllEnvs());

function repo() {
  const dir = path.join(tempDir("refs"), "a repo");
  fs.mkdirSync(dir);
  const run = (cwd: string, ...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
  const git = (...args: string[]) => {
    const result = run(dir, ...args);
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout;
  };
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "one");
  return { dir, git, run };
}

it("says what git says for branches and HEAD, loose or packed, in the repository and in a worktree", () => {
  const { dir, git, run } = repo();
  git("branch", "harness/f/alpha");
  git("commit", "-q", "--allow-empty", "-m", "two");
  const tree = path.join(path.dirname(dir), "tree");
  git("worktree", "add", "-q", "--detach", tree, "harness/f/alpha");
  const asked = ["HEAD", "main", "refs/heads/main", "harness/f/alpha", "refs/heads/harness/f/alpha", "refs/heads/harness/f/alpha^{commit}"];
  const same = (mayAskGit: (rev: string) => boolean) => {
    for (const cwd of [dir, tree]) {
      for (const rev of asked) {
        const mine = revFromFiles(cwd, ["rev-parse", "--verify", rev]);
        if (mine === null && mayAskGit(rev)) continue;
        expect(mine, `${rev} in ${cwd}`).toBe(run(cwd, "rev-parse", "--verify", rev).stdout);
      }
    }
  };
  same(() => false);
  git("pack-refs", "--all");
  expect(fs.existsSync(path.join(dir, ".git", "refs", "heads", "main"))).toBe(false);
  same(() => false);
  // A loose ref newer than the packed one wins.
  git("commit", "-q", "--allow-empty", "-m", "three");
  same(() => false);
  git("gc", "-q", "--prune=now");
  same((rev) => rev.endsWith("^{commit}"));
});

it("leaves everything else to git", () => {
  const { dir, git } = repo();
  const ask = (...args: string[]) => revFromFiles(dir, args);
  expect(ask("rev-parse", "HEAD")).not.toBeNull();
  const sha = git("rev-parse", "HEAD").trim();
  for (const rev of ["refs/heads/none", "none", "MERGE_HEAD", sha, sha.slice(0, 7), "HEAD~1", "HEAD^{tree}", "main@{1}", "../main", "--all", "refs/heads/../../HEAD"]) {
    expect(ask("rev-parse", "--verify", rev), rev).toBeNull();
  }
  expect(ask("rev-parse", "--git-dir", "HEAD")).toBeNull();
  expect(ask("rev-parse", "HEAD", "main")).toBeNull();
  expect(ask("show", "HEAD")).toBeNull();
  // A tag of the same name comes first in git, loose or packed.
  git("tag", "main", sha);
  expect(ask("rev-parse", "main")).toBeNull();
  git("pack-refs", "--all");
  expect(ask("rev-parse", "main")).toBeNull();
  expect(ask("rev-parse", "refs/heads/main")).toBe(`${sha}\n`);
  expect(revFromFiles(path.dirname(dir), ["rev-parse", "HEAD"])).toBeNull();
  vi.stubEnv("GIT_DIR", path.join(dir, ".git"));
  expect(ask("rev-parse", "HEAD")).toBeNull();
});

it("names the branch that is checked out, and knows when a branch does not exist", () => {
  const { dir, git } = repo();
  git("checkout", "-q", "-b", "harness/integration");
  git("branch", "harness/t/P0.1/1");
  const tree = path.join(path.dirname(dir), "tree");
  git("worktree", "add", "-q", "-b", "harness/t/P0.2/1", tree);
  const same = () => {
    expect(branchFromFiles(dir)).toBe("harness/integration");
    expect(branchFromFiles(tree)).toBe("harness/t/P0.2/1");
    for (const cwd of [dir, tree]) {
      for (const name of ["main", "harness/integration", "harness/t/P0.1/1", "harness/t/P0.2/1"]) expect(noSuchBranch(cwd, name), name).toBe(false);
      for (const name of ["harness/t/P0.1/2", "P0.1/1", "none"]) expect(noSuchBranch(cwd, name), name).toBe(true);
    }
  };
  same();
  git("pack-refs", "--all");
  same();
  // Not sure is never "does not exist", and a commit without a branch has no name.
  expect(noSuchBranch(dir, "../none")).toBe(false);
  expect(noSuchBranch(path.dirname(dir), "none")).toBe(false);
  git("checkout", "-q", "--detach");
  expect(branchFromFiles(dir)).toBeNull();
  vi.stubEnv("GIT_DIR", path.join(dir, ".git"));
  expect(branchFromFiles(tree)).toBeNull();
  expect(noSuchBranch(tree, "none")).toBe(false);
});
