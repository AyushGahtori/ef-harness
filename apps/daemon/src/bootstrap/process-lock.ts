import fs from "node:fs";
import path from "node:path";
import { isUnverifiedStartToken, queryStartTime, resolveOwnProcessStartTime } from "@ef-harness/db";

export interface DaemonLockRecord {
  readonly pid: number;
  readonly processStartTime: string;
}

/**
 * A live PID is not ownership. Windows reuses PIDs, so the lock stores the
 * process start token and a later open compares that token. The token is the
 * same OS value the state database uses (@ef-harness/db queryStartTime).
 */
export function readProcessStartTime(pid: number): string | null {
  return queryStartTime(pid);
}

export function daemonLockHeld(file: string): boolean {
  const record = readDaemonLock(file);
  if (!record) return false;
  if (record.pid === process.pid) return false;
  if (!pidAlive(record.pid)) return false;
  // An unverified token has no OS value to compare with yet. Treat the lock as held while the pid is alive, unless the
  // process with that pid started after the lock was written: then Windows gave a dead backend's pid to another program.
  if (isUnverifiedStartToken(record.processStartTime)) return !startedAfterLock(file, record.pid);
  const observed = readProcessStartTime(record.pid);
  if (observed === null) return true;
  return observed === record.processStartTime;
}

/** Only Windows answers with a clock time (epoch milliseconds). Any other answer proves nothing, so the lock stays held. */
function startedAfterLock(file: string, pid: number): boolean {
  const started = readProcessStartTime(pid);
  if (started === null || !/^\d{13}$/.test(started)) return false;
  try {
    return Number(started) > fs.statSync(file).mtimeMs;
  } catch {
    return false;
  }
}

/**
 * Writes the lock without waiting on the OS. The exact start token is resolved right after, off the boot path
 * (resolveDaemonLockStartTime); until then the token is `pending:<pid>`, which counts as held while the pid is alive.
 */
export function writeDaemonLock(file: string): void {
  writeRecord(file, { pid: process.pid, processStartTime: `pending:${process.pid}` });
  // Deferred so this call makes no OS query at all; the query runs on the next turn of the event loop.
  setImmediate(() => {
    void resolveDaemonLockStartTime(file).catch(() => undefined);
  });
}

/**
 * Replaces this process's pending token with its exact OS start token. It does nothing when the lock has been removed
 * (shutdown) or now belongs to another pid. If the OS cannot answer, the token stays pending and the lock stays held
 * while the pid is alive.
 */
export async function resolveDaemonLockStartTime(file: string): Promise<void> {
  const pending = readDaemonLock(file);
  if (!pending || pending.pid !== process.pid || !isUnverifiedStartToken(pending.processStartTime)) return;
  const exact = await resolveOwnProcessStartTime();
  if (exact === null) return;
  const current = readDaemonLock(file);
  if (!current || current.pid !== process.pid) return;
  writeRecord(file, { pid: process.pid, processStartTime: exact });
}

export function readDaemonLock(file: string): DaemonLockRecord | null {
  if (!fs.existsSync(file)) return null;
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
  if (text.length === 0) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object") return null;
    const record = value as { pid?: unknown; processStartTime?: unknown };
    if (typeof record.pid !== "number" || !Number.isInteger(record.pid) || record.pid <= 0) return null;
    if (typeof record.processStartTime !== "string" || record.processStartTime.length === 0) return null;
    return { pid: record.pid, processStartTime: record.processStartTime };
  } catch {
    return null;
  }
}

/**
 * Takes the single-writer lock atomically: the file is created with O_EXCL, so two daemons starting at once cannot both
 * win. Returns false when a lock file already exists (the caller checks whether its holder is alive). The start token
 * is resolved off the boot path, as in writeDaemonLock.
 */
export function createDaemonLockExclusive(file: string): boolean {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let fd: number;
  try {
    fd = fs.openSync(file, "wx");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "EEXIST") return false;
    throw error;
  }
  try {
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, processStartTime: `pending:${process.pid}` }));
  } finally {
    fs.closeSync(fd);
  }
  scheduleDaemonLockStartTime(file);
  return true;
}

/** Resolves this process's pending lock token to its exact OS start token, on the next turn of the event loop. */
export function scheduleDaemonLockStartTime(file: string): void {
  setImmediate(() => {
    void resolveDaemonLockStartTime(file).catch(() => undefined);
  });
}

function writeRecord(file: string, record: DaemonLockRecord): void {
  // Write-then-rename so a reader never sees a half-written lock.
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(record));
  fs.renameSync(temp, file);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    return code === "EPERM";
  }
}
