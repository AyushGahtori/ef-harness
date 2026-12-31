/**
 * What the final check finds is repaired: each blocking finding becomes a coding task on the files concerned, kept only
 * when it stays inside them and the finished tasks' checks still pass. Then the check runs again. Two rounds at most,
 * and no task starts once a spending cap is reached.
 */
import path from "node:path";
import { isSharedRegistryFile, type GitWorkspace } from "@ef-harness/planner";
import { redactChatText } from "../chat/send-chat.js";
import { git as runGit } from "./attempt-base.js";
import type { BuildCoordinator, BuildRunOptions, FinalAuditSummary } from "./build-coordinator.js";
import { SERVER_OUTPUT_KEPT } from "./build-coordinator-final-audit.js";
import { projectDataDirOf, randomHex, type PlannedTaskRow } from "./build-coordinator-support.js";
import { readFeatureJourneys, runJourneys } from "./journey-check.js";
import { checkoutForChecks } from "./project-setup.js";
import { grantedManifests } from "./dependency-grant.js";
import { failingCheck, finishMergeAttempt, recordMergeAttempt, runMergeWorker, snapshot } from "./merge-agent.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";

export const MAX_REPAIR_ROUNDS = 2;
const MAX_FINDINGS_PER_ROUND = 10;
const MAX_MORE_LAYERS = 2;
const REF = "refs/heads/harness/integration";
const DONE = new Set(["ACCEPTED", "MERGED_TO_FEATURE"]);

type Finding = NonNullable<FinalAuditSummary["blockingFindings"]>[number];

const clean = (scope: string): string => scope.replaceAll("\\", "/").replace(/^\.\//, "").replace(/[*?{[].*$/, "").replace(/\/+$/, "");
export const inScope = (file: string, scopes: readonly string[]): boolean =>
  scopes.some((scope) => file === clean(scope) || clean(scope) === "" || file.startsWith(`${clean(scope)}/`));

export async function repairAuditFindings(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  input: {
    readonly audit: FinalAuditSummary;
    readonly integrationCommits: Record<string, string>;
    readonly projectKind: string | null;
    readonly options: BuildRunOptions;
  },
): Promise<FinalAuditSummary> {
  let audit = input.audit;
  const rounds = Math.min(MAX_REPAIR_ROUNDS, Math.max(0, input.options.repairRounds ?? MAX_REPAIR_ROUNDS));
  for (let round = 1; round <= rounds; round += 1) {
    if (!audit.ran || (audit.blockingFindings?.length ?? 0) === 0 || self.paused || self.stopped) break;
    let changed: string | null = null;
    // One broken address shows up on every page and screen size: repaired once, then the check runs again.
    const mended = new MendedErrors();
    for (const finding of audit.blockingFindings!.slice(0, MAX_FINDINGS_PER_ROUND)) {
      if (self.paused || self.stopped) break;
      if (!self.checkProjectSpendCap(runtime).allowed || !self.checkGlobalDailySpendCap(self.now()).allowed) {
        self.emit([{ type: "build.repair_skipped", payload: { round, reason: "spending_cap_reached" } }]);
        break;
      }
      if (mended.covers(finding.detail)) continue;
      let commit = await repairOne(self, runtime, git, finding, round);
      // A fault can have more than one layer: no data file, and behind that no table. The feature is used again at once,
      // so the next layer is repaired now instead of using up a whole round.
      for (let layer = 1; commit !== null && layer <= MAX_MORE_LAYERS; layer += 1) {
        if (self.paused || self.stopped || !self.checkProjectSpendCap(runtime).allowed || !self.checkGlobalDailySpendCap(self.now()).allowed) break;
        const still = await stillFails(self, runtime, git, finding, commit, input.options);
        if (still === null) break;
        changed = commit;
        commit = (await repairOne(self, runtime, git, { ...finding, detail: still }, round)) ?? commit;
        if (commit === changed) break;
      }
      // Refused after an earlier repair landed: most likely that one fixed it. The next check tells.
      if (commit !== null || changed !== null) mended.add(finding.detail);
      if (commit !== null) changed = commit;
    }
    if (changed === null) break;
    const last = Object.keys(input.integrationCommits).at(-1);
    if (last !== undefined) input.integrationCommits[last] = changed;
    const again = await self.completionAudit(runtime, git, input.integrationCommits, input.projectKind, input.options);
    // A second check that could not run proves nothing: the first one's findings stand.
    if (!again.ran) break;
    audit = again;
  }
  return audit;
}

/** "X is read in a.ts but missing from .env.example" is repaired in the file it is missing from, which no task owns. */
export const fileToExtend = (detail: string): readonly string[] => /\bmissing from (\.env\.example)\b/.exec(detail)?.slice(1) ?? [];

/** No feature task may write the tables, so when they are what is wrong only a repair of the whole app can do it. */
export const databaseScope = (files: readonly string[]): readonly string[] => (files.some((file) => file.startsWith("db/")) ? ["db/**"] : []);

/** The address that answered with a server error, or null when the finding is about something else. */
export const brokenAddress = (detail: string): string | null => /\bHTTP 5\d\d (?:on )?https?:\/\/[^/\s]+([^\s?]*)/.exec(detail)?.[1] ?? null;

/** The crash a page reported ("TypeError: ... (reading 'length')"), or null when the finding is about something else. */
export const pageCrash = (detail: string): string | null => /\bUncaught (\w*(?:Error|Exception): [^\n]+)/.exec(detail)?.[1]?.trim() ?? null;

/** What React prints beside a crash. It names the part of the page, not the cause. */
const beside = (detail: string): boolean => detail.includes("The above error occurred in ");

/**
 * The server errors and page crashes one round has already worked on. One cause makes every page fail, at every width,
 * and each repair is a paid call: what is left after the first one is judged by the next check, not repaired blind.
 */
export class MendedErrors {
  private readonly addresses = new Set<string>();
  private readonly crashes = new Set<string>();
  private anyAddress = false;

  add(detail: string): void {
    const crash = pageCrash(detail);
    if (crash !== null) this.crashes.add(crash);
    const address = brokenAddress(detail);
    if (address !== null) this.addresses.add(address);
    // "The answer was 500" does not say where, so it may be behind any of the others.
    else if (/\banswer was 5\d\d\b/.test(detail)) this.anyAddress = true;
  }

  covers(detail: string): boolean {
    const crash = pageCrash(detail);
    if (crash !== null && this.crashes.has(crash)) return true;
    if (beside(detail) && this.crashes.size > 0) return true;
    const address = brokenAddress(detail);
    return address !== null && (this.anyAddress || this.addresses.has(address));
  }
}

/** A server error is found in what the server printed. When it printed nothing, that is the first thing to repair. */
export function serverSaid(output: string): string {
  return /error|exception|cannot|failed/i.test(output)
    ? `The app's server printed this while it was checked:\n${redactChatText(output)}`
    : "The app's server printed no error, so some code catches it and hides it. Find where, and make it print the error with console.error as well.";
}

/** Uses the repaired feature again. Returns what is still wrong with it, or null when it works or could not be tried. */
async function stillFails(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  finding: Finding,
  commit: string,
  options: BuildRunOptions,
): Promise<string | null> {
  if (!finding.detail.startsWith("Using ") || finding.featureId === undefined) return null;
  const journeys = readFeatureJourneys(runtime.stateDb).filter((journey) => journey.featureId === finding.featureId);
  if (journeys.length === 0) return null;
  const slot = await checkoutForChecks(self, runtime, git, commit, `repair-check-${randomHex(4)}`);
  try {
    let output = "";
    const [result] = await runJourneys({
      journeys,
      checkoutPath: slot,
      stateDir: path.join(projectDataDirOf(runtime), "journey-jobs"),
      ports: options.finalAuditPorts,
      onOutput: (text) => (output = text),
    });
    if (result?.status !== "failed") return null;
    self.auditServerOutput = output.trim().slice(-SERVER_OUTPUT_KEPT);
    return `Using "${result.title}" failed at ${result.detail}`;
  } catch {
    // The next final check uses it again and says what stopped it.
    return null;
  } finally {
    git.removeSlot(slot);
  }
}

/** One finding, one coding task on `harness/integration`. Returns the new commit, or null when nothing was kept. */
async function repairOne(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  finding: Finding,
  round: number,
  /** What the first worker said when it could not do it inside one feature: the next one may edit the whole app. */
  stuck: string | null = null,
): Promise<string | null> {
  const done = self.loadWaveTasks(runtime.stateDb).filter((task) => DONE.has(task.state));
  const byFeature = finding.featureId === undefined ? [] : done.filter((task) => task.featureId === finding.featureId);
  const byFile = finding.filePath === null ? [] : done.filter((task) => inScope(finding.filePath!, task.writeScope));
  const near: readonly PlannedTaskRow[] = byFeature.length > 0 ? byFeature : byFile.length > 0 ? byFile : done;
  const owner = near[0];
  const related = stuck === null ? near : done;
  if (owner === undefined) return null;
  const base = git.head(REF);
  const tree = (await runGit(git.repo, ["ls-tree", "-r", "--name-only", base])).out.split(/\r?\n/);
  const shared = [...tree.filter(isSharedRegistryFile), ...(stuck === null ? [] : databaseScope(tree))];
  const scope = [...new Set([...(finding.filePath === null ? [] : [finding.filePath]), ...fileToExtend(finding.detail), ...related.flatMap((task) => task.writeScope), ...shared])];
  const attemptId = `att-repair-${randomHex(4)}`;
  const slot = await git.checkout(base, `repair-${attemptId}`);
  const reject = (problem: string): null => {
    finishMergeAttempt(self, runtime.stateDb, attemptId, problem);
    self.emit([{ type: "build.repair_rejected", payload: { finding: finding.detail, round, problem } }]);
    return null;
  };
  try {
    const handedOver = await snapshot(slot);
    self.emit([{ type: "build.repair_started", payload: { finding: finding.detail, round, featureId: owner.featureId } }]);
    const brief = [
      "The finished app was checked and this is wrong. Fix it so the app really does it; do not fake the result and do not remove features.",
      finding.detail,
      ...(finding.filePath === null || finding.detail.includes(finding.filePath) ? [] : [`It is in ${finding.filePath}.`]),
      ...(/\b(?:HTTP|answer was) 5\d\d\b/.test(finding.detail) ? [serverSaid(self.auditServerOutput)] : []),
      `You may edit: ${scope.join(", ")}`,
      ...(finding.detail.startsWith("Using ") ? ["What was checked is what the owner agreed to. When a text or rule in the code or in an older note says otherwise, the check above is right: change the code to match it."] : []),
      ...(stuck === null ? [] : [`Another worker could not do it with fewer files and said: ${stuck.slice(0, 1200)}`, "You may edit all the files above, so decide and fix it where the cause is."]),
      "An earlier repair may have fixed it already. Then change nothing and submit.",
      "When it is fixed, submit.",
    ].join("\n");
    recordMergeAttempt(self, runtime.stateDb, owner.taskId, attemptId, slot, base);
    const said = await runMergeWorker(self, runtime, git, { owner, attemptId, slot, ours: base, brief, files: scope, title: "Fix a problem the final check found", handoffId: `repair:${owner.featureId}` });
    if (self.paused || self.stopped) return reject("paused");
    const resolved = await snapshot(slot);
    const touched = (await runGit(slot, ["diff", "--name-only", handedOver, resolved])).out.split(/\r?\n/).filter((file) => file !== "");
    if (touched.length === 0 && said !== null && stuck === null && self.checkProjectSpendCap(runtime).allowed && self.checkGlobalDailySpendCap(self.now()).allowed) {
      reject(`trying again with the whole app: ${said}`);
      return await repairOne(self, runtime, git, finding, round, said);
    }
    if (touched.length === 0) return reject(said === null ? "nothing was changed" : `nothing was changed: ${said}`);
    const granted = await grantedManifests(runtime.stateDb, git.repo, base, resolved, [owner.taskId]);
    const outside = touched.filter((file) => !inScope(file, scope) && !granted.includes(file));
    if (outside.length > 0) return reject(`changed files outside the ones concerned: ${outside.join(", ")}`);
    const commit = await runGit(slot, ["commit-tree", resolved, "-p", base, "-m", "repair: fix a final check finding"]);
    if (commit.status !== 0) return reject("the repair could not be committed");
    const failing = await failingCheck(self, runtime, git, related, "repair", commit.out, base);
    if (failing !== "") return reject(failing);
    await runGit(git.repo, ["update-ref", REF, commit.out, base]);
    finishMergeAttempt(self, runtime.stateDb, attemptId, "");
    self.emit([{ type: "build.repair_done", payload: { finding: finding.detail, round, sha: commit.out, files: touched } }]);
    return commit.out;
  } catch (error) {
    return reject(error instanceof Error ? error.message : String(error));
  } finally {
    git.removeSlot(slot);
  }
}
