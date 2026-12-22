// covers: AREA-DB — daily backup copies the state database
import fs from "node:fs";
import path from "node:path";
import { GlobalBrokerDb, listDailyBackups, openProjectStateDb, resolveProjectPaths, runDailyRollingBackup } from "@ef-harness/db";
import { afterEach, describe, expect, it } from "vitest";
import { DailyBackupHelper } from "../../src/durable/daily-backup.js";
import { tempDir } from "@ef-harness/test-kit";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("Daily rolling SQLite backups (§15.4 G)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps at most 7 rolling daily copies of global.db and active state.db", async () => {
    const root = tempDir("ef-daily-backup");
    dirs.push(root);

    const broker = GlobalBrokerDb.open({ root });
    const actualStateDbPath = resolveProjectPaths("p1", root).databasePath;
    const stateDb = openProjectStateDb({ rootDir: root, projectId: "p1" });

    try {
      const globalBackupsDir = path.join(root, "backups", "global");
      const stateBackupsDir = path.join(path.dirname(actualStateDbPath), "backups");

      const baseMs = Date.UTC(2026, 5, 1, 12, 0, 0);
      let nowMs = baseMs;
      const helper = new DailyBackupHelper({
        globalDbPath: broker.filePath,
        globalBackupsDir,
        listActiveStateDbs: () => [{ projectId: "p1", stateDbPath: actualStateDbPath }],
        now: () => nowMs,
      });
      for (let day = 0; day < 8; day += 1) {
        nowMs = baseMs + day * DAY_MS;
        const report = await helper.runOnce();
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
        now: baseMs + 7 * DAY_MS,
      });
      expect(sameDay.created).toBe(false);
    } finally {
      stateDb.close();
      broker.close();
    }
  });
});