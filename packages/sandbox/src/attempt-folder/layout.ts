import fs from "node:fs";
import path from "node:path";
import { assertSafeAbsolutePath } from "../tier-c-d-selector/paths.js";
import { ATTEMPT_LOCK_SUFFIX, ATTEMPT_MARKER_SUFFIX, ATTEMPT_ROOT_SENTINEL, ATTEMPT_TEMP_SUFFIX } from "./constants.js";
import { AttemptFolderInvalidIdError, AttemptRootForeignError } from "./errors.js";

export { ATTEMPT_LOCK_SUFFIX, ATTEMPT_MARKER_SUFFIX, ATTEMPT_ROOT_SENTINEL, ATTEMPT_TEMP_SUFFIX } from "./constants.js";

const ATTEMPT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export interface AttemptLayout {
  readonly root: string;
  readonly attemptId: string;
  readonly worktreePath: string;
  readonly tempPath: string;
  readonly markerPath: string;
  readonly lockPath: string;
}

/**
 * The attempt worktree is `<root>/<id>`. Its temp folder, marker and lock are SIBLINGS in the same app-owned
 * root, never inside the worktree, so the sandboxed identity (granted only the worktree and temp) cannot reach
 * or forge the record of what was sealed, and git status never sees them.
 */
export function attemptSiblingPaths(worktreePath: string): {
  readonly tempPath: string;
  readonly markerPath: string;
  readonly lockPath: string;
} {
  const worktree = path.resolve(worktreePath);
  return {
    tempPath: `${worktree}${ATTEMPT_TEMP_SUFFIX}`,
    markerPath: `${worktree}${ATTEMPT_MARKER_SUFFIX}`,
    lockPath: `${worktree}${ATTEMPT_LOCK_SUFFIX}`,
  };
}

export function assertAttemptId(attemptId: string): string {
  if (!ATTEMPT_ID.test(attemptId)) throw new AttemptFolderInvalidIdError(attemptId);
  return attemptId;
}

export function attemptLayout(attemptRoot: string, attemptId: string): AttemptLayout {
  const root = assertSafeAbsolutePath(attemptRoot);
  const id = assertAttemptId(attemptId);
  const worktreePath = path.join(root, id);
  return { root, attemptId: id, worktreePath, ...attemptSiblingPaths(worktreePath) };
}

export function attemptRootHasSentinel(root: string): boolean {
  return fs.existsSync(path.join(root, ATTEMPT_ROOT_SENTINEL));
}

/**
 * Creates an absent attempt root with its sentinel, or accepts an existing root that already has one. A
 * non-empty directory without the sentinel is someone else's folder and is refused. An empty directory without
 * the sentinel is also refused, because only the app writes the sentinel (no stamping of user folders). A
 * concurrent creator may be between mkdir and sentinel write, so the check retries briefly before refusing.
 */
export async function ensureAttemptRoot(root: string): Promise<void> {
  if (!fs.existsSync(root)) {
    fs.mkdirSync(root, { recursive: true });
    writeSentinel(root);
    return;
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    if (attemptRootHasSentinel(root)) return;
    await sleep(15);
  }
  throw new AttemptRootForeignError(root);
}

function writeSentinel(root: string): void {
  try {
    fs.writeFileSync(path.join(root, ATTEMPT_ROOT_SENTINEL), "ef-harness attempt root: created by the app\n", { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
