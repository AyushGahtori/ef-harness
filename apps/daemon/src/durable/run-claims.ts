import type { ProjectStateDb } from "@ef-harness/db";

export const RUN_CLAIM_KINDS = ["discovery_turn", "steering_turn", "pipeline_stage", "build_run"] as const;
export type RunClaimKind = (typeof RUN_CLAIM_KINDS)[number];

/** A write-ahead record that model work started. Left open by a crash, closed by success, failure or stop. */
export interface RunClaim {
  readonly id: string;
  readonly projectId: string;
  readonly kind: RunClaimKind;
  readonly opId: string | null;
  /** Everything needed to replay the step (user text, target, rpc params). Never secrets. */
  readonly payload: Record<string, unknown>;
  readonly startedAt: number;
  readonly attempts: number;
  readonly releasedAt: number | null;
  readonly outcome: string | null;
}

export type RunClaimOutcome = "complete" | "failed" | "stopped" | "abandoned";

/** Recovery gives up after this many attempts and surfaces an honest failure instead. */
export const MAX_CLAIM_ATTEMPTS = 3;

interface ClaimRow {
  readonly id: string;
  readonly project_id: string;
  readonly kind: string;
  readonly op_id: string | null;
  readonly payload: string;
  readonly started_at: number;
  readonly attempts: number;
  readonly released_at: number | null;
  readonly outcome: string | null;
}

const COLUMNS = "id, project_id, kind, op_id, payload, started_at, attempts, released_at, outcome";

export class RunClaimStore {
  constructor(
    private readonly stateDb: ProjectStateDb,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /**
   * Writes the claim before model work. If an open claim already exists for the same kind and op id (a retry,
   * or a replay by recovery), that claim is returned and nothing new is written.
   */
  open(input: {
    readonly projectId: string;
    readonly kind: RunClaimKind;
    readonly opId: string | null;
    readonly payload?: Record<string, unknown>;
  }): RunClaim {
    if (input.opId) {
      const existing = this.findOpen(input.kind, input.opId);
      if (existing) return existing;
    }
    const id = `claim-${this.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    this.stateDb.writer.run(
      `INSERT INTO run_claims(id, project_id, kind, op_id, payload, started_at, attempts)
       VALUES (?, ?, ?, ?, ?, ?, 1)`,
      [id, input.projectId, input.kind, input.opId, JSON.stringify(input.payload ?? {}), this.now()],
    );
    const stored = this.get(id);
    if (!stored) throw new Error(`Run claim ${id} was not stored.`);
    return stored;
  }

  get(id: string): RunClaim | null {
    const row = this.stateDb.writer.get(`SELECT ${COLUMNS} FROM run_claims WHERE id = ?`, [id]) as
      | ClaimRow
      | undefined;
    return row ? mapClaim(row) : null;
  }

  findOpen(kind: RunClaimKind, opId: string): RunClaim | null {
    const row = this.stateDb.writer.get(
      `SELECT ${COLUMNS} FROM run_claims WHERE kind = ? AND op_id = ? AND released_at IS NULL`,
      [kind, opId],
    ) as ClaimRow | undefined;
    return row ? mapClaim(row) : null;
  }

  listOpen(projectId?: string): RunClaim[] {
    const rows =
      projectId === undefined
        ? (this.stateDb.writer.all(
            `SELECT ${COLUMNS} FROM run_claims WHERE released_at IS NULL ORDER BY started_at, id`,
          ) as ClaimRow[])
        : (this.stateDb.writer.all(
            `SELECT ${COLUMNS} FROM run_claims WHERE released_at IS NULL AND project_id = ? ORDER BY started_at, id`,
            [projectId],
          ) as ClaimRow[]);
    return rows.map(mapClaim);
  }

  list(projectId?: string): RunClaim[] {
    const rows =
      projectId === undefined
        ? (this.stateDb.writer.all(`SELECT ${COLUMNS} FROM run_claims ORDER BY started_at, id`) as ClaimRow[])
        : (this.stateDb.writer.all(`SELECT ${COLUMNS} FROM run_claims WHERE project_id = ? ORDER BY started_at, id`, [
            projectId,
          ]) as ClaimRow[]);
    return rows.map(mapClaim);
  }

  /** Counts one more recovery attempt on an open claim and returns the updated claim. */
  noteAttempt(id: string): RunClaim {
    this.stateDb.writer.run("UPDATE run_claims SET attempts = attempts + 1 WHERE id = ? AND released_at IS NULL", [id]);
    const claim = this.get(id);
    if (!claim) throw new Error(`Run claim ${id} does not exist.`);
    return claim;
  }

  /** EF was closed in good order while this ran: that is no failed attempt, however often it happens in a long run. */
  keepForNextStart(id: string): void {
    this.stateDb.writer.run("UPDATE run_claims SET attempts = 1 WHERE id = ? AND released_at IS NULL", [id]);
  }

  /** Closes the claim. Closing twice is a no-op, so success and failure paths can both call it. */
  release(id: string, outcome: RunClaimOutcome): void {
    this.stateDb.writer.run("UPDATE run_claims SET released_at = ?, outcome = ? WHERE id = ? AND released_at IS NULL", [
      this.now(),
      outcome,
      id,
    ]);
  }
}

function mapClaim(row: ClaimRow): RunClaim {
  let payload: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(row.payload);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
  } catch {
    payload = {};
  }
  return {
    id: row.id,
    projectId: row.project_id,
    kind: row.kind as RunClaimKind,
    opId: row.op_id ?? null,
    payload,
    startedAt: Number(row.started_at),
    attempts: Number(row.attempts),
    releasedAt: row.released_at === null || row.released_at === undefined ? null : Number(row.released_at),
    outcome: row.outcome ?? null,
  };
}
