import { execFile } from "node:child_process";
import fs, { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { repoProfile } from "@ef-harness/brownfield";
import { resolveGitBinary, scrubGitEnv } from "@ef-harness/git-engine";
import type { BaselineReport, BaselineTestHealthPort, CommandRunner } from "@ef-harness/planner";
import { createIsolatedCopy } from "./isolated-copy.js";

const execFileAsync = promisify(execFile);

export interface RepoBaselineRunnerOptions {
  readonly commands: CommandRunner;
  readonly profile: repoProfile.RepoProfile;
  /** Parent directory for isolated copies. Must be outside the user's repository. Defaults to the OS temp directory. */
  readonly copyParentDir?: string;
  /** Per-command time limit. A real repo build takes far longer than a smoke test. */
  readonly timeoutMs?: number;
}

const KINDS = ["typecheck", "build", "lint", "test"] as const;
type Kind = (typeof KINDS)[number];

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

/** Git's internal folders: never part of what the copy measures. */
function isInternalPath(relPath: string): boolean {
  return relPath === ".git" || relPath.startsWith(".git/") || relPath === ".ef-harness" || relPath.startsWith(".ef-harness/");
}

/**
 * Copies the user's uncommitted edits (modified, added, deleted, renamed, untracked files) from the user's checkout into
 * the isolated copy, so the copy measures what the person has now. Reads the checkout only: `git status` runs with
 * optional locks off, so it cannot refresh the checkout's .git/index.
 */
async function overlayWorkingTreeEdits(sourceRepo: string, copyRoot: string): Promise<void> {
  const gitBinary = (await resolveGitBinary()).gitPath;
  const { stdout } = await execFileAsync(
    gitBinary,
    ["-C", sourceRepo, "--no-optional-locks", "status", "--porcelain=v1", "-z", "-uall"],
    {
      shell: false,
      windowsHide: true,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      env: { ...scrubGitEnv(process.env), GIT_OPTIONAL_LOCKS: "0" },
    },
  );
  const parts = stdout.split("\0");
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i] ?? "";
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const rel = entry.slice(3);
    // A rename or copy is followed by its original path as its own entry. The original is gone from the checkout,
    // so it must also go from the copy, which was checked out from HEAD and still has it.
    const isRenameOrCopy = code.includes("R") || code.includes("C");
    const origRel = isRenameOrCopy ? (parts[i + 1] ?? "") : "";
    if (isRenameOrCopy) i += 1;
    if (code.includes("R") && origRel && !isInternalPath(origRel)) {
      await fsp.rm(path.join(copyRoot, origRel), { recursive: true, force: true });
    }
    if (!rel || isInternalPath(rel)) continue;
    const src = path.join(sourceRepo, rel);
    const dst = path.join(copyRoot, rel);
    const stat = await fsp.lstat(src).catch(() => null);
    if (stat?.isFile()) {
      await fsp.mkdir(path.dirname(dst), { recursive: true });
      await fsp.copyFile(src, dst);
    } else if (stat === null) {
      await fsp.rm(dst, { recursive: true, force: true });
    }
  }
}

/**
 * Gate 0 for an existing repo: runs the repo's own typecheck, build, lint and test scripts instead
 * of the greenfield scaffold scripts that no user repo has. A script that already failed on the
 * baseline commit is pre-existing (quarantined, never blocking). Lint never blocks. A script that
 * failed only now is a regression and fails the gate.
 *
 * The user's checkout is never written: scripts run in an isolated clone (with the user's uncommitted edits
 * overlaid, and its installed dependencies copied in), and the baseline is measured in a separate clean clone.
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
    const checkoutHasDependencies = fs.existsSync(path.join(repoPath, "node_modules"));
    if (declaresDependencies && !checkoutHasDependencies) {
      return {
        results: [],
        skipped: planned.map((item) => ({
          id: item.kind,
          reason: "dependencies are not installed in this checkout, so the script cannot run yet",
        })),
      };
    }

    const parentDir = this.options.copyParentDir ?? os.tmpdir();
    const copy = await createIsolatedCopy({ sourceRepo: repoPath, commitSha: "HEAD", parentDir });
    const results: BaselineReport["results"][number][] = [];
    try {
      await overlayWorkingTreeEdits(repoPath, copy.path);
      // The copy is checked out from HEAD, so the installed dependencies are not in it. They are copied in (a read of
      // the checkout) so the scripts can run; the scripts then run in the copy only.
      if (checkoutHasDependencies) {
        await fsp.cp(path.join(repoPath, "node_modules"), path.join(copy.path, "node_modules"), { recursive: true });
      }
      for (const item of planned) {
        const outcome = await this.options.commands.run(
          { id: item.kind, display: item.display, argv: item.argv, timeoutMs: this.options.timeoutMs ?? 300_000 },
          copy.path,
        );
        if (outcome.exitCode === 0) {
          results.push({ id: item.kind, status: "pass", preExisting: false });
          continue;
        }
        if (item.kind === "lint") {
          results.push({ id: item.kind, status: "fail", preExisting: false, advisory: true });
          continue;
        }
        const failedBefore = await this.failedOnBaseline(repoPath, item, parentDir);
        results.push({ id: item.kind, status: "fail", preExisting: failedBefore });
      }
      return { results };
    } finally {
      await copy.dispose();
    }
  }

  /** Runs the same script on a clean isolated copy of the baseline commit. No baseline means not proven. */
  private async failedOnBaseline(
    repoPath: string,
    item: { kind: Kind; argv: readonly string[]; display: string },
    parentDir: string,
  ): Promise<boolean> {
    const baseline = this.options.profile.baselineCommit;
    if (baseline === null) return false;
    // The clean baseline copy has no installed dependencies. A failure there would say nothing about the baseline when
    // the checkout has dependencies the copy lacks, so it is not treated as pre-existing.
    if (fs.existsSync(path.join(repoPath, "node_modules"))) return false;
    let baselineCopy: Awaited<ReturnType<typeof createIsolatedCopy>> | null = null;
    try {
      baselineCopy = await createIsolatedCopy({ sourceRepo: repoPath, commitSha: baseline, parentDir });
      const outcome = await this.options.commands.run(
        { id: `${item.kind}-baseline`, display: item.display, argv: item.argv, timeoutMs: this.options.timeoutMs ?? 300_000 },
        baselineCopy.path,
      );
      return outcome.exitCode !== 0;
    } catch {
      return false;
    } finally {
      await baselineCopy?.dispose();
    }
  }
}
