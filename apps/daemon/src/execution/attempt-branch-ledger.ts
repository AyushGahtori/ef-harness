/**
 * Attempt branches that outlive their attempt. An accepted attempt's commit is landed onto its feature branch, so the
 * attempt branch (harness/t/<task>/<attempt>) is not an ancestor of anything integrated yet. It is kept per feature until
 * that feature merges into harness/integration, then released. Attempts that are not accepted (retry, failure, cancel)
 * never enter this ledger: their branch is dropped as soon as their worktree is gone.
 */
export class AttemptBranchLedger {
  private readonly byFeature = new Map<string, string[]>();

  /** Remembers an accepted attempt's branch under its feature. A repeat is ignored. */
  retain(featureId: string, branchName: string): void {
    const branches = this.byFeature.get(featureId) ?? [];
    if (!branches.includes(branchName)) branches.push(branchName);
    this.byFeature.set(featureId, branches);
  }

  /** Returns and forgets the branches retained for a feature. Call once that feature is in harness/integration. */
  releaseFeature(featureId: string): string[] {
    const branches = this.byFeature.get(featureId) ?? [];
    this.byFeature.delete(featureId);
    return branches;
  }

  /** Every retained branch name, across all features. Passed to the startup sweep so accepted work is not deleted. */
  names(): Set<string> {
    const out = new Set<string>();
    for (const branches of this.byFeature.values()) for (const branch of branches) out.add(branch);
    return out;
  }

  /** Number of branches still retained, across all features. */
  get size(): number {
    let total = 0;
    for (const branches of this.byFeature.values()) total += branches.length;
    return total;
  }
}
