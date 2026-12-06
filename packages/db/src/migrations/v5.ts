import { SchemaInvariantError } from "./errors.js";
import type { MigrationDefinition } from "./types.js";

export const STATE_V5_MIGRATION_NAME = "state-v5-baseline-debt";

/**
 * Debt that already existed in an imported repository when the harness first read it. The
 * brownfield service records one row per static-audit finding in the baseline checkout. Gates read
 * it to tell debt the user already had from a defect a worker introduced.
 *
 * `fingerprint` is sha256(rule_id | path | normalized snippet), so a moved line is the same debt.
 */
const STATE_V5_SQL = `
CREATE TABLE IF NOT EXISTS baseline_debt (
  fingerprint TEXT PRIMARY KEY,
  baseline_commit TEXT NOT NULL,
  path TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  line INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','fixed','waived','superseded'))
) STRICT;

CREATE INDEX IF NOT EXISTS baseline_debt_by_path ON baseline_debt(path, status);
`;

export const stateV5Migration: MigrationDefinition = {
  kind: "additive",
  version: 6,
  name: STATE_V5_MIGRATION_NAME,
  targetDb: "state",
  apply(conn) {
    conn.exec(STATE_V5_SQL);
  },
  check(conn) {
    const row = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'baseline_debt'").get();
    if (row === undefined) throw new SchemaInvariantError("table baseline_debt was not created");
  },
};
