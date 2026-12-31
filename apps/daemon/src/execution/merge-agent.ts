/**
 * BuildCoordinator: a merge git cannot do becomes work for a coding agent.
 *
 * The agent runs inside a half-finished `git merge` on the feature's side and may edit only the conflicted files. Code
 * decides whether its result is kept: no markers left, both sides' exports still there, nothing else touched, and the
 * checks of the finished tasks that share those files pass. The merge commit then moves the feature branch, so the merge
 * queue afterwards merges cleanly. Two failed tries raise a question for the developer.
 */
import { noteCheck } from "./known-failing.js";
import fs from "node:fs";
import path from "node:path";
import type { ProjectStateDb } from "@ef-harness/db";
import { isSharedRegistryFile, type GitWorkspace, type WiringNeed } from "@ef-harness/planner";
import { decisionSection } from "../pipeline/owner-answers.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { collectAcceptancePlan } from "./acceptance-checks.js";
import { composeAttemptBase, git as runGit, type AttemptBase } from "./attempt-base.js";
import { runAntigravityJob } from "./antigravity-job.js";
import type { BuildCoordinator, BuildRunOptions } from "./build-coordinator.js";
import { randomHex, sqlRun, taskGoal, type PlannedTaskRow } from "./build-coordinator-support.js";
import { attemptConnection } from "./build-coordinator-task.js";
import { runCodingWorker } from "./coding-run.js";
import { pauseForModel } from "./coding-failures.js";
import { checkoutForChecks } from "./project-setup.js";
import { failsAt } from "./build-coordinator-merge.js";

const TRIES = 2;
const DONE = new Set(["ACCEPTED", "MERGED_TO_FEATURE"]);
const MARKERS = /^(<<<<<<<|=======\r?$|>>>>>>>|\|\|\|\|\|\|\|)/m;

/** One thing a finished feature needs from a shared file, with the files that hold it. */
export interface WiringEntry extends WiringNeed {
  readonly featureId: string;
  readonly files: readonly string[];
}

const escapeRe = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const quotes = ['"', "'", "`"] as const;
const hasLiteral = (text: string, value: string): boolean => quotes.some((quote) => text.includes(`${quote}${value}${quote}`));
const hasWord = (text: string, symbol: string): boolean => symbol !== "" && new RegExp(`(?<![\\w$])${escapeRe(symbol)}(?![\\w$])`).test(text);
const pageLiterals = (text: string): string[] => [...text.matchAll(/(["'`])(\/[\w\-/]*)\1/g)].map((match) => match[2]!);

const moduleKey = (file: string): string => file.replace(/\.[cm]?[jt]sx?$/, "").replace(/\/index$/, "");

/** Whether `text` imports something from one of `files` and uses it, whatever name it gives it. */
function usesModule(text: string, files: readonly string[]): boolean {
  // Using a feature's helper does not show its page: when it has page files, only those count.
  const pages = files.filter((file) => /\.[jt]sx$|(?:page|screen|view|route)/i.test(file.split("/").at(-1)!));
  const keys = (pages.length > 0 ? pages : files).map((file) => `/${moduleKey(file)}`);
  const from = (specifier: string): boolean => {
    const wanted = moduleKey(specifier.replace(/^(?:\.{1,2}\/|[@~]\/)+/, ""));
    return /^[.@~]+\//.test(specifier) && wanted !== "" && keys.some((key) => key.endsWith(`/${wanted}`));
  };
  for (const match of text.matchAll(/^\s*import\s+(?!type\b)([^"';]+?)\s+from\s*["']([^"']+)["']/gm)) {
    if (!from(match[2]!)) continue;
    const names = match[1]!
      .replace(/[{}]/g, ",")
      .split(",")
      .map((part) => part.trim().split(/\s+as\s+/).at(-1)!.trim())
      .filter((name) => /^[A-Za-z_$][\w$]*$/.test(name));
    const rest = text.replace(match[0], "");
    if (names.some((name) => hasWord(rest, name))) return true;
  }
  return [...text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].some((match) => from(match[1]!));
}

/** The file a feature's server addresses are connected in; the pages' shared files can never hold them. */
const SERVER_ENTRY = /^(?:src\/)?server(?:\/(?:index|app|main))?\.[cm]?[jt]s$/;

/** The needs `text` (the shared files together) does not yet meet. */
export function missingWiring<T extends WiringNeed & { readonly files?: readonly string[] }>(text: string, needs: readonly T[]): T[] {
  return needs.filter((need) => {
    if (need.kind === "nav") return !hasLiteral(text, need.path);
    if (need.kind === "route") return !(hasLiteral(text, need.path) || hasWord(text, need.symbol) || usesModule(text, need.files ?? []));
    return !hasWord(text, need.symbol);
  });
}

/**
 * Connects the landed features to the app's shared files, on `harness/integration`. A coding agent edits only those
 * files; code keeps the result only when nothing that was there is gone, every need is met and the finished tasks'
 * checks still pass. No needs, or all of them already met, means no model call. Returns the new commit, or null.
 */
export async function wireSharedFiles(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  needs: readonly WiringEntry[],
  landedFeatureIds: readonly string[],
): Promise<string | null> {
  const wanted = needs.filter((need) => landedFeatureIds.includes(need.featureId));
  if (wanted.length === 0) return null;
  const hasApi = wanted.some((need) => need.kind === "route" && need.path.startsWith("/api/"));
  const ref = "refs/heads/harness/integration";
  const base = git.head(ref);
  const files = lines((await runGit(git.repo, ["ls-tree", "-r", "--name-only", base])).out).filter((file) => isSharedRegistryFile(file) || (hasApi && SERVER_ENTRY.test(file)));
  if (files.length === 0) {
    self.emit([{ type: "build.wiring_skipped", payload: { reason: "the app has no shared layout, menu or route file" } }]);
    return null;
  }
  const before = new Map(await Promise.all(files.map(async (file) => [file, (await runGit(git.repo, ["show", `${base}:${file}`])).out] as const)));
  const open = missingWiring([...before.values()].join("\n"), wanted);
  if (open.length === 0) return null;

  const related = self.loadWaveTasks(runtime.stateDb).filter((task) => DONE.has(task.state) && landedFeatureIds.includes(task.featureId));
  const owner = related[0];
  if (owner === undefined) return null;
  let problem = "";
  for (let attempt = 1; attempt <= TRIES; attempt += 1) {
    if (self.paused || self.stopped) return null;
    const attemptId = `att-wire-${randomHex(4)}`;
    const slot = await git.checkout(base, `wire-${attemptId}`);
    try {
      const handedOver = await snapshot(slot);
      self.emit([{ type: "build.wiring_started", payload: { files, attempt, needs: open.length } }]);
      const brief = [wiringBrief(files, open, problem), decisionSection(runtime.stateDb, owner.featureId)].filter(Boolean).join("\n\n");
      recordMergeAttempt(self, runtime.stateDb, owner.taskId, attemptId, slot, base);
      // Adding a link or a route is a plain edit: the strongest model is kept for a second try.
      await runMergeWorker(self, runtime, git, { owner, attemptId, slot, ours: base, brief, files, level: attempt === 1 ? "L2" : "L3" });

      const resolved = await snapshot(slot);
      problem = await judgeWiring(slot, handedOver, resolved, before, wanted);
      let wired = "";
      if (problem === "") {
        const commit = await runGit(slot, ["commit-tree", resolved, "-p", base, "-m", "wiring: connect the new features"]);
        if (commit.status !== 0) problem = "the wiring could not be committed";
        else wired = commit.out;
      }
      if (problem === "") problem = await failingCheck(self, runtime, git, related, "wiring", wired, base);
      finishMergeAttempt(self, runtime.stateDb, attemptId, problem);
      if (problem === "") {
        await runGit(git.repo, ["update-ref", ref, wired, base]);
        self.emit([{ type: "build.wiring_done", payload: { files, sha: wired } }]);
        return wired;
      }
      self.emit([{ type: "build.wiring_rejected", payload: { files, attempt, problem } }]);
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
      finishMergeAttempt(self, runtime.stateDb, attemptId, problem);
      self.emit([{ type: "build.wiring_rejected", payload: { files, attempt, problem } }]);
    } finally {
      git.removeSlot(slot);
    }
  }
  sqlRun(
    runtime.stateDb,
    `INSERT OR IGNORE INTO inbox_items(id, kind, subject, owner_role, priority, status, payload, created_at)
     VALUES (?, 'question', ?, 'developer', 80, 'open', ?, ?)`,
    [
      `inbox-wiring-${String(self.now())}`,
      `The new pages could not be connected to ${files.join(", ")} automatically. The features are built; add the links by hand, or say how.`,
      JSON.stringify({ files, detail: problem }),
      self.now(),
    ],
  );
  return null;
}

function wiringBrief(files: readonly string[], needs: readonly WiringEntry[], problem: string): string {
  const line = (need: WiringEntry): string => {
    const what = need.symbol === "" ? "" : ` ${need.symbol}`;
    const where = need.kind === "route" || need.kind === "nav" ? ` at ${need.path}` : ` from ${need.path}`;
    return `- ${need.kind}${what}${where} (${need.featureId}; its code is in ${need.files.join(", ")})`;
  };
  return [
    "Connect finished features to the app. Edit only these shared files: " + files.join(", "),
    "Add each of the following. A route must be registered, a nav entry must be a link with exactly that address, an export or provider must be imported and used.",
    ...needs.map(line),
    "Keep every link, route and export that is already there.",
    ...(problem !== "" ? [`Your previous try was rejected: ${problem}`] : []),
    "When the files are right, submit.",
  ].join("\n");
}

/** Why the wiring is not acceptable, or "". */
async function judgeWiring(
  slot: string,
  handedOver: string,
  resolved: string,
  before: ReadonlyMap<string, string>,
  needs: readonly WiringEntry[],
): Promise<string> {
  const touched = lines((await runGit(slot, ["diff", "--name-only", handedOver, resolved])).out).filter((file) => !before.has(file));
  if (touched.length > 0) return `changed files outside the shared ones: ${touched.join(", ")}`;
  const after: string[] = [];
  for (const [file, old] of before) {
    const absolute = path.join(slot, ...file.split("/"));
    if (!fs.existsSync(absolute)) return `${file} was removed`;
    const text = fs.readFileSync(absolute, "utf8");
    after.push(text);
    const have = exportNames(text);
    const dropped = [...exportNames(old)].filter((name) => !have.has(name));
    if (dropped.length > 0) return `${file} lost the export ${dropped.join(", ")}`;
    const lost = pageLiterals(old).filter((page) => !hasLiteral(text, page));
    if (lost.length > 0) return `${file} lost the page ${lost.join(", ")}`;
  }
  const missing = missingWiring(after.join("\n"), needs);
  return missing.length === 0 ? "" : `still not connected: ${missing.map((need) => `${need.kind} ${need.path} (${need.featureId})`).join(", ")}`;
}

/** Names a module exports, `default` included. */
export function exportNames(source: string): Set<string> {
  const names = new Set<string>();
  if (/^\s*export\s+default\b/m.test(source)) names.add("default");
  for (const match of source.matchAll(
    /^\s*export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm,
  )) {
    names.add(match[1]!);
  }
  for (const match of source.matchAll(/^\s*export\s+(?:type\s+)?\{([^}]*)\}/gm)) {
    for (const part of match[1]!.split(",")) {
      const name = part.trim().split(/\s+as\s+/).at(-1)?.replace(/^type\s+/, "");
      if (name) names.add(name);
    }
  }
  return names;
}

/** Exports either side has that neither side removed on purpose: each must survive the resolution. */
export function requiredExports(base: string | null, ours: string, theirs: string): string[] {
  const before = base === null ? new Set<string>() : exportNames(base);
  const left = exportNames(ours);
  const right = exportNames(theirs);
  return [...new Set([...left, ...right])].filter((name) => !before.has(name) || (left.has(name) && right.has(name)));
}

/** Composes a base like `composeAttemptBase`, sending each conflict to the merge agent first. */
export async function composeWithMergeAgent(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  input: { readonly featureId: string; readonly dependencyFeatureIds: readonly string[] },
): Promise<AttemptBase> {
  // One merge at a time: two tasks of a feature meet the same conflict.
  const run = self.mergeChain.then(async () => {
    const rounds = input.dependencyFeatureIds.length + 2;
    let base = await composeAttemptBase({ repo: git.repo, ...input });
    for (let round = 0; !base.ok && round < rounds; round += 1) {
      if (!(await resolveConflict(self, runtime, git, input.featureId, base.partialSha, base.conflictWith))) break;
      base = await composeAttemptBase({ repo: git.repo, ...input });
    }
    return base;
  });
  self.mergeChain = run.catch(() => undefined);
  return run;
}

async function resolveConflict(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  featureId: string,
  ours: string,
  theirsRef: string,
): Promise<boolean> {
  const theirs = git.head(theirsRef);
  const key = `${featureId}:${ours}:${theirs}`;
  if (self.failedMerges.has(key)) return false;
  const featureRef = `refs/heads/harness/f/${featureId}`;
  const featureTip = git.head(featureRef);
  const tasks = self.loadWaveTasks(runtime.stateDb);
  let problem = "";
  for (let attempt = 1; attempt <= TRIES; attempt += 1) {
    if (self.paused || self.stopped) return false;
    const attemptId = `att-merge-${randomHex(4)}`;
    const slot = await git.checkout(ours, `merge-${attemptId}`);
    try {
      await runGit(slot, ["merge", "--no-commit", "--no-ff", theirs]);
      const files = lines((await runGit(slot, ["diff", "--name-only", "--diff-filter=U"])).out);
      if (files.length === 0) {
        problem = "git refused the merge without naming a conflicted file";
        break;
      }
      const stage = async (n: 1 | 2 | 3, file: string): Promise<string | null> => {
        const shown = await runGit(slot, ["show", `:${n}:${file}`]);
        return shown.status === 0 ? shown.out : null;
      };
      const required = new Map<string, string[]>();
      for (const file of files) {
        const left = await stage(2, file);
        const right = await stage(3, file);
        if (left === null || right === null) {
          problem = `${file} was deleted on one side and changed on the other`;
          break;
        }
        required.set(file, requiredExports(await stage(1, file), left, right));
      }
      if (required.size !== files.length) break;
      // The merged tree as git left it: whatever differs afterwards is what the worker changed. Trees, not the index,
      // because the worker loop stages files itself as it goes.
      const handedOver = await snapshot(slot);

      const related = tasks.filter(
        (task) => DONE.has(task.state) && (task.featureId === featureId || task.writeScope.some((scope) => files.some((file) => covers(scope, file)))),
      );
      const owner = related.find((task) => task.featureId === featureId) ?? tasks.find((task) => task.featureId === featureId);
      if (owner === undefined) return false;
      self.emit([{ type: "build.merge_started", payload: { featureId, with: theirsRef, files, attempt } }]);
      const brief = [mergeBrief(files, related, problem), decisionSection(runtime.stateDb, featureId)].filter(Boolean).join("\n\n");
      recordMergeAttempt(self, runtime.stateDb, owner.taskId, attemptId, slot, ours);
      await runMergeWorker(self, runtime, git, { owner, attemptId, slot, ours, brief, files });
      // A model that cannot answer has not failed to merge: try again after resume.
      if (self.paused || self.stopped) {
        finishMergeAttempt(self, runtime.stateDb, attemptId, "paused");
        return false;
      }

      const resolved = await snapshot(slot);
      problem = await judge(slot, handedOver, resolved, files, required);
      let merged = "";
      if (problem === "") {
        const message = `merge: ${theirsRef.replace("refs/heads/", "")} into ${featureId}`;
        const commit = await runGit(slot, ["commit-tree", resolved, "-p", ours, "-p", theirs, "-m", message]);
        if (commit.status !== 0) problem = "the merge could not be committed";
        else merged = commit.out;
      }
      if (problem === "") problem = await failingCheck(self, runtime, git, related, featureId, merged);
      finishMergeAttempt(self, runtime.stateDb, attemptId, problem);
      if (problem === "") {
        // Fails when a task landed on the feature meanwhile: the caller composes again from the new tip.
        await runGit(git.repo, ["update-ref", featureRef, merged, featureTip]);
        self.emit([{ type: "build.merge_resolved", payload: { featureId, with: theirsRef, files, sha: merged } }]);
        return true;
      }
      self.emit([{ type: "build.merge_rejected", payload: { featureId, with: theirsRef, files, attempt, problem } }]);
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
      finishMergeAttempt(self, runtime.stateDb, attemptId, problem);
      self.emit([{ type: "build.merge_rejected", payload: { featureId, with: theirsRef, attempt, problem } }]);
    } finally {
      git.removeSlot(slot);
    }
  }
  self.failedMerges.add(key);
  askDeveloper(self, runtime.stateDb, featureId, theirsRef, problem);
  return false;
}

export async function snapshot(slot: string): Promise<string> {
  await runGit(slot, ["add", "-A"]);
  return (await runGit(slot, ["write-tree"])).out;
}

/** Why the worker's result is not acceptable, or "". */
async function judge(
  slot: string,
  handedOver: string,
  resolved: string,
  files: readonly string[],
  required: ReadonlyMap<string, readonly string[]>,
): Promise<string> {
  const touched = lines((await runGit(slot, ["diff", "--name-only", handedOver, resolved])).out).filter((file) => !files.includes(file));
  if (touched.length > 0) return `changed files outside the conflict: ${touched.join(", ")}`;
  for (const file of files) {
    const absolute = path.join(slot, ...file.split("/"));
    if (!fs.existsSync(absolute)) return `${file} was removed`;
    const text = fs.readFileSync(absolute, "utf8");
    if (MARKERS.test(text)) return `${file} still has conflict markers`;
    const have = exportNames(text);
    const dropped = (required.get(file) ?? []).filter((name) => !have.has(name));
    if (dropped.length > 0) return `${file} lost the export ${dropped.join(", ")}`;
  }
  return "";
}

export async function failingCheck(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  related: readonly PlannedTaskRow[],
  featureId: string,
  merged: string,
  /** The commit this work started from: a check that already failed there is not this work's doing. */
  before?: string,
): Promise<string> {
  if (related.length === 0) return "";
  const all = self.loadWaveTasks(runtime.stateDb);
  const complete = (id: string) => all.filter((task) => task.featureId === id).every((task) => DONE.has(task.state));
  const sandbox = await self.createCheckSandbox(runtime);
  const slot = await checkoutForChecks(self, runtime, git, merged, `merge-check-${randomHex(4)}`);
  try {
    for (const task of related) {
      const plan = collectAcceptancePlan({
        stateDb: runtime.stateDb,
        taskId: task.taskId,
        featureId: task.featureId,
        requirementIds: [...task.implementsRequirementIds],
      });
      for (const spec of plan.checks) {
        // A journey covers the whole feature, so it can only pass once every task of that feature is done.
        if (spec.gate === "feature_journey" && !complete(task.featureId)) continue;
        // Pages and API addresses need the running app, which only the final check starts: here they could never pass.
        if (spec.surface === "browser" || spec.surface === "api") continue;
        const run = await sandbox.runner.run({ attemptId: `merge-${featureId}`, checkoutPath: slot, spec });
        const name = spec.exportName ?? spec.entryPoint;
        if (run.status === "pass") noteCheck(runtime.stateDb, spec.checkId, name, false);
        if (run.status !== "pass" && before !== undefined && (await failsAt(self, runtime, git, sandbox, before, spec, run.status))) {
          noteCheck(runtime.stateDb, spec.checkId, name, true);
          continue;
        }
        if (run.status !== "pass") return `check ${spec.checkId} of ${task.title} fails after the merge`;
      }
    }
    return "";
  } finally {
    git.removeSlot(slot);
  }
}

/** Runs the worker; returns why it stopped when it said it cannot do the job. */
export async function runMergeWorker(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  input: {
    readonly owner: PlannedTaskRow;
    readonly attemptId: string;
    readonly slot: string;
    readonly ours: string;
    readonly brief: string;
    readonly files: readonly string[];
    /** How hard the job is; a merge joins two people's work, the hardest level. */
    readonly level?: "L2" | "L3";
    /** What this job is, when it is not a merge. */
    readonly title?: string;
    readonly handoffId?: string;
  },
): Promise<string | null> {
  const options: Partial<BuildRunOptions> = self.runOptions ?? {};
  const handoff = {
    taskId: input.handoffId ?? `merge:${input.owner.featureId}`,
    featureId: input.owner.featureId,
    attemptId: input.attemptId,
    worktreePath: input.slot,
    brief: input.brief,
    writeScope: input.files,
    baseCommitSha: input.ours,
    runtimeMode: "worker-loop" as const,
    sessionId: null,
  };
  if (options.taskExecutor) {
    const said: unknown = await options.taskExecutor(handoff);
    return typeof said === "string" ? said : null;
  }
  const worker = options.fallbackWorker ?? self.opts.fallbackWorker;
  if (worker) {
    const result = await worker.executeTask(handoff);
    if (!result.ok) throw new Error(result.summary);
    return null;
  }
  const task: PlannedTaskRow = { ...input.owner, level: input.level ?? "L3" };
  const { target, workerEffort, connection, driver } = await attemptConnection(self, runtime, input.attemptId, task, 1);
  if (target.kind === "none") {
    pauseForModel(self, runtime, target.reason);
    return null;
  }
  // Antigravity is never one step of EF's worker: it takes the conflicted or broken folder as a whole job.
  if (target.kind === "subscription" && target.id === "antigravity") {
    const run = await runAntigravityJob(self, runtime, {
      git,
      taskId: input.owner.taskId,
      featureId: input.owner.featureId,
      attemptId: input.attemptId,
      worktreePath: input.slot,
      writeScope: input.files,
      baseCommit: input.ours,
      title: input.title ?? "Resolve a merge conflict",
      brief: input.brief,
      connection,
    });
    if (run.stop !== null) pauseForModel(self, runtime, run.stop);
    return run.blocked;
  }
  const sandbox = await self.createCheckSandbox(runtime);
  const run = await runCodingWorker(self, runtime, driver, task.title, {
    git,
    sandboxEngine: sandbox.engine,
    sandboxArtifacts: sandbox.artifacts,
    worktreePath: input.slot,
    taskId: input.owner.taskId,
    featureId: input.owner.featureId,
    attemptId: input.attemptId,
    attemptNumber: 1,
    epoch: 1,
    baseCommitSha: input.ours,
    title: input.title ?? "Resolve a merge conflict",
    brief: input.brief,
    writeScope: input.files,
    requirements: [],
    level: task.level,
    ...(workerEffort !== undefined ? { reasoningEffort: workerEffort } : {}),
  });
  if (run.stop?.scope === "build") pauseForModel(self, runtime, run.stop.message);
  return run.result?.outcome === "blocked" ? run.result.reason.trim() || null : null;
}

function mergeBrief(files: readonly string[], related: readonly PlannedTaskRow[], problem: string): string {
  return [
    "Resolve a merge conflict. Two finished pieces of work changed the same files.",
    `Conflicted files (they contain git markers): ${files.join(", ")}`,
    "Edit only these files. The result must keep what BOTH sides do and every export of both sides, with no markers left.",
    ...(related.length > 0 ? [`Work that touched these files: ${related.map((task) => taskGoal(task).replaceAll("\n", " ")).join("; ")}`] : []),
    ...(problem !== "" ? [`Your previous try was rejected: ${problem}`] : []),
    "When the files are right, submit.",
  ].join("\n");
}

/** A row for the worker's turn log. The task's own state is left alone: it is already finished. */
export function recordMergeAttempt(
  self: BuildCoordinator,
  db: ProjectStateDb,
  taskId: string,
  attemptId: string,
  slot: string,
  baseCommit: string,
): void {
  sqlRun(
    db,
    `INSERT OR IGNORE INTO attempts(id, task, n, epoch, brief_version, runtime, model, connection, worktree_slot, base_commit, state, started_at)
     SELECT ?, ?, COALESCE(MAX(n), 0) + 1000, 1, 1, 'merge', 'default', 'vault', ?, ?, 'running', ? FROM attempts WHERE task = ?`,
    [attemptId, taskId, slot, baseCommit, self.now(), taskId],
  );
}

export function finishMergeAttempt(self: BuildCoordinator, db: ProjectStateDb, attemptId: string, problem: string): void {
  sqlRun(db, "UPDATE attempts SET state = ?, ended_at = ?, outcome = ? WHERE id = ?", [
    problem === "" ? "accepted" : "rejected",
    self.now(),
    problem === "" ? "merged" : problem.slice(0, 500),
    attemptId,
  ]);
}

function askDeveloper(self: BuildCoordinator, db: ProjectStateDb, featureId: string, theirsRef: string, problem: string): void {
  const other = theirsRef.replace("refs/heads/harness/", "");
  sqlRun(
    db,
    `INSERT OR IGNORE INTO inbox_items(id, kind, subject, owner_role, priority, status, payload, created_at)
     VALUES (?, 'question', ?, 'developer', 90, 'open', ?, ?)`,
    [
      `inbox-merge-${featureId}-${self.now()}`,
      `The merge of ${featureId} with ${other} could not be done automatically. How should the two be combined?`,
      JSON.stringify({ featureId, with: theirsRef, detail: problem }),
      self.now(),
    ],
  );
}

function covers(scope: string, file: string): boolean {
  const clean = scope.replaceAll("\\", "/").replace(/^\.\//, "");
  return file === clean || file.startsWith(clean.endsWith("/") ? clean : `${clean}/`);
}

function lines(output: string): string[] {
  return output.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
}
