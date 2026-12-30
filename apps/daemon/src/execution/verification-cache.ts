import type { ProjectStateDb } from "@ef-harness/db";

export interface VerificationCacheEntry {
  readonly treeSha: string;
  readonly checkKind: string;
  readonly passed: boolean;
  readonly summary: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt: number;
}

function hasVerificationCacheTable(stateDb: ProjectStateDb): boolean {
  const row = stateDb.writer.all(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'verification_cache'",
    [],
  )[0] as { name?: string } | undefined;
  return row?.name === "verification_cache";
}

/**
 * Looks up a deterministic verification result by `(treeSha, checkKind)` in `state.db`.
 * Returns null on cache miss or if the table is unavailable.
 */
export function readVerificationCache(
  stateDb: ProjectStateDb | null | undefined,
  treeSha: string,
  checkKind: string,
): VerificationCacheEntry | null {
  if (!stateDb || treeSha.trim().length === 0 || checkKind.trim().length === 0) return null;
  if (!hasVerificationCacheTable(stateDb)) return null;
  const row = stateDb.writer.all(
    `SELECT tree_sha, check_kind, passed, summary, payload_json, created_at
       FROM verification_cache
      WHERE tree_sha = ? AND check_kind = ?`,
    [treeSha, checkKind],
  )[0] as
    | {
        tree_sha: string;
        check_kind: string;
        passed: number;
        summary: string;
        payload_json: string;
        created_at: number;
      }
    | undefined;
  if (!row) return null;
  let payload: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.payload_json) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      payload = parsed as Record<string, unknown>;
    }
  } catch {
    payload = {};
  }
  return {
    treeSha: row.tree_sha,
    checkKind: row.check_kind,
    passed: row.passed === 1,
    summary: row.summary,
    payload,
    createdAt: Number(row.created_at),
  };
}

/**
 * Persists a deterministic verification result keyed by `(treeSha, checkKind)`.
 * Used across L2/L4/L5/L6A to eliminate redundant AST/typecheck scans on identical Git trees.
 */
export function writeVerificationCache(
  stateDb: ProjectStateDb | null | undefined,
  input: {
    readonly treeSha: string;
    readonly checkKind: string;
    readonly passed: boolean;
    readonly summary?: string;
    readonly payload?: Record<string, unknown>;
    readonly now?: number;
  },
): boolean {
  if (!stateDb || input.treeSha.trim().length === 0 || input.checkKind.trim().length === 0) return false;
  if (!hasVerificationCacheTable(stateDb)) return false;
  stateDb.writer
    .prepare(
      `INSERT INTO verification_cache(tree_sha, check_kind, passed, summary, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(tree_sha, check_kind) DO UPDATE SET
         passed = excluded.passed,
         summary = excluded.summary,
         payload_json = excluded.payload_json,
         created_at = excluded.created_at`,
    )
    .run([
      input.treeSha,
      input.checkKind,
      input.passed ? 1 : 0,
      input.summary ?? "",
      JSON.stringify(input.payload ?? {}),
      input.now ?? Date.now(),
    ]);
  return true;
}
