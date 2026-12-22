// A developer's folder with a finished build waiting on harness/integration, for the landing, Preview and /ship tests.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { handleLandingMethod } from "../../src/rpc/landing-rpc.js";
import type { ActiveProjectRuntime } from "../../src/project/project-runtime.js";

export const git = (repo: string, ...args: string[]): string =>
  execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", windowsHide: true }).trim();

export function write(repo: string, file: string, text: string): void {
  const target = path.join(repo, ...file.split("/"));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text, "utf8");
}

export function initRepo(repo: string): void {
  fs.mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "-q", "--initial-branch=main", repo], { windowsHide: true });
  for (const [key, value] of [["core.autocrlf", "false"], ["user.name", "Test"], ["user.email", "test@example.com"]]) {
    git(repo, "config", key!, value!);
  }
}

export function commit(repo: string, files: Readonly<Record<string, string>>, message: string): string {
  for (const [file, text] of Object.entries(files)) write(repo, file, text);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "--allow-empty", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

/** Adds commits to harness/integration from a side worktree, the way a build does, leaving the folder on main. */
export function buildOnIntegration(repo: string, files: Readonly<Record<string, string>>): string {
  const side = path.join(tempDir("ef-build-side"), "wt");
  if (git(repo, "branch", "--list", "harness/integration") === "") git(repo, "branch", "harness/integration", "HEAD");
  git(repo, "worktree", "add", "-q", side, "harness/integration");
  const sha = commit(side, files, "build: finished feature");
  git(repo, "worktree", "remove", "--force", side);
  return sha;
}

export interface LandingFixture {
  readonly parent: string;
  readonly repo: string;
  readonly dataDir: string;
  readonly events: { type: string; payload: Record<string, unknown> }[];
  call(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
}

/** A repository with one commit and one built commit waiting, and the landing calls bound to it. */
export function landingFixture(build: Readonly<Record<string, string>> = { "app.txt": "new feature\n" }): LandingFixture {
  const parent = tempDir("ef-landing-parent");
  const repo = path.join(parent, "app");
  const dataDir = tempDir("ef-landing-data");
  initRepo(repo);
  commit(repo, { "app.txt": "old\n", "notes.txt": "keep\n" }, "start");
  buildOnIntegration(repo, build);
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  const runtime = { projectId: "p1", workspaceDir: repo, stateDbPath: path.join(dataDir, "state.db") } as unknown as ActiveProjectRuntime;
  return {
    parent,
    repo,
    dataDir,
    events,
    call: async (method, params = {}) => {
      const handled = handleLandingMethod(method, params, {
        project: async () => runtime,
        publish: (published) => events.push(...published),
        building: () => false,
      });
      if (!handled.handled) throw new Error(`not a landing method: ${method}`);
      return (await handled.result) as Record<string, unknown>;
    },
  };
}
