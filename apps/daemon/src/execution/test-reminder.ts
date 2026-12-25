import fs from "node:fs";
import path from "node:path";
import type { HarnessRunEngine } from "@ef-harness/sandbox";
import { execGit } from "./git-exec.js";
import { CHECK_IMPORT_HOOKS } from "@ef-harness/integrator";
import { testFileOf, TEST_RUNNER } from "@ef-harness/planner";

/** What the build writes to TEST_RUNNER. */
export const TEST_RUNNER_SOURCE = `// Runs one test file the way a build does: node ${TEST_RUNNER} <file>
(function (require) {${CHECK_IMPORT_HOOKS}})(require("node:module").createRequire(require("node:path").join(process.cwd(), "package.json")));
import(require("node:url").pathToFileURL(require("node:path").resolve(process.argv[2])).href);
`;

/** The one note sent back when a task's code is submitted without the test file it owns. */
export function testReminder(worktreePath: string, writeScope: readonly string[], changedPaths: readonly string[]): string | null {
  const file = testFileOf(writeScope);
  if (file === null || changedPaths.length === 0 || fs.existsSync(path.join(worktreePath, file))) return null;
  return `Your task owns the test file ${file} and it is not written. Put this task's tests there (node:test), run \`node ${TEST_RUNNER} ${file}\`, then submit again. This is said once: if a test cannot be written, submit again as it is.`;
}

/** The task's own test file when it is written and can be run here. A failing one would later stop the merge. */
export function ownTestToRun(worktreePath: string, writeScope: readonly string[]): string | null {
  const file = testFileOf(writeScope);
  const there = (name: string): boolean => fs.existsSync(path.join(worktreePath, name));
  return file !== null && there(file) && there(TEST_RUNNER) ? file : null;
}

/**
 * Called when the plan's checks for a task have passed. A test the worker wrote that still fails would stop the merge,
 * so it is taken out of the task's commit. Null when nothing was taken out.
 */
export async function dropFailingOwnTest(input: {
  readonly engine: HarnessRunEngine;
  readonly attemptId: string;
  readonly featureId: string;
  readonly worktreePath: string;
  readonly writeScope: readonly string[];
}): Promise<{ readonly file: string; readonly commitSha: string; readonly output: string } | null> {
  const file = ownTestToRun(input.worktreePath, input.writeScope);
  if (file === null) return null;
  const run = await input.engine.executeSandboxedCommand({
    attemptId: input.attemptId,
    projectId: input.featureId,
    command: [process.execPath, TEST_RUNNER, file],
    worktreePath: input.worktreePath,
    timeoutMs: 120_000,
    priority: "verifier",
  });
  if (run.exitCode === 0 && !run.timedOut) return null;
  return { file, commitSha: await takeOutOfCommit(input.worktreePath, file), output: `${run.stdoutSummary}\n${run.stderrSummary}`.trim().slice(-1500) };
}

/** Removes a file from the checkout and from its last commit, and returns that commit's new id. */
export async function takeOutOfCommit(worktreePath: string, file: string): Promise<string> {
  const git = async (...args: string[]): Promise<string> => {
    const done = await execGit(["-C", worktreePath, ...args]);
    if (done.status !== 0) throw new Error(`git ${args[0] ?? ""} failed: ${done.stderr}`);
    return done.stdout.trim();
  };
  await git("rm", "-q", "-f", "--", file);
  await git("commit", "--amend", "--no-edit", "--allow-empty");
  return git("rev-parse", "HEAD");
}
