import { SchemaInvariantError } from "./errors.js";
import type { MigrationDefinition, SqliteConnection } from "./types.js";

export const STATE_V3_MIGRATION_NAME = "state-v3-model-sessions";

/**
 * Persisted model conversations. A session is an append-only list of turns; a child session
 * shares its parent's turns up to `parent_seq` (that is how fan-out stages share a cached prefix).
 */
const STATE_V3_SQL = `
CREATE TABLE IF NOT EXISTS model_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  key TEXT NOT NULL,
  parent_id TEXT,
  parent_seq INTEGER,
  revision TEXT NOT NULL,
  role_hash TEXT NOT NULL,
  snapshot_sha256 TEXT,
  status TEXT NOT NULL CHECK (status IN ('open','closed')),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS model_sessions_lookup
  ON model_sessions(project_id, stage, key, revision, role_hash, status);

CREATE TABLE IF NOT EXISTS model_session_turns (
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  prompt_version TEXT,
  input_tokens INTEGER,
  cache_hit_tokens INTEGER,
  cache_miss_tokens INTEGER,
  output_tokens INTEGER,
  reasoning_tokens INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, seq)
);
`;

const STATE_V3_TABLES = ["model_sessions", "model_session_turns"] as const;

function assertTable(conn: SqliteConnection, name: string): void {
  const row = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  if (row === undefined) throw new SchemaInvariantError(`table ${name} was not created`);
}

export const stateV3Migration: MigrationDefinition = {
  kind: "additive",
  version: 3,
  name: STATE_V3_MIGRATION_NAME,
  targetDb: "state",
  apply(conn) {
    conn.exec(STATE_V3_SQL);
  },
  check(conn) {
    for (const table of STATE_V3_TABLES) assertTable(conn, table);
  },
};
