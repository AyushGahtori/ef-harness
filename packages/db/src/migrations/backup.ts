import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BackupVerificationError, InsufficientDiskSpaceError } from "./errors.js";
import { createNodeSqliteConnectionFactory } from "./connection.js";
import { deleteOwnedFolder } from "../owned-folder.js";
import { errorText, isDiskFullError, readPragmaNumber, sqlitePath } from "./sql.js";
import type { DiskSpaceProbe, SqliteConnection, TargetDb } from "./types.js";

const RETRYABLE_RENAME = new Set(["EPERM", "EBUSY", "EACCES"]);

export function fileFingerprint(dbPath: string): string {
  const parts = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}-journal`];
  return parts
    .map((file) => {
      if (!fs.existsSync(file)) return "-";
      const hash = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
      return `${fs.statSync(file).size}:${hash}`;
    })
    .join("|");
}

export function bytesNeededForVacuum(pageCount: number, freelistCount: number, pageSize: number): number {
  const pages = Math.max(1, pageCount - Math.max(0, freelistCount));
  const size = pageSize > 0 ? pageSize : 4096;
  return pages * size;
}

export function vacuumBytesNeeded(conn: SqliteConnection): number {
  return bytesNeededForVacuum(
    readPragmaNumber(conn, "page_count"),
    readPragmaNumber(conn, "freelist_count"),
    readPragmaNumber(conn, "page_size"),
  );
}

export function statfsAvailableBytes(directory: string): number {
  const stats = fs.statfsSync(directory);
  return Number(stats.bavail) * Number(stats.bsize);
}

export const statfsDiskSpace: DiskSpaceProbe = {
  availableBytes: statfsAvailableBytes,
};

export function assertDiskSpace(input: {
  readonly dbPath: string;
  readonly directory: string;
  readonly bytesNeeded: number;
  readonly diskSpace: DiskSpaceProbe;
}): void {
  const bytesAvailable = input.diskSpace.availableBytes(input.directory);
  if (!Number.isFinite(bytesAvailable) || bytesAvailable < input.bytesNeeded) {
    throw new InsufficientDiskSpaceError({
      dbPath: input.dbPath,
      bytesNeeded: input.bytesNeeded,
      bytesAvailable: Number.isFinite(bytesAvailable) ? bytesAvailable : 0,
    });
  }
}

export function diskProbeDirectory(backupsDir: string, dbPath: string): string {
  let current = backupsDir;
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return path.dirname(dbPath);
    current = parent;
  }
  return current;
}

export function preMigrationBackupName(oldVersion: number, newVersion: number, timestamp: number): string {
  return `pre-migration-v${oldVersion}-to-v${newVersion}-${timestamp}.db`;
}

export function listPreMigrationBackups(backupsDir: string): string[] {
  if (!fs.existsSync(backupsDir)) return [];
  const names = fs.readdirSync(backupsDir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of names) {
    if (!entry.isFile()) continue;
    if (!entry.name.startsWith("pre-migration-") || !entry.name.endsWith(".db")) continue;
    files.push(path.join(backupsDir, entry.name));
  }
  files.sort((left, right) => left.localeCompare(right));
  return files;
}

export const DAILY_BACKUP_RETENTION = 7;

export function dailyBackupName(targetDb: TargetDb, timestampMs = Date.now()): string {
  const date = new Date(timestampMs);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `daily-${targetDb}-${year}-${month}-${day}.db`;
}

export function listDailyBackups(backupsDir: string, targetDb?: TargetDb): string[] {
  if (!fs.existsSync(backupsDir)) return [];
  const prefix = targetDb ? `daily-${targetDb}-` : "daily-";
  const files: string[] = [];
  for (const entry of fs.readdirSync(backupsDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!entry.name.startsWith(prefix) || !entry.name.endsWith(".db")) continue;
    files.push(path.join(backupsDir, entry.name));
  }
  files.sort((left, right) => left.localeCompare(right));
  return files;
}

/** How many "before a risky step" copies are kept. */
export const BEFORE_BACKUP_RETENTION = 5;

/** Which finished plan and which code a copy holds; null when it has no plan yet or cannot be read. */
function contentOf(backupFile: string): { readonly plan: string; readonly code: string } | null {
  try {
    const conn = createNodeSqliteConnectionFactory().open(backupFile, { readOnly: true, targetDb: "state" });
    try {
      const row = conn.prepare("SELECT value FROM meta WHERE key = 'pipeline_plan_snapshot'").get();
      const tasks = (JSON.parse(String(row?.value)) as { tasks?: readonly { taskId?: string; title?: string }[] }).tasks ?? [];
      if (tasks.length === 0) return null;
      const code = codeFileOf(backupFile);
      return { plan: JSON.stringify(tasks.map((task) => [task.taskId, task.title])), code: fs.existsSync(code) ? fs.readFileSync(code, "utf8") : "" };
    } finally {
      conn.close();
    }
  } catch {
    return null;
  }
}

/**
 * The copies over the limit. A near duplicate (same plan and code as an earlier copy) goes first, then a copy that is
 * not the first of its plan, then the oldest. The newest is never one of them.
 */
function surplus(backupsDir: string, names: readonly string[]): string[] {
  if (names.length <= BEFORE_BACKUP_RETENTION) return [];
  const content = new Map(names.map((name) => [name, contentOf(path.join(backupsDir, name))] as const));
  const left = [...names];
  const gone: string[] = [];
  while (left.length > BEFORE_BACKUP_RETENTION) {
    const older = left.slice(0, -1);
    const seenEarlier = (name: string, same: (a: { plan: string; code: string }, b: { plan: string; code: string }) => boolean): boolean => {
      const mine = content.get(name);
      return left.slice(0, left.indexOf(name)).some((other) => {
        const theirs = content.get(other);
        return mine && theirs ? same(mine, theirs) : false;
      });
    };
    const next =
      older.find((name) => seenEarlier(name, (a, b) => a.plan === b.plan && a.code === b.code)) ??
      older.find((name) => seenEarlier(name, (a, b) => a.plan === b.plan)) ??
      older[0]!;
    left.splice(left.indexOf(next), 1);
    gone.push(next);
  }
  return gone;
}

/**
 * D2: a checked copy of a project's database before a risky step (a build, a redesign). Keeps five, the first of each
 * finished plan before others, and removes copies that stopped halfway.
 */
export function runBackupBefore(options: {
  readonly dbPath: string;
  readonly backupsDir: string;
  readonly step: string;
  readonly now?: number;
  /** The exported plan files; copied beside the database copy. */
  readonly planDir?: string;
  /** Which code goes with the records; saved beside the copy. */
  readonly code?: string;
}): string {
  const now = options.now ?? Date.now();
  fs.mkdirSync(options.backupsDir, { recursive: true });
  for (const name of fs.readdirSync(options.backupsDir)) {
    if (!/\.(tmp|tmp-journal|restoring|restoring\.plans)$/.test(name)) continue;
    const half = path.join(options.backupsDir, name);
    // An hour old: not one another process is writing right now.
    if (now - fs.statSync(half).mtimeMs > 3_600_000) fs.rmSync(half, { recursive: true, force: true });
  }
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  const destination = path.join(options.backupsDir, `before-${stamp}-${options.step.replace(/[^a-z0-9-]+/gi, "-")}.db`);
  const temp = `${destination}.${String(process.pid)}.tmp`;
  const conn = createNodeSqliteConnectionFactory().open(options.dbPath, { readOnly: false, targetDb: "state" });
  try {
    vacuumInto(conn, temp, "state", vacuumBytesNeeded(conn));
  } finally {
    conn.close();
  }
  fs.renameSync(temp, destination);
  if (options.code !== undefined) fs.writeFileSync(codeFileOf(destination), options.code, "utf8");
  if (options.planDir !== undefined && fs.existsSync(options.planDir)) fs.cpSync(options.planDir, planCopyOf(destination), { recursive: true });
  const all = fs.readdirSync(options.backupsDir).filter((name) => name.startsWith("before-") && name.endsWith(".db")).sort();
  // Restoring saves a copy too. They are counted apart, or a few restores would push out the copies worth going back to.
  const restores = all.filter((name) => name.endsWith("-restore.db"));
  const others = all.filter((name) => !name.endsWith("-restore.db"));
  for (const old of [...surplus(options.backupsDir, others), ...surplus(options.backupsDir, restores)]) {
    const gone = path.join(options.backupsDir, old);
    fs.rmSync(gone, { force: true });
    fs.rmSync(codeFileOf(gone), { force: true });
    deleteOwnedFolder(planCopyOf(gone), options.backupsDir);
  }
  return destination;
}

/** Where the plan files of a "before" copy are kept. */
export function planCopyOf(backupFile: string): string {
  return backupFile.replace(/\.db$/, ".plans");
}

/** Where a copy notes which code goes with it. */
export function codeFileOf(backupFile: string): string {
  return backupFile.replace(/\.db$/, ".code");
}

export interface DailyRollingBackupOptions {
  readonly dbPath: string;
  readonly backupsDir: string;
  readonly targetDb: TargetDb;
  readonly conn?: SqliteConnection;
  readonly now?: number;
  readonly maxCopies?: number;
  readonly diskSpace?: DiskSpaceProbe;
}

export interface DailyRollingBackupResult {
  readonly created: boolean;
  readonly path: string;
  readonly pruned: readonly string[];
}

/**
 * Takes at most one verified `VACUUM INTO` snapshot per UTC day for `global.db` or `state.db`,
 * retaining the `maxCopies` (default 7) newest daily copies.
 */
export function runDailyRollingBackup(options: DailyRollingBackupOptions): DailyRollingBackupResult {
  const now = options.now ?? Date.now();
  const maxCopies = Math.max(1, options.maxCopies ?? DAILY_BACKUP_RETENTION);
  const destination = path.join(options.backupsDir, dailyBackupName(options.targetDb, now));
  const pruneOld = (): string[] => {
    const existing = listDailyBackups(options.backupsDir, options.targetDb);
    const pruned: string[] = [];
    while (existing.length > maxCopies) {
      const oldest = existing.shift();
      if (!oldest) break;
      fs.rmSync(oldest, { force: true });
      fs.rmSync(codeFileOf(oldest), { force: true });
      pruned.push(oldest);
    }
    return pruned;
  };

  if (fs.existsSync(destination) && fs.statSync(destination).size > 0) {
    return { created: false, path: destination, pruned: pruneOld() };
  }

  const ownedConn = options.conn === undefined;
  const conn =
    options.conn ??
    createNodeSqliteConnectionFactory().open(options.dbPath, {
      readOnly: false,
      targetDb: options.targetDb,
    });
  try {
    const bytesNeeded = vacuumBytesNeeded(conn);
    assertDiskSpace({
      dbPath: options.dbPath,
      directory: diskProbeDirectory(options.backupsDir, options.dbPath),
      bytesNeeded,
      diskSpace: options.diskSpace ?? statfsDiskSpace,
    });
    const tempDestination = `${destination}.${process.pid}.${now}.tmp`;
    fs.rmSync(tempDestination, { force: true });
    vacuumInto(conn, tempDestination, options.targetDb, bytesNeeded);
    fs.rmSync(destination, { force: true });
    fs.renameSync(tempDestination, destination);
    return { created: true, path: destination, pruned: pruneOld() };
  } finally {
    if (ownedConn) conn.close();
  }
}

function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return "";
}

export async function renameWithRetry(
  from: string,
  to: string,
  deps?: {
    readonly rename?: (from: string, to: string) => void;
    readonly sleep?: (ms: number) => Promise<void>;
  },
): Promise<void> {
  const rename = deps?.rename ?? ((source: string, dest: string) => fs.renameSync(source, dest));
  const sleep = deps?.sleep ?? delay;
  const maxAttempts = 10;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      const retry = RETRYABLE_RENAME.has(errorCode(error));
      if (!retry || attempt === maxAttempts) throw error;
      const wait = Math.min(1000, 50 * 2 ** (attempt - 1));
      await sleep(wait);
    }
  }
}

async function removeWithRetry(file: string): Promise<void> {
  if (!fs.existsSync(file)) return;
  const maxAttempts = 10;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      fs.rmSync(file, { force: true });
      return;
    } catch (error) {
      const retry = RETRYABLE_RENAME.has(errorCode(error));
      if (!retry || attempt === maxAttempts) throw error;
      await delay(Math.min(1000, 50 * 2 ** (attempt - 1)));
    }
  }
}

export async function removeSidecars(dbPath: string): Promise<void> {
  await removeWithRetry(`${dbPath}-wal`);
  await removeWithRetry(`${dbPath}-shm`);
  await removeWithRetry(`${dbPath}-journal`);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function assertDatabaseFileHealthy(dbPath: string, targetDb: TargetDb = "state"): void {
  const factory = createNodeSqliteConnectionFactory();
  const conn = factory.open(dbPath, { readOnly: true, targetDb });
  try {
    const rows = conn.prepare("PRAGMA quick_check").all();
    const failures: string[] = [];
    for (const row of rows) {
      const value = row.quick_check;
      const text = value === undefined || value === null ? "" : String(value);
      if (text !== "ok") failures.push(text);
    }
    if (rows.length === 0 || failures.length > 0) {
      throw new BackupVerificationError(dbPath, failures.join("; ") || "quick_check returned no rows");
    }
  } finally {
    conn.close();
  }
}

/**
 * Consistent snapshot. The live database is not mutated; caller must already
 * hold the exclusive writer lock and must not run this inside a transaction.
 */
export function vacuumInto(
  conn: SqliteConnection,
  destination: string,
  targetDb: TargetDb,
  bytesNeeded = 0,
): void {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  try {
    conn.exec(`VACUUM INTO ${sqlitePath(destination)}`);
    if (!fs.existsSync(destination) || fs.statSync(destination).size <= 0) {
      throw new BackupVerificationError(destination, "VACUUM INTO did not create a non-empty file");
    }
    assertDatabaseFileHealthy(destination, targetDb);
  } catch (error) {
    fs.rmSync(destination, { force: true });
    if (error instanceof BackupVerificationError) throw error;
    if (isDiskFullError(error)) {
      throw new InsufficientDiskSpaceError({
        dbPath: destination,
        bytesNeeded,
        bytesAvailable: 0,
      });
    }
    throw new BackupVerificationError(destination, errorText(error), { cause: error });
  }
}

/**
 * Replace `livePath` with an exact byte copy of the VACUUM INTO backup.
 * Sidecars are removed before the restored file is promoted so SQLite cannot
 * replay a stale WAL over the healthy snapshot.
 */
export async function restoreVacuumBackup(livePath: string, backupPath: string): Promise<void> {
  if (!fs.existsSync(backupPath)) {
    throw new BackupVerificationError(backupPath, "backup file is missing");
  }
  const tempPath = `${livePath}.restore.tmp`;
  fs.rmSync(tempPath, { force: true });
  fs.copyFileSync(backupPath, tempPath);
  await removeSidecars(livePath);
  // One rename over the live file: a kill at any moment leaves the old database or the saved one, never none.
  await renameWithRetry(tempPath, livePath);
  await removeSidecars(livePath);
  const live = fs.readFileSync(livePath);
  const backup = fs.readFileSync(backupPath);
  if (!live.equals(backup)) {
    throw new BackupVerificationError(livePath, "restored file is not a bit-for-bit copy of the VACUUM INTO backup");
  }
}

function sleepSync(ms: number): void {
  const view = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(view, 0, 0, ms);
}

function renameSyncWithRetry(from: string, to: string): void {
  const maxAttempts = 10;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      const retry = RETRYABLE_RENAME.has(errorCode(error));
      if (!retry || attempt === maxAttempts) throw error;
      sleepSync(Math.min(1000, 50 * 2 ** (attempt - 1)));
    }
  }
}

function removeSyncWithRetry(file: string): void {
  if (!fs.existsSync(file)) return;
  const maxAttempts = 10;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      fs.rmSync(file, { force: true });
      return;
    } catch (error) {
      const retry = RETRYABLE_RENAME.has(errorCode(error));
      if (!retry || attempt === maxAttempts) throw error;
      sleepSync(Math.min(1000, 50 * 2 ** (attempt - 1)));
    }
  }
}

function removeSidecarsSync(dbPath: string): void {
  removeSyncWithRetry(`${dbPath}-wal`);
  removeSyncWithRetry(`${dbPath}-shm`);
  removeSyncWithRetry(`${dbPath}-journal`);
}

/** Synchronous restore for open() paths that cannot await the async rename retry. */
export function restoreVacuumBackupSync(livePath: string, backupPath: string): void {
  if (!fs.existsSync(backupPath)) {
    throw new BackupVerificationError(backupPath, "backup file is missing");
  }
  const tempPath = `${livePath}.restore.tmp`;
  fs.rmSync(tempPath, { force: true });
  fs.copyFileSync(backupPath, tempPath);
  removeSidecarsSync(livePath);
  // One rename over the live file: a kill at any moment leaves the old database or the saved one, never none.
  renameSyncWithRetry(tempPath, livePath);
  removeSidecarsSync(livePath);
  const live = fs.readFileSync(livePath);
  const backup = fs.readFileSync(backupPath);
  if (!live.equals(backup)) {
    throw new BackupVerificationError(livePath, "restored file is not a bit-for-bit copy of the VACUUM INTO backup");
  }
}
