// covers: AREA-DURABLE — D2: an earlier version is listed in plain words and put back without deleting anything
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { runBackupBefore } from "@ef-harness/db";
import { listRestorePoints, restorePoint } from "../../src/durable/restore-point.js";

function write(dbPath: string, note: string, tasks: number): void {
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)");
  db.prepare("INSERT OR REPLACE INTO meta VALUES ('note', ?)").run(note);
  db.prepare("INSERT OR REPLACE INTO meta VALUES ('pipeline_plan_snapshot', ?)").run(JSON.stringify({ status: "ready", tasks: Array(tasks).fill({}) }));
  db.close();
}

describe("restore an earlier version", () => {
  it("puts back the records and plan files, keeps other files, and saves the state it replaced", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-restore-"));
    try {
      const dbPath = path.join(root, "state.db");
      const backupsDir = path.join(root, "backups");
      const planDir = path.join(root, "work", ".ef-harness", "plans");
      fs.mkdirSync(planDir, { recursive: true });
      fs.writeFileSync(path.join(planDir, "plan.md"), "old plan");
      write(dbPath, "old", 39);
      runBackupBefore({ dbPath, backupsDir, step: "build", planDir });
      write(dbPath, "new", 2);
      fs.writeFileSync(path.join(planDir, "plan.md"), "new plan");
      fs.writeFileSync(path.join(root, "work", "app.js"), "code");

      const [point] = listRestorePoints(backupsDir);
      expect(point!.description).toMatch(/^Before the build, .+, plan ready, 39 tasks$/);
      let closed = false;
      await restorePoint({ dbPath, workspaceDir: path.join(root, "work"), id: point!.id, close: () => void (closed = true) });

      expect(closed).toBe(true);
      const db = new DatabaseSync(dbPath, { readOnly: true });
      expect(db.prepare("SELECT value FROM meta WHERE key = 'note'").get()).toEqual({ value: "old" });
      db.close();
      expect(fs.readFileSync(path.join(planDir, "plan.md"), "utf8")).toBe("old plan");
      expect(fs.readFileSync(path.join(root, "work", "app.js"), "utf8")).toBe("code");
      expect(listRestorePoints(backupsDir).map((item) => item.description.split(",")[0])).toContain("Before an earlier version was restored");
      await expect(restorePoint({ dbPath, workspaceDir: root, id: "../state.db", close: () => undefined })).rejects.toThrow(/does not exist/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
