import { SchemaInvariantError } from "./errors.js";
import type { MigrationDefinition, SqliteConnection } from "./types.js";

export const STATE_V9_DISCOVERY_TURN_THREAD_MIGRATION_NAME = "state-v9-discovery-turn-thread";

/**
 * Discovery turns record the chat thread (the OpenCode session id) that wrote them, so one folder's chats do not
 * share one discovery transcript (BUG-030). The column is nullable: rows written before this migration stay NULL
 * ("legacy"), and only a read with no thread id sees them. Turn ids stay unique per project (the table's primary key),
 * so numbering is not restarted per thread.
 */
const STATE_V9_INDEX_SQL = `
CREATE INDEX IF NOT EXISTS turns_by_thread ON turns(thread_id, created_at);
`;

function columnNames(conn: SqliteConnection, table: string): Set<string> {
  return new Set(conn.prepare(`PRAGMA table_info(${table})`).all().map((row) => String(row.name)));
}

export const stateV9DiscoveryTurnThreadMigration: MigrationDefinition = {
  kind: "additive",
  version: 9,
  name: STATE_V9_DISCOVERY_TURN_THREAD_MIGRATION_NAME,
  targetDb: "state",
  apply(conn) {
    // Checked first: re-running on a database that already has the column (or the schema file's shape) is a no-op.
    if (!columnNames(conn, "turns").has("thread_id")) {
      conn.exec("ALTER TABLE turns ADD COLUMN thread_id TEXT");
    }
    conn.exec(STATE_V9_INDEX_SQL);
  },
  check(conn) {
    if (!columnNames(conn, "turns").has("thread_id")) {
      throw new SchemaInvariantError("turns.thread_id was not added");
    }
  },
};
