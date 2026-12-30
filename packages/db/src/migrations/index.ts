export {
  BackupVerificationError,
  DatabaseNewerThanAppError,
  ForeignKeyIntegrityError,
  InsufficientDiskSpaceError,
  IntegrityCheckError,
  MigrationFailedError,
  MigrationRegistryError,
  ReadersActiveError,
  RebuildContractError,
  SchemaInvariantError,
  SchemaVersionGapError,
  SearchIndexDriftError,
  ViewInvariantError,
  WorkNotParkedError,
} from "./errors.js";
export {
  DAILY_BACKUP_RETENTION,
  bytesNeededForVacuum,
  dailyBackupName,
  fileFingerprint,
  listDailyBackups,
  listPreMigrationBackups,
  renameWithRetry,
  restoreVacuumBackup,
  runDailyRollingBackup,
  runBackupBefore,
  planCopyOf,
  codeFileOf,
  assertDatabaseFileHealthy,
  statfsDiskSpace,
  vacuumBytesNeeded,
} from "./backup.js";
export type { DailyRollingBackupOptions, DailyRollingBackupResult } from "./backup.js";
export { createNodeSqliteConnectionFactory, openNodeSqliteConnection } from "./connection.js";
export {
  connectGlobalBrokerDb,
  listNeedsRepairProjects,
  markProjectNeedsRepair,
  readProjectStatus,
} from "./needs-repair.js";
export { PRODUCTION_SCHEMA_VERSION, productionMigrations } from "./production.js";
export { STATE_V8_SWARM_EVENTS_MIGRATION_NAME, stateV8SwarmEventsMigration } from "./swarm-events.js";
export {
  STATE_V10_CODING_ENGINE_MIGRATION_NAME,
  STATE_V10_SQL,
  stateV10CodingEngineMigration,
} from "./coding-engine-v10.js";
export { GITHUB_RATE_STATE_SQL, stateV2Sql } from "./v2.js";
export {
  GLOBAL_COMBINATION_HANDOFFS_MIGRATION_NAME,
  GLOBAL_V4_SQL,
  STATE_V6_MIGRATION_NAME,
  STATE_V6_SQL,
  globalCombinationHandoffsMigration,
  stateV6Migration,
} from "./v6.js";
export {
  FTS_PENDING_META_KEY,
  STATE_GRAPH_VIEWS,
  rebuildNodesSearchIndexes,
  runTwelveStepRebuild,
  verifyNodesSearchIndexes,
} from "./rebuild.js";
export { maxKnownSchemaVersion, validateMigrationRegistry } from "./registry.js";
export { rehearseMigration } from "./rehearse.js";
export type { RehearseMigrationOptions } from "./rehearse.js";
export { MigrationRunner, migrateDatabase } from "./runner.js";
export type { MigrationRunnerOptions } from "./runner.js";
export { efSearchText } from "./search-text.js";
export { REPAIR_OPTIONS, systemClock } from "./types.js";
export type {
  AppliedMigration,
  Clock,
  DiskSpaceProbe,
  GlobalBrokerDb,
  MigrateDatabaseOptions,
  MigrationDefinition,
  MigrationKind,
  MigrationOutcome,
  MigrationSuccess,
  NeedsRepairResult,
  ProjectStatus,
  ProjectTarget,
  RehearsalReport,
  RepairOption,
  SqlRow,
  SqlValue,
  SqliteConnection,
  SqliteConnectionFactory,
  SqliteStatement,
  TargetDb,
  TwelveStepRebuildPlan,
  WorkerReaderPool,
} from "./types.js";
