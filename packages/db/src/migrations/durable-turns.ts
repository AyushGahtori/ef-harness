import { SchemaInvariantError } from "./errors.js";
import type { MigrationDefinition, SqliteConnection } from "./types.js";

export const STATE_DURABLE_TURNS_MIGRATION_NAME = "state-durable-turns-and-claims";
export const GLOBAL_EF_LINKS_MIGRATION_NAME = "global-ef-links";

/**
 * chat_turns used to be created at runtime (`CREATE TABLE IF NOT EXISTS` in the daemon), so the
 * base shape is repeated here for databases that never opened a project. The new columns make a
 * turn durable while it streams: `status` (streaming | complete | interrupted), `op_id` (the
 * request that produced it, unique per role so a retry cannot add a second row), `parent_turn`
 * (the user turn an assistant turn answers) and `updated_at` (last checkpoint).
 */
const CHAT_TURNS_BASE_SQL = `
CREATE TABLE IF NOT EXISTS chat_turns (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  id         TEXT NOT NULL UNIQUE,
  work_item  TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  target     TEXT,
  text       TEXT NOT NULL,
  card_json  TEXT,
  meta_json  TEXT,
  created_at INTEGER NOT NULL
) STRICT;
`;

const CHAT_TURN_COLUMNS: readonly { readonly name: string; readonly ddl: string }[] = [
  {
    name: "status",
    ddl: "ALTER TABLE chat_turns ADD COLUMN status TEXT NOT NULL DEFAULT 'complete' CHECK (status IN ('streaming', 'complete', 'interrupted'))",
  },
  { name: "op_id", ddl: "ALTER TABLE chat_turns ADD COLUMN op_id TEXT" },
  { name: "parent_turn", ddl: "ALTER TABLE chat_turns ADD COLUMN parent_turn TEXT" },
  { name: "updated_at", ddl: "ALTER TABLE chat_turns ADD COLUMN updated_at INTEGER" },
];

const STATE_V4_SQL = `
CREATE UNIQUE INDEX IF NOT EXISTS chat_turns_op_role
  ON chat_turns(op_id, role) WHERE op_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS chat_turns_status
  ON chat_turns(status) WHERE status <> 'complete';

CREATE TABLE IF NOT EXISTS run_claims (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('discovery_turn', 'steering_turn', 'pipeline_stage', 'build_run')),
  op_id TEXT,
  payload TEXT NOT NULL DEFAULT '{}',
  started_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 1,
  released_at INTEGER,
  outcome TEXT
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS run_claims_open_op
  ON run_claims(kind, op_id) WHERE released_at IS NULL AND op_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS run_claims_open
  ON run_claims(project_id, released_at) WHERE released_at IS NULL;

-- Which EF project an outbox event belongs to. Kept beside the outbox rather than inside the event payload, so
-- existing payload shapes do not change and replay can still tag every event with its project.
CREATE TABLE IF NOT EXISTS outbox_project (
  seq INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL
) STRICT;
`;

function columnNames(conn: SqliteConnection, table: string): Set<string> {
  return new Set(conn.prepare(`PRAGMA table_info(${table})`).all().map((row) => String(row.name)));
}

function assertTable(conn: SqliteConnection, name: string): void {
  const row = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  if (row === undefined) throw new SchemaInvariantError(`table ${name} was not created`);
}

export const stateDurableTurnsMigration: MigrationDefinition = {
  kind: "additive",
  version: 4,
  name: STATE_DURABLE_TURNS_MIGRATION_NAME,
  targetDb: "state",
  apply(conn) {
    conn.exec(CHAT_TURNS_BASE_SQL);
    const present = columnNames(conn, "chat_turns");
    for (const column of CHAT_TURN_COLUMNS) {
      if (!present.has(column.name)) conn.exec(column.ddl);
    }
    conn.exec(STATE_V4_SQL);
  },
  check(conn) {
    assertTable(conn, "chat_turns");
    assertTable(conn, "run_claims");
    assertTable(conn, "outbox_project");
    const present = columnNames(conn, "chat_turns");
    for (const column of CHAT_TURN_COLUMNS) {
      if (!present.has(column.name)) throw new SchemaInvariantError(`chat_turns.${column.name} was not added`);
    }
  },
};

/**
 * Joins an OpenCode project/session to the EF project and work item it drives, so either side can
 * rebuild the other's view after a reinstall or a moved folder.
 */
const GLOBAL_V3_SQL = `
CREATE TABLE IF NOT EXISTS ef_links (
  opencode_project_id TEXT NOT NULL,
  opencode_session_id TEXT NOT NULL,
  ef_project_id TEXT NOT NULL,
  work_item_id TEXT,
  created_at INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('primary', 'thread', 'gateway')),
  PRIMARY KEY (opencode_session_id, role)
) STRICT, WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS ef_links_by_project ON ef_links(ef_project_id);
`;

export const globalEfLinksMigration: MigrationDefinition = {
  kind: "additive",
  version: 3,
  name: GLOBAL_EF_LINKS_MIGRATION_NAME,
  targetDb: "global",
  apply(conn) {
    conn.exec(GLOBAL_V3_SQL);
  },
  check(conn) {
    assertTable(conn, "ef_links");
  },
};
