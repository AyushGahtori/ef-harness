import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { l0Scan, repoProfile, testHealth } from "@ef-harness/brownfield";
import type { ProjectStateDb } from "@ef-harness/db";
import { WorktreeSlotPool, createProcessGitRunner } from "@ef-harness/git-engine";
import { HarnessRunEngine, createHostSandboxSelector } from "@ef-harness/sandbox";

/** What the service keeps of one baseline test-health run. */
export interface BaselineTestHealthSummary {
  readonly baselineCommit: string;
  readonly buildBlocked: boolean;
  readonly passingCount: number;
  readonly knownFailingCount: number;
  readonly baselineFlakyCount: number;
  readonly characterizationSuggested: boolean;
  readonly fromCache: boolean;
  readonly commands: readonly { readonly id: string; readonly exitCode: number }[];
  readonly quarantineSummary: string;
}

/** The run could not happen (not a failure of the repo). `reason` is shown to the user. */
export interface BaselineTestHealthSkipped {
  readonly skipped: string;
}

export interface BrownfieldTestHealthPort {
  run(input: {
    readonly repoRoot: string;
    readonly baselineCommit: string;
  }): Promise<BaselineTestHealthSummary | BaselineTestHealthSkipped>;
}

export function isSkipped(value: BaselineTestHealthSummary | BaselineTestHealthSkipped): value is BaselineTestHealthSkipped {
  return "skipped" in value;
}

function declaresDependencies(repoRoot: string): boolean {
  try {
    const json = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return Object.keys(json.dependencies ?? {}).length + Object.keys(json.devDependencies ?? {}).length > 0;
  } catch {
    return false;
  }
}

/** The known-failing list lives in `state.db` (`quarantined_tests`), next to the rest of the project. */
export class StateQuarantinedTestsStore implements testHealth.QuarantinedTestsStorePort {
  constructor(private readonly stateDb: ProjectStateDb) {}

  async replaceAll(rows: readonly testHealth.QuarantinedTestRow[]): Promise<void> {
    const writer = this.stateDb.writer;
    writer.exec("BEGIN IMMEDIATE");
    try {
      writer.run("DELETE FROM quarantined_tests");
      for (const row of rows) {
        writer.run(
          `INSERT INTO quarantined_tests (test_id, file_path, error_fingerprint, baseline_commit_sha, classification)
           VALUES (?, ?, ?, ?, ?)`,
          [row.testId, row.filePath, row.errorFingerprint, row.baselineCommitSha, row.classification],
        );
      }
      writer.exec("COMMIT");
    } catch (error) {
      writer.exec("ROLLBACK");
      throw error;
    }
  }

  async listAll(): Promise<readonly testHealth.QuarantinedTestRow[]> {
    const rows = this.stateDb.writer.all(
      "SELECT test_id, file_path, error_fingerprint, baseline_commit_sha, classification FROM quarantined_tests ORDER BY test_id",
    ) as Array<{
      test_id: string;
      file_path: string | null;
      error_fingerprint: string | null;
      baseline_commit_sha: string;
      classification: "known_failing" | "baseline_flaky";
    }>;
    return rows.map((row) => ({
      testId: row.test_id,
      filePath: row.file_path,
      errorFingerprint: row.error_fingerprint,
      baselineCommitSha: row.baseline_commit_sha,
      classification: row.classification,
    }));
  }
}

/** Reads a checkout through plain git and the filesystem. */
export function createWorktreeInspector(runner: l0Scan.MinGitCommandRunner): testHealth.GitWorktreeInspectorPort {
  return {
    async statusPorcelain(root) {
      const result = runner.run(["status", "--porcelain", "-uall"], root);
      if (result.exitCode !== 0) return [];
      return result.stdout
        .split(/\r?\n/)
        .filter((line) => line.length > 3)
        .map((line) => testHealth.parseGitPorcelainLine(line))
        .filter((line): line is testHealth.GitStatusLine => line !== null);
    },
    async resolveHead(root) {
      const result = runner.run(["rev-parse", "HEAD"], root);
      return result.stdout.trim();
    },
    async hashFile(root, relativePath) {
      try {
        return createHash("sha256").update(fs.readFileSync(path.join(root, relativePath))).digest("hex");
      } catch {
        return null;
      }
    },
  };
}

export interface BaselineTestHealthWiring {
  readonly projectId: string;
  readonly stateDb: ProjectStateDb;
  readonly workspaceDir: string;
  /** Where isolated baseline checkouts are created. */
  readonly worktreeRoot: string;
  readonly scanner: l0Scan.BrownfieldL0RepoScanner;
  /** Test seams. Production leaves these out: a real worktree pool and the sandboxed run engine. */
  readonly worktrees?: testHealth.WorktreeSlotPoolPort;
  readonly harness?: testHealth.HarnessRunEnginePort;
  readonly git?: l0Scan.MinGitCommandRunner;
  /**
   * True once the isolated checkout gets its dependencies installed before the scripts run. Until
   * then a repo that declares dependencies is skipped: its scripts would fail in a bare checkout,
   * and a baseline that merely lacks `node_modules` must not read as a broken build.
   */
  readonly dependenciesProvisioned?: boolean;
}

/**
 * Baseline test health through the harness's own machinery: an isolated checkout of the baseline
 * commit from the worktree pool, the repo's scripts run in the sandboxed run engine, failing tests
 * classified known-failing or flaky, and the known-failing list stored in `state.db`.
 */
export function createBaselineTestHealthPort(wiring: BaselineTestHealthWiring): BrownfieldTestHealthPort {
  return {
    async run(input) {
      if (wiring.dependenciesProvisioned !== true && declaresDependencies(input.repoRoot)) {
        return {
          skipped:
            "the repo declares dependencies and a bare checkout of the baseline has none installed, so its scripts cannot run there yet",
        };
      }
      let engine: HarnessRunEngine | null = null;
      try {
        const runner = wiring.git ?? l0Scan.createMinGitRepoInspector().runner;
        let harness = wiring.harness;
        if (!harness) {
          // Isolation stays on: a repo's own scripts never run unsandboxed from here.
          const artifactRoot = path.join(path.dirname(wiring.worktreeRoot), "brownfield-artifacts");
          fs.mkdirSync(artifactRoot, { recursive: true });
          engine = new HarnessRunEngine({
            telemetryDbPath: path.join(artifactRoot, "telemetry.db"),
            artifactRoot,
            isolation: createHostSandboxSelector({ settings: { runUnsandboxed: false, pinTierDForLinuxParity: false } }),
          });
          harness = testHealth.adaptHarnessRunEngine(engine);
        }
        const worktrees =
          wiring.worktrees ??
          testHealth.adaptWorktreeSlotPool({
            pool: new WorktreeSlotPool({ wtRoot: wiring.worktreeRoot, git: createProcessGitRunner() }),
            projectId: wiring.projectId,
            mainRepoPath: wiring.workspaceDir,
            taskId: "brownfield-baseline",
          });
        const runnerInstance = new testHealth.BaselineTestHealthRunner({
          worktrees,
          harness,
          git: createWorktreeInspector(runner),
          l0Scanner: testHealth.adaptL0ScriptDetector(wiring.scanner),
          healthStore: new testHealth.InMemoryBaselineTestHealthStore(),
          quarantineStore: new StateQuarantinedTestsStore(wiring.stateDb),
        });
        const outcome = await runnerInstance.run({ repoRoot: wiring.workspaceDir, baselineCommitSha: input.baselineCommit });
        const receipt = outcome.receipt;
        return {
          baselineCommit: input.baselineCommit,
          buildBlocked: receipt.buildBlocked,
          passingCount: receipt.passingCount,
          knownFailingCount: receipt.knownFailingCount,
          baselineFlakyCount: receipt.baselineFlakyCount,
          characterizationSuggested: receipt.characterizationPhaseSuggested,
          fromCache: outcome.fromCache,
          commands: receipt.commands.map((command) => ({ id: command.commandId, exitCode: command.exitCode })),
          quarantineSummary: receipt.quarantineSummary,
        };
      } finally {
        engine?.close();
      }
    },
  };
}

/** True when the baseline is known good: the build runs and nothing fails. */
export function isBaselineGreen(summary: BaselineTestHealthSummary): boolean {
  return !summary.buildBlocked && summary.knownFailingCount === 0 && summary.baselineFlakyCount === 0;
}

export function withBaselineGreen(profile: repoProfile.RepoProfile, green: boolean): repoProfile.RepoProfile {
  return { ...profile, capabilities: { ...profile.capabilities, baselineGreen: green } };
}
