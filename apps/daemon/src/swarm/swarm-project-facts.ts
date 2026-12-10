import fs from "node:fs";
import { settledDecisionsSnapshot, type SettledDecisionSource } from "../discovery/settled-snapshot.js";

/** The discovery answer to "What are you building?" (criterion `product.purpose`), when it is settled. */
export const PURPOSE_CRITERION = "product.purpose";

/**
 * The project's purpose as the user settled it in discovery, or null when there is none yet. It is read from
 * the settled decisions, so an unsettled or conflicting answer never becomes the goal of the run.
 */
export function discoveryPurposeOf(source: SettledDecisionSource | undefined): string | null {
  const value = settledDecisionsSnapshot(source)?.decisions[PURPOSE_CRITERION];
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

/**
 * Size in bytes of the file a `artifact.file_created` payload points at, or null when it has no path or cannot
 * be read. A null size counts as zero tokens; the artifact still appears in the context list.
 */
export function artifactBytesOf(payload: Record<string, unknown>): number | null {
  const filePath = payload.filePath;
  if (typeof filePath !== "string" || filePath.length === 0) return null;
  try {
    return fs.statSync(filePath).size;
  } catch {
    return null;
  }
}
