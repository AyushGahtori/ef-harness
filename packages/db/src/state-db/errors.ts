import type { SafeModeDiagnostics, SafeModeReason } from "./types.js";

export {
  AttachedDatabaseForbiddenError,
  NestedImmediateTransactionError as NestedWriteTransactionError,
} from "../driver/errors.js";

export class ProjectSafeModeError extends Error {
  readonly reason: SafeModeReason;
  readonly diagnostics: SafeModeDiagnostics;

  constructor(reason: SafeModeReason, diagnostics: SafeModeDiagnostics) {
    super(
      `Project is in safe mode (${reason}). New task dispatches and mutating writes are refused. ${diagnostics.message}`,
    );
    this.name = "ProjectSafeModeError";
    this.reason = reason;
    this.diagnostics = diagnostics;
  }
}

export class ReadOnlyDatabaseError extends Error {
  constructor(message = "This project is open read-only because another EF window has it, so nothing was saved. Close that window, then choose \"Use it here\".") {
    super(message);
    this.name = "ReadOnlyDatabaseError";
  }
}

export class DatabaseVersionTooNewError extends Error {
  readonly dbVersion: number;
  readonly supportedVersion: number;
  readonly backupDirectory: string;

  constructor(dbVersion: number, supportedVersion: number, backupDirectory: string) {
    super(
      `This project's data was made by a newer EF. Nothing was changed. Update this copy of EF, then open the project again, or use "Restore an older copy" on the EF screen. (data version ${dbVersion}, this copy reads up to ${supportedVersion}; backups are in ${backupDirectory})`,
    );
    this.name = "DatabaseVersionTooNewError";
    this.dbVersion = dbVersion;
    this.supportedVersion = supportedVersion;
    this.backupDirectory = backupDirectory;
  }
}

export class DatabaseSchemaVersionError extends Error {
  readonly dbVersion: number;
  readonly supportedVersion: number;

  constructor(dbVersion: number, supportedVersion: number) {
    super(
      `Database schema version ${dbVersion} does not match the supported version ${supportedVersion}.`,
    );
    this.name = "DatabaseSchemaVersionError";
    this.dbVersion = dbVersion;
    this.supportedVersion = supportedVersion;
  }
}

export class WalModeRequiredError extends Error {
  readonly journalMode: string;

  constructor(journalMode: string) {
    super(`state.db must stay in WAL mode, but PRAGMA journal_mode returned ${journalMode}.`);
    this.name = "WalModeRequiredError";
    this.journalMode = journalMode;
  }
}

export class ClosedDatabaseError extends Error {
  constructor() {
    super("This project database handle is closed.");
    this.name = "ClosedDatabaseError";
  }
}

export class WorldReadableProjectPathError extends Error {
  readonly projectDir: string;

  constructor(projectDir: string) {
    super(
      `Refusing to place state.db at ${projectDir}. Project files must stay inside the current user profile and must not use a world-readable path.`,
    );
    this.name = "WorldReadableProjectPathError";
    this.projectDir = projectDir;
  }
}
