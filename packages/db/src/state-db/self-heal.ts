import fs from "node:fs";
import { listDailyBackups, listPreMigrationBackups } from "../migrations/backup.js";
import type { StateDbLogger } from "./types.js";
import { APP_SUPPORTED_SCHEMA_VERSION } from "./constants.js";
import {
  integrityReportOk,
  openStateConnection,
  probeUserVersion,
  readIntegrityReport,
  type StateConnection,
} from "./sqlite-session.js";

/**
 * Repairs a project state.db that fails its open probe, before any session opens.
 *
 * Ladder: (1) WAL checkpoint(TRUNCATE) and integrity_check, (2) REINDEX and integrity_check,
 * (3) replace the database with the newest backup that passes quick_check. The damaged files are
 * always copied to `<name>.corrupt-<stamp>` first and are never deleted, so nothing is lost.
 */
export type StateHealResult =
  | { readonly status: "healthy" }
  | { readonly status: "repaired"; readonly step: "checkpoint" | "reindex"; readonly keptCopy: string }
  | { readonly status: "restored"; readonly backup: string; readonly keptCopy: string }
  | { readonly status: "unrecoverable"; readonly keptCopy: string | null };

export interface StateHealInput {
  readonly databasePath: string;
  readonly backupDirectory: string;
  readonly logger: StateDbLogger;
  readonly now: number;
}

const SIDECAR_SUFFIXES = ["", "-wal", "-shm", "-journal"] as const;

export function healStateDatabase(input: StateHealInput): StateHealResult {
  const { databasePath, logger } = input;
  if (!fs.existsSync(databasePath)) return { status: "healthy" };
  // S11: a file from a newer EF is not ours to judge or repair; the open that follows says to update.
  if (madeByNewerApp(databasePath) || probeFile(databasePath)) return { status: "healthy" };

  const stamp = new Date(input.now).toISOString().replace(/[:.]/gu, "-");
  let keptCopy: string;
  try {
    keptCopy = keepDamagedCopy(databasePath, stamp);
  } catch (error) {
    logger.error("state.db self-heal could not preserve the damaged files; nothing was changed", {
      event: "state_db.heal.keep_failed",
      databasePath,
      message: errorText(error),
    });
    return { status: "unrecoverable", keptCopy: null };
  }
  logger.warn("state.db failed its open probe; starting self-heal", {
    event: "state_db.heal.start",
    databasePath,
    keptCopy,
  });

  attemptRepair(databasePath, (connection) => connection.exec("PRAGMA wal_checkpoint(TRUNCATE)"));
  if (probeFile(databasePath)) {
    logger.warn("state.db repaired by WAL checkpoint", { event: "state_db.heal.repaired", step: "checkpoint", keptCopy });
    return { status: "repaired", step: "checkpoint", keptCopy };
  }

  attemptRepair(databasePath, (connection) => connection.exec("REINDEX"));
  if (probeFile(databasePath)) {
    logger.warn("state.db repaired by REINDEX", { event: "state_db.heal.repaired", step: "reindex", keptCopy });
    return { status: "repaired", step: "reindex", keptCopy };
  }

  for (const backup of newestFirst(listBackups(input.backupDirectory))) {
    if (madeByNewerApp(backup) || !probeFile(backup)) {
      logger.warn("state.db backup failed quick_check; trying an older one", {
        event: "state_db.heal.backup_rejected",
        backup,
      });
      continue;
    }
    try {
      removeLiveFiles(databasePath);
      fs.copyFileSync(backup, databasePath);
    } catch (error) {
      logger.error("state.db restore from backup failed", {
        event: "state_db.heal.restore_failed",
        backup,
        message: errorText(error),
      });
      return { status: "unrecoverable", keptCopy };
    }
    if (probeFile(databasePath)) {
      logger.warn("state.db restored from the newest good backup; writes since that backup are not in it", {
        event: "state_db.heal.restored",
        backup,
        keptCopy,
      });
      return { status: "restored", backup, keptCopy };
    }
  }

  logger.error("state.db could not be repaired from checkpoint, REINDEX or any backup", {
    event: "state_db.heal.unrecoverable",
    databasePath,
    keptCopy,
  });
  return { status: "unrecoverable", keptCopy };
}

/** True when the file's schema version is above what this copy reads. An unreadable file answers false. */
function madeByNewerApp(file: string): boolean {
  try {
    return probeUserVersion(file) > APP_SUPPORTED_SCHEMA_VERSION;
  } catch {
    return false;
  }
}

/**
 * Opens the file read-only and runs a full integrity_check. quick_check is not enough: it does not
 * compare index contents with the table, so a stale index would pass it. Never throws.
 */
function probeFile(file: string): boolean {
  let connection: StateConnection | undefined;
  try {
    connection = openStateConnection(file, "readonly");
    return integrityReportOk(readIntegrityReport(connection, "integrity_check"));
  } catch {
    return false;
  } finally {
    connection?.close();
  }
}

/** Runs one repair statement on the live file. A failure is recorded by the following probe, not thrown. */
function attemptRepair(file: string, run: (connection: StateConnection) => void): void {
  let connection: StateConnection | undefined;
  try {
    connection = openStateConnection(file, "readwrite");
    run(connection);
  } catch {
    // The integrity probe after this step decides whether the repair worked.
  } finally {
    connection?.close();
  }
}

function keepDamagedCopy(databasePath: string, stamp: string): string {
  const kept = `${databasePath}.corrupt-${stamp}`;
  for (const suffix of SIDECAR_SUFFIXES) {
    const source = `${databasePath}${suffix}`;
    if (fs.existsSync(source)) fs.copyFileSync(source, `${kept}${suffix}`);
  }
  return kept;
}

function removeLiveFiles(databasePath: string): void {
  for (const suffix of SIDECAR_SUFFIXES) {
    fs.rmSync(`${databasePath}${suffix}`, { force: true });
  }
}

function listBackups(backupDirectory: string): string[] {
  return [...listPreMigrationBackups(backupDirectory), ...listDailyBackups(backupDirectory, "state")];
}

function newestFirst(files: readonly string[]): string[] {
  return [...files].sort((left, right) => {
    const delta = fs.statSync(right).mtimeMs - fs.statSync(left).mtimeMs;
    return delta !== 0 ? delta : right.localeCompare(left);
  });
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
