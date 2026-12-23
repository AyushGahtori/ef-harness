// covers: AREA-LIFE — S11: an older app leaves data from a newer app exactly as it was and says to update; D3 wording
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { GlobalBrokerDb } from "../../src/auxiliary-dbs/global-broker-db.js";
import { openDatabase } from "../../src/driver/connection.js";
import { openProjectStateDb } from "../../src/state-db/project-state-db.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-newer-"));
  dirs.push(dir);
  return dir;
}

const digest = (file: string): string => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

/** Marks the file as made by a newer app and damages one index, which would normally start a repair. */
function makeNewerAndDamaged(file: string): void {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA user_version = 500; PRAGMA wal_checkpoint(TRUNCATE)");
  const pageSize = Number((db.prepare("PRAGMA page_size").get() as { page_size: number }).page_size);
  const root = (db.prepare("SELECT rootpage FROM sqlite_master WHERE type = 'index' AND rootpage > 1 LIMIT 1").get() as { rootpage: number }).rootpage;
  db.close();
  const fd = fs.openSync(file, "r+");
  fs.writeSync(fd, Buffer.alloc(pageSize, 0xff), 0, pageSize, (root - 1) * pageSize);
  fs.closeSync(fd);
}

describe("data made by a newer app", () => {
  it("leaves a project database untouched, even when a backup could replace it", () => {
    const root = tempDir();
    const created = openProjectStateDb({ projectId: "proj-newer", rootDir: root });
    const { databasePath, backupDirectory } = created;
    created.close();
    fs.mkdirSync(backupDirectory, { recursive: true });
    fs.copyFileSync(databasePath, path.join(backupDirectory, "daily-state-2026-12-10.db"));
    makeNewerAndDamaged(databasePath);
    const before = digest(databasePath);

    expect(() => openProjectStateDb({ projectId: "proj-newer", rootDir: root })).toThrow(/newer EF.*Update this copy/s);
    expect(digest(databasePath)).toBe(before);
    expect(fs.readdirSync(path.dirname(databasePath)).filter((name) => name.includes(".corrupt-"))).toEqual([]);
  });

  it("leaves global.db untouched and does not put an older backup over it", () => {
    const root = tempDir();
    const created = GlobalBrokerDb.open({ root });
    const file = created.filePath;
    created.close();
    fs.mkdirSync(path.join(root, "backups", "global"), { recursive: true });
    fs.copyFileSync(file, path.join(root, "backups", "global", "daily-global-2026-12-10.db"));
    makeNewerAndDamaged(file);
    const before = digest(file);

    expect(() => GlobalBrokerDb.open({ root })).toThrow(/newer EF.*Update this copy/s);
    expect(digest(file)).toBe(before);
  });
});

describe("a database that cannot be written", () => {
  it("says who may hold it and what to do", () => {
    const file = path.join(tempDir(), "state.db");
    const writer = openDatabase({ location: file, role: "state" });
    writer.exec("CREATE TABLE t(a)");
    const reader = openDatabase({ location: file, role: "state", access: "readonly" });
    try {
      expect(() => reader.run("INSERT INTO t VALUES (1)")).toThrow(/another EF window has it open.*Close the other window/s);
      expect(() => reader.exec("INSERT INTO t VALUES (1)")).toThrow(/another EF window has it open/);
    } finally {
      reader.close();
      writer.close();
    }
  });
});
