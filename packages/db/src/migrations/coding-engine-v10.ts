import { SchemaInvariantError } from "./errors.js";
import type { MigrationDefinition, SqliteConnection } from "./types.js";

export const STATE_V10_CODING_ENGINE_MIGRATION_NAME = "state-v10-coding-engine";

/**
 * Coding-engine governance & deduplication tables (W1.1 & W2.1):
 * - `assumptions`: 3-tier assumption ledger so every non-authoritative worker assumption is
 *   tracked, reviewable by the Feature Spec Critic, and surfaced in EF Center.
 * - `verification_cache`: deterministic `(tree_sha, check_kind)` memoization so identical trees
 *   never re-run redundant AST/typecheck scans across L2/L4/L5/L6A.
 */
export const STATE_V10_SQL = `
CREATE TABLE IF NOT EXISTS assumptions (
  id           TEXT PRIMARY KEY,
  task_id      TEXT NOT NULL,
  attempt_id   TEXT,
  feature      TEXT,
  topic        TEXT NOT NULL,
  assumption   TEXT NOT NULL,
  impact       TEXT NOT NULL CHECK (impact IN ('low','medium','high')),
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','overridden','escalated')),
  kb_query     TEXT,
  related_ids  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(related_ids)),
  created_at   INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS assumptions_by_task ON assumptions(task_id, created_at);
CREATE INDEX IF NOT EXISTS assumptions_by_status ON assumptions(status, impact);

CREATE TABLE IF NOT EXISTS verification_cache (
  tree_sha     TEXT NOT NULL,
  check_kind   TEXT NOT NULL,
  passed       INTEGER NOT NULL CHECK (passed IN (0,1)),
  summary      TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (tree_sha, check_kind)
) STRICT, WITHOUT ROWID;
`;

function assertTable(conn: SqliteConnection, name: string): void {
  const row = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  if (row === undefined) throw new SchemaInvariantError(`table ${name} was not created`);
}

export const stateV10CodingEngineMigration: MigrationDefinition = {
  kind: "additive",
  version: 10,
  name: STATE_V10_CODING_ENGINE_MIGRATION_NAME,
  targetDb: "state",
  apply(conn) {
    conn.exec(STATE_V10_SQL);
  },
  check(conn) {
    assertTable(conn, "assumptions");
    assertTable(conn, "verification_cache");
  },
};
