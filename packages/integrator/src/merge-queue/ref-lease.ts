import { FEATURE_REF_PREFIX, INTEGRATION_REF, LEASE_TTL_MS, QUEUE_HOLDER } from "./constants.js";
import { MergeQueueError, RefLeaseHeldError } from "./errors.js";
import { revParse, runGit } from "./git.js";
import { sqlNumber, sqlText, type MergeQueueStateDb } from "./state-db.js";
import type { AcquiredLease, CasAdvanceResult } from "./types.js";

/**
 * Local port of Task 039 `RefLeaseManager` for `refs/heads/harness/integration`.
 * The lease row matches `state.db.ref_leases`. Advancement is `git update-ref <new> <old>`.
 */
export class RefLeasePort {
  constructor(
    private readonly db: MergeQueueStateDb,
    private readonly repo: string,
    private readonly now: () => number,
  ) {}

  acquire(): AcquiredLease {
    const sha = revParse(this.repo, INTEGRATION_REF);
    const now = this.now();
    return this.db.transaction(() => {
      const row = this.db.get("SELECT ref, holder, epoch, expected_sha, expires_at FROM ref_leases WHERE ref = ?", [
        INTEGRATION_REF,
      ]);
      if (row) {
        const holder = sqlText(row, "holder");
        const expires = sqlNumber(row, "expires_at");
        if (holder !== QUEUE_HOLDER && expires > now) {
          throw new RefLeaseHeldError(INTEGRATION_REF, holder);
        }
      }
      const epoch = row && sqlText(row, "holder") === QUEUE_HOLDER ? sqlNumber(row, "epoch") : sqlNumber(row, "epoch") + 1;
      const nextEpoch = epoch < 1 ? 1 : epoch;
      this.db.run(
        `INSERT INTO ref_leases (ref, holder, epoch, expected_sha, expires_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(ref) DO UPDATE SET
           holder = excluded.holder,
           epoch = excluded.epoch,
           expected_sha = excluded.expected_sha,
           expires_at = excluded.expires_at`,
        [INTEGRATION_REF, QUEUE_HOLDER, nextEpoch, sha, now + LEASE_TTL_MS],
      );
      return { ref: INTEGRATION_REF, holder: QUEUE_HOLDER, epoch: nextEpoch, expectedSha: sha };
    });
  }

  advance(newSha: string, expectedOldSha: string, epoch: number): CasAdvanceResult {
    const now = this.now();
    this.db.transaction(() => {
      const row = this.db.get("SELECT holder, epoch, expires_at FROM ref_leases WHERE ref = ?", [INTEGRATION_REF]);
      if (!row || sqlText(row, "holder") !== QUEUE_HOLDER || sqlNumber(row, "epoch") !== epoch) {
        throw new RefLeaseHeldError(INTEGRATION_REF, sqlText(row, "holder") || "none");
      }
      if (sqlNumber(row, "expires_at") <= now) {
        throw new RefLeaseHeldError(INTEGRATION_REF, "expired");
      }
    });
    const updated = runGit(this.repo, ["update-ref", INTEGRATION_REF, newSha, expectedOldSha]);
    if (updated.status !== 0) {
      const actualSha = revParse(this.repo, INTEGRATION_REF);
      return { ok: false, reason: "cas_mismatch", actualSha };
    }
    this.db.run("UPDATE ref_leases SET expected_sha = ?, expires_at = ? WHERE ref = ? AND holder = ? AND epoch = ?", [
      newSha,
      now + LEASE_TTL_MS,
      INTEGRATION_REF,
      QUEUE_HOLDER,
      epoch,
    ]);
    return { ok: true, sha: newSha };
  }

  release(epoch: number): void {
    this.db.run("DELETE FROM ref_leases WHERE ref = ? AND holder = ? AND epoch = ?", [
      INTEGRATION_REF,
      QUEUE_HOLDER,
      epoch,
    ]);
  }

  releaseOwn(): void {
    this.db.run("DELETE FROM ref_leases WHERE ref = ? AND holder = ?", [INTEGRATION_REF, QUEUE_HOLDER]);
  }
}

export function assertFeatureRef(ref: string): void {
  if (!ref.startsWith(FEATURE_REF_PREFIX) || ref.length <= FEATURE_REF_PREFIX.length) {
    throw new MergeQueueError("invalid_feature_ref", `${ref} must be refs/heads/harness/f/<feature>`);
  }
}

export interface RemoteLeaseCheckResult {
  readonly status:
    | "lease_acquired"
    | "remote_ahead_resume_needed"
    | "diverged_split_brain"
    | "held_by_active_peer";
  readonly expectedLocalSha: string;
  readonly observedRemoteSha: string | null;
  readonly leaseOwnerId: string | null;
  readonly missingUpstreamCommits: readonly { readonly sha: string; readonly subject: string }[];
  readonly reconciliationPlan?: {
    readonly suggestedStrategy:
      | "fast_forward_and_advance_ledger"
      | "reconcile_merge_commit"
      | "halt_for_human";
    readonly description: string;
  };
}

export interface RemoteLeaseGuardOptions {
  readonly repoPath: string;
  readonly remoteName?: string;
  readonly integrationBranch?: string;
  readonly ownerId: string;
  readonly fetchBeforeCheck?: boolean;
}

/**
 * CB-21: Generalizes RefLeasePort with remote split-brain detection & reconciliation.
 */
export class RemoteLeaseGuard {
  private readonly remoteName: string;
  private readonly integrationBranch: string;

  constructor(private readonly options: RemoteLeaseGuardOptions) {
    this.remoteName = options.remoteName ?? "origin";
    this.integrationBranch = options.integrationBranch ?? "harness/integration";
  }

  checkAndAcquire(expectedLocalSha: string): RemoteLeaseCheckResult {
    const repo = this.options.repoPath;
    if (this.options.fetchBeforeCheck !== false) {
      runGit(repo, ["fetch", this.remoteName, "--prune"]);
    }

    const localSha = revParse(repo, this.integrationBranch);
    const remoteRef = `refs/remotes/${this.remoteName}/${this.integrationBranch}`;
    const remoteRes = runGit(repo, ["rev-parse", "--verify", remoteRef]);
    if (remoteRes.status !== 0) {
      return {
        status: "lease_acquired",
        expectedLocalSha: localSha,
        observedRemoteSha: null,
        leaseOwnerId: this.options.ownerId,
        missingUpstreamCommits: [],
      };
    }

    const remoteSha = remoteRes.stdout.trim();
    if (remoteSha === localSha && localSha === expectedLocalSha) {
      return {
        status: "lease_acquired",
        expectedLocalSha: localSha,
        observedRemoteSha: remoteSha,
        leaseOwnerId: this.options.ownerId,
        missingUpstreamCommits: [],
      };
    }

    const localIsAncestorOfRemote =
      runGit(repo, ["merge-base", "--is-ancestor", localSha, remoteSha]).status === 0;
    const remoteIsAncestorOfLocal =
      runGit(repo, ["merge-base", "--is-ancestor", remoteSha, localSha]).status === 0;

    if (localIsAncestorOfRemote && !remoteIsAncestorOfLocal) {
      const logRes = runGit(repo, [
        "log",
        "--format=%H%x09%s",
        `${localSha}..${remoteSha}`,
      ]);
      const missing = logRes.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => {
          const [sha = "", ...rest] = line.split("\t");
          return { sha, subject: rest.join("\t") };
        });

      return {
        status: "remote_ahead_resume_needed",
        expectedLocalSha: localSha,
        observedRemoteSha: remoteSha,
        leaseOwnerId: null,
        missingUpstreamCommits: missing,
        reconciliationPlan: {
          suggestedStrategy: "fast_forward_and_advance_ledger",
          description: `Remote ${this.remoteName}/${this.integrationBranch} is ahead by ${missing.length} commit(s); fast-forward local and advance ledger.`,
        },
      };
    }

    if (remoteIsAncestorOfLocal) {
      return {
        status: "lease_acquired",
        expectedLocalSha: localSha,
        observedRemoteSha: remoteSha,
        leaseOwnerId: this.options.ownerId,
        missingUpstreamCommits: [],
      };
    }

    const mergeBaseRes = runGit(repo, ["merge-base", localSha, remoteSha]);
    const baseSha = mergeBaseRes.status === 0 ? mergeBaseRes.stdout.trim() : "";
    const logRes = baseSha
      ? runGit(repo, ["log", "--format=%H%x09%s", `${baseSha}..${remoteSha}`])
      : { stdout: "" };
    const missing = logRes.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => {
        const [sha = "", ...rest] = line.split("\t");
        return { sha, subject: rest.join("\t") };
      });

    return {
      status: "diverged_split_brain",
      expectedLocalSha: localSha,
      observedRemoteSha: remoteSha,
      leaseOwnerId: null,
      missingUpstreamCommits: missing,
      reconciliationPlan: {
        suggestedStrategy: "reconcile_merge_commit",
        description: `Split-brain divergence between local ${localSha.slice(0, 7)} and remote ${remoteSha.slice(0, 7)} (base ${baseSha.slice(0, 7)}). Reconcile via merge commit without --force.`,
      },
    };
  }

  reconcileFastForward(): { readonly ok: boolean; readonly newHeadSha: string } {
    const remoteRef = `${this.remoteName}/${this.integrationBranch}`;
    const res = runGit(this.options.repoPath, ["merge", "--ff-only", remoteRef]);
    const head = revParse(this.options.repoPath, "HEAD");
    return { ok: res.status === 0, newHeadSha: head };
  }
}
