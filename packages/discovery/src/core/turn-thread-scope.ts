import type { ListTurnsOptions } from "./knowledge-graph-port.js";

/**
 * The one place that decides which discovery turns a read returns, shared by every `turns` reader (the SQLite graph and
 * the daemon's project-state graph). See `ListTurnsOptions`:
 * - no options (or `threadId` undefined): every turn in the project;
 * - `threadId` is a string: only that thread's turns;
 * - `threadId` is null: only legacy rows (`thread_id IS NULL`).
 */
export function turnThreadScope(options?: ListTurnsOptions): { where: string; params: string[] } {
  if (options === undefined || options.threadId === undefined) return { where: "", params: [] };
  if (options.threadId === null) return { where: " WHERE thread_id IS NULL", params: [] };
  return { where: " WHERE thread_id = ?", params: [options.threadId] };
}

/**
 * Gives the legacy turns (rows written before thread ids existed) to `threadId`, in one statement. It runs only while no
 * row in the project carries a thread id yet, so the chat already in progress keeps its history and every later chat
 * starts with none of it. Once any row is threaded it is a no-op, so repeated calls change nothing.
 */
export function claimLegacyTurnsStatement(threadId: string): { sql: string; params: string[] } {
  return {
    sql: "UPDATE turns SET thread_id = ? WHERE thread_id IS NULL AND NOT EXISTS (SELECT 1 FROM turns WHERE thread_id IS NOT NULL)",
    params: [threadId],
  };
}
