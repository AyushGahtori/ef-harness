/**
 * `landing.*`: putting a finished build into the developer's folder.
 *
 * The build stays on `harness/integration` until the developer asks. `landing.preflight` says what would happen,
 * `landing.execute` does it (never stashing, never discarding), `landing.undo` moves the branch back, and
 * `landing.status` counts what is still waiting.
 */
import { runCommandAsync } from "../bootstrap/exec-file-async.js";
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

/** Git runs beside the event loop (S7): health and chat are answered while a large repository is read. */
async function git(repo: string, args: readonly string[], timeoutMs = 60_000): Promise<{ readonly ok: boolean; readonly out: string }> {
  const result = await runCommandAsync("git", ["-C", repo, ...args], { timeoutMs });
  return { ok: result.status === 0, out: result.stdout.trim() };
}

/** Commits on `harness/integration` that the checked-out branch does not have; 0 when there is no build. */
export async function unlandedCommitCount(repo: string): Promise<number> {
  const counted = await git(repo, ["rev-list", "--count", `HEAD..refs/heads/${INTEGRATION}`]);
  return counted.ok ? Number(counted.out) : 0;
}

async function branchOf(repo: string): Promise<string> {
  const name = await git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return name.ok ? name.out : "HEAD";
}

async function preflight(repo: string): Promise<Record<string, unknown>> {
  const targetBranch = await branchOf(repo);
  const unlandedCommits = await unlandedCommitCount(repo);
  if (unlandedCommits === 0) return { unlandedCommits, targetBranch, built: (await git(repo, ["rev-parse", "--verify", "-q", `refs/heads/${INTEGRATION}`])).ok };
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
  const targetBranch = await branchOf(repo);
  if (ctx.building()) return { ok: false, targetBranch, reason: "The build is still running. Land it when it finishes." };
  if ((await unlandedCommitCount(repo)) === 0) return { ok: true, alreadyLanded: true, targetBranch };
  // What was confirmed is what was looked at: a build that moved on since then is checked again first.
  if (typeof params.commit === "string" && (await git(repo, ["rev-parse", INTEGRATION])).out !== params.commit) {
    return { ok: false, targetBranch, reason: "The build changed since you checked it. Check what would change again." };
  }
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

async function undo(runtime: ActiveProjectRuntime, ctx: LandingRpcContext): Promise<Record<string, unknown>> {
  const repo = runtime.workspaceDir;
  const targetBranch = await branchOf(repo);
  const receipt = getLatestLandingReceiptForBranch(targetBranch, landingReceiptFile(repo, projectDataDirOf(runtime)));
  if (!receipt) return { ok: false, targetBranch, reason: "There is no landing to undo on this branch." };
  const head = (await git(repo, ["rev-parse", "HEAD"])).out;
  if (head === receipt.preLandSha) return { ok: false, targetBranch, reason: "That merge is already undone." };
  if (head !== receipt.landedSha) {
    return { ok: false, targetBranch, reason: `${targetBranch} has changed since the build was put in it, so it was left as it is.` };
  }
  // `--keep` moves the branch and its files back, and refuses (changing nothing) when that would lose an edit. It goes
  // by file times until the index is refreshed: a file saved again with the same text would count as edited.
  await git(repo, ["update-index", "-q", "--refresh"]);
  // A long limit: a reset that is cut off half way would leave the folder mixed.
  const moved = await git(repo, ["reset", "--keep", receipt.preLandSha], 600_000);
  if (!moved.ok) {
    return { ok: false, targetBranch, reason: "Some of the landed files have edits you have not committed, so nothing was changed. Commit or move them first." };
  }
  ctx.publish([{ type: "build.landing_undone", payload: { projectId: runtime.projectId, targetBranch, restoredSha: receipt.preLandSha } }]);
  return { ok: true, targetBranch, restoredSha: receipt.preLandSha };
}

async function status(runtime: ActiveProjectRuntime): Promise<Record<string, unknown>> {
  const repo = runtime.workspaceDir;
  const targetBranch = await branchOf(repo);
  const [integration, head, unlandedCommits] = await Promise.all([
    git(repo, ["rev-parse", "--verify", "-q", `refs/heads/${INTEGRATION}`]),
    git(repo, ["rev-parse", "HEAD"]),
    unlandedCommitCount(repo),
  ]);
  const receipt = getLatestLandingReceiptForBranch(targetBranch, landingReceiptFile(repo, projectDataDirOf(runtime))) ?? null;
  return {
    targetBranch,
    unlandedCommits,
    integrationSha: integration.ok ? integration.out : null,
    headSha: head.ok ? head.out : null,
    lastReceipt: receipt,
    // Only while the branch still stands where that merge left it.
    canUndo: receipt !== null && head.ok && head.out === receipt.landedSha,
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
