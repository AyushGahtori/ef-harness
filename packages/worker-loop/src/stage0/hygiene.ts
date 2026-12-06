import { execGit } from "@ef-harness/git-engine";

/**
 * Stage 0, reform 6: zero-orphan worktree and branch hygiene. A task is not complete while its
 * worktree holds staged or unstaged edits, and a retried task leaves no empty superseded branch.
 */
export interface DirtyEntry {
  readonly code: string;
  readonly path: string;
}

export interface PrunedBranch {
  readonly branch: string;
  readonly outcome: "deleted" | "kept_has_commits" | "missing";
  readonly uniqueCommits: number;
}

/** Every staged, unstaged and untracked (not ignored) entry in the worktree. */
export async function listDirtyEntries(worktree: string): Promise<DirtyEntry[]> {
  const result = await execGit({ cwd: worktree, args: ["status", "--porcelain=v1", "-uall", "-z"] });
  if (result.exitCode !== 0) {
    throw new Error(`git status failed in ${worktree}: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  const entries: DirtyEntry[] = [];
  const records = result.stdout.split("\u0000");
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] ?? "";
    if (record.length < 4) continue;
    const code = record.slice(0, 2);
    entries.push({ code, path: record.slice(3) });
    // Renames and copies carry the source path as the next NUL-separated record.
    if (code.startsWith("R") || code.startsWith("C")) index += 1;
  }
  return entries;
}

export interface PruneOptions {
  /**
   * Default true, which makes git-engine refuse the delete: a developer's own checkout is never
   * mutated without consent. Pass false only for a harness-owned repository or worktree pool.
   */
  readonly developerCheckout?: boolean;
  readonly userExplicitConsentToken?: string;
}

/**
 * Deletes each superseded branch that contributes no commit beyond `baseRef`. A branch that still
 * holds unique commits is kept and reported, never deleted.
 */
export async function pruneSupersededBranches(
  repo: string,
  baseRef: string,
  branches: readonly string[],
  options: PruneOptions = {},
): Promise<PrunedBranch[]> {
  const out: PrunedBranch[] = [];
  for (const branch of branches) {
    const ref = branch.startsWith("refs/") ? branch : `refs/heads/${branch}`;
    const exists = await execGit({ cwd: repo, args: ["rev-parse", "--verify", "-q", ref] });
    if (exists.exitCode !== 0) {
      out.push({ branch, outcome: "missing", uniqueCommits: 0 });
      continue;
    }
    const counted = await execGit({ cwd: repo, args: ["rev-list", "--count", `${baseRef}..${ref}`] });
    if (counted.exitCode !== 0) {
      throw new Error(`git rev-list failed for ${branch}: ${counted.stderr.trim()}`);
    }
    const unique = Number.parseInt(counted.stdout.trim(), 10) || 0;
    if (unique > 0) {
      out.push({ branch, outcome: "kept_has_commits", uniqueCommits: unique });
      continue;
    }
    const tip = exists.stdout.trim();
    // update-ref with the old value is a compare-and-delete: a branch that moved meanwhile survives.
    const deleted = await execGit({
      cwd: repo,
      args: ["update-ref", "-d", ref, tip],
      developerCheckout: options.developerCheckout ?? true,
      ...(options.userExplicitConsentToken !== undefined ? { userExplicitConsentToken: options.userExplicitConsentToken } : {}),
    });
    if (deleted.exitCode !== 0) {
      throw new Error(`could not delete ${branch}: ${deleted.stderr.trim()}`);
    }
    out.push({ branch, outcome: "deleted", uniqueCommits: 0 });
  }
  return out;
}
