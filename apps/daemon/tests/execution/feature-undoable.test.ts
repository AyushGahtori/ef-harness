// covers: AREA-UNDO — a feature the build merged is offered to undo
import { describe, expect, it } from "vitest";
import { openProjectStateDb } from "@ef-harness/db/state-db/project-state-db.js";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import { markFeatureLanded } from "../../src/execution/build-coordinator-records.js";

describe("a feature that was merged", () => {
  it("is recorded with its merge, and keeps what planning wrote about it", () => {
    const db = openProjectStateDb({ projectId: `undo-${String(process.pid)}`, rootDir: tempDir("ef-undo"), appVersion: "0.0.0" });
    try {
      db.writer.run("INSERT INTO change_sets(id, rev, origin, author, created_at) VALUES ('CS-1', 1, 'kernel', 'test', 0)");
      db.writer.run(`INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, change_set, created_rev, updated_rev)
                     VALUES ('F-1', 'feature', 1, 'h', 'One', '', '{"owner":"planning"}', 'CS-1', 1, 1)`);
      markFeatureLanded(db, "F-1", "abc123");
      const row = db.writer.prepare("SELECT fields FROM nodes WHERE id = 'F-1'").get() as { fields: string };
      expect(JSON.parse(row.fields)).toEqual({ owner: "planning", landed: true, mergeSha: "abc123" });
    } finally {
      db.close();
    }
  });
});
