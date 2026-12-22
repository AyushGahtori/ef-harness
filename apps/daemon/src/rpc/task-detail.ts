// `task.detail {taskId}`: what the task drawer needs that no other read gives — attempts and the saved code changes.
import path from "node:path";
import { LocalArtifactManager } from "@ef-harness/sandbox";
import { readAttemptDiff } from "../bootstrap/attempt-diff.js";
import { redactChatText } from "../chat/send-chat.js";

const MAX_DIFF_CHARS = 60_000;
const LOG_PART_CHARS = 16_000;

export interface TaskLogPart {
  readonly artifactId: string;
  readonly offset: number;
  readonly text: string;
  /** Where the next part starts, or null at the end. */
  readonly nextOffset: number | null;
  readonly totalChars: number;
}

/** A part of a check's saved output. Secrets are removed from the whole text before it is cut, so none slips across a cut. */
export async function readCheckLog(dataDir: string, artifactId: string, offset: number): Promise<TaskLogPart> {
  if (!/^sha256:[0-9a-f]{64}$/.test(artifactId)) throw new Error("That output is not a saved check output.");
  const stored = await new LocalArtifactManager(path.join(dataDir, "check-artifacts")).readRaw(artifactId);
  const whole = redactChatText(stored.toString("utf8"));
  const start = Math.max(0, Math.min(Math.floor(offset), whole.length));
  const end = Math.min(whole.length, start + LOG_PART_CHARS);
  return { artifactId, offset: start, text: whole.slice(start, end), nextOffset: end < whole.length ? end : null, totalChars: whole.length };
}

export interface TaskAttempt {
  readonly attemptId: string;
  readonly n: number;
  readonly state: string;
  readonly outcome: string | null;
  readonly model: string | null;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
}

export interface TaskDetail {
  readonly taskId: string;
  readonly attempts: readonly TaskAttempt[];
  readonly diff: { readonly text: string; readonly files: readonly string[]; readonly truncated: boolean } | null;
}

export interface TaskDetailRows {
  all(sql: string, params: readonly (string | number)[]): readonly Record<string, unknown>[];
}

const text = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);
const num = (value: unknown): number | null => (typeof value === "number" || typeof value === "bigint" ? Number(value) : null);

export async function readTaskDetail(
  db: TaskDetailRows,
  workspaceDir: string,
  taskId: string,
  diffOf: typeof readAttemptDiff = readAttemptDiff,
): Promise<TaskDetail> {
  const attempts = db
    .all("SELECT id, n, state, outcome, model, started_at, ended_at FROM attempts WHERE task = ? ORDER BY n, started_at", [taskId])
    .map((row) => ({
      attemptId: String(row.id),
      n: num(row.n) ?? 0,
      state: String(row.state ?? ""),
      outcome: text(row.outcome) === null ? null : redactChatText(String(row.outcome)),
      model: text(row.model),
      startedAt: num(row.started_at),
      endedAt: num(row.ended_at),
    }));
  const latest = db.all(
    `SELECT a.base_commit AS base, c.commit_sha AS sha FROM candidates c JOIN attempts a ON a.id = c.attempt
      WHERE c.task = ? ORDER BY c.received_at DESC LIMIT 1`,
    [taskId],
  )[0];
  const base = text(latest?.base);
  const sha = text(latest?.sha);
  const full = base && sha ? await diffOf(workspaceDir, base, sha) : null;
  return {
    taskId,
    attempts,
    diff:
      full === null
        ? null
        : {
            text: redactChatText(full.slice(0, MAX_DIFF_CHARS)),
            files: [...full.matchAll(/^diff --git a\/.+? b\/(.+)$/gm)].map((match) => match[1]!),
            truncated: full.length > MAX_DIFF_CHARS,
          },
  };
}

