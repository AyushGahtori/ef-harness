// covers: AREA-VERIFY — landing never ends the developer's own merge and never commits what they only staged
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { ZeroStashLandingExecutor } from "../../src/landing/index.js";
import {
  advanceHarness,
  ensureHarnessIntegration,
  initRepo,
  makeSandbox,
  rawGit,
  removeSandbox,
  writeAndCommit,
} from "./helpers.js";

describe("landing while the developer's folder is busy", () => {
  it("refuses during an unfinished merge and leaves that merge as it was", async () => {
    const sandbox = makeSandbox();
    const repo = initRepo(sandbox);
    try {
      const git = (...args: string[]) => rawGit(repo, args, sandbox.env);
      const main = git("rev-parse", "--abbrev-ref", "HEAD").stdout.trim();
      writeAndCommit(repo, sandbox, "shared.txt", "base\n");
      ensureHarnessIntegration(repo, sandbox);
      git("checkout", "-b", "theirs");
      writeAndCommit(repo, sandbox, "shared.txt", "theirs\n");
      git("checkout", main);
      git("checkout", "harness/integration");
      writeAndCommit(repo, sandbox, "built.txt", "built\n");
      git("checkout", main);
      writeAndCommit(repo, sandbox, "shared.txt", "mine\n");
      expect(git("merge", "theirs").code).not.toBe(0);
      fs.writeFileSync(path.join(repo, "shared.txt"), "mine and theirs\n");
      git("add", "shared.txt");
      const before = git("rev-parse", "HEAD").stdout.trim();

      const result = await new ZeroStashLandingExecutor({
        baseSync: { runIsolatedBaseSync: async () => ({ ok: true, mergedSha: null, diverged: true, modifyDeletePaths: [] }) },
      }).execute({ repoPath: repo, targetBranch: main });

      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(/merge/i);
      expect(git("rev-parse", "-q", "--verify", "MERGE_HEAD").code).toBe(0);
      expect(git("rev-parse", "HEAD").stdout.trim()).toBe(before);
      expect(fs.readFileSync(path.join(repo, "shared.txt"), "utf8")).toBe("mine and theirs\n");
    } finally {
      removeSandbox(sandbox.root);
    }
  }, 60_000);

  it("does not put staged work into the squash commit", async () => {
    const sandbox = makeSandbox();
    const repo = initRepo(sandbox);
    try {
      const git = (...args: string[]) => rawGit(repo, args, sandbox.env);
      const main = git("rev-parse", "--abbrev-ref", "HEAD").stdout.trim();
      ensureHarnessIntegration(repo, sandbox);
      if (main === "main") advanceHarness(repo, sandbox, "built.txt", "built\n");
      else {
        git("checkout", "harness/integration");
        writeAndCommit(repo, sandbox, "built.txt", "built\n");
        git("checkout", main);
      }
      fs.writeFileSync(path.join(repo, "mine.txt"), "not ready\n");
      git("add", "mine.txt");
      const before = git("rev-parse", "HEAD").stdout.trim();

      const result = await new ZeroStashLandingExecutor().execute({ repoPath: repo, targetBranch: main, commitStyle: "squash_single_commit" });

      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(/staged/i);
      expect(git("rev-parse", "HEAD").stdout.trim()).toBe(before);
      expect(git("diff", "--cached", "--name-only").stdout.trim()).toBe("mine.txt");
    } finally {
      removeSandbox(sandbox.root);
    }
  }, 60_000);
});
