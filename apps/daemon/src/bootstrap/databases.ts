import fs from "node:fs";
import { startupTrace } from "./startup-trace.js";
import path from "node:path";
import {
  bindCoordinatorWriteQueue,
  bindOutbox,
  ensureHarnessDataLayout,
  GlobalBrokerDb,
  healStateDatabase,
  openDatabase,
  openProjectStateDb,
  TelemetryDb,
  type CoordinatorWriteQueue,
  type OutboxRepo,
  type ProjectStateDb,
  type SqliteConnection,
  type SqlValue,
} from "@ef-harness/db";

export interface WalCheckpoint {
  readonly busy: number;
  readonly log: number;
  readonly checkpointed: number;
}

export interface SqlStatement {
  run(...params: readonly unknown[]): void;
  get(...params: readonly unknown[]): unknown;
  all(...params: readonly unknown[]): unknown[];
}

export interface SqlDb {
  prepare(sql: string): SqlStatement;
  exec(sql: string): void;
}

export interface ReaderSet {
  closeAll(): number;
  readonly size: number;
}

export interface OpenDatabases {
  readonly globalDb: SqlDb;
  readonly stateDb: SqlDb;
  readonly readers: ReaderSet;
  readonly globalPath: string;
  readonly statePath: string;
  readonly queue: CoordinatorWriteQueue;
  readonly outbox: OutboxRepo;
  readonly project: ProjectStateDb;
  readonly broker: GlobalBrokerDb;
  readonly telemetry: TelemetryDb;
  readonly globalWriter: SqliteConnection;
  readonly stateWriter: SqliteConnection;
}

const silentLogger = {
  info(): void {},
  warn(): void {},
  error(): void {},
};

/**
 * Runs the existing state.db healer on m1 before it is opened. When the file cannot be repaired, the live
 * file is moved aside (the healer's own copy is kept) so startup can create an empty m1 instead of crashing.
 * The returned message is the degraded banner; null means m1 opened from a healthy or repaired file.
 */
export function prepareM1Database(
  databasePath: string,
  log: (level: "warn" | "error", message: string, fields?: Record<string, unknown>) => void,
): { readonly degraded: string | null } {
  startupTrace(path.dirname(databasePath), "check: m1 database");
  const backupDirectory = path.join(path.dirname(databasePath), "backups");
  const healed = healStateDatabase({
    databasePath,
    backupDirectory,
    now: Date.now(),
    logger: {
      info() {},
      warn(message, fields) {
        log("warn", message, fieldsRecord(fields));
      },
      error(message, fields) {
        log("error", message, fieldsRecord(fields));
      },
    },
  });
  if (healed.status !== "unrecoverable") return { degraded: null };
  moveM1Aside(databasePath);
  log("error", "startup.m1_degraded", { keptCopy: healed.keptCopy });
  return {
    degraded:
      "The m1 database was damaged and could not be repaired. A copy was kept. Projects still open. Features that depended on the old m1 data are off.",
  };
}

/** Moves the live m1 file out of the way so a later open creates a new one. The healer's `.corrupt-` copy stays. */
function moveM1Aside(databasePath: string): void {
  const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const source = `${databasePath}${suffix}`;
    if (!fs.existsSync(source)) continue;
    try {
      fs.renameSync(source, `${databasePath}.unopened-${stamp}${suffix}`);
    } catch {
      // The open that follows reports the failure if the damaged file is still in place.
    }
  }
}

function fieldsRecord(fields: unknown): Record<string, unknown> {
  if (fields && typeof fields === "object" && !Array.isArray(fields)) return fields as Record<string, unknown>;
  return {};
}

export function openHarnessDatabases(globalPath: string, statePath: string, appVersion: string): OpenDatabases {
  const profile = path.dirname(globalPath);
  startupTrace(profile, "open: data layout");
  const layout = ensureHarnessDataLayout({ root: profile });
  startupTrace(profile, "open: global database");
  const broker = GlobalBrokerDb.open({ root: profile });
  let project: ProjectStateDb | undefined;
  let telemetry: TelemetryDb;
  try {
    startupTrace(profile, "open: m1 state database");
    project = openProjectStateDb({
      projectId: "m1",
      rootDir: profile,
      appVersion,
      logger: silentLogger,
    });
    startupTrace(profile, "open: telemetry database");
    telemetry = TelemetryDb.open({ filePath: layout.projectTelemetryPath("m1") });
  } catch (error) {
    // Give the broker lock back, or the next try reports a held lock and hides why this one failed.
    project?.close();
    broker.close();
    throw error;
  }
  if (path.resolve(project.databasePath) !== path.resolve(statePath)) {
    project.close();
    broker.close();
    telemetry.close();
    throw new Error(`state.db opened at ${project.databasePath}`);
  }
  startupTrace(profile, "open: readers");
  const readers = new AttachedReaders();
  readers.open(broker.layout.globalDbPath, "global");
  readers.open(project.databasePath, "state");
  return {
    globalDb: wrapConnection(broker.writer),
    stateDb: wrapConnection(project.writer),
    readers,
    globalPath: broker.layout.globalDbPath,
    statePath: project.databasePath,
    queue: bindCoordinatorWriteQueue(project, { pruneIntervalMs: 86_400_000 }),
    outbox: bindOutbox(project),
    project,
    broker,
    telemetry,
    globalWriter: broker.writer,
    stateWriter: project.writer,
  };
}

export function checkpointTruncate(db: SqliteConnection): WalCheckpoint {
  const row: unknown = db.pragma("wal_checkpoint(TRUNCATE)");
  return readCheckpoint(row);
}

function readCheckpoint(row: unknown): WalCheckpoint {
  if (!row || typeof row !== "object") return { busy: -1, log: -1, checkpointed: -1 };
  const record = row as Record<string, unknown>;
  return {
    busy: Number(record.busy ?? 0),
    log: Number(record.log ?? 0),
    checkpointed: Number(record.checkpointed ?? 0),
  };
}

class AttachedReaders implements ReaderSet {
  private readonly handles: SqliteConnection[] = [];

  open(file: string, role: "global" | "state"): void {
    this.handles.push(openDatabase({ location: file, role, access: "readonly" }));
  }

  closeAll(): number {
    const count = this.handles.length;
    while (this.handles.length > 0) {
      const db = this.handles.pop();
      if (db) db.close();
    }
    return count;
  }

  get size(): number {
    return this.handles.length;
  }
}

function wrapConnection(conn: SqliteConnection): SqlDb {
  return {
    exec(sql: string): void {
      conn.exec(sql);
    },
    prepare(sql: string): SqlStatement {
      const statement = conn.prepare(sql);
      return {
        run(...params: readonly unknown[]): void {
          const bound = bindParams(params);
          if (bound === undefined) statement.run();
          else statement.run(bound);
        },
        get(...params: readonly unknown[]): unknown {
          const bound = bindParams(params);
          if (bound === undefined) return statement.get();
          return statement.get(bound);
        },
        all(...params: readonly unknown[]): unknown[] {
          const bound = bindParams(params);
          if (bound === undefined) return statement.all();
          return statement.all(bound);
        },
      };
    },
  };
}

function bindParams(params: readonly unknown[]): Record<string, SqlValue> | readonly SqlValue[] | undefined {
  if (params.length === 0) return undefined;
  const first = params[0];
  if (
    params.length === 1 &&
    first !== null &&
    typeof first === "object" &&
    !Array.isArray(first) &&
    !(first instanceof Uint8Array)
  ) {
    const named: Record<string, SqlValue> = {};
    for (const key of Object.keys(first)) {
      named[key] = asSqlValue(Reflect.get(first, key));
    }
    return named;
  }
  return params.map((item) => asSqlValue(item));
}

function asSqlValue(value: unknown): SqlValue {
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") return value;
  if (value instanceof Uint8Array) return value;
  return null;
}
