// covers: EF Center plan C5 — the task drawer reads attempts and the saved changes
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { LocalArtifactManager } from "@ef-harness/sandbox";
import { readCheckLog, readTaskDetail, type TaskDetailRows } from "../../src/rpc/task-detail.js";

function rows(): TaskDetailRows {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE attempts (id TEXT, task TEXT, n INTEGER, state TEXT, outcome TEXT, model TEXT, base_commit TEXT, started_at INTEGER, ended_at INTEGER);
    CREATE TABLE candidates (id TEXT, task TEXT, attempt TEXT, commit_sha TEXT, received_at INTEGER);
    INSERT INTO attempts VALUES ('a1','t1',1,'rejected','tests failed: Bearer abc.def','m-1','base1',10,20), ('a2','t1',2,'accepted',NULL,NULL,'base2',30,NULL);
    INSERT INTO candidates VALUES ('c1','t1','a1','sha1',11), ('c2','t1','a2','sha2',31);`);
  return { all: (sql, params) => db.prepare(sql).all(...params) as Record<string, unknown>[] };
}

describe("task.log", () => {
  it("gives a check's whole output in parts, with secrets removed", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-task-log-"));
    try {
      const body = `${"a line of output\n".repeat(2_000)}key sk-abcdefghijklmnop\n`;
      const stored = await new LocalArtifactManager(path.join(dir, "check-artifacts")).storeArtifact({
        attemptId: "a1",
        kind: "check",
        body: Buffer.from(body),
        retention: "evidence",
      } as never);
      let offset: number | null = 0;
      let read = "";
      let parts = 0;
      while (offset !== null) {
        const part = await readCheckLog(dir, stored.artifactId, offset);
        read += part.text;
        offset = part.nextOffset;
        parts += 1;
      }
      expect(parts).toBeGreaterThan(1);
      expect(read.startsWith("a line of output")).toBe(true);
      expect(read).not.toContain("sk-abcdefghijklmnop");
      await expect(readCheckLog(dir, "sha256:../../secret", 0)).rejects.toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("task.detail", () => {
  it("lists attempts in order and the newest changes, with secrets removed", async () => {
    const asked: string[] = [];
    const detail = await readTaskDetail(rows(), "/repo", "t1", async (_dir, base, sha) => {
      asked.push(`${base}..${sha}`);
      return "diff --git a/src/a.ts b/src/a.ts\n+const key = 'sk-abcdefghijklmnop';\n";
    });
    expect(asked).toEqual(["base2..sha2"]);
    expect(detail.attempts.map((attempt) => [attempt.n, attempt.state, attempt.model, attempt.endedAt])).toEqual([
      [1, "rejected", "m-1", 20],
      [2, "accepted", null, null],
    ]);
    expect(detail.attempts[0]!.outcome).not.toContain("abc.def");
    expect(detail.diff?.files).toEqual(["src/a.ts"]);
    expect(detail.diff?.text).not.toContain("sk-abcdefghijklmnop");
  });

  it("says there are no changes rather than showing another task's", async () => {
    const detail = await readTaskDetail(rows(), "/repo", "t9", async () => "never");
    expect(detail).toEqual({ taskId: "t9", attempts: [], diff: null });
  });
});
