import fs from "node:fs";
import { releaseAttemptFolderMarks } from "./checkout.js";

/*
 * Runs in a detached process, started by scheduleAttemptTreeRemoval. It releases the Tier C marks of one renamed-out attempt
 * tree, deletes the tree, and exits. It must be a real file: the same code as a `node -e` script lost its escapes on Windows,
 * and its Tier C broker lane never answered.
 */
const target = process.argv[2];
if (target === undefined || target.length === 0) process.exit(2);
try {
  releaseAttemptFolderMarks({ worktreePath: target });
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
}
// The async form: Node 24 ignores maxRetries in rmSync, and a tree just released can still be in use on Windows.
await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
process.exit(0);
