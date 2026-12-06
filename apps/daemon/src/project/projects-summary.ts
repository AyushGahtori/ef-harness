import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { resolveProjectPaths, type ProjectRecord, type SqlValue } from "@ef-harness/db";

/**
 * `projects.summary` rows (fusion plan section 15.4 B, milestone M1): what the sidebar badges and the "All projects"
 * panel show for every EF project. Open projects are read through their live handle; the others straight from their
 * `state.db`, read-only, so a summary never opens a project or takes its writer lock.
 */
export interface ProjectSummaryRow {
  readonly projectId: string;
  readonly title: string;
  readonly workspaceDir: string;
  readonly status: string;
  /** The pipeline phase, or null when the project has no `state.db` yet. */
  readonly phase: string | null;
  readonly open: boolean;
  readonly foreground: boolean;
  readonly building: boolean;
  /** Workers with a live session right now (open projects only; 0 otherwise). */
  readonly workers: number;
  /** Things waiting on the person: an open question card, a plan to approve, a paused build. */
  readonly needsYou: number;
  readonly needsYouReasons: readonly ("question" | "plan_ready" | "build_paused")[];
  /** Spend recorded for the project (open projects only; null otherwise). */
  readonly spentMicroUsd: number | null;
  /** The newest chat turn, else the last time the project was opened. */
  readonly lastActivityAt: number | null;
}

interface MinimalDb {
  prepare(sql: string): { get(...params: unknown[]): unknown };
}

export interface OpenProjectFacts {
  readonly stateDb: { readonly writer: { get(sql: string, params?: readonly SqlValue[]): unknown } };
  readonly title: string;
  readonly workers: number;
  readonly building: boolean;
  readonly spentMicroUsd: number | null;
}

export interface SummarizeProjectsInput {
  readonly records: readonly ProjectRecord[];
  readonly profileDir: string;
  readonly foregroundProjectId: string | null;
  /** The live facts of a project open in this process, or null when it is not open. */
  open(projectId: string): OpenProjectFacts | null;
}

interface StateFacts {
  readonly phase: string | null;
  readonly card: string | null;
  readonly lastTurnAt: number | null;
}

export function summarizeProjects(input: SummarizeProjectsInput): ProjectSummaryRow[] {
  const rows: ProjectSummaryRow[] = [];
  for (const record of input.records) {
    if (record.status === "removed") continue;
    const live = safeOpen(input, record.id);
    const facts = live ? readLive(live) : readFromDisk(record.id, input.profileDir);
    const reasons: ("question" | "plan_ready" | "build_paused")[] = [];
    if (cardHasQuestions(facts.card)) reasons.push("question");
    if (facts.phase === "plan_preview") reasons.push("plan_ready");
    if (facts.phase === "paused") reasons.push("build_paused");
    rows.push({
      projectId: record.id,
      title: live?.title ?? record.displayName,
      workspaceDir: record.path,
      status: record.status,
      phase: facts.phase,
      open: live !== null,
      foreground: record.id === input.foregroundProjectId,
      building: live?.building ?? false,
      workers: live?.workers ?? 0,
      needsYou: reasons.length,
      needsYouReasons: reasons,
      spentMicroUsd: live?.spentMicroUsd ?? null,
      lastActivityAt: facts.lastTurnAt ?? record.lastOpenedAt ?? null,
    });
  }
  return rows.sort((left, right) => (right.lastActivityAt ?? 0) - (left.lastActivityAt ?? 0));
}

function safeOpen(input: SummarizeProjectsInput, projectId: string): OpenProjectFacts | null {
  try {
    return input.open(projectId);
  } catch {
    return null;
  }
}

function readLive(live: OpenProjectFacts): StateFacts {
  const get = (sql: string, params: readonly SqlValue[] = []): unknown => live.stateDb.writer.get(sql, params);
  return readFacts({ prepare: (sql) => ({ get: (...params: unknown[]) => get(sql, params as SqlValue[]) }) });
}

function readFromDisk(projectId: string, profileDir: string): StateFacts {
  const file = resolveProjectPaths(projectId, profileDir).databasePath;
  if (!fs.existsSync(file)) return { phase: null, card: null, lastTurnAt: null };
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true, timeout: 2_000 });
    return readFacts(db as unknown as MinimalDb);
  } catch {
    return { phase: null, card: null, lastTurnAt: null };
  } finally {
    db?.close();
  }
}

function readFacts(db: MinimalDb): StateFacts {
  const meta = (key: string): string | null => {
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value?: unknown } | undefined;
    return row && typeof row.value === "string" ? row.value : null;
  };
  let lastTurnAt: number | null = null;
  try {
    const row = db.prepare("SELECT MAX(COALESCE(updated_at, created_at)) AS at FROM chat_turns").get() as
      | { at?: unknown }
      | undefined;
    if (row && typeof row.at === "number") lastTurnAt = row.at;
    else if (row && typeof row.at === "bigint") lastTurnAt = Number(row.at);
  } catch {
    lastTurnAt = null;
  }
  return { phase: meta("pipeline_phase") ?? "discovering", card: meta("active_question_card"), lastTurnAt };
}

/** A saved card counts when it still holds at least one question. */
function cardHasQuestions(raw: string | null): boolean {
  if (raw === null || raw.trim().length === 0 || raw === "null") return false;
  try {
    const card = JSON.parse(raw) as { questions?: unknown };
    return Array.isArray(card.questions) ? card.questions.length > 0 : true;
  } catch {
    return false;
  }
}
