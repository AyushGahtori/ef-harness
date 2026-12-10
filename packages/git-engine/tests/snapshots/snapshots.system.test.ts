// covers: AREA-WORKTREE — captures staged, unstaged, deleted, and untracked files without touching the index
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runGit as kitRunGit } from "@ef-harness/test-kit";
import { describe, expect, it } from "vitest";
import { HARNESS_KERNEL_EMAIL, HARNESS_KERNEL_NAME, SNAPSHOT_COMMIT_SUBJECT, SnapshotManager } from "../../src/snapshots/index.js";

const SLOW = 60_000;

interface GitOutput {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: "Dev",
    GIT_AUTHOR_EMAIL: "dev@example.com",
    GIT_COMMITTER_NAME: "Dev",
    GIT_COMMITTER_EMAIL: "dev@example.com",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
  };
}

function runGit(cwd: string, args: readonly string[], input?: string): Promise<GitOutput> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", [...args], {
      cwd,
      env: gitEnv(),
      shell: false,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code, stdout, stderr });
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

async function mustGit(cwd: string, args: readonly string[], input?: string): Promise<GitOutput> {
  const result = await runGit(cwd, args, input);
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result;
}

async function initRepo(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  kitRunGit(dir, ["init", "-b", "main"]);
}

async function commitAll(dir: string, message: string): Promise<void> {
  await mustGit(dir, ["add", "-A"]);
  await mustGit(dir, ["commit", "-m", message]);
}

async function indexHash(repo: string): Promise<string> {
  const index = path.join(repo, ".git", "index");
  try {
    const data = await readFile(index);
    return createHash("sha256").update(data).digest("hex");
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") return "absent";
    throw error;
  }
}

async function showPath(repo: string, sha: string, file: string): Promise<string> {
  const result = await runGit(repo, ["show", `${sha}:${file}`]);
  if (result.code !== 0) return "";
  return result.stdout;
}

async function workspace(): Promise<{ root: string; repo: string; harnessTmp: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "ef-snap-"));
  const repo = path.join(root, "repo [1] café");
  const harnessTmp = path.join(root, "harness-tmp");
  await mkdir(harnessTmp, { recursive: true });
  return { root, repo, harnessTmp };
}

// Cheap git for this file: skip the system config and any global config, and turn off automatic housekeeping and fsync.
// A missing global config file reads as empty; identity still comes from the code under test.
Object.assign(process.env, {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "ef-no-global-gitconfig",
  GIT_CONFIG_COUNT: "3",
  GIT_CONFIG_KEY_0: "gc.auto",
  GIT_CONFIG_VALUE_0: "0",
  GIT_CONFIG_KEY_1: "maintenance.auto",
  GIT_CONFIG_VALUE_1: "false",
  GIT_CONFIG_KEY_2: "core.fsync",
  GIT_CONFIG_VALUE_2: "none",
});

describe("temporary-index snapshots (system core)", () => {
  it("captures staged, unstaged, deleted, and untracked files without touching the index", async () => {
    const { root, repo, harnessTmp } = await workspace();
    try {
      await initRepo(repo);
      await writeFile(path.join(repo, ".gitignore"), "*.log\n");
      await writeFile(path.join(repo, "a.ts"), "base-a\n");
      await writeFile(path.join(repo, "b.ts"), "base-b\n");
      await writeFile(path.join(repo, "c.ts"), "base-c\n");
      await commitAll(repo, "base");
      await writeFile(path.join(repo, "a.ts"), "staged-a\n");
      await mustGit(repo, ["add", "--", "a.ts"]);
      await writeFile(path.join(repo, "b.ts"), "unstaged-b\n");
      await rm(path.join(repo, "c.ts"));
      await writeFile(path.join(repo, "d.ts"), "untracked-d\n");
      const weirdDir = path.join(repo, "dir [1]");
      await mkdir(weirdDir);
      const weird = "note (café).txt";
      await writeFile(path.join(weirdDir, weird), "unicode path\n");
      await writeFile(path.join(repo, "secret.log"), "ignored\n");

      const beforeHash = await indexHash(repo);
      const beforeCached = await mustGit(repo, ["--no-optional-locks", "diff", "--cached"]);
      const beforeDiff = await mustGit(repo, ["--no-optional-locks", "diff"]);
      const beforeUntracked = await mustGit(repo, [
        "--no-optional-locks",
        "ls-files",
        "--others",
        "--exclude-standard",
      ]);
      const beforeHead = (await mustGit(repo, ["rev-parse", "HEAD"])).stdout.trim();

      const manager = new SnapshotManager();
      const result = await manager.createDirtyWorkSnapshot({
        repoPath: repo,
        projectId: "proj-1",
        taskId: "T037",
        attemptId: "1",
        step: "0",
        harnessTmp,
      });

      expect(result.noChanges).toBe(false);
      expect(result.ref).toBe("refs/harness/snapshots/proj-1/1");
      expect(result.parentSha).toBe(beforeHead);
      expect(result.commitSha).toMatch(/^[0-9a-f]{40}$/);
      const sha = result.commitSha ?? "";
      expect(await showPath(repo, sha, "a.ts")).toBe("staged-a\n");
      expect(await showPath(repo, sha, "b.ts")).toBe("unstaged-b\n");
      expect(await showPath(repo, sha, "c.ts")).toBe("");
      expect(await showPath(repo, sha, "d.ts")).toBe("untracked-d\n");
      expect(await showPath(repo, sha, `dir [1]/${weird}`)).toBe("unicode path\n");
      expect(await showPath(repo, sha, "secret.log")).toBe("");

      const meta = await mustGit(repo, ["log", "-1", "--format=%an%n%ae%n%cn%n%ce%n%B", sha]);
      const lines = meta.stdout.split(/\r?\n/);
      expect(lines[0]).toBe(HARNESS_KERNEL_NAME);
      expect(lines[1]).toBe(HARNESS_KERNEL_EMAIL);
      expect(lines[2]).toBe(HARNESS_KERNEL_NAME);
      expect(lines[3]).toBe(HARNESS_KERNEL_EMAIL);
      expect(meta.stdout).toContain(SNAPSHOT_COMMIT_SUBJECT);
      expect(meta.stdout).toContain("Harness-Task: T037");
      expect(meta.stdout).toContain("Harness-Attempt: 1");
      expect(meta.stdout).toContain("Harness-Step: 0");
      expect((await mustGit(repo, ["rev-parse", `${sha}^`])).stdout.trim()).toBe(beforeHead);

      expect(await indexHash(repo)).toBe(beforeHash);
      expect((await mustGit(repo, ["--no-optional-locks", "diff", "--cached"])).stdout).toBe(beforeCached.stdout);
      expect((await mustGit(repo, ["--no-optional-locks", "diff"])).stdout).toBe(beforeDiff.stdout);
      expect(
        (await mustGit(repo, ["--no-optional-locks", "ls-files", "--others", "--exclude-standard"])).stdout,
      ).toBe(beforeUntracked.stdout);
      expect((await mustGit(repo, ["rev-parse", "HEAD"])).stdout.trim()).toBe(beforeHead);
      expect(existsSync(path.join(repo, ".git", "index.lock"))).toBe(false);
      const leftovers = (await readdir(harnessTmp)).filter((name) => name.startsWith("snapshot-"));
      expect(leftovers).toEqual([]);
      expect(await readFile(path.join(repo, "a.ts"), "utf8")).toBe("staged-a\n");
      expect(existsSync(path.join(repo, "c.ts"))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, SLOW);


  it("returns HEAD and writes no snapshot ref when the worktree is clean", async () => {
    const { root, repo, harnessTmp } = await workspace();
    try {
      await initRepo(repo);
      await writeFile(path.join(repo, "readme.txt"), "clean\n");
      await commitAll(repo, "base");
      const head = (await mustGit(repo, ["rev-parse", "HEAD"])).stdout.trim();
      const manager = new SnapshotManager();
      const result = await manager.createDirtyWorkSnapshot({
        repoPath: repo,
        projectId: "proj-clean",
        harnessTmp,
      });
      expect(result.noChanges).toBe(true);
      expect(result.commitSha).toBe(head);
      expect(result.ref).toBeNull();
      expect((await runGit(repo, ["for-each-ref", "refs/harness/snapshots"])).stdout.trim()).toBe("");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, SLOW);
});
