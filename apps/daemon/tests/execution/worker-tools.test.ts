import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { createWorkerKnowledge, fileWorkerNote, harnessToolSpec } from "../../src/execution/worker-tools.js";

const dir = mkdtempSync(path.join(tmpdir(), "ef-worker-tools-"));
let opened: ReturnType<typeof openHarnessDatabases>;

beforeAll(() => {
  opened = openHarnessDatabases(globalDatabasePath(dir), stateDatabasePath(dir), "test");
  const db = opened.project;
  db.writer
    .prepare("INSERT INTO change_sets(id, rev, origin, author, created_at, summary) VALUES ('cs', 1, 'planner', 'planner', 1, 's')")
    .run([]);
  const node = (id: string, kind: string, title: string, body: string, fields: object) =>
    db.writer
      .prepare(
        `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, ?, 1, ?, ?, ?, ?, 'active', 'cs', 1, 1)`,
      )
      .run([id, kind, id, title, body, JSON.stringify(fields)]);
  node("REQ-1", "spec_item", "Password reset", "A reset link expires after one hour.", {});
  node("CHK-SEALED", "check", "Password reset oracle", "A reset link expires after one hour.", { visibility: "held_back", sealed: true });
  db.writer.prepare("INSERT INTO edges(src, type, dst, change_set, valid_from_rev) VALUES ('CHK-SEALED', 'verifies', 'REQ-1', 'cs', 1)").run([]);
});

afterAll(() => {
  opened.broker.close();
  opened.project.close();
  opened.telemetry.close();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Windows can hold the SQLite files for a moment after close; the temp folder is disposable.
  }
});

const ids = (input: { id?: string; query?: string }) => createWorkerKnowledge(opened.project).lookup(input).map((r) => r.id);

describe("coding agent tools", () => {
  it("gives every harness and knowledge tool parameters the model can fill in", () => {
    for (const name of ["kb.search", "kb.get", "kb.neighbors", "kb.contract", "kb.why", "kb.code", "harness.ask_owner", "harness.flag_blocked", "harness.dispute_test", "harness.read_log"]) {
      const spec = harnessToolSpec(name);
      expect(Object.keys(spec?.parameters.properties ?? {}), name).not.toHaveLength(0);
    }
  });

  it("finds a record when the agent words the question differently", () => {
    expect(ids({ query: "how long until the password link stops working" })).toContain("REQ-1");
  });

  it("never shows a sealed check: not by search, by id, or as a linked record", () => {
    expect(ids({ query: "password reset" })).not.toContain("CHK-SEALED");
    expect(ids({ id: "CHK-SEALED" })).not.toContain("CHK-SEALED");
    expect(ids({ id: "REQ-1" })).toEqual(["REQ-1"]);
  });

  it("returns nothing rather than the whole database for an unrelated question", () => {
    expect(ids({ query: "zebra migration" })).toEqual([]);
    expect(ids({})).toEqual([]);
  });

  it("files a question where the owner will see it", () => {
    fileWorkerNote(opened.project, { taskId: "T1", subject: "Which database?", detail: "Which database?", now: 5 });
    const rows = opened.project.writer.all("SELECT kind, status, subject FROM inbox_items", []);
    expect(rows).toEqual([{ kind: "question", status: "open", subject: "Which database?" }]);
  });

  it("files the same question once and stops one task from flooding the inbox", () => {
    const file = (taskId: string, subject: string) =>
      fileWorkerNote(opened.project, { taskId, subject, detail: subject, now: 9 });
    expect(file("T2", "Which colour?")).toBe(true);
    expect(file("T3", "which colour?")).toBe(false);
    const filed = Array.from({ length: 9 }, (_, i) => file("T4", `Question ${i}`));
    expect(filed.filter(Boolean)).toHaveLength(5);
  });
});
