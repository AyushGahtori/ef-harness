import fs from "node:fs/promises";
import path from "node:path";
import { gitRepo } from "@ef-harness/test-kit";
import { createProcessGitRunner, type GitExecResult, type GitRunOptions, type GitRunner } from "../../src/worktrees/git-runner.js";

export const TEST_TIMEOUT_MS = 60_000;

const IDENTITY_NAME = "efh-test";
const IDENTITY_EMAIL = "efh-test@example.invalid";

export const CHEAP_GIT_ENV: Readonly<Record<string, string>> = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "ef-no-global-gitconfig",
  GIT_CONFIG_COUNT: "6",
  GIT_CONFIG_KEY_0: "gc.auto",
  GIT_CONFIG_VALUE_0: "0",
  GIT_CONFIG_KEY_1: "maintenance.auto",
  GIT_CONFIG_VALUE_1: "false",
  GIT_CONFIG_KEY_2: "core.fsync",
  GIT_CONFIG_VALUE_2: "none",
  GIT_CONFIG_KEY_3: "core.fscache",
  GIT_CONFIG_VALUE_3: "true",
  GIT_CONFIG_KEY_4: "user.name",
  GIT_CONFIG_VALUE_4: IDENTITY_NAME,
  GIT_CONFIG_KEY_5: "user.email",
  GIT_CONFIG_VALUE_5: IDENTITY_EMAIL,
};

Object.assign(process.env, CHEAP_GIT_ENV);

export interface SpyGit extends GitRunner {
  readonly calls: string[][];
}

export interface Fixture {
  readonly root: string;
  readonly main: string;
  readonly wt: string;
  readonly git: SpyGit;
}

export async function createFixture(): Promise<Fixture> {
  const repo = gitRepo("empty");
  const root = path.dirname(repo.dir);
  const wt = path.join(root, "wt");
  await fs.mkdir(wt, { recursive: true });
  const git = spyGit(createProcessGitRunner());
  return { root, main: repo.dir, wt, git };
}

export function spyGit(inner: GitRunner, intercept?: (args: readonly string[], options: GitRunOptions) => Promise<GitExecResult | null>): SpyGit {
  const calls: string[][] = [];
  return {
    calls,
    resolveGitBinary: () => inner.resolveGitBinary(),
    async execGit(args, options) {
      calls.push([...args]);
      const intercepted = intercept ? await intercept(args, options) : null;
      if (intercepted) return intercepted;
      return inner.execGit(args, {
        ...options,
        env: { ...CHEAP_GIT_ENV, ...options.env },
      });
    },
  };
}

export async function gitOk(git: GitRunner, cwd: string, args: readonly string[]): Promise<string> {
  const result = await git.execGit(args, { cwd });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}\n${result.stderr}\n${result.stdout}`);
  }
  return result.stdout.trim();
}

export async function writeFiles(repo: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(repo, relative);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content);
  }
}

export async function commitAll(git: GitRunner, repo: string, message: string): Promise<string> {
  await gitOk(git, repo, ["add", "-A"]);
  await gitOk(git, repo, ["commit", "-m", message]);
  return gitOk(git, repo, ["rev-parse", "HEAD"]);
}

export async function stopBeforeReset(slotPath: string): Promise<void> {
  void slotPath;
}

export async function cleanupFixture(fixture: Fixture, extraRepos: readonly string[] = []): Promise<void> {
  for (const repo of [fixture.main, ...extraRepos]) {
    try {
      await fs.access(repo);
    } catch {
      continue;
    }
    const listed = await fixture.git.execGit(["worktree", "list", "--porcelain"], { cwd: repo });
    if (listed.exitCode !== 0) continue;
    for (const line of listed.stdout.split(/\r?\n/)) {
      if (!line.startsWith("worktree ")) continue;
      const worktree = line.slice("worktree ".length);
      if (path.resolve(worktree).toLowerCase() === path.resolve(repo).toLowerCase()) continue;
      await fixture.git.execGit(["worktree", "remove", "--force", worktree], { cwd: repo });
    }
  }
  await fs.rm(fixture.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}