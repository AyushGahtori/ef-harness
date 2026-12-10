import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { l0Scan, repoProfile, testHealth } from "@ef-harness/brownfield";
import type { ProjectStateDb } from "@ef-harness/db";
import { resolveGitBinary } from "@ef-harness/git-engine";
import {
  ATTEMPT_ROOT_SENTINEL,
  HarnessRunEngine,
  attemptLayout,
  checkoutAttemptFolder,
  createHostSandboxSelector,
  disposeAttemptFolder,
} from "@ef-harness/sandbox";
import { runGitNoShell } from "./isolated-copy.js";

/**
 * The isolated baseline copies live under `root`, an app-owned folder under the project profile. The sandbox refuses to
 * prepare an attempt folder under a root the app did not create (no sentinel), so the app creates the root and writes the
 * same sentinel the sandbox checks. User repositories are never touched.
 */
export function ensureBrownfieldAttemptRoot(root: string): void {
  fs.mkdirSync(root, { recursive: true });
  try {
    fs.writeFileSync(path.join(root, ATTEMPT_ROOT_SENTINEL), "ef-harness attempt root: created by the app\n", { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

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
    readonly signal?: AbortSignal | undefined;
  }): Promise<BaselineTestHealthSummary | BaselineTestHealthSkipped>;
}

function createAbortError(): Error {
  const error = new Error("brownfield pass cancelled");
  error.name = "AbortError";
  return error;
}

export function isSkipped(value: BaselineTestHealthSummary | BaselineTestHealthSkipped): value is BaselineTestHealthSkipped {
  return "skipped" in value;
}

/**
 * The baseline runs inside a scrubbed sandbox. `node` on `PATH` is often missing there (`spawnSync node ENOENT`),
 * so a repo script of `node --test` never sees the known failure. Use the Node binary that is already running the
 * daemon, and ask it for TAP, which is the reporter the baseline parser reads.
 */
export function resolveBaselineCommand(argv: readonly string[], nodePath: string = process.execPath): string[] {
  const head = argv[0];
  if (head === undefined || nodePath.length === 0) return [...argv];
  const base = head.replace(/^.*[\\/]/, "").toLowerCase().replace(/\.exe$/i, "");
  if (base !== "node") return [...argv];
  const rest = argv.slice(1);
  const resolved = [nodePath, ...rest];
  if (rest[0] === "--test" && !rest.some((arg) => arg === "--test-reporter" || arg.startsWith("--test-reporter="))) {
    return [...resolved, "--test-reporter=tap"];
  }
  return resolved;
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
      const result = runner.run(["--no-optional-locks", "status", "--porcelain", "-uall"], root);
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
      if (input.signal?.aborted) throw createAbortError();
      if (wiring.dependenciesProvisioned !== true && declaresDependencies(input.repoRoot)) {
        return {
          skipped:
            "the repo declares dependencies and a bare checkout of the baseline has none installed, so its scripts cannot run there yet",
        };
      }
      let engine: HarnessRunEngine | null = null;
      // The baseline is measured in an isolated copy outside the user's repository (Vision section 3: the checkout is
      // never touched). The copy is a clone of the user's repo: it reads the repo and writes nothing into its .git.
      // Each slot is a sealed attempt folder (checkoutAttemptFolder): the sandbox's Tier C provider only runs in a folder
      // the app sealed, so a plain clone is refused with attempt_folder_not_sealed.
      const activeSlots = new Map<string, { root: string; attemptId: string; tempPath: string | null }>();
      const isolatedWorktrees: testHealth.WorktreeSlotPoolPort = {
        async checkoutIsolated(baselineCommitSha) {
          if (input.signal?.aborted) throw createAbortError();
          const slotId = `brownfield-copy-${randomUUID()}`;
          const attemptId = `bf-${randomUUID().replace(/-/g, "").slice(0, 16)}`;
          ensureBrownfieldAttemptRoot(wiring.worktreeRoot);
          const sealed = await checkoutAttemptFolder({
            attemptRoot: wiring.worktreeRoot,
            attemptId,
            fill: async (worktreePath: string) => {
              if (input.signal?.aborted) throw createAbortError();
              const gitBinary = (await resolveGitBinary()).gitPath;
              await runGitNoShell(
                gitBinary,
                ["-c", "core.longpaths=true", "clone", "--no-hardlinks", "--no-checkout", "--", wiring.workspaceDir, worktreePath],
                undefined,
                input.signal,
              );
              await runGitNoShell(
                gitBinary,
                ["-c", "core.longpaths=true", "-C", worktreePath, "checkout", "--detach", baselineCommitSha],
                worktreePath,
                input.signal,
              );
            },
          });
          activeSlots.set(slotId, { root: wiring.worktreeRoot, attemptId, tempPath: sealed.tempPath });
          return { slotId, rootPath: sealed.worktreePath };
        },
        async release(slotId) {
          const slot = activeSlots.get(slotId);
          if (!slot) return;
          activeSlots.delete(slotId);
          disposeAttemptFolder(attemptLayout(slot.root, slot.attemptId));
        },
      };
      try {
        const runner = wiring.git ?? l0Scan.createMinGitRepoInspector().runner;
        let baseHarness = wiring.harness;
        if (!baseHarness) {
          // Isolation stays on: a repo's own scripts never run unsandboxed from here.
          const artifactRoot = path.join(path.dirname(wiring.worktreeRoot), "brownfield-artifacts");
          fs.mkdirSync(artifactRoot, { recursive: true });
          engine = new HarnessRunEngine({
            telemetryDbPath: path.join(artifactRoot, "telemetry.db"),
            artifactRoot,
            isolation: createHostSandboxSelector({ settings: { pinTierDForLinuxParity: false } }),
          });
          // The adapter does not pass the sealed temp folder, which the sandbox requires for a sealed slot, so the port
          // calls the engine itself with the temp path the slot was sealed with.
          const sealedEngine = engine;
          baseHarness = {
            async runInSandbox(slot, argv) {
              const started = Date.now();
              const tempPath = activeSlots.get(slot.slotId)?.tempPath ?? null;
              const result = await sealedEngine.executeSandboxedCommand({
                attemptId: slot.slotId,
                worktreePath: slot.rootPath,
                command: resolveBaselineCommand(argv),
                ...(tempPath ? { attemptTempDir: tempPath } : {}),
              });
              return {
                exitCode: result.exitCode,
                stdout: result.stdoutSummary,
                stderr: result.stderrSummary,
                durationMs: result.durationMs || Date.now() - started,
              };
            },
          };
        }
        const resolvedHarness: testHealth.HarnessRunEnginePort = baseHarness;
        const harness: testHealth.HarnessRunEnginePort = {
          async runInSandbox(slot, argv, options) {
            if (input.signal?.aborted) throw createAbortError();
            return resolvedHarness.runInSandbox(slot, argv, options);
          },
        };
        const baseQuarantineStore = new StateQuarantinedTestsStore(wiring.stateDb);
        const quarantineStore: testHealth.QuarantinedTestsStorePort = {
          async replaceAll(rows) {
            if (input.signal?.aborted) return;
            await baseQuarantineStore.replaceAll(rows);
          },
          listAll: () => baseQuarantineStore.listAll(),
        };
        const worktrees = wiring.worktrees ?? isolatedWorktrees;
        const runnerInstance = new testHealth.BaselineTestHealthRunner({
          worktrees,
          harness,
          git: createWorktreeInspector(runner),
          l0Scanner: testHealth.adaptL0ScriptDetector(wiring.scanner),
          healthStore: new testHealth.InMemoryBaselineTestHealthStore(),
          quarantineStore,
        });
        const outcome = await runnerInstance.run({ repoRoot: wiring.workspaceDir, baselineCommitSha: input.baselineCommit });
        if (input.signal?.aborted) throw createAbortError();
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
        // One copy failing to delete must not skip the others, nor the engine close below.
        for (const [slotId, slot] of activeSlots) {
          activeSlots.delete(slotId);
          try {
            disposeAttemptFolder(attemptLayout(slot.root, slot.attemptId));
          } catch {
            // One slot failing to delete must not skip the others, nor the engine close below.
          }
        }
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
