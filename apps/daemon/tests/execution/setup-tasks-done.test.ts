// covers: AREA-EXEC — once the setup step has passed, its tasks are not left waiting on the board
import { describe, expect, it } from "vitest";
import { openProjectStateDb } from "@ef-harness/db/state-db/project-state-db.js";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import { markSetupTasksDone } from "../../src/execution/build-coordinator-records.js";

describe("setup tasks after the setup step", () => {
  it("are done, and other tasks are left as they were", () => {
    const db = openProjectStateDb({ projectId: `setup-${String(process.pid)}`, rootDir: tempDir("ef-setup"), appVersion: "0.0.0" });
    try {
      db.writer.run("INSERT INTO change_sets(id, rev, origin, author, created_at) VALUES ('CS-1', 1, 'kernel', 'test', 0)");
      for (const [id, band] of [["P0.1", "phase0"], ["W1", "wave1"]] as const) {
        db.writer.run(
          `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, change_set, created_rev, updated_rev)
           VALUES ('${id}', 'task', 1, 'h-${id}', 'T', '', '{"band":"${band}"}', 'CS-1', 1, 1)`,
        );
        db.writer.run(`INSERT INTO task_runtime(task, feature, state, level, epoch, updated_rev) VALUES ('${id}', 'F', 'READY', 'Mid', 0, 1)`);
      }
      markSetupTasksDone(db);
      const states = db.writer.prepare("SELECT task, state FROM task_runtime ORDER BY task").all() as { task: string; state: string }[];
      expect(states.map((row) => [row.task, row.state])).toEqual([["P0.1", "MERGED_TO_FEATURE"], ["W1", "READY"]]);
    } finally {
      db.close();
    }
  });
});
