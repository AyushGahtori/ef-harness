import { SchemaInvariantError } from "./errors.js";
import type { MigrationDefinition, SqliteConnection } from "./types.js";

export const STATE_V8_SWARM_EVENTS_MIGRATION_NAME = "state-v8-swarm-events";

/**
 * Append-only Reef swarm event log (REEF-SWARM-SPEC §6.2, §11 phase 0).
 *
 * - `PRIMARY KEY (project_id, seq)` makes the sequence unique per project and is the index that
 *   serves `WHERE project_id = ? AND seq > ? ORDER BY seq` (since() paging).
 * - `payload_json` holds one serialized SwarmEvent; `t` is its discriminator, kept as a column so
 *   readers can skip unknown types without parsing.
 * - UPDATE and DELETE are rejected by triggers. The log is history, not state.
 */
/** The DDL of state v8. Exported so the secret purge can recreate the table in tests with the exact schema. */
export const STATE_V8_SQL = `
CREATE TABLE IF NOT EXISTS swarm_events (
  project_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  t TEXT NOT NULL,
  at INTEGER NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  appended_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, seq)
) STRICT;

CREATE TRIGGER IF NOT EXISTS swarm_events_no_update
BEFORE UPDATE ON swarm_events
BEGIN
  SELECT RAISE(ABORT, 'swarm_events is append-only');
END;

CREATE TRIGGER IF NOT EXISTS swarm_events_no_delete
BEFORE DELETE ON swarm_events
BEGIN
  SELECT RAISE(ABORT, 'swarm_events is append-only');
END;
`;

function assertObject(conn: SqliteConnection, type: "table" | "trigger", name: string): void {
  const row = conn.prepare("SELECT name FROM sqlite_master WHERE type = ? AND name = ?").get(type, name);
  if (row === undefined) throw new SchemaInvariantError(`${type} ${name} was not created`);
}

export const stateV8SwarmEventsMigration: MigrationDefinition = {
  kind: "additive",
  version: 8,
  name: STATE_V8_SWARM_EVENTS_MIGRATION_NAME,
  targetDb: "state",
  apply(conn) {
    conn.exec(STATE_V8_SQL);
  },
  check(conn) {
    assertObject(conn, "table", "swarm_events");
    assertObject(conn, "trigger", "swarm_events_no_update");
    assertObject(conn, "trigger", "swarm_events_no_delete");
  },
};
