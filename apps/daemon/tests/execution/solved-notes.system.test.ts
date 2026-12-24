// covers: AREA-EXEC — a worker's question about a task that is in the app is not open any more
import { closeOpenProjectStateDbs, openProjectStateDb } from "@ef-harness/db";
import { tempDir } from "@ef-harness/test-kit";
import { afterEach, expect, it } from "vitest";
import { closeSolvedNotes, loadActiveHolds } from "../../src/execution/build-coordinator-records.js";

afterEach(() => closeOpenProjectStateDbs());

it("closes the notes of finished tasks only, and never a question for the person", () => {
  const db = openProjectStateDb({ rootDir: tempDir("solved-notes"), projectId: "p" });
  const run = (sql: string, params: readonly (string | number)[] = []) => db.writer.prepare(sql).run(params);
  run("INSERT INTO change_sets(id, rev, origin, author, created_at, summary) VALUES ('c', 1, 'chat', 'steering', 1, 's')");
  for (const [task, state] of [["done", "MERGED_TO_FEATURE"], ["open", "CODING"]] as const) {
    run("INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev) VALUES (?, 'task', 1, 'h', 'x', 'x', '{}', 'active', 'c', 1, 1)", [task]);
    run("INSERT INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev) VALUES (?, 'f', ?, 'L1', 1, 0, 1)", [task, state]);
  }
  const note = (id: string, kind: string, payload: object) => run("INSERT INTO inbox_items(id, kind, subject, priority, status, payload, created_at) VALUES (?, ?, 's', 1, 'open', ?, 1)", [id, kind, JSON.stringify(payload)]);
  note("a", "question", { taskId: "done" });
  note("b", "fyi", { taskId: "done" });
  note("c", "question", { taskId: "open" });
  note("d", "question", {});
  note("e", "approval", { taskId: "done" });
  closeSolvedNotes(db, 9);
  expect((db.writer.prepare("SELECT id FROM inbox_items WHERE status = 'open' ORDER BY id").all([]) as { id: string }[]).map((row) => row.id)).toEqual(["c", "d", "e"]);
  db.close();
});

it("does not wait for a held task the person left out", () => {
  const db = openProjectStateDb({ rootDir: tempDir("left-out-hold"), projectId: "p" });
  const run = (sql: string, params: readonly (string | number)[] = []) => db.writer.prepare(sql).run(params);
  run("INSERT INTO change_sets(id, rev, origin, author, created_at, summary) VALUES ('c', 1, 'chat', 'steering', 1, 's')");
  for (const task of ["gone", "waits"]) {
    run("INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev) VALUES (?, 'task', 1, 'h', 'x', 'x', '{}', 'active', 'c', 1, 1)", [task]);
    run("INSERT INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev) VALUES (?, 'f', 'READY', 'L1', 1, 0, 1)", [task]);
    run("INSERT INTO task_holds(task, reason, source, created_at) VALUES (?, 'requirement_change', 'm', 1)", [task]);
  }
  db.setMeta("build_left_out_tasks", JSON.stringify(["gone"]));
  expect([...loadActiveHolds({} as never, db)]).toEqual(["waits"]);
  db.close();
});
