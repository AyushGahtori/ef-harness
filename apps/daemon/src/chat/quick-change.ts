/**
 * B14/M2, the Quick fix route: one coding task on the files found, on a separate copy. The project's type check, tests
 * and start are run, the difference is shown, and nothing reaches the folder before a yes.
 */
import { runCommandAsync } from "../bootstrap/exec-file-async.js";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openProjectStateDb, type ProjectStateDb, removeSync } from "@ef-harness/db";
import { attemptSiblingPaths } from "@ef-harness/sandbox";
import { dependencyStoreRootOf, GitWorkspace, onDisk } from "@ef-harness/planner";
import { createProjectAppBootPort, runScriptsOf, staticRootOf } from "../execution/app-boot-port.js";
import type { BuildCoordinator } from "../execution/build-coordinator.js";
import { projectDataDirOf, sqlRun, type PlannedTaskRow } from "../execution/build-coordinator-support.js";
import { attemptConnection } from "../execution/build-coordinator-task.js";
import type { CheckSandbox } from "../execution/acceptance-checks.js";
import { closeCheckSandbox, commandIn } from "../execution/build-coordinator-verify.js";
import { resetAntigravityBuild } from "../execution/antigravity-build.js";
import { runAntigravityJob } from "../execution/antigravity-job.js";
import { runCodingWorker } from "../execution/coding-run.js";
import { META_PACKAGE_INSTALL, typeErrors } from "../execution/project-setup.js";
import { rankFiles, codeFiles } from "../lanes/look.js";
import { shellLine } from "../preview/dev-process.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { followWords } from "./follow-words.js";

export const META_PENDING_CHANGE = "quick_change_pending";
/** A feature plan that waits for a yes (front-desk.ts). */
export const META_PENDING_FEATURE = "feature_route_pending";
/** The last kept change, so that it can be undone. */
const META_KEPT_CHANGE = "quick_change_kept";
/** The title of a kept change that was taken out again, until another one is kept. */
const META_UNDONE_CHANGE = "quick_change_undone";
/** Set while the start check of a kept change is offered. */
const META_START_OFFER = "quick_change_start_offer";
/** Set while the tests of a kept change are offered. */
const META_TEST_OFFER = "quick_change_test_offer";
const INTEGRATION = "harness/integration";
const MAX_FILES = 5;
const MAX_DIFF = 6_000;

export interface PendingChange {
  readonly sha: string;
  readonly base: string;
  readonly branch: string;
  readonly title: string;
  /** The build is not in the folder yet, so the change is added to the build. */
  readonly onBuild: boolean;
  /** The branch checked out when the change was made; empty when none was. */
  readonly onto?: string;
  /** The app has code to start and was not started. */
  readonly startUnchecked?: boolean;
  /** The project has tests and they were not run. */
  readonly testsUnchecked?: boolean;
}

export const CHANGE_OFFER = "Say yes to keep it, or no to throw it away.";
export const START_OFFER = 'Say "run the start check" to start the app on your PC now.';
export const TEST_OFFER = 'Say "run the tests" to run them on your PC now.';

const checkedOut = (repo: string): string => git(repo, ["symbolic-ref", "-q", "--short", "HEAD"]).out;

function git(repo: string, args: readonly string[]): { readonly ok: boolean; readonly out: string } {
  const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  return { ok: result.status === 0, out: (result.stdout ?? "").trim() };
}

const isAncestor = (repo: string, older: string, newer: string): boolean => git(repo, ["merge-base", "--is-ancestor", older, newer]).ok;

/** The build's own branch when it holds work the person's folder does not have yet, else what they have checked out. */
function changeBase(repo: string): { readonly onBuild: boolean; readonly base: string } {
  const head = git(repo, ["rev-parse", "HEAD"]).out;
  const integration = git(repo, ["rev-parse", "-q", "--verify", `refs/heads/${INTEGRATION}`]);
  const onBuild = integration.ok && integration.out !== head && isAncestor(repo, head, integration.out);
  return { onBuild, base: onBuild ? integration.out : head };
}

/**
 * The files the words are about, searched where the change will be made. A finished app is on the build's branch until
 * the person takes it, so their own folder does not have it yet.
 */
function findFiles(repo: string, words: string): string[] {
  const { onBuild, base } = changeBase(repo);
  const copy = onBuild ? fs.mkdtempSync(path.join(os.tmpdir(), "ef-find-")) : null;
  try {
    const folder = copy !== null && git(repo, ["-c", "core.hooksPath=", "worktree", "add", "--detach", "--force", copy, base]).ok ? copy : repo;
    const ranked = rankFiles(folder, words, MAX_FILES).map((entry) => entry.file);
    if (ranked.length > 0) return ranked;
    const all = codeFiles(folder);
    return all.length <= MAX_FILES ? all : [];
  } finally {
    if (copy !== null) {
      git(repo, ["worktree", "remove", "--force", copy]);
      fs.rmSync(copy, { recursive: true, force: true });
    }
  }
}

export function pendingChange(runtime: ActiveProjectRuntime): PendingChange | null {
  try {
    const raw = runtime.stateDb.getMeta(META_PENDING_CHANGE);
    return raw ? (JSON.parse(raw) as PendingChange) : null;
  } catch {
    return null;
  }
}

function forget(runtime: ActiveProjectRuntime, pending: PendingChange): void {
  runtime.stateDb.setMeta(META_PENDING_CHANGE, "");
  git(runtime.workspaceDir, ["branch", "-D", pending.branch]);
}

export function discardChange(runtime: ActiveProjectRuntime): string {
  const pending = pendingChange(runtime);
  if (!pending) return "There is no change waiting.";
  forget(runtime, pending);
  return "Thrown away. Your project is as it was.";
}

/** The plan's checks follow the words a kept (or undone) change put on the screen. */
function checksFollow(runtime: ActiveProjectRuntime, from: string, to: string): void {
  const repo = runtime.workspaceDir;
  followWords(runtime.stateDb, git(repo, ["diff", "-U0", from, to]).out, (words) => git(repo, ["grep", "-q", "-F", "-e", words, to, "--", ".", ":!tests", ":!e2e", ":!*.test.*", ":!*.spec.*", ":!*.md", ":!.ef*"]).ok);
}

function rememberKept(runtime: ActiveProjectRuntime, pending: PendingChange): void {
  checksFollow(runtime, pending.base, pending.sha);
  runtime.stateDb.setMeta(META_KEPT_CHANGE, JSON.stringify(pending));
  runtime.stateDb.setMeta(META_UNDONE_CHANGE, "");
}

function readMeta<T>(runtime: ActiveProjectRuntime, key: string): T | null {
  try {
    const raw = runtime.stateDb.getMeta(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/** The last kept change that can still be undone, from the project's database, so a restart keeps it. */
export const keptTitle = (runtime: ActiveProjectRuntime): string | null => readMeta<PendingChange>(runtime, META_KEPT_CHANGE)?.title ?? null;

export const undoneAlready = (runtime: ActiveProjectRuntime): boolean => Boolean(runtime.stateDb.getMeta(META_UNDONE_CHANGE));

export interface QuickState {
  /** What a yes or no would answer now: a planned feature first, as in chat. */
  readonly waiting: { readonly kind: "change" | "feature"; readonly title: string; readonly files: readonly string[] } | null;
  readonly kept: { readonly title: string; readonly commit: string } | null;
}

/** What EF Center shows as a card. */
export function quickState(runtime: ActiveProjectRuntime): QuickState {
  const feature = readMeta<{ title?: string; files?: string[] }>(runtime, META_PENDING_FEATURE);
  const change = pendingChange(runtime);
  const kept = readMeta<PendingChange>(runtime, META_KEPT_CHANGE);
  let waiting: QuickState["waiting"] = null;
  if (feature?.files) waiting = { kind: "feature", title: feature.title ?? "", files: feature.files };
  else if (change) {
    const files = git(runtime.workspaceDir, ["diff", "--name-only", change.base, change.sha]).out.split(/\r?\n/).filter(Boolean);
    waiting = { kind: "change", title: change.title, files };
  }
  return { waiting, kept: kept ? { title: kept.title, commit: kept.sha.slice(0, 8) } : null };
}

/**
 * Takes the last kept change out again: a revert of that one commit, and only when nothing of the person's can be lost
 * or left half done.
 */
export function undoKept(runtime: ActiveProjectRuntime): { readonly undone: boolean; readonly reply: string } {
  const no = (reply: string) => ({ undone: false, reply });
  const kept = readMeta<PendingChange>(runtime, META_KEPT_CHANGE);
  if (!kept) return no("There is no small fix to undo.");
  const repo = runtime.workspaceDir;
  const done = (reply: string) => {
    runtime.stateDb.setMeta(META_KEPT_CHANGE, "");
    runtime.stateDb.setMeta(META_UNDONE_CHANGE, kept.title);
    checksFollow(runtime, kept.sha, kept.base);
    return { undone: true, reply };
  };
  if (!isAncestor(repo, kept.sha, "HEAD")) {
    if (!kept.onBuild) return no("It is not on the branch you are on. Switch back to the branch you kept it on, then undo. Nothing was changed.");
    // It only reached the build. It comes off while it is still the newest thing there.
    if (git(repo, ["update-ref", `refs/heads/${INTEGRATION}`, kept.base, kept.sha]).ok) return done("Taken out of your build again.");
    return no("It cannot be undone safely: the project has changed around it. Nothing was changed.");
  }
  for (const state of ["MERGE_HEAD", "REVERT_HEAD", "CHERRY_PICK_HEAD"]) {
    if (git(repo, ["rev-parse", "-q", "--verify", state]).ok) return no("Git is in the middle of something in this folder. Finish it first. Nothing was changed.");
  }
  const files = git(repo, ["diff-tree", "-r", "-z", "--no-commit-id", "--name-only", kept.sha]).out.split("\0").filter(Boolean);
  if (git(repo, ["status", "--porcelain", "--", ...files]).out !== "") {
    return no("You have edits of your own in the same files. Commit or move them, then try again. Nothing was changed.");
  }
  const head = git(repo, ["rev-parse", "HEAD"]).out;
  const identity = ["-c", "user.name=EF Harness", "-c", "user.email=foundation@ef-harness.local", "-c", "commit.gpgsign=false"];
  if (!git(repo, [...identity, "revert", "--no-edit", kept.sha]).ok) {
    if (git(repo, ["rev-parse", "-q", "--verify", "REVERT_HEAD"]).ok) git(repo, ["revert", "--abort"]);
    return no("Git could not take it out cleanly, because later work builds on it or staged changes are in the way. Nothing was changed.");
  }
  // The build follows only if it stood exactly where the folder was.
  git(repo, ["update-ref", `refs/heads/${INTEGRATION}`, git(repo, ["rev-parse", "HEAD"]).out, head]);
  return done("Undone. A new commit takes the change out again.");
}

/** Puts the waiting change in: a fast-forward only, so nothing of the person's is overwritten. */
export function keepChange(runtime: ActiveProjectRuntime): string {
  const pending = pendingChange(runtime);
  if (!pending) return "There is no change waiting.";
  const repo = runtime.workspaceDir;
  if (pending.onBuild) {
    if (!git(repo, ["update-ref", `refs/heads/${INTEGRATION}`, pending.sha, pending.base]).ok) {
      return "The build has changed since I made this, so nothing was changed. Ask for the change again.";
    }
    rememberKept(runtime, pending);
    forget(runtime, pending);
    return "Added to your build. It reaches your folder when you put the build in it.";
  }
  // A fast-forward from another branch would bring every commit that branch lacks along with the fix.
  if (pending.onto !== undefined && (checkedOut(repo) !== pending.onto || git(repo, ["rev-parse", "HEAD"]).out !== pending.base)) {
    return `I made this on ${pending.onto || "a detached commit"}, and your folder has moved since. Nothing was changed. Switch back and say yes again, or ask for the change again.`;
  }
  if (!git(repo, ["merge", "--ff-only", "-q", pending.sha]).ok) {
    return "Git would not put it in: your folder has changed in the same place since I made this. Nothing was changed. Commit or move your edits, then say yes again.";
  }
  const integration = git(repo, ["rev-parse", "-q", "--verify", `refs/heads/${INTEGRATION}`]);
  if (integration.ok && isAncestor(repo, integration.out, pending.sha)) {
    git(repo, ["update-ref", `refs/heads/${INTEGRATION}`, pending.sha, integration.out]);
  }
  rememberKept(runtime, pending);
  forget(runtime, pending);
  runtime.stateDb.setMeta(META_START_OFFER, pending.startUnchecked ? "1" : "");
  runtime.stateDb.setMeta(META_TEST_OFFER, pending.testsUnchecked ? "1" : "");
  return [
    `Done. It is in your project as one commit (${pending.sha.slice(0, 8)}).`,
    ...(pending.testsUnchecked ? [`The tests have not been run. ${TEST_OFFER}`] : []),
    ...(pending.startUnchecked ? [`The start check has not been run. ${START_OFFER}`] : []),
  ].join("\n");
}

/** "Undo" about something only proposed: it is dropped, and what is still in the project is said. */
export function undoProposed(runtime: ActiveProjectRuntime): string {
  const plan = readMeta<{ files?: string[] }>(runtime, META_PENDING_FEATURE);
  let reply = "Dropped the planned feature. Nothing was changed.";
  if (plan?.files) runtime.stateDb.setMeta(META_PENDING_FEATURE, "");
  else reply = discardChange(runtime);
  const kept = keptTitle(runtime);
  if (kept === null) runtime.stateDb.setMeta(META_UNDONE_CHANGE, "waiting");
  return kept === null ? reply : `${reply} The earlier fix "${kept}" is still in; say "undo" again to take it back.`;
}

export const startOffered = (runtime: ActiveProjectRuntime): boolean => runtime.stateDb.getMeta(META_START_OFFER) === "1";

/** The start check offered after a keep, on the person's own folder. Asking for it is their yes to this one run. */
export async function runOfferedStartCheck(runtime: ActiveProjectRuntime): Promise<string> {
  runtime.stateDb.setMeta(META_START_OFFER, "");
  const tree = runtime.workspaceDir;
  if (packagesAreMissing(tree)) return "Start check: not run (the packages are not installed).";
  return reportChecks([await startCheck(tree, path.join(projectDataDirOf(runtime), "quick-jobs"), null)], null);
}

export const testsOffered = (runtime: ActiveProjectRuntime): boolean => runtime.stateDb.getMeta(META_TEST_OFFER) === "1";

/** The tests offered after a keep, on the person's own folder. Asking for them is their yes to this one run. */
export async function runOfferedTests(runtime: ActiveProjectRuntime): Promise<string> {
  runtime.stateDb.setMeta(META_TEST_OFFER, "");
  const tree = runtime.workspaceDir;
  const command = testCommandOf(tree);
  if (command === null) return "Tests: not run (this project has none).";
  if (packagesAreMissing(tree)) return "Tests: not run (the packages are not installed).";
  let [file, ...args] = command;
  // npm and pnpm need the shell, which must not pick up a program of that name from the project folder.
  if (file !== process.execPath) {
    const line = shellLine(`${process.platform === "win32" ? "set NoDefaultCurrentDirectoryInExePath=1&& " : ""}${command.join(" ")}`);
    [file, args] = [line.command, [...line.args]];
  }
  const result = await runCommandAsync(file!, args, { cwd: tree, timeoutMs: 120_000 });
  const failure =
    result.status === 0 ? "" : `${result.stdout}\n${result.stderr}`.trim().slice(-800) || (result.timedOut ? "it took too long" : `exit ${String(result.status)}`);
  return reportChecks([{ name: "Tests", failure }], null);
}

/** A sealed attempt folder already holds an empty `node_modules` that cannot be replaced or removed, only filled. */
function entries(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * Gives the copy the project's installed packages without copying them. pnpm's packages are Windows junctions, which
 * Node can only recreate with admin rights, so each entry gets a junction of its own; removing one leaves its target.
 */
function linkPackages(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true });
  for (const name of entries(from)) {
    const link = path.join(to, name);
    if (fs.existsSync(link)) continue;
    let real: string;
    try {
      real = fs.realpathSync(path.join(from, name));
    } catch {
      continue; // a link to something that is gone
    }
    if (fs.statSync(real).isDirectory()) fs.symlinkSync(real, link, "junction");
    else fs.copyFileSync(real, link);
  }
}

export interface Check {
  readonly name: string;
  /** Null: not run. Empty: passed. */
  readonly failure: string | null;
  readonly why?: string;
}

/** Files that decide what starting the app runs: the start check is outside the sandbox. */
const DECIDES_START = /(^|\/)(package\.json|[^/]*\.config\.[cm]?[jt]s|\.npmrc|\.ef\/.*|scripts\/.*)$/i;

/** Starting such an app runs its own code; a folder of plain files is only served. */
function startRunsCode(tree: string): boolean {
  const scripts = runScriptsOf(tree);
  return scripts.start !== null || scripts.dev !== null;
}

/**
 * The start check runs the app's code with the person's own rights, outside the sandbox. That needs the yes they give to
 * a build ("Start build", or /build install), which says just that.
 */
function noStartReason(runtime: ActiveProjectRuntime, tree: string, changed: readonly string[]): string | null {
  if (!startRunsCode(tree)) return null;
  if (runtime.stateDb.getMeta(META_PACKAGE_INSTALL) !== "allowed") {
    return "you have not allowed EF to run this app, and starting it runs its code on your PC outside the sandbox";
  }
  return changed.some((file) => DECIDES_START.test(file))
    ? "the change touches how the app starts, which would run on your PC before your yes"
    : null;
}

function readPackage(tree: string): { scripts?: Record<string, string>; dependencies?: object; devDependencies?: object; packageManager?: string } | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(tree, "package.json"), "utf8"));
  } catch {
    return null;
  }
}

function packagesAreMissing(tree: string): boolean {
  const pkg = readPackage(tree);
  return Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies }).length > 0 && entries(path.join(tree, "node_modules")).length === 0;
}

/** What runs the project's tests, or null when it has none. A plain `node file` script needs no shell. */
function testCommandOf(tree: string): readonly string[] | null {
  const pkg = readPackage(tree);
  const test = pkg?.scripts?.test?.trim() ?? "";
  if (test.length === 0 || /no test specified/.test(test)) return null;
  if (/^node\s+\S+/.test(test) && !/[&|;<>"']/.test(test)) return [process.execPath, ...test.split(/\s+/).slice(1)];
  const manager = pkg?.packageManager?.startsWith("pnpm") || fs.existsSync(path.join(tree, "pnpm-lock.yaml")) ? "pnpm" : "npm";
  return [manager, "run", "test"];
}

/**
 * Code just written runs with the person's own rights when there is no guard, so running it needs the same yes as the
 * start check. Null when it may run.
 */
async function noRunReason(build: BuildCoordinator, runtime: ActiveProjectRuntime, tree: string): Promise<string | null> {
  if (runtime.stateDb.getMeta(META_PACKAGE_INSTALL) === "allowed") return null;
  const decision = await build.sandboxChoice?.selector.resolve({
    task: {
      taskId: "quick",
      attemptId: "quick",
      projectId: runtime.projectId,
      projectPath: tree,
      worktreePath: tree,
      tempPath: attemptSiblingPaths(tree).tempPath,
      commands: [],
    },
    runtime: { kind: "own_loop", runtimeId: "harness-run" },
    command: { commandId: "quick", executable: process.execPath, args: [] },
  });
  if (decision?.kind === "run" && decision.direct !== true) return null;
  return "you have not allowed EF to run this app, and with no sandbox its code would run on your PC";
}

/** Boots the app once and stops it. Runs outside the sandbox: call only with the person's yes (see noStartReason). */
async function startCheck(tree: string, stateDir: string, noStart: string | null): Promise<Check> {
  const name = "Start check";
  if (noStart !== null) return { name, failure: null, why: noStart };
  if (!startRunsCode(tree) && staticRootOf(tree) === null) return { name, failure: null, why: "there is nothing to start" };
  try {
    const app = await createProjectAppBootPort({ worktreePath: tree, stateDir }).boot();
    await app.stop();
    return { name, failure: "" };
  } catch (error) {
    return { name, failure: (error instanceof Error ? error.message : String(error)).slice(0, 800) };
  }
}

const BLOCKED = "EF's sandbox blocked it";

async function runChecks(
  tree: string,
  stateDir: string,
  run: (command: readonly string[]) => Promise<{ readonly exitCode: number; readonly output: string; readonly blocked?: string }>,
  /** Why the app is not started, when it must not be. */
  noStart: string | null,
  /** Why the tests are not run, when they must not be. */
  noTests: string | null,
): Promise<Check[]> {
  const checks: Check[] = [];
  const missing = packagesAreMissing(tree);
  const attempt = async (name: string, has: boolean, why: string, work: () => Promise<string | null>): Promise<void> => {
    if (!has) return void checks.push({ name, failure: null, why });
    if (missing) return void checks.push({ name, failure: null, why: "the packages are not installed" });
    try {
      const failure = await work();
      checks.push({ name, failure, ...(failure === null ? { why } : {}) });
    } catch (error) {
      checks.push({ name, failure: null, why: `it could not be run: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}` });
    }
  };

  // A check the guard stopped is not run, never a failure of the change.
  let blocked = false;
  const guarded = async (command: readonly string[]) => {
    const result = await run(command);
    blocked ||= result.blocked !== undefined;
    return result;
  };
  await attempt("Type check", fs.existsSync(path.join(tree, "tsconfig.json")), "this project has none", async () => {
    if (!fs.existsSync(path.join(tree, "node_modules", "typescript", "bin", "tsc"))) return null;
    // Without the position: an error that only moved is not a new one.
    const errors = (await typeErrors(tree, null, guarded)).replace(/\(\d+,\d+\)/g, "");
    return blocked ? null : errors;
  });
  if (blocked) checks[checks.length - 1] = { name: "Type check", failure: null, why: BLOCKED };

  const test = testCommandOf(tree);
  if (test !== null && noTests !== null) checks.push({ name: "Tests", failure: null, why: noTests });
  else {
    await attempt("Tests", test !== null, "this project has none", async () => {
      blocked = false;
      const result = await guarded(test!);
      if (blocked) return null;
      return result.exitCode === 0 ? "" : result.output.trim().slice(-800) || `exit ${String(result.exitCode)}`;
    });
  }

  const tests = checks[checks.length - 1];
  if (tests?.name === "Tests" && blocked) checks[checks.length - 1] = { name: "Tests", failure: null, why: BLOCKED };

  checks.push(missing && noStart === null ? { name: "Start check", failure: null, why: "the packages are not installed" } : await startCheck(tree, stateDir, noStart));
  return checks;
}

/** What the person is told about the checks. A failure the project had before is not blamed on the change. */
function reportChecks(after: readonly Check[], before: readonly Check[] | null): string {
  return after
    .map((check) => {
      if (check.failure === null) return `${check.name}: not run (${check.why ?? "nothing to run"}).`;
      if (check.failure === "") return `${check.name}: passed.`;
      const old = before?.find((item) => item.name === check.name)?.failure;
      const lines = new Set((old ?? "").split("\n"));
      const fresh = check.name === "Type check" ? check.failure.split("\n").filter((line) => !lines.has(line)).join("\n") : check.failure;
      if (old && (check.name !== "Type check" || fresh === "")) return `${check.name}: fails, and it failed before this change too.`;
      return `${check.name}: FAILED after this change.\n${fresh.slice(0, 600)}`;
    })
    .join("\n");
}

/** "fix ...", "... is broken", "... does not work": a fault is named, so it is looked for on the unchanged copy too. */
const NAMES_A_FAULT = /\b(fix|bug|broken|crash(es|ed|ing)?|not working|(does|do|is)(n['’]?t| not) (work|do))/i;

/** Whether the checks showed the fault before the change, and whether it is gone. Checks that passed prove neither. */
export function reportFault(after: readonly Check[], before: readonly Check[]): string {
  const shown = before.filter((check) => check.failure);
  if (shown.length === 0) {
    const ran = before.some((check) => check.failure === "");
    return `${ran ? "The checks did not show the fault on the unchanged copy" : "No check could run on the unchanged copy"}, so I cannot tell whether it is gone. Try it yourself.`;
  }
  return shown
    .map((check) => {
      const now = after.find((item) => item.name === check.name)?.failure;
      const outcome = now === "" ? "it passes now, so that failure is gone" : now ? "it still fails" : "it could not be run after it, so I cannot say it is gone";
      return `Before the change, ${check.name.toLowerCase()} failed on the unchanged copy. After it, ${outcome}.`;
    })
    .join("\n");
}

/** The rows the worker's records hang from. */
function seedAttempt(
  db: ProjectStateDb,
  row: { taskId: string; attemptId: string; title: string; model: string; slot: string; base: string; now: number },
): void {
  sqlRun(db, "INSERT INTO change_sets(id, rev, origin, author, created_at, summary) SELECT 'cs-quick', COALESCE(MAX(rev), 0) + 1, 'chat', 'quick', ?, 'quick change' FROM change_sets", [row.now]);
  sqlRun(
    db,
    "INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev) VALUES (?, 'task', 1, 'quick', ?, '', '{}', 'active', 'cs-quick', 1, 1)",
    [row.taskId, row.title],
  );
  sqlRun(db, "INSERT INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev) VALUES (?, 'quick', 'CODING', 'L1', 1, 0, 1)", [row.taskId]);
  sqlRun(
    db,
    `INSERT INTO attempts(id, task, n, epoch, brief_version, runtime, model, connection, worktree_slot, base_commit, state, started_at)
     VALUES (?, ?, 1, 1, 1, 'worker-loop', ?, 'vault', ?, ?, 'running', ?)`,
    [row.attemptId, row.taskId, row.model, row.slot, row.base, row.now],
  );
}

export interface QuickChangeInput {
  readonly build: BuildCoordinator;
  readonly runtime: ActiveProjectRuntime;
  /** The person's words. */
  readonly words: string;
  /** For a planned feature: its files and brief. Otherwise the files are searched for. */
  readonly plan?: { readonly title: string; readonly files: readonly string[]; readonly brief: string };
  readonly onProgress?: (text: string) => void;
}

const working = new Set<string>();

export const quickChangeRunning = (projectId: string): boolean => working.has(projectId);

export async function runQuickChange(input: QuickChangeInput): Promise<string> {
  const { build, runtime } = input;
  if (build.isRunning) return "A build is running. Pause or finish it first, then send this again.";
  if (working.has(runtime.projectId)) return "I am still working on your last change. Send this again when it is shown.";
  working.add(runtime.projectId);
  try {
    return await change(input);
  } finally {
    working.delete(runtime.projectId);
  }
}

/**
 * A quick fix cut off by EF stopping leaves its working copy and its branch in the person's project. Nothing is waiting
 * on them and only one quick fix runs at a time, so they are taken away before the next one.
 */
export function sweepQuickLeftovers(repo: string, slots: GitWorkspace, slotRoot: string): void {
  const spelled = (folder: string) => onDisk(folder).replaceAll("\\", "/").toLowerCase();
  const own = `${spelled(slotRoot)}/attempts/quick-`;
  for (const line of git(repo, ["worktree", "list", "--porcelain"]).out.split("\n")) {
    const folder = line.startsWith("worktree ") ? line.slice("worktree ".length).trim() : "";
    if (!folder || !spelled(folder).startsWith(own)) continue;
    try {
      // Named under the slot root as we spell it, which is how the workspace knows its own attempt folders.
      slots.removeSlot(path.join(slotRoot, "attempts", path.basename(folder)));
    } catch {
      // Windows can hold the folder for a moment; the next quick fix tries again.
    }
  }
  for (const name of git(repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads/harness/quick"]).out.split("\n")) {
    if (name.trim()) slots.dropBranch(name.trim());
  }
}

async function change(input: QuickChangeInput): Promise<string> {
  const { build, runtime, words, plan } = input;
  const repo = runtime.workspaceDir;
  const say = input.onProgress ?? (() => undefined);
  say("Looking for the files");
  await build.ensureGitIntegrationRepo(repo);

  const files = plan ? [...plan.files] : findFiles(repo, words);
  if (files.length === 0) return "I could not find which file this is about. Name the screen, the file or the words you see, and send it again.";

  const previous = pendingChange(runtime);
  if (previous) forget(runtime, previous);

  const { onBuild, base } = changeBase(repo);
  const onto = checkedOut(repo);

  const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
  const taskId = `task-quick-${id}`;
  const attemptId = `att-quick-${id}`;
  const branch = `harness/quick/${id}`;
  const title = plan?.title ?? words.replace(/\s+/g, " ").slice(0, 70);
  const dataDir = projectDataDirOf(runtime);
  // An app EF built has its packages in EF's own store, not in the person's folder.
  const fromStore = runtime.stateDb.getMeta(META_PACKAGE_INSTALL) === "allowed" && !fs.existsSync(path.join(repo, "node_modules"));
  const slots = new GitWorkspace(repo, path.join(dataDir, "slots"), fromStore ? { storeRoot: dependencyStoreRootOf(dataDir), capacity: () => 1 } : undefined);
  sweepQuickLeftovers(repo, slots, path.join(dataDir, "slots"));
  const brief = `${words}\n\n${plan?.brief ?? "Make only this change, as small as it can be. Keep the project's style. Do not add features."}\n\nThe files found for it: ${files.join(", ")}. Write only these files.`;
  const task: PlannedTaskRow = {
    taskId,
    featureId: "quick",
    title,
    level: "L1",
    state: "CODING",
    writeScope: files,
    dependsOn: [],
    implementsRequirementIds: [],
    surface: null,
  };

  let slot = "";
  let scratch: ProjectStateDb | null = null;
  let opened: CheckSandbox | null = null;
  const scratchDir = path.join(dataDir, "quick-jobs", id);
  let keep = false;
  // An earlier build may have been stopped or paused; this is a new piece of work.
  build.stopped = false;
  build.paused = false;
  try {
    const { target, connection, driver, workerModel, workerEffort } = await attemptConnection(build, runtime, attemptId, task, 1);
    if (target.kind === "none") return `${target.reason} Nothing was changed.`;
    slots.branch(branch, base);
    slot = await slots.checkout(branch, `quick-${id}`);
    // Without their yes, a command the sandbox blocks stays not run.
    const sandbox = await build.createCheckSandbox(runtime, runtime.stateDb.getMeta(META_PACKAGE_INSTALL) === "allowed");
    opened = sandbox;
    // The worker's own records go to a scratch database: this is no task of the plan, and must never look like one.
    scratch = openProjectStateDb({ rootDir: scratchDir, projectId: `quick-${id}` });
    seedAttempt(scratch, { taskId, attemptId, title, model: workerModel ?? driver.model, slot, base, now: build.now() });
    const unguarded = await noRunReason(build, runtime, slot);
    say(`Changing ${files.join(", ")}`);
    const own = { ...runtime, stateDb: scratch };
    const runRefused = unguarded === null ? undefined : `Not run: ${unguarded}. Do not try to run anything; make the change by editing the files.`;
    let stop: string | null;
    if (target.kind === "subscription" && target.id === "antigravity") {
      resetAntigravityBuild(build);
      stop = (
        await runAntigravityJob(build, own, {
          git: slots,
          taskId,
          featureId: task.featureId,
          attemptId,
          worktreePath: slot,
          writeScope: files,
          baseCommit: base,
          title,
          brief,
          connection,
          ...(runRefused === undefined ? {} : { runRefused }),
        })
      ).stop;
    } else {
      const run = await runCodingWorker(build, own, driver, title, {
        git: slots,
        projectId: runtime.projectId,
        sandboxEngine: sandbox.engine,
        sandboxArtifacts: sandbox.artifacts,
        worktreePath: slot,
        taskId,
        featureId: task.featureId,
        attemptId,
        attemptNumber: 1,
        epoch: 1,
        baseCommitSha: base,
        title,
        brief,
        writeScope: files,
        requirements: [],
        level: task.level,
        ...(runRefused === undefined ? {} : { runRefused }),
        ...(workerEffort !== undefined ? { reasoningEffort: workerEffort } : {}),
      });
      stop = run.stop?.message ?? null;
    }
    if (build.stopped || build.paused) return "Stopped. Nothing was changed.";
    if (stop !== null) return `${stop} Nothing was changed.`;
    const sha = slots.commitAll(slot, `${plan ? "feat" : "fix"}: ${title}`);
    if (sha === null) return `I looked at ${files.join(", ")} and made no change. Say more about what is wrong or where you see it.`;

    say("Running the type check, tests and start check");
    const installed = path.join(repo, "node_modules");
    if (fs.existsSync(installed)) linkPackages(installed, path.join(slot, "node_modules"));
    const runIn = commandIn(sandbox, slot, attemptId);
    const noTests = await noRunReason(build, runtime, slot);
    const jobs = path.join(dataDir, "quick-jobs");
    const changed = (await runCommandAsync("git", ["-C", repo, "diff", "--name-only", base, sha], { timeoutMs: 60_000 })).stdout.trim().split(/\r?\n/).filter(Boolean);
    const noStart = noStartReason(runtime, slot, changed);
    const unstarted = noStart !== null;
    const after = await runChecks(slot, jobs, runIn, noStart, noTests);
    const untested = testCommandOf(slot) !== null && (noTests !== null || after.some((check) => check.name === "Tests" && check.why === BLOCKED));
    let before: Check[] | null = null;
    const fault = !plan && NAMES_A_FAULT.test(words);
    if (fault || after.some((check) => check.failure)) {
      await runCommandAsync("git", ["-C", slot, "checkout", "-q", "-f", "--detach", base], { timeoutMs: 600_000 });
      // The unchanged copy may hold a build EF wrote and nobody has put in the folder: the same rule.
      before = await runChecks(slot, jobs, runIn, noStartReason(runtime, slot, []), noTests);
    }

    const diff = (await runCommandAsync("git", ["-C", repo, "diff", base, sha], { timeoutMs: 60_000 })).stdout.trim();
    const pending: PendingChange = { sha, base, branch, title, onBuild, onto, ...(unstarted && !onBuild ? { startUnchecked: true } : {}), ...(untested && !onBuild ? { testsUnchecked: true } : {}) };
    runtime.stateDb.setMeta(META_PENDING_CHANGE, JSON.stringify(pending));
    keep = true;
    return [
      `${plan ? "The feature" : "Small fix"} is ready on a separate copy. Changed: ${changed.join(", ")}.`,
      reportChecks(after, before),
      ...(fault && before ? [reportFault(after, before)] : []),
      "```diff",
      diff.length > MAX_DIFF ? `${diff.slice(0, MAX_DIFF)}\n... (${String(diff.length - MAX_DIFF)} more characters)` : diff,
      "```",
      `Your project is not changed yet. ${CHANGE_OFFER}`,
    ].join("\n");
  } finally {
    const token = build.attemptTokens.get(attemptId);
    if (token) build.attemptPolicies.delete(token);
    build.attemptTokens.delete(attemptId);
    if (slot) {
      // Removed first and by Node, which never follows a link out of the folder.
      const packages = path.join(slot, "node_modules");
      for (const name of entries(packages)) {
        try {
          removeSync(path.join(packages, name));
        } catch {
          // Left for the slot's own removal.
        }
      }
      try {
        slots.removeSlot(slot);
      } catch {
        // Windows can hold the folder for a moment; the next start sweeps it.
      }
    }
    if (!keep) slots.dropBranch(branch);
    scratch?.close();
    if (opened !== null) closeCheckSandbox(build, opened);
    try {
      removeSync(scratchDir);
    } catch {
      // Left in EF's own data folder.
    }
  }
}
