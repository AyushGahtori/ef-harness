// covers: AREA-EXEC — a feature added in chat may write the file its worker was missing, and nothing that decides how the app is built
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { closeOpenProjectStateDbs, openProjectStateDb } from "@ef-harness/db";
import { tempDir } from "@ef-harness/test-kit";
import { afterEach, describe, expect, it } from "vitest";
import { filesNamedIn, widenScope } from "../../src/execution/widen-scope.js";

afterEach(() => closeOpenProjectStateDbs());

const reason = "Cannot be done: the form in src/web/form.tsx sends its data only through createTask in src/web/task-client.ts (line 71). src/web/task-client.ts is not in the write scope.";

describe("a blocked worker's next try", () => {
  it("opens only app files that exist and that it named", () => {
    const existing = new Set(["src/web/form.tsx", "src/web/task-client.ts", "package.json", ".github/workflows/ci.yml", "src/a.test.ts", "app/vite.config.ts"]);
    expect(filesNamedIn(reason, existing, ["src/web/form.tsx"])).toEqual(["src/web/task-client.ts"]);
    expect(filesNamedIn("needs ./package.json, .github/workflows/ci.yml, src/a.test.ts, app/vite.config.ts and src/gone.ts", existing, [])).toEqual([]);
  });

  it("writes them into the added task, and leaves a planned task as it is", async () => {
    const repo = tempDir("widen-repo");
    const git = (...args: string[]) => spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8", windowsHide: true });
    git("init", "-b", "main");
    fs.mkdirSync(path.join(repo, "src", "web"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "web", "task-client.ts"), "export {};\n");
    git("add", "-A");
    git("commit", "-m", "app");
    const db = openProjectStateDb({ rootDir: tempDir("widen-db"), projectId: "p" });
    db.writer.prepare("INSERT INTO change_sets(id, rev, origin, author, created_at, summary) VALUES ('c', 1, 'chat', 'steering', 1, 's')").run([]);
    for (const id of ["task-steer-1", "planned", "FI-APP"]) {
      db.writer
        .prepare("INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev) VALUES (?, 'task', 1, 'h', 'x', 'x', ?, 'active', 'c', 1, 1)")
        .run([id, JSON.stringify({ write_scope: ["src/web/form.tsx"], compiled_brief_text: "Dates." })]);
    }
    const input = { db, repo, base: "HEAD", scope: ["src/web/form.tsx"], reason };
    expect(await widenScope({ ...input, taskId: "planned" })).toEqual([]);
    expect(await widenScope({ ...input, taskId: "task-steer-1" })).toEqual(["src/web/task-client.ts"]);
    // The last task is the first to use the whole app: a fault it finds in a finished part must not end the build.
    expect(await widenScope({ ...input, taskId: "FI-APP" })).toEqual(["src/web/task-client.ts"]);
    const fields = JSON.parse(String((db.writer.prepare("SELECT fields FROM nodes WHERE id = 'task-steer-1'").get([]) as { fields: string }).fields)) as Record<string, unknown>;
    expect(fields.write_scope).toEqual(["src/web/form.tsx", "src/web/task-client.ts"]);
    expect(fields.compiled_brief_text).toContain("You may also write src/web/task-client.ts.");
    db.close();
  });
});
