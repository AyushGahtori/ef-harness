import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { computeCombinationRiskRoute } from "./dag-synthesizer.js";
import type {
  CombinationTaskSpec,
  DirtyPatchRecord,
  ScoutDossier,
} from "./types.js";

export type GovernorPressureLevel = "GREEN" | "YELLOW" | "ORANGE" | "RED";

export interface ScoutPrefetchInput {
  readonly tasks: readonly CombinationTaskSpec[];
  readonly currentIndex: number;
  readonly windowSize?: number;
  readonly headSha: string;
  readonly pressure: GovernorPressureLevel;
  readonly patchesById?: ReadonlyMap<string, DirtyPatchRecord>;
  readonly readFileAtHead?: (relPath: string) => string | null;
}

export class PrepScoutLookaheadPool {
  private readonly cache = new Map<string, ScoutDossier>();

  computeWatchedDigest(
    watchedFiles: readonly string[],
    headSha: string,
    readFile?: (relPath: string) => string | null,
  ): string {
    const h = createHash("sha256");
    h.update(headSha, "utf8");
    for (const f of [...watchedFiles].sort()) {
      h.update(`\0${f}\0`, "utf8");
      const content = readFile ? readFile(f) : null;
      if (content !== null) {
        h.update(content, "utf8");
      }
    }
    return h.digest("hex");
  }

  prefetch(input: ScoutPrefetchInput): readonly ScoutDossier[] {
    if (input.pressure === "ORANGE" || input.pressure === "RED") {
      return [];
    }
    const windowSize = input.windowSize ?? 5;
    const lookahead = input.tasks.slice(input.currentIndex + 1, input.currentIndex + 1 + windowSize);
    const created: ScoutDossier[] = [];

    for (const task of lookahead) {
      const existing = this.cache.get(task.id);
      if (existing && !existing.stale && existing.scoutedAtHeadSha === input.headSha) {
        created.push(existing);
        continue;
      }

      const watchedSet = new Set<string>(task.sharedFiles);
      for (const u of task.unitBranches) {
        for (const r of u.ownedRoots) watchedSet.add(r);
      }
      const watchedFiles = [...watchedSet].sort();
      const digest = this.computeWatchedDigest(watchedFiles, input.headSha, input.readFileAtHead);

      const collidingPatches: string[] = [];
      for (const u of task.unitBranches) {
        for (const pid of u.dirtyPatchIds) {
          const patch = input.patchesById?.get(pid);
          if (patch && patch.untrackedFiles.some((uf) => watchedSet.has(uf))) {
            collidingPatches.push(pid);
          }
        }
      }

      const dossier: ScoutDossier = {
        taskCode: task.id,
        scoutedAtHeadSha: input.headSha,
        watchedFiles,
        watchedFilesDigest: digest,
        diffSummary: task.unitBranches.map((u) => `${u.branch} (${u.mergeAction})`),
        collidingPatches,
        stale: false,
        createdAt: Date.now(),
      };
      this.cache.set(task.id, dossier);
      created.push(dossier);
    }

    return created;
  }

  getDossier(taskCode: string): ScoutDossier | undefined {
    return this.cache.get(taskCode);
  }

  invalidateOnCommit(changedFiles: readonly string[], newHeadSha: string): readonly string[] {
    const changedSet = new Set(changedFiles.map((f) => f.replace(/\\/g, "/")));
    const invalidated: string[] = [];

    for (const [taskCode, dossier] of this.cache) {
      const intersects = dossier.watchedFiles.some((wf) => changedSet.has(wf.replace(/\\/g, "/")));
      if (intersects) {
        this.cache.set(taskCode, {
          ...dossier,
          stale: true,
        });
        invalidated.push(taskCode);
      } else {
        this.cache.set(taskCode, {
          ...dossier,
          scoutedAtHeadSha: newHeadSha,
        });
      }
    }
    return invalidated;
  }
}

export interface TaskAttemptContext {
  readonly task: CombinationTaskSpec;
  readonly attemptNumber: number;
  readonly modelTier: "pro" | "std";
  readonly scoutDossier?: ScoutDossier;
  readonly previousError?: string;
}

export interface TaskAttemptResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly changedFiles?: readonly string[];
  readonly llmTokensConsumed?: number;
}

export interface WaveOrchestratorDeps {
  readonly repoRoot: string;
  readonly integrationBranch?: string;
  readonly gitBinary?: string;
  readonly patchesById?: ReadonlyMap<string, DirtyPatchRecord>;
  readonly verifyPreFlightHead?: (expectedSha: string) => Promise<{ readonly ok: boolean; readonly actualSha: string; readonly reason?: string }>;
  readonly runRepairAgent: (ctx: TaskAttemptContext) => Promise<TaskAttemptResult>;
  readonly runInnerVerify?: (task: CombinationTaskSpec) => Promise<{ readonly ok: boolean; readonly error?: string }>;
  readonly onTaskCommitted?: (event: {
    readonly task: CombinationTaskSpec;
    readonly commitSha: string;
    readonly modelTier: "pro" | "std";
    readonly attempts: number;
    readonly llmTokensConsumed: number;
  }) => Promise<void> | void;
  readonly onBlocked?: (event: {
    readonly task: CombinationTaskSpec;
    readonly reason: string;
    readonly attempts: number;
  }) => Promise<void> | void;
}

export interface OrchestratorTaskOutcome {
  readonly taskCode: string;
  readonly status: "done" | "blocked";
  readonly modelTierUsed: "pro" | "std";
  readonly attempts: number;
  readonly commitSha?: string;
  readonly reason?: string;
}

function runGitExec(gitBin: string, cwd: string, args: readonly string[]): { status: number; stdout: string; stderr: string } {
  const res = spawnSync(
    gitBin,
    ["-C", cwd, "-c", "core.autocrlf=false", "-c", "user.name=EF Combination", "-c", "user.email=combo@ef-harness.local", ...args],
    {
      encoding: "utf8",
      windowsHide: true,
      shell: false,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", EF_HARNESS_MAINTAINER: "1" },
    },
  );
  return { status: res.status ?? 1, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

export class WaveCombinationOrchestrator {
  private activeWriterTaskId: string | null = null;
  readonly scoutPool = new PrepScoutLookaheadPool();

  constructor(private readonly deps: WaveOrchestratorDeps) {}

  async executeTask(
    task: CombinationTaskSpec,
    expectedHeadSha: string,
  ): Promise<OrchestratorTaskOutcome> {
    if (this.activeWriterTaskId !== null) {
      throw new Error(
        `Serial-write lock violation: ${this.activeWriterTaskId} is active; cannot start ${task.id}`,
      );
    }
    this.activeWriterTaskId = task.id;
    const gitBin = this.deps.gitBinary ?? "git";

    try {
      if (this.deps.verifyPreFlightHead) {
        const leaseCheck = await this.deps.verifyPreFlightHead(expectedHeadSha);
        if (!leaseCheck.ok) {
          const reason = leaseCheck.reason ?? `HEAD drift: expected ${expectedHeadSha}, got ${leaseCheck.actualSha}`;
          await this.deps.onBlocked?.({ task, reason, attempts: 0 });
          return { taskCode: task.id, status: "blocked", modelTierUsed: task.riskTier, attempts: 0, reason };
        }
      }

      for (const u of task.unitBranches) {
        if (u.mergeAction === "merge_no_ff") {
          const mergeRes = runGitExec(gitBin, this.deps.repoRoot, [
            "merge",
            "--no-ff",
            "--no-edit",
            u.branch,
            "-m",
            `integrate: Task ${u.taskNum} ${u.branch}`,
          ]);
          if (mergeRes.status !== 0 && !mergeRes.stderr.includes("CONFLICT") && !mergeRes.stdout.includes("CONFLICT")) {
            const reason = `git merge --no-ff ${u.branch} failed: ${mergeRes.stderr || mergeRes.stdout}`;
            await this.deps.onBlocked?.({ task, reason, attempts: 0 });
            return { taskCode: task.id, status: "blocked", modelTierUsed: task.riskTier, attempts: 0, reason };
          }
        }

        for (const pid of u.dirtyPatchIds) {
          const patch = this.deps.patchesById?.get(pid);
          if (!patch || !patch.patchPath || !fs.existsSync(patch.patchPath)) continue;
          const checkRes = runGitExec(gitBin, this.deps.repoRoot, ["apply", "--check", patch.patchPath]);
          if (checkRes.status !== 0) {
            const reason = `git apply --check failed for patch ${pid}: ${checkRes.stderr}`;
            await this.deps.onBlocked?.({ task, reason, attempts: 0 });
            return { taskCode: task.id, status: "blocked", modelTierUsed: task.riskTier, attempts: 0, reason };
          }
          const applyRes = runGitExec(gitBin, this.deps.repoRoot, ["apply", patch.patchPath]);
          if (applyRes.status !== 0) {
            const reason = `git apply failed for patch ${pid}: ${applyRes.stderr}`;
            await this.deps.onBlocked?.({ task, reason, attempts: 0 });
            return { taskCode: task.id, status: "blocked", modelTierUsed: task.riskTier, attempts: 0, reason };
          }
        }
      }

      let currentTier: "pro" | "std" = computeCombinationRiskRoute(task).route;
      let lastError: string | undefined;
      let attempts = 0;
      let totalTokens = 0;
      const maxAttempts = currentTier === "std" ? 3 : 2;

      for (let i = 1; i <= maxAttempts; i += 1) {
        attempts = i;
        if (i === 3 && currentTier === "std") {
          currentTier = "pro";
        }
        const dossier = this.scoutPool.getDossier(task.id);
        const attemptRes = await this.deps.runRepairAgent({
          task,
          attemptNumber: i,
          modelTier: currentTier,
          ...(dossier && !dossier.stale ? { scoutDossier: dossier } : {}),
          ...(lastError !== undefined ? { previousError: lastError } : {}),
        });
        totalTokens += attemptRes.llmTokensConsumed ?? 0;

        if (!attemptRes.ok) {
          lastError = attemptRes.error ?? "repair_agent_failed";
          continue;
        }

        if (this.deps.runInnerVerify) {
          const verifyRes = await this.deps.runInnerVerify(task);
          if (!verifyRes.ok) {
            lastError = verifyRes.error ?? "inner_verify_failed";
            continue;
          }
        }

        const headRes = runGitExec(gitBin, this.deps.repoRoot, ["rev-parse", "HEAD"]);
        const newHeadSha = headRes.stdout.trim();
        this.scoutPool.invalidateOnCommit(attemptRes.changedFiles ?? task.sharedFiles, newHeadSha);

        await this.deps.onTaskCommitted?.({
          task,
          commitSha: newHeadSha,
          modelTier: currentTier,
          attempts,
          llmTokensConsumed: totalTokens,
        });

        return {
          taskCode: task.id,
          status: "done",
          modelTierUsed: currentTier,
          attempts,
          commitSha: newHeadSha,
        };
      }

      const reason = lastError ?? "exceeded_retry_escalation_ladder";
      await this.deps.onBlocked?.({ task, reason, attempts });
      return {
        taskCode: task.id,
        status: "blocked",
        modelTierUsed: currentTier,
        attempts,
        reason,
      };
    } finally {
      this.activeWriterTaskId = null;
    }
  }
}

export interface RecoveryCheckInput {
  readonly repoRoot: string;
  readonly integrationBranch: string;
  readonly lastDoneCommitSha: string | null;
  readonly nextTaskCode: string | null;
  readonly gitBinary?: string;
}

export interface RecoveryCheckResult {
  readonly action: "resume_next" | "wip_snapshotted_and_reset" | "nothing_pending";
  readonly headSha: string;
  readonly wipBranchCreated?: string;
  readonly nextTaskCode: string | null;
}

export class CombinationRecoveryService {
  recover(input: RecoveryCheckInput): RecoveryCheckResult {
    if (!input.nextTaskCode) {
      const head = runGitExec(input.gitBinary ?? "git", input.repoRoot, ["rev-parse", input.integrationBranch]).stdout.trim();
      return { action: "nothing_pending", headSha: head, nextTaskCode: null };
    }

    const gitBin = input.gitBinary ?? "git";
    const headRes = runGitExec(gitBin, input.repoRoot, ["rev-parse", "HEAD"]);
    const headSha = headRes.stdout.trim();
    const statusRes = runGitExec(gitBin, input.repoRoot, ["status", "--porcelain=v1"]);
    const isDirty = statusRes.stdout.trim().length > 0;

    if (!isDirty && (!input.lastDoneCommitSha || headSha === input.lastDoneCommitSha)) {
      return {
        action: "resume_next",
        headSha,
        nextTaskCode: input.nextTaskCode,
      };
    }

    const wipBranch = `harness/${input.nextTaskCode.toLowerCase()}-wip`;
    if (isDirty) {
      runGitExec(gitBin, input.repoRoot, ["branch", "-f", wipBranch, "HEAD"]);
    }

    if (input.lastDoneCommitSha) {
      runGitExec(gitBin, input.repoRoot, ["reset", "--hard", input.lastDoneCommitSha]);
      runGitExec(gitBin, input.repoRoot, ["clean", "-fd"]);
    }

    const restoredHead = runGitExec(gitBin, input.repoRoot, ["rev-parse", "HEAD"]).stdout.trim();
    return {
      action: "wip_snapshotted_and_reset",
      headSha: restoredHead,
      ...(isDirty ? { wipBranchCreated: wipBranch } : {}),
      nextTaskCode: input.nextTaskCode,
    };
  }
}
