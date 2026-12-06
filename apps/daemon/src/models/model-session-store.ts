import { createHash, randomUUID } from "node:crypto";

/** The slice of a SQLite connection (`node:sqlite` `DatabaseSync` or the db package's connection) the store needs. */
export interface SessionDb {
  prepare(sql: string): {
    run(...params: unknown[]): unknown;
    get(...params: unknown[]): Record<string, unknown> | undefined;
    all(...params: unknown[]): Record<string, unknown>[];
  };
}

export interface SessionRecord {
  readonly id: string;
  readonly projectId: string;
  readonly stage: string;
  readonly key: string;
  readonly parentId: string | null;
  readonly parentSeq: number | null;
  readonly revision: string;
  readonly roleHash: string;
  readonly snapshotSha256: string | null;
  readonly status: "open" | "closed";
  readonly createdAt: number;
}

export interface TurnUsage {
  readonly inputTokens?: number;
  readonly cacheHitTokens?: number;
  readonly cacheMissTokens?: number;
  readonly outputTokens?: number;
  readonly reasoningTokens?: number;
}

export interface SessionTurn extends TurnUsage {
  readonly sessionId: string;
  readonly seq: number;
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly contentSha256: string;
  readonly promptVersion: string | null;
  readonly createdAt: number;
}

export interface CreateSessionInput {
  readonly projectId: string;
  readonly stage: string;
  readonly key: string;
  readonly revision: string;
  readonly roleHash: string;
  readonly snapshotSha256?: string | null;
  readonly parentId?: string | null;
  readonly parentSeq?: number | null;
}

export interface AppendTurnInput extends TurnUsage {
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly promptVersion?: string;
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function num(value: unknown): number | undefined {
  return value === null || value === undefined ? undefined : Number(value);
}

function toRecord(row: Record<string, unknown>): SessionRecord {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    stage: String(row.stage),
    key: String(row.key),
    parentId: row.parent_id === null || row.parent_id === undefined ? null : String(row.parent_id),
    parentSeq: row.parent_seq === null || row.parent_seq === undefined ? null : Number(row.parent_seq),
    revision: String(row.revision),
    roleHash: String(row.role_hash),
    snapshotSha256: row.snapshot_sha256 === null || row.snapshot_sha256 === undefined ? null : String(row.snapshot_sha256),
    status: row.status === "closed" ? "closed" : "open",
    createdAt: Number(row.created_at),
  };
}

function toTurn(row: Record<string, unknown>): SessionTurn {
  const optional = (key: string, name: keyof TurnUsage): Partial<TurnUsage> => {
    const value = num(row[key]);
    return value === undefined ? {} : { [name]: value };
  };
  return {
    sessionId: String(row.session_id),
    seq: Number(row.seq),
    role: row.role === "assistant" ? "assistant" : "user",
    content: String(row.content),
    contentSha256: String(row.content_sha256),
    promptVersion: row.prompt_version === null || row.prompt_version === undefined ? null : String(row.prompt_version),
    createdAt: Number(row.created_at),
    ...optional("input_tokens", "inputTokens"),
    ...optional("cache_hit_tokens", "cacheHitTokens"),
    ...optional("cache_miss_tokens", "cacheMissTokens"),
    ...optional("output_tokens", "outputTokens"),
    ...optional("reasoning_tokens", "reasoningTokens"),
  };
}

/**
 * Persistence for {@link ModelSession}. A session's turns are append-only; a child session
 * inherits its parent's turns up to `parent_seq` without copying them.
 */
export class ModelSessionStore {
  constructor(
    private readonly db: SessionDb,
    private readonly clock: () => number = Date.now,
  ) {}

  create(input: CreateSessionInput): SessionRecord {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO model_sessions(id, project_id, stage, key, parent_id, parent_seq, revision, role_hash, snapshot_sha256, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      )
      .run(
        id,
        input.projectId,
        input.stage,
        input.key,
        input.parentId ?? null,
        input.parentSeq ?? null,
        input.revision,
        input.roleHash,
        input.snapshotSha256 ?? null,
        this.clock(),
      );
    return this.require(id);
  }

  get(id: string): SessionRecord | undefined {
    const row = this.db.prepare("SELECT * FROM model_sessions WHERE id = ?").get(id);
    return row === undefined ? undefined : toRecord(row);
  }

  require(id: string): SessionRecord {
    const record = this.get(id);
    if (record === undefined) throw new Error(`model session ${id} not found`);
    return record;
  }

  /** The newest open session with the same identity, if any. */
  findOpen(identity: {
    projectId: string;
    stage: string;
    key: string;
    revision: string;
    roleHash: string;
  }): SessionRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM model_sessions
         WHERE project_id = ? AND stage = ? AND key = ? AND revision = ? AND role_hash = ? AND status = 'open'
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(identity.projectId, identity.stage, identity.key, identity.revision, identity.roleHash);
    return row === undefined ? undefined : toRecord(row);
  }

  appendTurn(sessionId: string, turn: AppendTurnInput): SessionTurn {
    const session = this.require(sessionId);
    if (session.status !== "open") throw new Error(`model session ${sessionId} is closed`);
    const last = this.db
      .prepare("SELECT COALESCE(MAX(seq), -1) AS seq FROM model_session_turns WHERE session_id = ?")
      .get(sessionId);
    // A child's own turns continue after the parent's inherited range.
    const base = session.parentSeq === null ? 0 : session.parentSeq + 1;
    const next = Math.max(Number(last?.seq ?? -1) + 1, base);
    this.db
      .prepare(
        `INSERT INTO model_session_turns(session_id, seq, role, content, content_sha256, prompt_version,
           input_tokens, cache_hit_tokens, cache_miss_tokens, output_tokens, reasoning_tokens, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sessionId,
        next,
        turn.role,
        turn.content,
        sha256Hex(turn.content),
        turn.promptVersion ?? null,
        turn.inputTokens ?? null,
        turn.cacheHitTokens ?? null,
        turn.cacheMissTokens ?? null,
        turn.outputTokens ?? null,
        turn.reasoningTokens ?? null,
        this.clock(),
      );
    return toTurn(
      this.db
        .prepare("SELECT * FROM model_session_turns WHERE session_id = ? AND seq = ?")
        .get(sessionId, next) as Record<string, unknown>,
    );
  }

  /** Turns in order, with the parent chain's turns (up to each `parent_seq`) first. */
  listTurns(sessionId: string): SessionTurn[] {
    const chain: SessionRecord[] = [];
    let cursor: SessionRecord | undefined = this.require(sessionId);
    while (cursor !== undefined) {
      chain.unshift(cursor);
      cursor = cursor.parentId === null ? undefined : this.require(cursor.parentId);
    }
    const out: SessionTurn[] = [];
    for (let index = 0; index < chain.length; index += 1) {
      const record = chain[index] as SessionRecord;
      const child = chain[index + 1];
      const limit = child?.parentSeq ?? Number.MAX_SAFE_INTEGER;
      const rows = this.db
        .prepare("SELECT * FROM model_session_turns WHERE session_id = ? AND seq <= ? ORDER BY seq")
        .all(record.id, limit);
      out.push(...rows.map(toTurn));
    }
    return out;
  }

  /** Highest seq of the session's own and inherited turns, or -1 for an empty history. */
  lastSeq(sessionId: string): number {
    const turns = this.listTurns(sessionId);
    return turns.length === 0 ? -1 : (turns[turns.length - 1] as SessionTurn).seq;
  }

  close(sessionId: string): void {
    this.db.prepare("UPDATE model_sessions SET status = 'closed' WHERE id = ?").run(sessionId);
  }
}

/** Adapts a state.db driver connection (`get`/`all`/`run` taking a params array) to {@link SessionDb}. */
type DriverValue = string | number | bigint | null | Uint8Array;

export function sessionDbFromWriter(writer: {
  get(sql: string, params?: readonly DriverValue[]): unknown;
  all(sql: string, params?: readonly DriverValue[]): unknown[];
  run(sql: string, params?: readonly DriverValue[]): unknown;
}): SessionDb {
  return {
    prepare: (sql) => ({
      run: (...params) => writer.run(sql, params as DriverValue[]),
      get: (...params) => writer.get(sql, params as DriverValue[]) as Record<string, unknown> | undefined,
      all: (...params) => writer.all(sql, params as DriverValue[]) as Record<string, unknown>[],
    }),
  };
}

/** True when the connection has the v3 session tables. */
export function hasSessionTables(db: SessionDb): boolean {
  try {
    db.prepare("SELECT 1 FROM model_sessions LIMIT 1").get();
    db.prepare("SELECT 1 FROM model_session_turns LIMIT 1").get();
    return true;
  } catch {
    // The probe query fails exactly when the database predates the v3 session tables.
    return false;
  }
}
