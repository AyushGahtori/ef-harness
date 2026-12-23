import fs from "node:fs";
import path from "node:path";
import type { CertificationReceipt } from "../combination/types.js";
import { ParallelFeatureBranchManager } from "../feature-branches/branch-manager.js";
import { openFeatureBranchStateDb } from "../feature-branches/state-db.js";
import { verifyFinalAuditCertification } from "../final-audit/phase9-gate.js";
import type { LandingDependencies } from "./contracts.js";
import { DirtyOverlapFourOptionDialog } from "./four-option-dialog.js";
import { readGitInvocationJournal, runGit, runGitOrThrow } from "./git-runner.js";
import { persistLandingReceipt } from "./receipt-store.js";
import { LandingRollbackSafetyPoint } from "./rollback-safety-point.js";
import type { CommitStyleChoice, FourOptionId, PreFlightReport } from "./types.js";
import { SafeLandingPreFlightAnalyzer } from "./pre-flight-analyzer.js";

const DEFAULT_INTEGRATION = "harness/integration";

export interface LandingExecutionInput {
  readonly repoPath: string;
  readonly targetBranch: string;
  readonly harnessIntegrationRef?: string;
  readonly featureSlug?: string;
  readonly commitStyle?: CommitStyleChoice;
  readonly overlapChoice?: FourOptionId;
  readonly requirePhase9Certification?: boolean;
  readonly certificationReceipt?: CertificationReceipt;
}

export interface LandingExecutionResult {
  readonly ok: boolean;
  readonly landedSha?: string;
  readonly safetyRef?: string;
  readonly undoMessage?: string;
  readonly haltedForOverlap?: boolean;
  readonly newBranch?: string;
  readonly receiptId?: string;
  readonly reason?: string;
}

export class ZeroStashLandingExecutor {
  private readonly analyzer: SafeLandingPreFlightAnalyzer;
  private readonly dialog = new DirtyOverlapFourOptionDialog();
  private readonly safety: LandingRollbackSafetyPoint;

  constructor(private readonly deps: LandingDependencies = {}) {
    this.analyzer = new SafeLandingPreFlightAnalyzer(deps);
    this.safety = new LandingRollbackSafetyPoint(deps.dirtySnapshot);
  }

  async execute(input: LandingExecutionInput): Promise<LandingExecutionResult> {
    if (input.requirePhase9Certification || input.certificationReceipt !== undefined) {
      const certCheck = verifyFinalAuditCertification(input.certificationReceipt);
      if (!certCheck.ok) {
        return {
          ok: false,
          reason: `phase9_certification_failed:${certCheck.reasons.join(",")}`,
        };
      }
    }

    const harnessRef = input.harnessIntegrationRef ?? DEFAULT_INTEGRATION;
    const receiptFile = landingReceiptFile(input.repoPath, this.deps.dataDir);
    const report = await this.analyzer.analyze({
      repoPath: input.repoPath,
      targetBranch: input.targetBranch,
      harnessIntegrationRef: harnessRef,
      ...(input.featureSlug !== undefined ? { featureSlug: input.featureSlug } : {}),
    });

    if (report.detachedHead) {
      return this.landOntoNewBranch(input, report, `ef/${input.featureSlug ?? "landing"}`, receiptFile);
    }

    if (report.path === "C") {
      if (!input.overlapChoice) {
        return { ok: false, haltedForOverlap: true, reason: "dirty_overlap_requires_dialog" };
      }
      const resolution = this.dialog.resolveChoice(input.overlapChoice, {
        repoPath: input.repoPath,
        featureSlug: input.featureSlug ?? "landing",
        harnessIntegrationRef: harnessRef,
      });
      if (resolution.action === "cancel" || resolution.action === "halt") {
        return { ok: false, haltedForOverlap: true, reason: input.overlapChoice };
      }
      if (resolution.action === "create_branch" && resolution.branchName) {
        return this.landOntoNewBranch(input, report, resolution.branchName, receiptFile);
      }
    }

    if (report.path === "D") {
      const sync = await this.deps.baseSync?.runIsolatedBaseSync({
        repoPath: input.repoPath,
        targetBranch: input.targetBranch,
        harnessIntegrationRef: harnessRef,
      });
      if (!sync?.ok) {
        return { ok: false, reason: sync?.error ?? "path_d_base_sync_failed" };
      }
      if (this.deps.regressionGate && sync.mergedSha) {
        const gate = await this.deps.regressionGate.runInEphemeralWorktree(input.repoPath, sync.mergedSha);
        if (!gate.green) return { ok: false, reason: "path_d_regression_not_green" };
      }
    }

    if (input.commitStyle === "create_new_branch") {
      return this.landOntoNewBranch(input, report, `ef/${input.featureSlug ?? "landing"}`, receiptFile);
    }

    const busy = folderBusyReason(input);
    if (busy !== null) return { ok: false, reason: busy };

    const safety = await this.safety.writePreLandSafetyPoint({
      repoPath: input.repoPath,
      targetBranch: input.targetBranch,
      headSha: report.headSha,
      dirtyPaths: [...report.dirtyPaths, ...report.untrackedPaths],
    });

    const landedSha = await this.applyLandingToBranch(input, report, harnessRef);
    if (!landedSha) return { ok: false, reason: "landing_apply_failed" };

    const receipt = persistLandingReceipt(
      {
        targetBranch: input.targetBranch,
        preLandSha: report.headSha,
        landedSha,
        safetyRef: safety.safetyRef,
        strategy: report.path,
        overlappingFilesHandled: report.overlappingPaths,
      },
      receiptFile,
    );

    await this.postLandingCleanup(input.repoPath, harnessRef, landedSha);

    return {
      ok: true,
      landedSha,
      safetyRef: safety.safetyRef,
      undoMessage: safety.undoMessage,
      receiptId: receipt.landingId,
    };
  }

  verifyZeroForbiddenGitInvocations(): boolean {
    return readGitInvocationJournal().every((record) => {
      const joined = record.argv.join(" ").toLowerCase();
      return !joined.includes("stash") && !joined.includes("reset --hard") && !joined.includes("checkout -f");
    });
  }

  private async applyLandingToBranch(
    input: LandingExecutionInput,
    report: PreFlightReport,
    harnessRef: string,
  ): Promise<string | null> {
    const branch = runGit({
      cwd: input.repoPath,
      args: ["rev-parse", "--abbrev-ref", "HEAD"],
      developerCheckout: false,
    }).stdout.trim();
    if (branch !== input.targetBranch) return null;
    // A merge commit needs an author; a computer with no git identity still lands.
    const identity =
      runGit({ cwd: input.repoPath, args: ["config", "user.email"], developerCheckout: false }).stdout.trim() === ""
        ? ["-c", "user.name=EF Harness", "-c", "user.email=harness@local.invalid"]
        : [];
    const style = input.commitStyle ?? "keep_feature_commits";
    if (style === "squash_single_commit") {
      runGitOrThrow({
        cwd: input.repoPath,
        args: ["merge", "--squash", harnessRef],
      });
      runGitOrThrow({
        cwd: input.repoPath,
        args: [...identity, "commit", "-m", "EF landing squash"],
      });
    } else {
      const ff = runGit({
        cwd: input.repoPath,
        args: ["merge", "--ff-only", harnessRef],
      });
      if (ff.exitCode !== 0) {
        const merged = runGit({
          cwd: input.repoPath,
          args: [...identity, "merge", "--no-ff", "--no-edit", harnessRef],
        });
        if (merged.exitCode !== 0) {
          // Leave the checkout as it was: a refused merge changes nothing, a half-done one is aborted.
          runGit({ cwd: input.repoPath, args: ["merge", "--abort"] });
          return null;
        }
      }
    }
    return runGitOrThrow({
      cwd: input.repoPath,
      args: ["rev-parse", "HEAD"],
    }).stdout.trim();
  }

  private landOntoNewBranch(
    input: LandingExecutionInput,
    report: PreFlightReport,
    branchName: string,
    receiptFile: string,
  ): LandingExecutionResult {
    // A later build lands beside an earlier one: ef/build, ef/build-2, ...
    const wanted = branchName;
    for (let n = 2; runGit({ cwd: input.repoPath, args: ["rev-parse", "--verify", "-q", `refs/heads/${branchName}`], developerCheckout: false }).exitCode === 0; n += 1) {
      branchName = `${wanted}-${n}`;
    }
    runGitOrThrow({
      cwd: input.repoPath,
      args: ["branch", branchName, report.harnessIntegrationSha],
      developerCheckout: false,
    });
    persistLandingReceipt(
      {
        targetBranch: branchName,
        preLandSha: report.headSha,
        landedSha: report.harnessIntegrationSha,
        safetyRef: `refs/ef-safety/pre-land-branch-${Date.now()}`,
        strategy: "separate_branch",
        overlappingFilesHandled: report.overlappingPaths,
      },
      receiptFile,
    );
    return { ok: true, landedSha: report.harnessIntegrationSha, newBranch: branchName };
  }

  private async postLandingCleanup(repoPath: string, harnessRef: string, landedSha: string): Promise<void> {
    const harnessHead = harnessRef.startsWith("refs/heads/") ? harnessRef : `refs/heads/${harnessRef}`;
    const base = this.deps.dataDir ?? path.dirname(repoPath);
    const state = openFeatureBranchStateDb(path.join(base, "feature-branch-state.db"));
    const manager = new ParallelFeatureBranchManager({
      repo: repoPath,
      state,
      worktreeRoot: path.join(base, "landing-worktrees"),
      integrationRef: harnessHead,
    });
    try {
      const current = runGit({
        cwd: repoPath,
        args: ["rev-parse", "--verify", harnessHead],
        developerCheckout: false,
      }).stdout.trim();
      if (current && current !== landedSha) {
        const moved = manager.casAdvanceIntegrationRef(current, landedSha);
        if (!moved) return;
      }
      manager.pruneFeatureRefsAncestorOf(landedSha);
    } finally {
      manager.close();
      state.close();
    }
  }
}

/**
 * Why the developer's folder cannot be landed into right now, or null. Landing into an unfinished merge would end it
 * (the next commit would lose its second parent), and a squash commit takes everything that is staged.
 */
function folderBusyReason(input: LandingExecutionInput): string | null {
  const git = (...args: string[]) => runGit({ cwd: input.repoPath, args, developerCheckout: false });
  const unfinished = (["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"] as const).find((name) =>
    fs.existsSync(path.resolve(input.repoPath, git("rev-parse", "--git-path", name).stdout.trim())),
  );
  if (unfinished !== undefined) {
    const what = unfinished.startsWith("rebase") ? "rebase" : unfinished.replace("_HEAD", "").replace("_", "-").toLowerCase();
    return `Your folder is in the middle of a ${what}. Finish or cancel it, then put the build in. Nothing was changed.`;
  }
  if (input.commitStyle === "squash_single_commit" && git("diff", "--cached", "--quiet").exitCode !== 0) {
    return "You have staged changes, which a single squash commit would include. Commit or unstage them, then try again. Nothing was changed.";
  }
  return null;
}

export function landingReceiptFile(repoPath: string, dataDir?: string): string {
  const base = dataDir ?? path.dirname(repoPath);
  fs.mkdirSync(base, { recursive: true });
  return path.join(base, "landing-receipts.db");
}