// covers: AREA-DURABLE — D2: a checked copy before a risky step, five kept, half-finished ones removed
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { runBackupBefore } from "@ef-harness/db";

describe("a backup before a risky step", () => {
  it("holds the data, keeps the newest five and removes a half-finished file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-before-"));
    try {
      const dbPath = path.join(dir, "state.db");
      const db = new DatabaseSync(dbPath);
      db.exec("CREATE TABLE t(v TEXT); INSERT INTO t VALUES ('kept');");
      db.close();
      const backupsDir = path.join(dir, "backups");
      fs.mkdirSync(backupsDir);
      const half = path.join(backupsDir, "daily-state-x.db.1.tmp");
      fs.writeFileSync(half, "half");
      fs.utimesSync(half, new Date(0), new Date(0));

      const made = Array.from({ length: 6 }, (_, i) => runBackupBefore({ dbPath, backupsDir, step: "build", now: Date.UTC(2026, 11, 22, 1, i) }));

      expect(fs.existsSync(half)).toBe(false);
      expect(fs.readdirSync(backupsDir).filter((name) => name.startsWith("before-"))).toHaveLength(5);
      expect(fs.existsSync(made[0]!)).toBe(false);
      const copy = new DatabaseSync(made[5]!, { readOnly: true });
      expect(copy.prepare("SELECT v FROM t").all()).toEqual([{ v: "kept" }]);
      copy.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
