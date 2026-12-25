import fs from "node:fs";
import path from "node:path";
import { testFileOf } from "@ef-harness/planner";

/** The one note sent back when a task's code is submitted without the test file it owns. */
export function testReminder(worktreePath: string, writeScope: readonly string[], changedPaths: readonly string[]): string | null {
  const file = testFileOf(writeScope);
  if (file === null || changedPaths.length === 0 || fs.existsSync(path.join(worktreePath, file))) return null;
  return `Your task owns the test file ${file} and it is not written. Put this task's tests there, run \`pnpm exec vitest run ${file}\`, then submit again. This is said once: if a test cannot be written, submit again as it is.`;
}
