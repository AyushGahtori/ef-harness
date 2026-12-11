import { runSavepoint } from "../driver/transactions.js";
import type { SqliteConnection } from "../driver/types.js";

export class SwarmEventInputError extends Error {
  readonly code = "SWARM_EVENT_INPUT" as const;

  constructor(message: string) {
    super(message);
    this.name = "SwarmEventInputError";
  }
}

/** A row about to be written. `payloadJson` is the serialized SwarmEvent; this layer does not parse it. */
export interface SwarmEventDraft {
  readonly projectId: string;
  readonly t: string;
  readonly at: number;
  readonly payloadJson: string;
  /** Wall clock at persistence (`appended_at`). Not used for ordering. */
  readonly appendedAt: number;
}

export interface SwarmEventRecord {
  readonly projectId: string;
  readonly seq: number;
  readonly t: string;
  readonly at: number;
  readonly payloadJson: string;
  readonly appendedAt: number;
}

interface RawRow {
  readonly project_id: string;
  readonly seq: number;
  readonly t: string;
  readonly at: number;
  readonly payload_json: string;
  readonly appended_at: number;
}

const MAX_PROJECT_ID_CHARS = 256;

function assertDraft(draft: SwarmEventDraft): void {
  if (typeof draft.projectId !== "string" || draft.projectId.trim() === "" || draft.projectId.length > MAX_PROJECT_ID_CHARS) {
    throw new SwarmEventInputError("projectId must be a non-empty string of at most 256 characters");
  }
  if (typeof draft.t !== "string" || draft.t.trim() === "") {
    throw new SwarmEventInputError("event type t must be a non-empty string");
  }
  if (!Number.isSafeInteger(draft.at) || draft.at < 0) {
    throw new SwarmEventInputError("at must be a non-negative safe integer (wall-clock ms)");
  }
  if (!Number.isSafeInteger(draft.appendedAt) || draft.appendedAt < 0) {
    throw new SwarmEventInputError("appendedAt must be a non-negative safe integer");
  }
  if (typeof draft.payloadJson !== "string") {
    throw new SwarmEventInputError("payloadJson must be a string");
  }
}

function toRecord(row: RawRow): SwarmEventRecord {
  return {
    projectId: row.project_id,
    seq: Number(row.seq),
    t: row.t,
    at: Number(row.at),
    payloadJson: row.payload_json,
    appendedAt: Number(row.appended_at),
  };
}

const INSERT_SQL = `
  INSERT INTO swarm_events(project_id, seq, t, at, payload_json, appended_at)
  VALUES (:project_id, :seq, :t, :at, :payload_json, :appended_at)
`;

/**
 * Append-only access to `swarm_events` on one project's state database.
 *
 * Sequence rule: a project's seq is 1, 2, 3, ... and is never reused. `appendNext` takes
 * MAX(seq)+1 inside a savepoint, so the next value always continues from what is on disk. That
 * includes after a daemon restart, because nothing is cached in memory.
 */
export class SwarmEventsRepo {
  constructor(private readonly db: SqliteConnection) {}

  /** Appends at MAX(seq)+1 for the project and returns the assigned seq. */
  appendNext(draft: SwarmEventDraft): number {
    assertDraft(draft);
    return runSavepoint(
      this.db,
      () => {
        const row = this.db.get(
          "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM swarm_events WHERE project_id = :project_id",
          { project_id: draft.projectId },
        ) as { max_seq: number } | undefined;
        const seq = Number(row?.max_seq ?? 0) + 1;
        this.db.run(INSERT_SQL, {
          project_id: draft.projectId,
          seq,
          t: draft.t,
          at: draft.at,
          payload_json: draft.payloadJson,
          appended_at: draft.appendedAt,
        });
        return seq;
      },
      { name: "swarm_events_append" },
    );
  }

  /**
   * Idempotent append at an explicit seq. Returns `true` when a row was written and `false` when
   * (project_id, seq) already exists. An existing row is never modified, even if the payload
   * differs, so a replayed batch cannot rewrite history.
   */
  appendAt(draft: SwarmEventDraft & { readonly seq: number }): boolean {
    assertDraft(draft);
    if (!Number.isSafeInteger(draft.seq) || draft.seq < 1) {
      throw new SwarmEventInputError("seq must be a positive safe integer");
    }
    const result = this.db.run(`${INSERT_SQL} ON CONFLICT(project_id, seq) DO NOTHING`, {
      project_id: draft.projectId,
      seq: draft.seq,
      t: draft.t,
      at: draft.at,
      payload_json: draft.payloadJson,
      appended_at: draft.appendedAt,
    });
    return result.changes === 1;
  }

  /** Highest stored seq for the project, or 0 when the project has no events. */
  maxSeq(projectId: string): number {
    const row = this.db.get("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM swarm_events WHERE project_id = :project_id", {
      project_id: projectId,
    }) as { max_seq: number } | undefined;
    return Number(row?.max_seq ?? 0);
  }

  /** One row by (project, seq), or null. */
  get(projectId: string, seq: number): SwarmEventRecord | null {
    const row = this.db.get(
      "SELECT project_id, seq, t, at, payload_json, appended_at FROM swarm_events WHERE project_id = :project_id AND seq = :seq",
      { project_id: projectId, seq },
    ) as RawRow | undefined;
    return row ? toRecord(row) : null;
  }

  /** Rows with seq > afterSeq, ascending by seq, at most `limit`. Uses the (project_id, seq) primary key. */
  since(projectId: string, afterSeq: number, limit: number): SwarmEventRecord[] {
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) {
      throw new SwarmEventInputError("afterSeq must be a non-negative safe integer");
    }
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new SwarmEventInputError("limit must be a positive safe integer");
    }
    const rows = this.db.all(
      `SELECT project_id, seq, t, at, payload_json, appended_at
         FROM swarm_events
        WHERE project_id = :project_id AND seq > :after_seq
        ORDER BY seq ASC
        LIMIT :limit`,
      { project_id: projectId, after_seq: afterSeq, limit },
    ) as RawRow[];
    return rows.map(toRecord);
  }
}
