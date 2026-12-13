/**
 * The developer's answers to what agents asked. An answer is kept with its question, recorded as a decision the search
 * tool finds, and repeated in the brief of every later attempt on that feature.
 */
import { createHash } from "node:crypto";
import type { ProjectStateDb } from "@ef-harness/db";
import { META_PACKAGE_INSTALL } from "../execution/project-setup.js";

export interface OwnerQuestion {
  /** Stable: the item's place among all questions and approvals ever filed in this project. */
  readonly number: number;
  readonly id: string;
  readonly kind: string;
  readonly question: string;
  readonly status: string;
  readonly answer: string | null;
}

interface Row {
  id: string;
  kind: string;
  subject: string | null;
  status: string;
  answer: string | null;
}

export function ownerQuestions(db: ProjectStateDb, status: "open" | "all" = "open"): OwnerQuestion[] {
  const rows = db.writer.all(
    `SELECT id, kind, subject, status, json_extract(payload, '$.answer') AS answer
       FROM inbox_items WHERE kind IN ('question', 'approval') ORDER BY created_at, id`,
    [],
  ) as unknown as Row[];
  return rows
    .map((row, index) => ({ number: index + 1, id: row.id, kind: row.kind, question: row.subject ?? "", status: row.status, answer: row.answer }))
    .filter((item) => status === "all" || item.status === "open");
}

export function formatQuestions(items: readonly OwnerQuestion[]): string {
  if (items.length === 0) return "No open questions.";
  return `Open questions (answer with /answer <number> <your answer>):\n${items.map((item) => `#${item.number} ${item.question}`).join("\n")}`;
}

/** Records `answer` for an open item. Returns null when the id is not an open question. */
export function answerQuestion(db: ProjectStateDb, id: string, answer: string, now: number): OwnerQuestion | null {
  const item = ownerQuestions(db).find((entry) => entry.id === id);
  if (item === undefined) return null;
  const text = answer.trim();
  db.writer
    .prepare("UPDATE inbox_items SET status = 'answered', resolved_at = ?, payload = json_set(payload, '$.answer', ?) WHERE id = ?")
    .run([now, text, id]);
  if (text.length === 0) return item;

  const topic = db.writer.all("SELECT json_extract(payload, '$.topic') AS topic FROM inbox_items WHERE id = ?", [id])[0] as
    | { topic?: string | null }
    | undefined;
  if (topic?.topic === META_PACKAGE_INSTALL && /^\s*(y|yes|ok|allow)\b/i.test(text)) db.setMeta(META_PACKAGE_INSTALL, "allowed");

  const title = `Owner decision: ${item.question}`.slice(0, 200);
  const body = `Question: ${item.question}\nAnswer: ${text}`;
  const hash = createHash("sha256").update(body).digest("hex");
  const rev = Number((db.writer.all("SELECT COALESCE(MAX(rev), 0) + 1 AS n FROM change_sets", [])[0] as { n: number }).n);
  const changeSet = `cs-answer-${hash.slice(0, 12)}-${rev}`;
  db.writer
    .prepare("INSERT INTO change_sets(id, rev, origin, author, created_at, summary) VALUES (?, ?, 'chat', 'developer', ?, ?)")
    .run([changeSet, rev, now, title]);
  db.writer
    .prepare(
      `INSERT OR IGNORE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES (?, 'decision', 1, ?, ?, ?, '{}', 'active', ?, ?, ?)`,
    )
    .run([`decision-${id}`, hash, title, body, changeSet, rev, rev]);
  db.setMeta("last_rev", String(rev));
  return { ...item, status: "answered", answer: text };
}

/** What the developer decided about a feature, its tasks included, oldest first. */
export function ownerDecisions(db: ProjectStateDb, featureId: string): string[] {
  const rows = db.writer.all(
    `SELECT subject, json_extract(payload, '$.answer') AS answer FROM inbox_items
      WHERE status = 'answered' AND COALESCE(json_extract(payload, '$.answer'), '') <> ''
        AND (json_extract(payload, '$.featureId') = ?
             OR json_extract(payload, '$.taskId') IN (SELECT task FROM task_runtime WHERE feature = ?))
      ORDER BY resolved_at, id`,
    [featureId, featureId],
  ) as Array<{ subject: string | null; answer: string }>;
  return rows.map((row) => `${row.subject ?? "Question"} -> ${row.answer}`);
}

/** The brief section carrying those decisions, or "". */
export function decisionSection(db: ProjectStateDb, featureId: string): string {
  const decisions = ownerDecisions(db, featureId);
  return decisions.length === 0 ? "" : `Decisions from the owner (follow them):\n${decisions.map((line) => `- ${line}`).join("\n")}`;
}
