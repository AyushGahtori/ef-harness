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
  readonly folderMissing?: boolean;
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
  /** False when nothing has been read for this project since EF started: its state is unknown, not empty. */
  readonly known: boolean;
  readonly planning: boolean;
  /** How the last build of this run ended, or null. */
  readonly lastBuild: string | null;
  /** The stages this project has a saved result for. */
  readonly done: readonly ProjectStage[];
  /** Spend recorded for the project (open projects only; null otherwise). */
  readonly spentMicroUsd: number | null;
  /** The newest chat turn, else the last time the project was opened. */
  readonly lastActivityAt: number | null;
}

export type ProjectStage =
  | "discovery"
  | "spec"
  | "research"
  | "architecture"
  | "planning"
  | "plan_ready"
  | "building"
  | "verifying"
  | "complete";

interface MinimalDb {
  prepare(sql: string): { get(...params: unknown[]): unknown };
}

export interface OpenProjectFacts {
  readonly stateDb: { readonly writer: { get(sql: string, params?: readonly SqlValue[]): unknown } };
  readonly title: string;
  readonly workers: number;
  readonly building: boolean;
  readonly planning?: boolean;
  readonly lastBuild?: string | null;
  readonly spentMicroUsd: number | null;
}

/** How long a cached summary may be reused before an open project is read again. */
export const PROJECT_SUMMARY_TTL_MS = 5_000;

/** One project's last summary. `foreground` is filled in again on each call. */
export interface CachedProjectSummary {
  readonly at: number;
  readonly row: ProjectSummaryRow;
}

/**
 * Per-project cache for `projects.summary`. Closed projects never call `open` and never open `state.db`;
 * they use the registry row plus the last cached values. An open project is read again only after the TTL
 * or after its entry is invalidated.
 */
export interface ProjectSummaryCache {
  readonly now: number;
  readonly ttlMs: number;
  readonly entries: Map<string, CachedProjectSummary>;
  readonly invalidated: Set<string>;
  isOpen(projectId: string): boolean;
}

export interface SummarizeProjectsInput {
  readonly records: readonly ProjectRecord[];
  readonly profileDir: string;
  readonly foregroundProjectId: string | null;
  /** The live facts of a project open in this process, or null when it is not open. */
  open(projectId: string): OpenProjectFacts | null;
  /** When set, closed projects are not opened and a fresh cache hit does not call `open`. */
  readonly cache?: ProjectSummaryCache;
}

interface StateFacts {
  readonly done: readonly ProjectStage[];
  readonly phase: string | null;
  readonly card: string | null;
  readonly lastTurnAt: number | null;
}

export function summarizeProjects(input: SummarizeProjectsInput): ProjectSummaryRow[] {
  const rows: ProjectSummaryRow[] = [];
  for (const record of input.records) {
    if (record.status === "removed") continue;
    const cache = input.cache;
    if (cache && !cache.isOpen(record.id)) {
      rows.push(closedRow(record, input.foregroundProjectId, cache.entries.get(record.id)?.row));
      continue;
    }
    if (cache && cache.isOpen(record.id)) {
      const hit = cache.entries.get(record.id);
      if (hit && !cache.invalidated.has(record.id) && cache.now - hit.at < cache.ttlMs) {
        rows.push({ ...hit.row, open: true, foreground: record.id === input.foregroundProjectId });
        continue;
      }
    }
    const live = safeOpen(input, record.id);
    const facts = live ? readLive(live) : cache ? emptyFacts() : readFromDisk(record.id, input.profileDir);
    const row = rowFrom(record, input.foregroundProjectId, live, facts);
    if (cache && live) {
      cache.entries.set(record.id, { at: cache.now, row });
      cache.invalidated.delete(record.id);
    }
    rows.push(row);
  }
  // Asked on every read, never cached: the person can delete or move a folder at any time.
  for (const [index, row] of rows.entries()) rows[index] = asOnDisk(row);
  return rows.sort((left, right) => (right.lastActivityAt ?? 0) - (left.lastActivityAt ?? 0));
}

/** The registry keeps paths in lower case; a person knows theirs as it is written on disk. */
function asOnDisk(row: ProjectSummaryRow): ProjectSummaryRow {
  try {
    const written = fs.realpathSync.native(row.workspaceDir);
    // Only the capitals may differ: a link or a short name stays as the project was made with it.
    return written.toLowerCase() === row.workspaceDir.toLowerCase() ? { ...row, workspaceDir: written } : row;
  } catch {
    return fs.existsSync(row.workspaceDir) ? row : { ...row, folderMissing: true };
  }
}

function emptyFacts(): StateFacts {
  return { phase: null, card: null, lastTurnAt: null, done: [] };
}

/** A project that is not open: the registry row, filled with the last cached phase and spend when we have one. */
function closedRow(
  record: ProjectRecord,
  foregroundProjectId: string | null,
  cached: ProjectSummaryRow | undefined,
): ProjectSummaryRow {
  return {
    projectId: record.id,
    title: record.displayName,
    workspaceDir: record.path,
    status: record.status,
    phase: cached?.phase ?? null,
    open: false,
    foreground: record.id === foregroundProjectId,
    building: false,
    workers: 0,
    needsYou: cached?.needsYou ?? 0,
    needsYouReasons: cached?.needsYouReasons ?? [],
    known: cached?.known ?? false,
    planning: false,
    lastBuild: cached?.lastBuild ?? null,
    done: cached?.done ?? [],
    spentMicroUsd: cached?.spentMicroUsd ?? null,
    lastActivityAt: cached?.lastActivityAt ?? record.lastOpenedAt ?? null,
  };
}

function rowFrom(
  record: ProjectRecord,
  foregroundProjectId: string | null,
  live: OpenProjectFacts | null,
  facts: StateFacts,
): ProjectSummaryRow {
  const reasons: ("question" | "plan_ready" | "build_paused")[] = [];
  if (cardHasQuestions(facts.card)) reasons.push("question");
  if (facts.phase === "plan_preview") reasons.push("plan_ready");
  if (facts.phase === "paused") reasons.push("build_paused");
  return {
    projectId: record.id,
    title: live?.title ?? record.displayName,
    workspaceDir: record.path,
    status: record.status,
    phase: facts.phase,
    open: live !== null,
    foreground: record.id === foregroundProjectId,
    building: live?.building ?? false,
    workers: live?.workers ?? 0,
    needsYou: reasons.length,
    needsYouReasons: reasons,
    // A project with no database has simply not started; one that could not be read stays unknown.
    known: live !== null || facts.phase !== null,
    planning: live?.planning ?? false,
    lastBuild: live?.lastBuild ?? null,
    done: facts.done,
    spentMicroUsd: live?.spentMicroUsd ?? null,
    lastActivityAt: facts.lastTurnAt ?? record.lastOpenedAt ?? null,
  };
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
  if (!fs.existsSync(file)) return emptyFacts();
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true, timeout: 2_000 });
    return readFacts(db as unknown as MinimalDb);
  } catch {
    return emptyFacts();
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
  const phase = meta("pipeline_phase") ?? "discovering";
  const done: ProjectStage[] = [];
  if (meta("spec_expansion_status") === "complete") done.push("discovery", "spec");
  const research = meta("research_stage_status");
  if (research === "complete" || research === "skipped") done.push("research");
  if (meta("skeleton_locked") === "true") done.push("architecture");
  if (meta("pipeline_plan_snapshot")) done.push("planning");
  if (phase === "building" || phase === "verifying" || phase === "complete") done.push("plan_ready");
  if (phase === "verifying" || phase === "complete") done.push("building");
  if (phase === "complete") done.push("verifying", "complete");
  return { phase, card: meta("active_question_card"), lastTurnAt, done };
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
