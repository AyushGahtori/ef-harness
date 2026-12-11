// covers: AREA-DB — state.db self-heal (checkpoint, REINDEX, backup restore) on damaged pages
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openProjectStateDb } from "../../src/state-db/index.js";
import { healStateDatabase } from "../../src/state-db/self-heal.js";

const dirs: string[] = [];
const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const silentLogger = { info() {}, warn() {}, error() {} };

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-state-heal-"));
  dirs.push(dir);
  return dir;
}

/** A small database with one table and one index, in its own temp folder. */
function rawDatabase(file: string, rowCount: number): void {
  const connection = new DatabaseSync(file);
  try {
    connection.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, a TEXT); CREATE INDEX ix_a ON t(a);");
    const insert = connection.prepare("INSERT INTO t(a) VALUES (?)");
    for (let index = 0; index < rowCount; index += 1) insert.run(`row-${index}`);
  } finally {
    connection.close();
  }
}

function rootPage(file: string, name: string): { pageSize: number; rootpage: number } {
  const connection = new DatabaseSync(file);
  try {
    const pageSize = Number((connection.prepare("PRAGMA page_size").get() as { page_size: number }).page_size);
    const row = connection.prepare("SELECT rootpage AS rootpage FROM sqlite_master WHERE name = ?").get(name) as
      | { rootpage: number }
      | undefined;
    if (row === undefined) throw new Error(`no b-tree named ${name}`);
    return { pageSize, rootpage: row.rootpage };
  } finally {
    connection.close();
  }
}

function anyIndexRoot(file: string): { pageSize: number; rootpage: number } {
  const connection = new DatabaseSync(file);
  try {
    const pageSize = Number((connection.prepare("PRAGMA page_size").get() as { page_size: number }).page_size);
    const row = connection
      .prepare("SELECT rootpage AS rootpage FROM sqlite_master WHERE type = 'index' AND rootpage > 1 LIMIT 1")
      .get() as { rootpage: number } | undefined;
    if (row === undefined) throw new Error("no index b-tree to corrupt");
    return { pageSize, rootpage: row.rootpage };
  } finally {
    connection.close();
  }
}

function writePage(file: string, offset: number, bytes: Buffer): void {
  const fd = fs.openSync(file, "r+");
  try {
    fs.writeSync(fd, bytes, 0, bytes.length, offset);
  } finally {
    fs.closeSync(fd);
  }
}

function readPage(file: string, pageSize: number, rootpage: number): Buffer {
  const fd = fs.openSync(file, "r");
  try {
    const bytes = Buffer.alloc(pageSize);
    fs.readSync(fd, bytes, 0, pageSize, (rootpage - 1) * pageSize);
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

function integrityOf(file: string): string {
  const connection = new DatabaseSync(file);
  try {
    return String((connection.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check);
  } finally {
    connection.close();
  }
}

function keptCopies(databasePath: string): string[] {
  const base = path.basename(databasePath);
  return fs.readdirSync(path.dirname(databasePath)).filter((name) => name.startsWith(`${base}.corrupt-`));
}

describe("state.db self-heal", () => {
  it("REINDEX repairs an index that is valid but stale against its table", () => {
    const dir = tempDir();
    const databasePath = path.join(dir, "state.db");
    rawDatabase(databasePath, 5);
    const snapshot = path.join(dir, "snapshot.db");
    fs.copyFileSync(databasePath, snapshot);
    const grow = new DatabaseSync(databasePath);
    try {
      const insert = grow.prepare("INSERT INTO t(a) VALUES (?)");
      for (let index = 5; index < 25; index += 1) insert.run(`row-${index}`);
    } finally {
      grow.close();
    }
    // Splice the old index page over the new one: the page is well formed but misses 20 rows.
    const { pageSize, rootpage } = rootPage(databasePath, "ix_a");
    writePage(databasePath, (rootpage - 1) * pageSize, readPage(snapshot, pageSize, rootpage));
    expect(integrityOf(databasePath)).not.toBe("ok");

    const result = healStateDatabase({
      databasePath,
      backupDirectory: path.join(dir, "backups"),
      logger: silentLogger,
      now: Date.now(),
    });

    expect(result.status).toBe("repaired");
    if (result.status === "repaired") expect(result.step).toBe("reindex");
    expect(integrityOf(databasePath)).toBe("ok");
    expect(keptCopies(databasePath).length).toBeGreaterThan(0);
  });

  it("restores the newest good backup when an index page is physically unreadable", () => {
    const dir = tempDir();
    const databasePath = path.join(dir, "state.db");
    rawDatabase(databasePath, 30);
    const backups = path.join(dir, "backups");
    fs.mkdirSync(backups);
    fs.copyFileSync(databasePath, path.join(backups, "daily-state-2026-12-10.db"));
    const { pageSize, rootpage } = rootPage(databasePath, "ix_a");
    writePage(databasePath, (rootpage - 1) * pageSize, Buffer.alloc(pageSize, 0xff));

    const result = healStateDatabase({ databasePath, backupDirectory: backups, logger: silentLogger, now: Date.now() });

    expect(result.status).toBe("restored");
    if (result.status === "restored") {
      expect(result.backup.endsWith("daily-state-2026-12-10.db")).toBe(true);
      expect(fs.existsSync(result.keptCopy)).toBe(true);
    }
    expect(integrityOf(databasePath)).toBe("ok");
  });

  it("restores the newest good backup when a table page is corrupt", () => {
    const dir = tempDir();
    const databasePath = path.join(dir, "state.db");
    rawDatabase(databasePath, 30);
    const backups = path.join(dir, "backups");
    fs.mkdirSync(backups);
    fs.copyFileSync(databasePath, path.join(backups, "daily-state-2026-12-10.db"));
    const { pageSize, rootpage } = rootPage(databasePath, "t");
    writePage(databasePath, (rootpage - 1) * pageSize, Buffer.alloc(pageSize, 0xff));

    const result = healStateDatabase({ databasePath, backupDirectory: backups, logger: silentLogger, now: Date.now() });

    expect(result.status).toBe("restored");
    expect(integrityOf(databasePath)).toBe("ok");
  });

  it("reports unrecoverable and keeps the damaged files when no backup is good", () => {
    const dir = tempDir();
    const databasePath = path.join(dir, "state.db");
    rawDatabase(databasePath, 30);
    const { pageSize, rootpage } = rootPage(databasePath, "t");
    writePage(databasePath, (rootpage - 1) * pageSize, Buffer.alloc(pageSize, 0xff));

    const result = healStateDatabase({
      databasePath,
      backupDirectory: path.join(dir, "backups"),
      logger: silentLogger,
      now: Date.now(),
    });

    expect(result.status).toBe("unrecoverable");
    expect(keptCopies(databasePath).length).toBeGreaterThan(0);
  });

  it("an open of a project with a damaged index succeeds without entering safe mode", () => {
    const rootDir = tempDir();
    const first = openProjectStateDb({ projectId: "heal-proj", rootDir });
    const databasePath = first.databasePath;
    const backupDirectory = first.backupDirectory;
    first.close();
    fs.mkdirSync(backupDirectory, { recursive: true });
    fs.copyFileSync(databasePath, path.join(backupDirectory, "daily-state-2026-12-10.db"));
    const { pageSize, rootpage } = anyIndexRoot(databasePath);
    writePage(databasePath, (rootpage - 1) * pageSize, Buffer.alloc(pageSize, 0xff));

    const db = openProjectStateDb({ projectId: "heal-proj", rootDir });
    closers.push(() => {
      if (!db.isClosed()) db.close();
    });

    expect(db.isSafeMode()).toBe(false);
    expect(keptCopies(databasePath).length).toBeGreaterThan(0);
  });
});
