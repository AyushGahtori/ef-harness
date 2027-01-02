import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { loadCanonicalSqlAsset, registerEfSearchText, stateV2Sql } from "@ef-harness/db";

/**
 * Opens one state.db with the canonical schema and the additive v2 migration.
 * Steering messages share this file. They do not create a second database.
 *
 * The tables are made in one step: a process that is killed meanwhile leaves none of them, where half of them kept every
 * later start from opening the file. A file that such a kill left half made holds nothing yet and is made again.
 */
export function openSteeringState(location: string): DatabaseSync {
  const db = connect(location);
  try {
    create(db);
    return db;
  } catch (error) {
    const halfMade = location !== ":memory:" && isHalfMade(db);
    db.close();
    if (!halfMade) throw error;
  }
  for (const suffix of ["", "-wal", "-shm", "-journal"]) fs.rmSync(`${location}${suffix}`, { force: true });
  const fresh = connect(location);
  create(fresh);
  return fresh;
}

function connect(location: string): DatabaseSync {
  const db = new DatabaseSync(location);
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  registerEfSearchText(db);
  return db;
}

/** `last_rev` is written after the last table, so a file without it was never finished. One with nodes is never touched. */
function isHalfMade(db: DatabaseSync): boolean {
  const has = (table: string): boolean =>
    db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
  if (has("meta") && db.prepare("SELECT 1 AS ok FROM meta WHERE key = 'last_rev'").get() !== undefined) return false;
  return !has("nodes") || db.prepare("SELECT 1 AS ok FROM nodes LIMIT 1").get() === undefined;
}

function create(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    createTables(db);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function createTables(db: DatabaseSync): void {
  const nodes = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'nodes'").get();
  if (!nodes) {
    db.exec(loadCanonicalSqlAsset("stateSql"));
    db.exec("INSERT INTO meta(key, value) VALUES ('last_rev', '0') ON CONFLICT(key) DO NOTHING");
    db.exec(
      "INSERT OR IGNORE INTO project_runtime(id, state, current_wave, paused, updated_rev) VALUES (1, 'WAVES', 1, 0, 0)",
    );
  }
  db.exec(stateV2Sql());
}
