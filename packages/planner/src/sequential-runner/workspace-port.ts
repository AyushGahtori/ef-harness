/** The result of a branch move or merge: the new tip, and the tip it replaced (for rollback). */
export type MergeOutcome = { ok: true; sha: string; previous: string } | { ok: false; message: string };

/**
 * The git operations the sequential runner needs. GitWorkspace is the real implementation and is the default in
 * production. Fast tests use an in-memory fake of this port, so the runner's logic runs without spawning git.
 */
export interface WorkspacePort {
  branch(name: string, from: string): void;
  changedPaths(sha: string): string[];
  checkout(ref: string, slotName: string): Promise<string>;
  commitAll(slot: string, message: string): string | null;
  head(ref: string): string;
  land(branch: string, candidateSha: string, message: string): MergeOutcome;
  mergeIntoIntegration(featureBranch: string): MergeOutcome;
  point(ref: string, sha: string): void;
  removeSlot(slot: string): void;
  rollback(branch: string, previous: string, current: string): boolean;
  showPatch(sha: string): string;
}
