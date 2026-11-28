import { pathLeaseModeForDatabase, type ProjectStateDb, type TaskLeaseManager } from "@ef-harness/db";
import type { SweepLeasePort } from "./ports.js";
import type { SweepGrantRecord, SweepIntentRecord } from "./types.js";
import { REPO_WIDE_PREFIX } from "./types.js";

/**
 * Sweep callers may say exclusive. `path_leases.mode` stays `'intent' | 'granted'`.
 */
export class TaskLeaseSweepAdapter implements SweepLeasePort {
  constructor(
    private readonly manager: TaskLeaseManager,
    private readonly state: ProjectStateDb,
  ) {}

  openSweepIntent(input: {
    readonly leaseId: string;
    readonly sweepTask: string;
    readonly globs: readonly string[];
    readonly now: number;
  }): SweepIntentRecord {
    const intent = this.manager.openSweepIntent(input);
    return {
      leaseId: intent.leaseId,
      sweepTask: input.sweepTask,
      mode: "intent",
      prefixes: intent.prefixes,
    };
  }

  grantSweepLease(leaseId: string): SweepGrantRecord {
    const grant = this.manager.grantSweepLease(leaseId);
    const stored = pathLeaseModeForDatabase(grant.mode);
    if (stored !== "granted") {
      return { granted: false, mode: "intent", blockedBy: grant.blockedBy };
    }
    return { granted: true, mode: "granted", blockedBy: null };
  }

  releaseSweepLease(leaseId: string): { readonly released: boolean } {
    return this.manager.releaseSweepLease(leaseId);
  }

  listActiveRepoWideLeases(): readonly string[] {
    const rows = this.state.writer.all(
      `SELECT l.id AS id
         FROM path_leases l
         JOIN path_lease_prefixes p ON p.lease = l.id
        WHERE p.path_prefix = ?`,
      [REPO_WIDE_PREFIX],
    );
    const ids: string[] = [];
    for (const row of rows) {
      if (typeof row !== "object" || row === null || !("id" in row)) continue;
      const id = row.id;
      if (typeof id === "string" && id.length > 0) ids.push(id);
    }
    return ids;
  }
}
