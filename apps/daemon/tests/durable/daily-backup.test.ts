import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GlobalBrokerDb, listDailyBackups, openProjectStateDb, resolveProjectPaths, runDailyRollingBackup } from "@ef-harness/db";
import { afterEach, describe, expect, it } from "vitest";
import { DailyBackupHelper } from "../../src/durable/daily-backup.js";

describe("Daily rolling SQLite backups (§15.4 G)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps at most 7 rolling daily copies of global.db and active state.db", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-daily-backup-"));
    dirs.push(root);

    const broker = GlobalBrokerDb.open({ root });
    const actualStateDbPath = resolveProjectPaths("p1", root).databasePath;
    const stateDb = openProjectStateDb({ rootDir: root, projectId: "p1" });

    try {
      const globalBackupsDir = path.join(root, "backups", "global");
      const stateBackupsDir = path.join(path.dirname(actualStateDbPath), "backups");

      const baseMs = Date.UTC(2026, 5, 1, 12, 0, 0);
      for (let day = 0; day < 9; day += 1) {
        const now = baseMs + day * 24 * 60 * 60 * 1000;
        const helper = new DailyBackupHelper({
          globalDbPath: broker.filePath,
          globalBackupsDir,
          listActiveStateDbs: () => [{ projectId: "p1", stateDbPath: actualStateDbPath }],
          now: () => now,
        });
        const report = helper.runOnce();
        expect(report.errors).toEqual([]);
        expect(report.global?.created).toBe(true);
        expect(report.projects.p1?.created).toBe(true);
      }

      expect(listDailyBackups(globalBackupsDir, "global")).toHaveLength(7);
      expect(listDailyBackups(stateBackupsDir, "state")).toHaveLength(7);

      // Same-day re-run is idempotent
      const sameDay = runDailyRollingBackup({
        dbPath: broker.filePath,
        backupsDir: globalBackupsDir,
        targetDb: "global",
        now: baseMs + 8 * 24 * 60 * 60 * 1000,
      });
      expect(sameDay.created).toBe(false);
    } finally {
      stateDb.close();
      broker.close();
    }
  });
});
