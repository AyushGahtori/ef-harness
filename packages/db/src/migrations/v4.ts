import { SchemaInvariantError } from "./errors.js";
import type { MigrationDefinition } from "./types.js";

export const STATE_V4_MIGRATION_NAME = "state-v4-component-node-kind";

/**
 * The brownfield L0 scan records observed `component` nodes. The kind used to be inserted at
 * runtime when a repository was opened; it is now part of the schema like every other kind.
 * Idempotent, so a database that already received the runtime row upgrades cleanly.
 */
const STATE_V4_SQL = `INSERT OR IGNORE INTO node_kinds(kind, is_requirement) VALUES ('component', 0);`;

export const stateV4Migration: MigrationDefinition = {
  kind: "data",
  version: 5,
  name: STATE_V4_MIGRATION_NAME,
  targetDb: "state",
  apply(conn) {
    conn.exec(STATE_V4_SQL);
  },
  check(conn) {
    const row = conn.prepare("SELECT kind FROM node_kinds WHERE kind = 'component'").get();
    if (row === undefined) throw new SchemaInvariantError("node kind component was not created");
  },
};
