/**
 * `landing.*`: putting a finished build into the developer's folder.
 *
 * The build stays on `harness/integration` until the developer asks. `landing.preflight` says what would happen,
 * `landing.execute` does it (never stashing, never discarding), `landing.undo` moves the branch back, and
 * `landing.status` counts what is still waiting.
 */
import { spawnSync } from "node:child_process";
import {
  DIRTY_OVERLAP_FOUR_OPTIONS,
  SafeLandingPreFlightAnalyzer,
  ZeroStashLandingExecutor,
  getLatestLandingReceiptForBranch,
  landingReceiptFile,
  type CommitStyleChoice,
  type FourOptionId,
} from "@ef-harness/integrator";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { projectDataDirOf } from "../execution/build-coordinator-support.js";

const INTEGRATION = "harness/integration";

export interface LandingRpcContext {
  project(): Promise<ActiveProjectRuntime>;
  publish(events: readonly { readonly type: string; readonly payload: Record<string, unknown> }[]): void;
  /** A running build still moves `harness/integration`, so nothing is landed under it. */
  building(): boolean;
}

function git(repo: string, args: readonly string[]): { readonly ok: boolean; readonly out: string; readonly err: string } {
  const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", windowsHide: true });
  return { ok: result.status === 0, out: (result.stdout ?? "").trim(), err: (result.stderr ?? "").trim() };
}

/** Commits on `harness/integration` that the checked-out branch does not have; 0 when there is no build. */
export function unlandedCommitCount(repo: string): number {
  const counted = git(repo, ["rev-list", "--count", `HEAD..refs/heads/${INTEGRATION}`]);
  return counted.ok ? Number(counted.out) : 0;
}

function branchOf(repo: string): string {
  const name = git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return name.ok ? name.out : "HEAD";
}

async function preflight(repo: string): Promise<Record<string, unknown>> {
  const targetBranch = branchOf(repo);
  const unlandedCommits = unlandedCommitCount(repo);
  if (unlandedCommits === 0) return { unlandedCommits, targetBranch };
  const report = await new SafeLandingPreFlightAnalyzer().analyze({ repoPath: repo, targetBranch, harnessIntegrationRef: INTEGRATION });
  return {
    unlandedCommits,
    path: report.path,
    targetBranch,
    detachedHead: report.detachedHead,
    headSha: report.headSha,
    harnessIntegrationSha: report.harnessIntegrationSha,
    changedFileCount: report.preview.changedFileCount,
    overlappingPaths: [...new Set([...report.overlappingPaths, ...report.untrackedCaseCollisions, ...report.mergeTreeConflicts])],
    dirtyPaths: report.dirtyPaths,
    untrackedPaths: report.untrackedPaths,
    fourOptions: DIRTY_OVERLAP_FOUR_OPTIONS,
  };
}

async function execute(params: Record<string, unknown>, runtime: ActiveProjectRuntime, ctx: LandingRpcContext): Promise<Record<string, unknown>> {
  const repo = runtime.workspaceDir;
  const targetBranch = branchOf(repo);
  if (ctx.building()) return { ok: false, targetBranch, reason: "The build is still running. Land it when it finishes." };
  if (unlandedCommitCount(repo) === 0) return { ok: true, alreadyLanded: true, targetBranch };
  const executor = new ZeroStashLandingExecutor({
    dataDir: projectDataDirOf(runtime),
    // Both sides moved. Pre-flight has already merged them in memory and sends any conflict to the dialog, so what
    // reaches here merges cleanly; the merge itself is aborted if git refuses it.
    baseSync: { runIsolatedBaseSync: async () => ({ ok: true, mergedSha: null, diverged: true, modifyDeletePaths: [] }) },
  });
  const overlapChoice = typeof params.overlapChoice === "string" ? (params.overlapChoice as FourOptionId) : undefined;
  const commitStyle = typeof params.commitStyle === "string" ? (params.commitStyle as CommitStyleChoice) : undefined;
  const slug = typeof params.featureSlug === "string" && /^[a-z0-9][a-z0-9-]{0,40}$/.test(params.featureSlug) ? params.featureSlug : "build";
  const result = await executor.execute({
    repoPath: repo,
    targetBranch,
    featureSlug: slug,
    ...(overlapChoice !== undefined ? { overlapChoice } : {}),
    ...(commitStyle !== undefined ? { commitStyle } : {}),
  });
  if (result.ok) {
    ctx.publish([
      { type: "build.landed", payload: { projectId: runtime.projectId, targetBranch, landedSha: result.landedSha ?? null, newBranch: result.newBranch ?? null } },
    ]);
  }
  return {
    ...result,
    targetBranch,
    ...(result.reason === "landing_apply_failed"
      ? { reason: "Git refused the merge, so your folder was left as it was. Your build is still on harness/integration." }
      : {}),
  };
}

function undo(runtime: ActiveProjectRuntime, ctx: LandingRpcContext): Record<string, unknown> {
  const repo = runtime.workspaceDir;
  const targetBranch = branchOf(repo);
  const receipt = getLatestLandingReceiptForBranch(targetBranch, landingReceiptFile(repo, projectDataDirOf(runtime)));
  if (!receipt) return { ok: false, targetBranch, reason: "There is no landing to undo on this branch." };
  if (git(repo, ["rev-parse", "HEAD"]).out !== receipt.landedSha) {
    return { ok: false, targetBranch, reason: `${targetBranch} has changed since the build was put in it, so it was left as it is.` };
  }
  // `--keep` moves the branch and its files back, and refuses (changing nothing) when that would lose an edit. It goes
  // by file times until the index is refreshed: a file saved again with the same text would count as edited.
  git(repo, ["update-index", "-q", "--refresh"]);
  const moved = git(repo, ["reset", "--keep", receipt.preLandSha]);
  if (!moved.ok) {
    return { ok: false, targetBranch, reason: "Some of the landed files have edits you have not committed, so nothing was changed. Commit or move them first." };
  }
  ctx.publish([{ type: "build.landing_undone", payload: { projectId: runtime.projectId, targetBranch, restoredSha: receipt.preLandSha } }]);
  return { ok: true, targetBranch, restoredSha: receipt.preLandSha };
}

function status(runtime: ActiveProjectRuntime): Record<string, unknown> {
  const repo = runtime.workspaceDir;
  const targetBranch = branchOf(repo);
  const integration = git(repo, ["rev-parse", "--verify", "-q", `refs/heads/${INTEGRATION}`]);
  const head = git(repo, ["rev-parse", "HEAD"]);
  return {
    targetBranch,
    unlandedCommits: unlandedCommitCount(repo),
    integrationSha: integration.ok ? integration.out : null,
    headSha: head.ok ? head.out : null,
    lastReceipt: getLatestLandingReceiptForBranch(targetBranch, landingReceiptFile(repo, projectDataDirOf(runtime))) ?? null,
  };
}

export function handleLandingMethod(
  method: string,
  params: Record<string, unknown>,
  ctx: LandingRpcContext,
): { readonly handled: false } | { readonly handled: true; readonly result: Promise<unknown> } {
  if (method === "landing.preflight") return { handled: true, result: ctx.project().then((runtime) => preflight(runtime.workspaceDir)) };
  if (method === "landing.execute") return { handled: true, result: ctx.project().then((runtime) => execute(params, runtime, ctx)) };
  if (method === "landing.undo") return { handled: true, result: ctx.project().then((runtime) => undo(runtime, ctx)) };
  if (method === "landing.status") return { handled: true, result: ctx.project().then(status) };
  return { handled: false };
}
