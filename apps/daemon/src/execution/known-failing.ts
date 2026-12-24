/** Checks that already failed before a feature was joined: no feature is blamed, and the final report names them. */
import type { ProjectStateDb } from "@ef-harness/db";

const META = "known_failing_checks";

function read(db: ProjectStateDb): Record<string, string> {
  try {
    return JSON.parse(db.getMeta(META) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

/** Kept with the project, so it outlives a restart and never speaks about another app. */
export function noteCheck(db: ProjectStateDb, checkId: string, name: string, failing: boolean): void {
  const known = read(db);
  if (failing === (checkId in known)) return;
  if (failing) known[checkId] = name;
  else delete known[checkId];
  db.setMeta(META, JSON.stringify(known));
}

export const knownFailing = (db: ProjectStateDb): string[] => [...new Set(Object.values(read(db)))];
