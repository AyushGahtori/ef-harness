import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SandboxTierSelector, type SandboxTierProvider } from "@ef-harness/sandbox";
import { FeatureUndoEngine } from "../../src/undo/engine.js";
import { HistoryRewriteError } from "../../src/undo/errors.js";
import { GitRepo, renderTrailers } from "../../src/undo/git.js";

// Cheap git for this file: skip the system and global config files and the automatic housekeeping. Identity comes from GitRepo.
const EMPTY_GLOBAL_CONFIG = path.join(tmpdir(), "ef-undo-empty-gitconfig");
writeFileSync(EMPTY_GLOBAL_CONFIG, "");
Object.assign(process.env, {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: EMPTY_GLOBAL_CONFIG,
  GIT_CONFIG_COUNT: "3",
  GIT_CONFIG_KEY_0: "gc.auto",
  GIT_CONFIG_VALUE_0: "0",
  GIT_CONFIG_KEY_1: "maintenance.auto",
  GIT_CONFIG_VALUE_1: "false",
  GIT_CONFIG_KEY_2: "core.fsync",
  GIT_CONFIG_VALUE_2: "none",
});


export const roots: string[] = [];


export function write(root: string, relative: string, text: string): void {
  const full = path.join(root, ...relative.split("/"));
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text.replaceAll("\r\n", "\n"), "utf8");
}

export function initRepo(): { root: string; repo: string; git: GitRepo } {
  const root = mkdtempSync(path.join(tmpdir(), "ef-undo-"));
  roots.push(root);
  const repo = path.join(root, "repo");
  mkdirSync(repo);
  const git = new GitRepo(repo);
  git.ok(["init", "--initial-branch=harness/integration"]);
  write(repo, "README.md", "base\n");
  git.ok(["add", "-A"]);
  git.ok(["commit", "-m", "base"]);
  return { root, repo, git };
}

export function mergeFeature(git: GitRepo, id: string, files: Record<string, string>): string {
  const branch = `harness/f/${id}`;
  git.ok(["branch", branch, "harness/integration"]);
  const slot = path.join(tmpdir(), `ef-feat-${id}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  git.ok(["worktree", "add", slot, branch]);
  try {
    for (const [relative, text] of Object.entries(files)) write(slot, relative, text);
    const slotGit = git.child(slot);
    slotGit.ok(["add", "-A"]);
    slotGit.ok(["commit", "-m", `feature ${id}`]);
  } finally {
    git.run(["worktree", "remove", "--force", slot]);
    rmSync(slot, { recursive: true, force: true });
  }
  const message = renderTrailers(`merge ${id}`, `${id} canonical spec`, {
    feature: id,
    tasks: [`T-${id}`],
    requirements: [`R-${id}`],
    checksPassed: "pass",
    harnessVersion: "0.0.0",
  });
  git.ok(["merge", "--no-ff", "-m", message, branch]);
  return git.revParse("HEAD");
}

/**
 * Named test double: runs each command on the host through the tier provider contract, so the regression gate can run
 * the fixture feature tests. It is not a sandbox. Containment is tested in the sandbox package.
 */
export function hostCommandTestSelector(): SandboxTierSelector {
  const provider: SandboxTierProvider = {
    tier: "D",
    capabilities: { fileWritesEnforced: true, secretReadsDenied: false, networkEnforced: true, requiresAdmin: false },
    async probe() {
      return { tier: "D", available: true, requiresAdmin: false, capabilities: this.capabilities };
    },
    async acquireWarmInstance(spec) {
      return { id: `double-${spec.attemptId}`, tier: "D", worktreePath: spec.worktreePath, tempPath: spec.tempPath };
    },
    async executeCommand(instance, command) {
      const shell = process.platform === "win32" && /.(cmd|bat)$/i.test(command.executable);
      const result = spawnSync(command.executable, [...command.args], {
        cwd: instance.worktreePath,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        shell,
        timeout: command.timeoutMs,
        windowsHide: true,
      });
      const timedOut = result.error !== undefined && (result.error as NodeJS.ErrnoException).code === "ETIMEDOUT";
      return { exitCode: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "", timedOut };
    },
    async spawnWrappedProcess() {
      throw new Error("the host command double does not spawn wrapped processes");
    },
    async disposeInstance() {},
  };
  return new SandboxTierSelector({ providers: { tierD: provider }, settings: { pinTierDForLinuxParity: false } });
}

export function engineFor(root: string, repo: string, beforeCas?: (info: { newSha: string; oldSha: string }) => void): FeatureUndoEngine {
  return new FeatureUndoEngine({
    repo,
    stateFile: path.join(root, "state.db"),
    now: () => Date.parse("2026-11-22T00:00:00.000Z"),
    isolation: hostCommandTestSelector(),
    ...(beforeCas ? { beforeCas } : {}),
  });
}

export function show(git: GitRepo, spec: string): string {
  const result = git.run(["show", spec]);
  return result.status === 0 ? result.stdout : "";
}

export function passingTest(id: string): string {
  return `process.stdout.write(${JSON.stringify(id)} + "\\n");\n`;
}


/** Removes every temporary repository this file created. Call from afterAll. */
export function cleanupRoots(): void {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
}

