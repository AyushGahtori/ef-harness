/**
 * A feature added in chat is planned in one short step, which can miss a file it needs. When its worker stops and names
 * the app's file it may not write, the next try may write it. Files that decide how the app is built, checked or
 * started stay closed. The plan's last task gets the same right: it is the first to use the whole app, so it is the one
 * that finds a fault in a finished part, and no other task runs beside it. Every other planned task keeps its scope.
 */
import crypto from "node:crypto";
import type { ProjectStateDb } from "@ef-harness/db";
import { sqlAll, sqlRun } from "./build-coordinator-support.js";
import { execGit } from "./git-exec.js";

const MAX_MORE = 3;
const CLOSED = /^(?:\.|tests?\/|e2e\/|features\/)|(?:^|\/)(?:\.env[^/]*|package\.json|[^/]*lock[^/]*\.(?:ya?ml|json)|tsconfig[^/]*\.json|[^/]*\.config\.[a-z]+)$|\.(?:test|spec)\.[a-z]+$/i;

export function filesNamedIn(reason: string, existing: ReadonlySet<string>, scope: readonly string[]): string[] {
  const named = [...reason.matchAll(/[\w.@()[\]-]+(?:\/[\w.@()[\]-]+)+\.[A-Za-z0-9]{1,5}\b/g)].map((found) => found[0].replace(/^\(/, ""));
  const outside = [...new Set(named)].filter((file) => existing.has(file) && !scope.includes(file) && !CLOSED.test(file));
  return outside.length <= MAX_MORE ? outside : [];
}

/** Adds the named files to the task and returns them. */
export async function widenScope(input: {
  readonly db: ProjectStateDb;
  readonly repo: string;
  readonly base: string;
  readonly taskId: string;
  readonly scope: readonly string[];
  readonly reason: string;
}): Promise<string[]> {
  if (!input.taskId.startsWith("task-steer-") && input.taskId !== "FI-APP") return [];
  const listed = await execGit(["-C", input.repo, "ls-tree", "-r", "--name-only", "-z", input.base]);
  if (listed.status !== 0) return [];
  const more = filesNamedIn(input.reason, new Set(listed.stdout.split("\0")), input.scope);
  if (more.length === 0) return [];
  const row = sqlAll(input.db, "SELECT fields, updated_rev FROM nodes WHERE id = ?", [input.taskId])[0];
  if (!row) return [];
  const fields = JSON.parse(String(row.fields)) as Record<string, unknown>;
  const scope = [...input.scope, ...more];
  const brief = typeof fields.compiled_brief_text === "string" ? { compiled_brief_text: `${fields.compiled_brief_text}\n\nYou may also write ${more.join(", ")}.` } : {};
  const text = JSON.stringify({ ...fields, ...brief, write_scope: scope });
  sqlRun(input.db, "UPDATE nodes SET fields = ?, content_hash = ?, version = version + 1 WHERE id = ?", [text, crypto.createHash("sha256").update(text).digest("hex"), input.taskId]);
  return more;
}
