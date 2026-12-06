import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export function uniqueSocket(label: string): string {
  return path.join(os.tmpdir(), `efh-${label}-${process.pid}-${Math.random().toString(16).slice(2, 8)}.sock`);
}

export interface TurnRow {
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly status: string;
  readonly op_id: string | null;
  readonly parent_turn: string | null;
  readonly meta_json: string | null;
}

export interface ClaimRow {
  readonly id: string;
  readonly kind: string;
  readonly op_id: string | null;
  readonly attempts: number;
  readonly released_at: number | null;
  readonly outcome: string | null;
}

/** The project's real state.db on disk (not the m1 bundle), read with a separate read-only SQLite connection. */
export function projectStateDbPath(profile: string): string | null {
  const projects = path.join(profile, "projects");
  if (!fs.existsSync(projects)) return null;
  for (const name of fs.readdirSync(projects)) {
    if (name === "m1") continue;
    const candidate = path.join(projects, name, "state.db");
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export function readState<T>(profile: string, sql: string, ...params: (string | number)[]): T[] {
  const file = projectStateDbPath(profile);
  if (!file) return [];
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(sql).all(...params) as unknown as T[];
  } finally {
    db.close();
  }
}

export function turns(profile: string): TurnRow[] {
  try {
    return readState<TurnRow>(
      profile,
      "SELECT id, role, text, status, op_id, parent_turn, meta_json FROM chat_turns ORDER BY seq",
    );
  } catch {
    return [];
  }
}

export function claims(profile: string): ClaimRow[] {
  try {
    return readState<ClaimRow>(
      profile,
      "SELECT id, kind, op_id, attempts, released_at, outcome FROM run_claims ORDER BY started_at, id",
    );
  } catch {
    return [];
  }
}

export async function waitFor<T>(
  what: string,
  probe: () => T | null | undefined | false,
  timeoutMs = 60_000,
  stepMs = 100,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
}

export function killHard(pid: number): void {
  // The platform's real process kill: SIGKILL on Linux/macOS, TerminateProcess on Windows. No shutdown code runs.
  process.kill(pid, "SIGKILL");
}
