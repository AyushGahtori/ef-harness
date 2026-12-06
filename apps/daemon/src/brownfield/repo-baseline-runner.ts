import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { repoProfile } from "@ef-harness/brownfield";
import type { BaselineReport, BaselineTestHealthPort, CommandRunner } from "@ef-harness/planner";

type GitRun = (cwd: string, args: readonly string[]) => { readonly status: number | null; readonly stdout: string };

export interface RepoBaselineRunnerOptions {
  readonly commands: CommandRunner;
  readonly profile: repoProfile.RepoProfile;
  /** Overrides the git call. The default shells out to `git`. */
  readonly git?: GitRun;
  /** Per-command time limit. A real repo build takes far longer than a smoke test. */
  readonly timeoutMs?: number;
}

const KINDS = ["typecheck", "build", "lint", "test"] as const;
type Kind = (typeof KINDS)[number];

const defaultGit: GitRun = (cwd, args) => {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true });
  return { status: result.status, stdout: result.stdout ?? "" };
};

function readScripts(repoPath: string): { scripts: Record<string, string>; declaresDependencies: boolean } {
  try {
    const text = fs.readFileSync(path.join(repoPath, "package.json"), "utf8");
    const json = JSON.parse(text) as {
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return {
      scripts: json.scripts ?? {},
      declaresDependencies:
        Object.keys(json.dependencies ?? {}).length + Object.keys(json.devDependencies ?? {}).length > 0,
    };
  } catch {
    return { scripts: {}, declaresDependencies: false };
  }
}

/**
 * Gate 0 for an existing repo: runs the repo's own typecheck, build, lint and test scripts instead
 * of the greenfield scaffold scripts that no user repo has. A script that already failed on the
 * baseline commit is pre-existing (quarantined, never blocking). Lint never blocks. A script that
 * failed only now is a regression and fails the gate.
 */
export class RepoBaselineRunner implements BaselineTestHealthPort {
  constructor(private readonly options: RepoBaselineRunnerOptions) {}

  async run(repoPath: string): Promise<BaselineReport> {
    const { commands } = this.options.profile;
    const { scripts, declaresDependencies } = readScripts(repoPath);
    const planned: { kind: Kind; argv: readonly string[]; display: string }[] = [];
    for (const kind of KINDS) {
      const name = commands[kind];
      if (name === null) continue;
      const argv = repoProfile.scriptArgv(commands, name, scripts[name]);
      planned.push({ kind, argv, display: argv.join(" ") });
    }
    if (planned.length === 0) {
      return { results: [], skipped: [{ id: "baseline", reason: "the repo declares no typecheck, build, lint or test script" }] };
    }
    if (declaresDependencies && !fs.existsSync(path.join(repoPath, "node_modules"))) {
      return {
        results: [],
        skipped: planned.map((item) => ({
          id: item.kind,
          reason: "dependencies are not installed in this isolated worktree, so the script cannot run yet",
        })),
      };
    }

    const results: BaselineReport["results"][number][] = [];
    for (const item of planned) {
      const outcome = await this.options.commands.run(
        { id: item.kind, display: item.display, argv: item.argv, timeoutMs: this.options.timeoutMs ?? 300_000 },
        repoPath,
      );
      if (outcome.exitCode === 0) {
        results.push({ id: item.kind, status: "pass", preExisting: false });
        continue;
      }
      if (item.kind === "lint") {
        results.push({ id: item.kind, status: "fail", preExisting: false, advisory: true });
        continue;
      }
      const failedBefore = await this.failedOnBaseline(repoPath, item);
      results.push({ id: item.kind, status: "fail", preExisting: failedBefore });
    }
    return { results };
  }

  /** Runs the same script on a detached checkout of the baseline commit. No baseline means not proven. */
  private async failedOnBaseline(
    repoPath: string,
    item: { kind: Kind; argv: readonly string[]; display: string },
  ): Promise<boolean> {
    const baseline = this.options.profile.baselineCommit;
    if (baseline === null) return false;
    // A checkout of the baseline commit has no installed dependencies. When this worktree has them,
    // a failure there would say nothing about the baseline, so it is not treated as pre-existing.
    if (fs.existsSync(path.join(repoPath, "node_modules"))) return false;
    const git = this.options.git ?? defaultGit;
    const checkout = fs.mkdtempSync(path.join(os.tmpdir(), "ef-baseline-"));
    fs.rmSync(checkout, { recursive: true, force: true });
    const added = git(repoPath, ["worktree", "add", "--detach", checkout, baseline]);
    if (added.status !== 0) return false;
    try {
      const outcome = await this.options.commands.run(
        { id: `${item.kind}-baseline`, display: item.display, argv: item.argv, timeoutMs: this.options.timeoutMs ?? 300_000 },
        checkout,
      );
      return outcome.exitCode !== 0;
    } finally {
      git(repoPath, ["worktree", "remove", "--force", checkout]);
      git(repoPath, ["worktree", "prune"]);
    }
  }
}
