// covers: AREA-DB — restoring again and again does not push out the copies saved before the work
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runBackupBefore } from "../../src/migrations/backup.js";
import { createStateDb, withDir } from "./fixture.js";

describe("copies saved before a step", () => {
  it("keeps the ones taken before work however often a copy is restored", async () => {
    await withDir(async (dir) => {
      const dbPath = path.join(dir, "state.db");
      const backupsDir = path.join(dir, "backups");
      createStateDb(dir, "state.db");
      const day = Date.parse("2026-12-01T00:00:00Z");
      const built = runBackupBefore({ dbPath, backupsDir, step: "build", now: day });
      for (let n = 1; n <= 12; n += 1) runBackupBefore({ dbPath, backupsDir, step: "restore", now: day + n * 1000 });
      expect(fs.existsSync(built)).toBe(true);
      expect(fs.readdirSync(backupsDir).filter((name) => name.endsWith("-restore.db")).length).toBeLessThan(12);
    });
  });
});
