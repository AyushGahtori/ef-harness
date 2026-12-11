import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";

/** Copies a prepared `state.db` into `rootDir` before it is opened. Tests use this; production does not. */
export type PlannerStateSeeder = (rootDir: string) => void;

interface PlannerStateTestOptions {
  readonly seeder?: PlannerStateSeeder | null;
  readonly relaxedSync?: boolean;
}

let seeder: PlannerStateSeeder | null = null;
let relaxedSync = false;

/**
 * Test seam. The default is no seeder and normal SQLite durability, which is what every production caller gets.
 * A seeder may place an already-migrated `state.db` so the next open skips schema bootstrap. `relaxedSync` turns
 * off fsync for that connection only.
 */
export function configurePlannerStateForTests(options: PlannerStateTestOptions = {}): void {
  if ("seeder" in options) seeder = options.seeder ?? null;
  if (options.relaxedSync !== undefined) relaxedSync = options.relaxedSync;
}

/** Stable project id for a planner root so a reopened path sees the same `state.db`. */
export function plannerProjectId(rootDir: string): string {
  return `p${createHash("sha256").update(rootDir).digest("hex").slice(0, 24)}`;
}

export function openPlannerState(rootDir: string): ProjectStateDb {
  mkdirSync(rootDir, { recursive: true });
  seeder?.(rootDir);
  const db = openProjectStateDb({ projectId: plannerProjectId(rootDir), rootDir });
  if (relaxedSync) db.writer.exec("PRAGMA synchronous = OFF");
  return db;
}

export function tempPlannerRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}
