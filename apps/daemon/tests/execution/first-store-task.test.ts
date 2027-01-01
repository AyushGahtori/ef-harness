// covers: AREA-EXECUTION — a new app's first data file, as a real model wrote it, is not refused for its own names or for a marker-like word
import { describe, expect, it } from "vitest";
import { verifierLeafAudit } from "@ef-harness/verifier";
import { createBuildAuditRunner } from "../../src/execution/audit-blocking.js";

const store = `import { DatabaseSync } from "node:sqlite";

export interface Task {
  readonly id: number;
  readonly title: string;
  readonly done: boolean;
}

export function openTaskStore(file: string = process.env.TODO_DB_PATH ?? "data/todo.db") {
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_tasks_status_created_at ON tasks (status, created_at)");
  return {
    add(title: string): number {
      if (title.trim() === "") throw new Error("Type a task first.");
      const row = db.prepare("INSERT INTO tasks (title, status, created_at) VALUES (?, 'open', ?)").run(title.trim(), Date.now());
      return Number(row.lastInsertRowid);
    },
    list(): Task[] {
      return db.prepare("SELECT id, title, status FROM tasks ORDER BY created_at").all().map((row) => ({ id: Number(row.id), title: String(row.title), done: row.status === "done" }));
    },
  };
}
`;

const audit = (content: string) => {
  const file = { path: "src/taskstorage/task-store.ts", status: "added", beforeText: null, afterText: content };
  return createBuildAuditRunner().runLeafStaticAudit(
    verifierLeafAudit({
      taskId: "task-sqlite-store",
      featureId: "F-Tasks",
      baseRef: "a",
      candidateRef: "b",
      writeScope: [file.path],
      files: [file],
      workspaceFiles: [{ path: file.path, content }],
      vaultSecrets: [],
    } as never),
  );
};

describe("the first task of a new app with a database", () => {
  it("passes the task check", () => {
    const report = audit(store);
    expect(report.findings.filter((finding) => finding.severity === "hard").map((finding) => `${finding.ruleId} ${finding.message}`)).toEqual([]);
    expect(report.passed).toBe(true);
  });

  it("still refuses work left undone", () => {
    expect(audit(store.replace("const db = new", "// TODO: open the real database\n  const db = new")).passed).toBe(false);
  });
});
