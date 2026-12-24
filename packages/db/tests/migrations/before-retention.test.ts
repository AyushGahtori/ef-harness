import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { runBackupBefore } from "../../src/migrations/backup.js";

describe("which copies from before a risky step are kept", () => {
  it("keeps the first copy of each finished plan and thins out the near duplicates first", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-keep-plans-"));
    try {
      const dbPath = path.join(root, "state.db");
      const backupsDir = path.join(root, "backups");
      const plan = (name: string | null): void => {
        const db = new DatabaseSync(dbPath);
        db.exec("CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)");
        const snapshot = name === null ? { status: "planning", tasks: [] } : { status: "ready", tasks: [{ taskId: name, title: name }] };
        db.prepare("INSERT OR REPLACE INTO meta VALUES ('pipeline_plan_snapshot', ?)").run(JSON.stringify(snapshot));
        db.close();
      };
      let at = Date.parse("2026-12-01T10:00:00Z");
      const save = (step: string): string => path.basename(runBackupBefore({ dbPath, backupsDir, step, now: (at += 60_000) }));
      plan("first plan");
      const first = save("build");
      plan("second plan");
      const second = save("plan-change");
      plan("third plan");
      const third = save("plan-change");
      const same = Array.from({ length: 6 }, () => save("plan-change"));

      const left = fs.readdirSync(backupsDir).filter((name) => name.endsWith(".db")).sort();

      expect(left).toEqual([first, second, third, same[4]!, same[5]!]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
