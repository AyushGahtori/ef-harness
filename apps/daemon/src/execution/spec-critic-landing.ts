/**
 * The spec critic at the feature boundary (W2.1): before a feature is queued for `harness/integration`, what it would
 * land is held against the owner's decisions, rules, contracts and recorded assumptions. A cited blocker gets the
 * feature one repair attempt; after that it lands with the finding recorded for the owner. A critic that cannot run
 * never holds anything back.
 */
import { createHash } from "node:crypto";
import type { GitWorkspace } from "@ef-harness/planner";
import type { ProjectMergeQueue } from "@ef-harness/integrator";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { composeAttemptBase, git as runGit } from "./attempt-base.js";
import { inScope } from "./audit-repair.js";
import type { BuildCoordinator } from "./build-coordinator.js";
import { randomHex, sqlRun, type PlannedTaskRow } from "./build-coordinator-support.js";
import { grantedManifests } from "./dependency-grant.js";
import { execGit } from "./git-exec.js";
import { loadFeatureSpecContext, runFeatureSpecCritic, type SpecCriticViolation } from "./feature-spec-critic.js";
import { failingCheck, finishMergeAttempt, recordMergeAttempt, runMergeWorker, snapshot } from "./merge-agent.js";

/** What `buildFeatureSpecCriticPrompt` keeps of a diff. */
const DIFF_CHARS = 24_000;
const CALL_TIMEOUT_MS = 3 * 60_000;
const NOT_REVIEWED =
  /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|next-env\.d\.ts)$|(?:^|\/)(?:\.ef-harness|\.harness|dist|build|coverage|\.next|__generated__|generated)\/|\.(?:min\.(?:js|css)|map|snap|tsbuildinfo)$|\.generated\.[a-z]+$/i;

export interface SpecDiff {
  readonly text: string;
  readonly files: readonly string[];
}

/** The diff the critic reads: source first, whole files only, the ones that did not fit named. */
export function cutDiff(patches: ReadonlyMap<string, string>, limit = DIFF_CHARS): SpecDiff {
  const files = [...patches.keys()].filter((file) => !NOT_REVIEWED.test(file));
  const rank = (file: string): number => (/(?:^|\/)src\//.test(file) ? 0 : 1);
  const ordered = [...files].sort((a, b) => rank(a) - rank(b));
  const note = (omitted: readonly string[]): string =>
    omitted.length === 0 ? "" : `Not shown for length (${String(omitted.length)} files): ${omitted.join(", ").slice(0, 2_000)}\n`;
  // Room for the names of what is left out is kept only when something is.
  const all = ordered.map((file) => patches.get(file)!).join("");
  const room = all.length <= limit ? limit : limit - 2_100;
  let body = "";
  const omitted: string[] = [];
  for (const file of ordered) {
    const patch = patches.get(file)!;
    if (body.length + patch.length <= room) body += patch;
    else omitted.push(file);
  }
  return { text: body === "" ? "" : `${note(omitted)}${body}`, files };
}

async function featureDiff(git: GitWorkspace, featureId: string): Promise<SpecDiff> {
  const composed = await composeAttemptBase({ repo: git.repo, featureId, dependencyFeatureIds: [] });
  const merged = composed.ok ? composed.sha : git.head(`harness/f/${featureId}`);
  const base = git.head("harness/integration");
  const listed = await execGit(["-C", git.repo, "diff", "--name-only", "--no-renames", "-z", base, merged]);
  const patches = new Map<string, string>();
  for (const file of listed.stdout.split("\0")) {
    if (file === "" || NOT_REVIEWED.test(file)) continue;
    patches.set(file, (await execGit(["-C", git.repo, "diff", "--no-color", "--no-renames", base, merged, "--", file])).stdout);
  }
  return cutDiff(patches);
}

/** Diff lines without their `+`/`-` marks, whitespace folded: what quoted evidence is looked for in. */
const folded = (text: string): string => text.replace(/^[+-]/gm, "").replace(/\s+/g, " ").trim();

/** Only findings that quote something really in the diff, about a file the feature really changed, are believed. */
export function proven(violations: readonly SpecCriticViolation[], diff: SpecDiff): SpecCriticViolation[] {
  const haystack = folded(diff.text);
  const changed = new Set(diff.files);
  return violations.filter((violation) => {
    const evidence = folded(violation.evidence);
    return evidence !== "" && haystack.includes(evidence) && changed.has(violation.filePath.replaceAll("\\", "/").replace(/^\.\//, ""));
  });
}

/** The findings on what this feature would land now; null when it was not checked. One model call per diff. */
async function review(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  featureId: string,
): Promise<readonly SpecCriticViolation[] | null> {
  const unchecked = (detail: string): null => {
    self.emit([{ type: "build.task_debug", payload: { featureId, reason: "spec_not_checked", detail: detail.slice(0, 400) } }]);
    return null;
  };
  try {
    const { records, assumptions } = loadFeatureSpecContext(runtime.stateDb, featureId);
    if (records.length === 0 && assumptions.length === 0) return [];
    const diff = await featureDiff(git, featureId);
    if (diff.files.length === 0) return [];
    if (diff.text === "") return unchecked("every changed file is too large to show");
    const key = `spec_critic:${featureId}:${createHash("sha256").update(diff.text).digest("hex")}`;
    const kept = runtime.stateDb.getMeta(key);
    if (kept) return JSON.parse(kept) as SpecCriticViolation[];
    if (!self.checkProjectSpendCap(runtime).allowed || !self.checkGlobalDailySpendCap(self.now()).allowed) return unchecked("the spending limit is reached");
    const result = await runFeatureSpecCritic({
      stateDb: runtime.stateDb,
      featureId,
      diffText: diff.text,
      changedFiles: diff.files,
      evaluateModel: async (prompt) => {
        const response = await self.opts.modelGateway.adapterForRole("discoveryStrongerReviewer").completeTurn({
          zone2: prompt.system,
          messages: [{ role: "user", text: prompt.user }],
          expectJson: true,
          allowUnparsedJson: true,
          feature: "spec-critic",
          promptVersion: "feature-spec-critic@1",
          taskProfile: { kind: "final_audit", criticality: "high" },
          signal: AbortSignal.any([self.stopSignal(), AbortSignal.timeout(CALL_TIMEOUT_MS)]),
        });
        const answer = response.parsed ?? (JSON.parse(response.text) as unknown);
        if (!Array.isArray((answer as { violations?: unknown }).violations)) throw new Error("the answer held no list of findings");
        return answer;
      },
    });
    const violations = proven(result.citedViolations, diff);
    runtime.stateDb.setMeta(key, JSON.stringify(violations));
    return violations;
  } catch (error) {
    return unchecked(error instanceof Error ? error.message : String(error));
  }
}

function described(runtime: ActiveProjectRuntime, featureId: string, violation: SpecCriticViolation): { readonly title: string; readonly line: string } {
  const { records, assumptions } = loadFeatureSpecContext(runtime.stateDb, featureId);
  const title = records.find((record) => record.id === violation.recordId)?.title || assumptions.find((item) => item.id === violation.recordId)?.topic || violation.recordId;
  return { title, line: `"${title}" (${violation.recordId}), ${violation.filePath}: ${violation.summary}` };
}

/** Kept for the owner; the same finding once. */
function recordForOwner(self: BuildCoordinator, runtime: ActiveProjectRuntime, featureId: string, violation: SpecCriticViolation, note: string): void {
  const { title } = described(runtime, featureId, violation);
  const id = `inbox-spec-${createHash("sha256").update(`${featureId}\n${violation.recordId}\n${violation.filePath}\n${violation.summary}`).digest("hex").slice(0, 16)}`;
  sqlRun(
    runtime.stateDb,
    `INSERT OR IGNORE INTO inbox_items(id, kind, subject, owner_role, priority, status, payload, created_at)
     VALUES (?, 'fyi', ?, 'developer', ?, 'open', ?, ?)`,
    [
      id,
      `${featureId} ${note} "${title}": ${violation.summary}`.slice(0, 300),
      violation.severity === "blocker" ? 80 : 40,
      JSON.stringify({ featureId, ...violation }),
      self.now(),
    ],
  );
}

type MergeRequest = Parameters<ProjectMergeQueue["enqueue"]>[0];

/**
 * The request to queue for this feature, rebuilt when a repair changed it. A string instead means: do not land now,
 * with the reason (the build was paused or stopped during the repair).
 */
export async function specGate(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  featureId: string,
  featureTasks: readonly PlannedTaskRow[],
  earlierDone: readonly string[],
  request: MergeRequest,
): Promise<MergeRequest | string> {
  // What fails its own checks does not land anyway: no model is asked about it.
  if (request.snapshot.checks.some((check) => check.status !== "pass")) return request;
  let found = await review(self, runtime, git, featureId);
  if (found === null) return request;
  for (const violation of found.filter((item) => item.severity === "warning")) recordForOwner(self, runtime, featureId, violation, "may not match");
  let blockers = found.filter((item) => item.severity === "blocker");
  if (blockers.length === 0) return request;

  let next = request;
  const repairedKey = `spec_critic_repaired:${featureId}`;
  if (!runtime.stateDb.getMeta(repairedKey)) {
    const trace = blockers.map((violation) => described(runtime, featureId, violation).line).join("\n");
    self.emit([
      {
        type: "build.feature_refused",
        payload: {
          featureId,
          reason: "spec_critic",
          trace,
          findings: blockers.map((violation) => ({ ...violation, title: described(runtime, featureId, violation).title })),
        },
      },
    ]);
    const changed = await repair(self, runtime, git, featureId, featureTasks, blockers);
    // A pause is not the repair's answer: it gets its round when the build goes on.
    if (self.paused || self.stopped) return `does not follow what was agreed: ${trace}`;
    runtime.stateDb.setMeta(repairedKey, "1");
    if (changed) {
      next = (await self.buildMergeRequest(runtime, git, featureId, featureTasks, earlierDone)) ?? request;
      found = await review(self, runtime, git, featureId);
      // Not checked again is not proof it was fixed: the first findings stay on record.
      blockers = found === null ? blockers : found.filter((item) => item.severity === "blocker");
    }
  }
  for (const violation of blockers) recordForOwner(self, runtime, featureId, violation, "was added although it does not follow");
  return next;
}

/** One coding attempt on the feature's own branch, kept only when it stays in the feature's files and checks pass. */
async function repair(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  featureId: string,
  featureTasks: readonly PlannedTaskRow[],
  blockers: readonly SpecCriticViolation[],
): Promise<boolean> {
  const owner = featureTasks[0];
  if (owner === undefined || !self.checkProjectSpendCap(runtime).allowed || !self.checkGlobalDailySpendCap(self.now()).allowed) return false;
  const featureRef = `refs/heads/harness/f/${featureId}`;
  const attemptId = `att-spec-${randomHex(4)}`;
  let slot = "";
  let recorded = false;
  const reject = (problem: string): false => {
    if (recorded) finishMergeAttempt(self, runtime.stateDb, attemptId, problem);
    self.emit([{ type: "build.task_debug", payload: { featureId, reason: "spec_repair_rejected", detail: problem.slice(0, 400) } }]);
    return false;
  };
  try {
    const tip = git.head(featureRef);
    const composed = await composeAttemptBase({ repo: git.repo, featureId, dependencyFeatureIds: [] });
    if (!composed.ok) return reject("the feature could not be joined with the finished work");
    const scope = [...new Set([...featureTasks.flatMap((task) => task.writeScope), ...blockers.map((item) => item.filePath)])];
    slot = await git.checkout(composed.sha, `spec-${attemptId}`);
    const handedOver = await snapshot(slot);
    const brief = [
      "This finished feature goes against what was agreed for the app. Change the code so it follows it; do not remove the feature.",
      ...blockers.map((violation) => `- ${described(runtime, featureId, violation).line}\n  Seen in the code: ${violation.evidence}`),
      ...loadFeatureSpecContext(runtime.stateDb, featureId)
        .records.filter((record) => blockers.some((violation) => violation.recordId === record.id))
        .map((record) => `${record.id} says: ${record.text}`),
      `You may edit: ${scope.join(", ")}`,
      "When it is fixed, submit.",
    ].join("\n");
    recordMergeAttempt(self, runtime.stateDb, owner.taskId, attemptId, slot, composed.sha);
    recorded = true;
    await runMergeWorker(self, runtime, git, { owner, attemptId, slot, ours: composed.sha, brief, files: scope, title: "Fix what the spec check found", handoffId: `spec:${featureId}` });
    if (self.paused || self.stopped) return reject("paused");
    const resolved = await snapshot(slot);
    const touched = (await runGit(slot, ["diff", "--name-only", handedOver, resolved])).out.split(/\r?\n/).filter((file) => file !== "");
    if (touched.length === 0) return reject("nothing was changed");
    const commit = await runGit(slot, ["commit-tree", resolved, "-p", composed.sha, "-m", `repair: follow the agreed rules in ${featureId}`]);
    if (commit.status !== 0) return reject("the repair could not be committed");
    const granted = await grantedManifests(runtime.stateDb, git.repo, composed.sha, commit.out, [owner.taskId]);
    const outside = touched.filter((file) => !inScope(file, scope) && !granted.includes(file));
    if (outside.length > 0) return reject(`changed files outside the feature: ${outside.join(", ")}`);
    const failing = await failingCheck(self, runtime, git, featureTasks, featureId, commit.out, composed.sha);
    if (failing !== "") return reject(failing);
    await runGit(git.repo, ["update-ref", featureRef, commit.out, tip]);
    finishMergeAttempt(self, runtime.stateDb, attemptId, "");
    return true;
  } catch (error) {
    return reject(error instanceof Error ? error.message : String(error));
  } finally {
    if (slot !== "") git.removeSlot(slot);
  }
}
