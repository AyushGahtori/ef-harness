import path from "node:path";
import { inventoryDocs } from "./docs-inventory.js";
import { type MinGitRepoInspectorPort, createMinGitRepoInspector } from "./git-exec.js";
import { GitChurnHotspotAnalyzer } from "./git-churn-hotspot-analyzer.js";
import { MonorepoWorkspacePicker } from "./monorepo-workspace-picker.js";
import { collectDirtyMtimes } from "./brownfield-l0-repo-scanner.js";
import { StackAndFrameworkDetector } from "./stack-and-framework-detector.js";
import { listRepoFiles } from "./tree-walker.js";
import type { L0ScanResult } from "./types.js";

export interface L0CollectResult {
  readonly result: L0ScanResult;
  readonly dirtyMtimes: readonly number[];
  /** True when the walk stopped at its deadline or file cap: the result describes only part of the tree. */
  readonly truncated: boolean;
}

/**
 * The L0 read-only pass over a folder, with no database access: the caller stores the result (persistCollected). It can run
 * on a worker thread, which is how the daemon keeps this pass off its event loop. The walk is bounded by `deadlineMs`.
 */
export function collectL0Snapshot(
  root: string,
  options: { readonly deadlineMs?: number; readonly git?: MinGitRepoInspectorPort } = {},
): L0CollectResult {
  const started = performance.now();
  const resolved = path.resolve(root);
  const git = options.git ?? createMinGitRepoInspector();
  const isGit = git.isGitRepo(resolved);
  const headSha = isGit ? git.headSha(resolved) : null;
  const dirtyMtimes = collectDirtyMtimes(resolved, isGit, git);
  const walk = listRepoFiles(resolved, git, isGit, options.deadlineMs !== undefined ? { deadlineMs: options.deadlineMs } : {});
  const filePaths = walk.files.map((f) => f.path);
  const stack = new StackAndFrameworkDetector().detect(resolved, walk.files);
  const churn = new GitChurnHotspotAnalyzer(git).analyze(resolved, isGit);
  const monorepo = new MonorepoWorkspacePicker().detect(resolved, filePaths);
  const docs = inventoryDocs(resolved, walk.files, git, isGit);
  const result: L0ScanResult = {
    repoRoot: resolved,
    scannedAtMs: Date.now(),
    durationMs: performance.now() - started,
    headSha,
    files: walk.files,
    sensitiveSkipped: walk.sensitiveSkipped,
    stack,
    churn,
    monorepo,
    docs,
    basis: "observed",
  };
  return { result, dirtyMtimes, truncated: walk.truncated === true };
}
