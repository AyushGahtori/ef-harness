/** BuildCoordinator: integration branches, leaf commits and feature landing. */

import { noteCheck } from "./known-failing.js";
import { markFeatureLanded } from "./build-coordinator-records.js";
import { checkoutForChecks, mergeWorktreePackages } from "./project-setup.js";
import { composeAttemptBase, featuresBefore, git as harnessGit, landingOrder } from "./attempt-base.js";
import { BuildBlockedError } from "./build-preflight.js";
import { composeWithMergeAgent } from "./merge-agent.js";
import { specGate } from "./spec-critic-landing.js";
import { grantedManifests } from "./dependency-grant.js";
import { createBuildAuditRunner } from "./audit-blocking.js";
import { execGit } from "./git-exec.js";
import fs from "node:fs";
import path from "node:path";
import {
  type ChangedFile,
  type WorkspaceFile,
} from "@ef-harness/completeness-gate";
import { initializeNewRepo, inspectWorkspaceFolder } from "@ef-harness/git-engine";
import {
  FeatureIntegratorEngine,
  InMemoryFeatureLifecycle,
  ProjectMergeQueue,
  createGitRefCas,
  type FeatureIntegrationResult,
  type LeafCommitInput,
} from "@ef-harness/integrator";
import { featureJourneyTestPath, GitWorkspace } from "@ef-harness/planner";
import { setUpGit } from "../project/workspace-inspect.js";
import { brownfieldGateInput, brownfieldLeafAuditFields } from "../brownfield/brownfield-gate-input.js";
import { readBaselineDebt } from "../brownfield/baseline-debt.js";
import { verifierLeafAudit } from "@ef-harness/verifier";
import { openEnforcingSelector } from "./host-sandbox.js";
import { collectAcceptancePlan, type AcceptanceCheckSpec } from "./acceptance-checks.js";
import { readFeatureJourneys, runJourneys, usesPages } from "./journey-check.js";
import { adviseCrossCuttingRules } from "./rule-advisory.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import type { BuildCoordinator } from "./build-coordinator.js";
import {
  evaluateScreenWorkspaceEvidence,
  HARNESS_VERSION,
  normalizePosixRel,
  type PlannedTaskRow,
  projectDataDirOf,
  randomHex,
  readChangedWorkspaceFiles,
  wiringContentChecks,
} from "./build-coordinator-support.js";

/**
 * Squashes one verified leaf onto `refs/heads/harness/f/<featureId>`.
 *
 * `mode: "m3_queue"` stops the integrator at `QUEUED_FOR_MERGE`: the leaf reaches the feature
 * branch only, and `harness/integration` moves afterwards through `ProjectMergeQueue`. The DONE
 * claims carry the real verification verdict, never a constant.
 */
export async function integrateLeafCommit(
  self: BuildCoordinator,
  repoPath: string,
  task: PlannedTaskRow,
  candidateSha: string,
  checkId: string,
  requirementId: string,
  workspaceFiles: readonly WorkspaceFile[],
  evidence: { readonly accepted: boolean; readonly screenBearing: boolean },
): Promise<FeatureIntegrationResult> {
  const lifecycle = new InMemoryFeatureLifecycle();
  lifecycle.init(task.featureId, 1, "LEAVES_MERGED");
  const engine = new FeatureIntegratorEngine();
  const cas = createGitRefCas();
  const leaf: LeafCommitInput = {
    taskId: task.taskId,
    sha: candidateSha,
    objective: task.title,
    requirementIds: [requirementId],
    checkIds: [checkId],
    writeScope: [...task.writeScope],
    wiringNeeds: [],
  };
  const uiAudit = evidence.screenBearing
    ? evaluateScreenWorkspaceEvidence(workspaceFiles, evidence.accepted)
    : { accessibilityClean: true, layoutClean: true };
  return engine.integrate({
    repoPath,
    featureId: task.featureId,
    expectedEpoch: 1,
    holder: `build-coordinator:${task.taskId}`,
    mode: "m3_queue",
    history: "preserve",
    harnessVersion: HARNESS_VERSION,
    leaves: [leaf],
    sealedChecks: wiringContentChecks(checkId, workspaceFiles),
    seamJourneys: [],
    viewportChecks: [],
    requirements: [
      {
        id: requirementId,
        checkStatus: evidence.accepted ? "pass" : "fail",
        waiverApproved: false,
      },
    ],
    // The DONE gate only settles tasks that already landed on the feature branch
    // (`MERGED_TO_FEATURE`); the leaf commit is merged onto the feature ref by the
    // integrator immediately before it evaluates these conditions.
    tasks: [
      {
        id: task.taskId,
        state: "MERGED_TO_FEATURE",
        briefVersion: 1,
        currentBriefVersion: 1,
        contractVersion: 1,
        currentContractVersion: 1,
      },
    ],
    earlierRegressions: [],
    openContractChangeRequestIds: [],
    // Screen-bearing tasks validate layout/accessibility markers on candidate UI files instead of auto-blocking.
    accessibilityClean: uiAudit.accessibilityClean,
    layoutClean: uiAudit.layoutClean,
    lifecycle,
    cas,
    modelOutput: {
      resolved_conflicts: [],
      wiring_done: [],
      rerun_checks: [],
    },
  });
}

/** Returns true for checks that run directly through the oracle driver during feature landing/regression. */
export function isDirectLandingCheck(spec: { readonly surface: string }): boolean {
  return spec.surface !== "browser" && spec.surface !== "api";
}

/** Whether a check fails at `ref` too, so what was just added to it is not the cause. */
export async function failsAt(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  sandbox: Awaited<ReturnType<BuildCoordinator["createCheckSandbox"]>>,
  ref: string,
  spec: AcceptanceCheckSpec,
  /** How it failed now: a check that could not run back then proves nothing about it. */
  as: string,
): Promise<boolean> {
  const slot = await checkoutForChecks(self, runtime, git, ref, `before-${randomHex(4)}`);
  try {
    return (await sandbox.runner.run({ attemptId: "before", checkoutPath: slot, spec })).status === as;
  } finally {
    git.removeSlot(slot);
  }
}

/** Re-runs the checks of already landed features on this feature merged with integration. */
async function earlierFeaturesStillPass(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  sandbox: Awaited<ReturnType<BuildCoordinator["createCheckSandbox"]>>,
  featureId: string,
  earlierDone: readonly string[],
): Promise<boolean> {
  if (earlierDone.length === 0) return true;
  const merged = await composeAttemptBase({ repo: git.repo, featureId, dependencyFeatureIds: [] });
  if (!merged.ok) return false;
  const tasks = self.loadWaveTasks(runtime.stateDb);
  const slot = await checkoutForChecks(self, runtime, git, merged.sha, `regress-${featureId}-${randomHex(2)}`);
  try {
    for (const earlier of earlierDone) {
      const earlierTasks = tasks.filter((task) => task.featureId === earlier);
      const first = earlierTasks[0];
      if (first === undefined) continue;
      const plan = collectAcceptancePlan({
        stateDb: runtime.stateDb,
        taskId: first.taskId,
        featureId: earlier,
        requirementIds: [...new Set(earlierTasks.flatMap((task) => task.implementsRequirementIds))],
      });
      for (const spec of plan.checks) {
        // Pages and HTTP route checks run against the booted app once every feature has landed;
        // skipping `api` matches `buildMergeRequest` so non-Next apps do not fail looking for Next route files.
        if (!isDirectLandingCheck(spec)) continue;
        const run = await sandbox.runner.run({ attemptId: `regress-${featureId}`, checkoutPath: slot, spec });
        if (run.status === "pass") {
          noteCheck(runtime.stateDb, spec.checkId, "", false);
          continue;
        }
        if (await failsAt(self, runtime, git, sandbox, git.head("harness/integration"), spec, run.status)) {
          // It did not hold before this feature either, so this feature broke nothing. The final report names it.
          noteCheck(runtime.stateDb, spec.checkId, spec.exportName ?? spec.entryPoint, true);
          continue;
        }
        self.emit([
          {
            type: "build.feature_refused",
            payload: { featureId, reason: "earlier_feature_regressed", earlier, checkId: spec.checkId },
          },
        ]);
        return false;
      }
    }
    return true;
  } finally {
    git.removeSlot(slot);
  }
}

/**
 * The feature boundary. Every accepted feature is enqueued on the serialized
 * `ProjectMergeQueue`, which merges `harness/f/<feature>` into `harness/integration` with
 * `--no-ff`, runs the CombinedRegressionGate, and evaluates the seven DONE conditions. A refused
 * feature stays on its own branch and is reported with the queue trace.
 */
export async function landAcceptedFeatures(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  tasks: readonly PlannedTaskRow[],
  acceptedTaskIds: readonly string[],
): Promise<{ readonly landed: Record<string, string>; readonly refused: Record<string, string> }> {
  const landed: Record<string, string> = {};
  const refused: Record<string, string> = {};
  const dataDir = projectDataDirOf(runtime);
  const choice = self.sandboxChoice ?? (await openEnforcingSelector());
  self.sandboxChoice = choice;
  const baselineFingerprints = new Set(
    readBaselineDebt(runtime.stateDb).map((row) => row.fingerprint),
  );
  const queue = new ProjectMergeQueue({
    repo: runtime.workspaceDir,
    stateFile: runtime.stateDbPath,
    now: self.now,
    telemetryDbPath: path.join(dataDir, "telemetry.db"),
    artifactRoot: path.join(dataDir, "check-artifacts"),
    isolation: choice.selector,
    // Landing is part of the build the person started.
    unguardedFallback: true,
    prepareWorktree: (worktree) => mergeWorktreePackages(self, runtime, git, worktree),
    onCommitted: () => runtime.stateDb.adoptDataVersion(),
    stage0: {
      enabled: true,
      radarPolicy: "record",
      baselineFingerprints,
    },
  });
  try {
    // `recover()` also drops the ref lease and requeues STAGING rows; per the queue contract it
    // belongs to startup/crash recovery, so it runs at most once per process.
    if (!self.mergeQueueRecovered) {
      self.mergeQueueRecovered = true;
      queue.recover();
    }
    const accepted = new Set(acceptedTaskIds);
    const featureIds = landingOrder(tasks, accepted);
    const earlierDone: string[] = [];
    for (const featureId of featureIds) {
      if (self.paused || self.stopped) break;
      const featureTasks = tasks.filter((task) => task.featureId === featureId);
      if (featureTasks.length === 0) continue;
      if (!featureTasks.every((task) => accepted.has(task.taskId))) continue;
      const waitsFor = featuresBefore(tasks, featureId).filter((other) => refused[other] !== undefined);
      if (waitsFor.length > 0) {
        // Its branch carries the refused feature's code, so judging it now would blame it for the other one.
        refused[featureId] = `waits for ${waitsFor.join(", ")}`;
        self.emit([{ type: "build.feature_refused", payload: { featureId, reason: "waits_for_feature", waitsFor } }]);
        continue;
      }
      let request = await self.buildMergeRequest(
        runtime,
        git,
        featureId,
        featureTasks,
        earlierDone,
      );
      if (request === null) {
        // Merged by an earlier run (finished, or cut off right after the merge): the branch is gone and nothing is new.
        const merged = await mergeAlreadyIn(git, featureId);
        if (merged === "") {
          refused[featureId] = "feature branch has no landed leaf or no executable check";
          continue;
        }
        landed[featureId] = merged;
        markFeatureLanded(runtime.stateDb, featureId, merged);
        earlierDone.push(featureId);
        continue;
      }
      const reviewed = await specGate(self, runtime, git, featureId, featureTasks, earlierDone, request);
      if (typeof reviewed === "string") {
        refused[featureId] = reviewed;
        continue;
      }
      request = reviewed;
      try {
        queue.enqueue(request);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/already landed/i.test(message)) {
          // Merged before a restart: it still counts for wiring and for "your app is ready".
          landed[featureId] = queue.integrationSha();
          markFeatureLanded(runtime.stateDb, featureId, "");
          earlierDone.push(featureId);
          continue;
        }
        throw error;
      }
      const report = await queue.drain();
      const hit = report.landed.find((item) => item.featureId === featureId);
      if (hit !== undefined && hit.mergeSha.length > 0) {
        landed[featureId] = hit.mergeSha;
        markFeatureLanded(runtime.stateDb, featureId, hit.mergeSha);
        // The feature is in harness/integration now, so its accepted attempt branches are no longer needed.
        for (const branch of self.attemptBranches.releaseFeature(featureId)) git.dropBranch(branch);
        earlierDone.push(featureId);
        self.emit([
          {
            type: "build.feature_landed",
            payload: {
              featureId,
              integrationSha: hit.mergeSha,
              done: hit.done,
              failedConditions: hit.failedConditions,
            },
          },
        ]);
      } else {
        const evicted = report.evicted.find((item) => item.featureId === featureId) as
          { readonly trace?: string } | undefined;
        refused[featureId] = evicted?.trace ?? report.blocked ?? "merge queue refused the feature";
        self.emit([
          {
            type: "build.feature_refused",
            payload: {
              featureId,
              trace: refused[featureId],
              failedConditions: hit?.failedConditions ?? [],
              blocked: report.blocked,
            },
          },
        ]);
      }
    }
  } finally {
    queue.close();
  }
  return { landed, refused };
}

async function journeyAtLanding(self: BuildCoordinator, runtime: ActiveProjectRuntime, slot: string, featureId: string): Promise<void> {
  const journeys = readFeatureJourneys(runtime.stateDb).filter((journey) => journey.featureId === featureId && journey.steps.length > 0);
  if (journeys.length === 0) return;
  // The pages are joined to the app only after every feature is in: using them now would call a working feature broken.
  const early = journeys.find(usesPages);
  if (early !== undefined) {
    const detail = "not tried yet: its pages are used once the whole app is put together";
    self.journeyResults.set(featureId, { featureId, title: early.title, status: "not_tested", detail });
    self.emit([{ type: "build.journey", payload: { featureId, title: early.title, status: "not_tested", detail, pending: true } }]);
    return;
  }
  const [result] = await runJourneys({
    journeys,
    checkoutPath: slot,
    stateDir: path.join(projectDataDirOf(runtime), "journey-jobs"),
    ports: self.runOptions?.finalAuditPorts,
  });
  if (result === undefined) return;
  self.journeyResults.set(featureId, result);
  self.emit([{ type: "build.journey", payload: { featureId, title: result.title, status: result.status, detail: result.detail } }]);
}

/** Builds the merge request from real state: feature tip checks, scopes, and changed paths. */
export async function buildMergeRequest(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  featureId: string,
  featureTasks: readonly PlannedTaskRow[],
  earlierDone: readonly string[],
): Promise<Parameters<ProjectMergeQueue["enqueue"]>[0] | null> {
  let tip: string;
  try {
    tip = git.head(`harness/f/${featureId}`);
  } catch {
    return null;
  }
  if (!/^[0-9a-f]{40}$/.test(tip)) return null;
  const first = featureTasks[0];
  if (first === undefined) return null;
  const integrationBase = git.head("harness/integration");
  // Judge what will actually land: the feature merged with everything already on integration. The bare feature branch
  // lacks features landed since it was cut, and a diff against it reads them as deleted.
  const composed = await composeWithMergeAgent(self, runtime, git, { featureId, dependencyFeatureIds: [] });
  const merged = composed.ok ? composed.sha : tip;
  const requirementIds = [
    ...new Set(featureTasks.flatMap((task) => task.implementsRequirementIds)),
  ];
  const rawPlan = collectAcceptancePlan({
    stateDb: runtime.stateDb,
    taskId: first.taskId,
    featureId,
    requirementIds,
  });
  const plan =
    rawPlan.checks.length > 0
      ? rawPlan
      : collectAcceptancePlan({
          stateDb: runtime.stateDb,
          taskId: first.taskId,
          featureId,
          requirementIds,
          writeScope: [...new Set(featureTasks.flatMap((task) => task.writeScope))],
          taskType: featureTasks.some((task) => task.taskId === "FI-APP") ? "completion" : "feature_integration",
        });
  if (plan.checks.length === 0) return null;

  // The planned journey check gates landing; fall back to every feature check when the plan was
  // materialized before journey tagging existed.
  // A page is connected to the app only after every feature has landed, so a page check cannot hold here yet.
  // Likewise, a feature-level HTTP journey check (POST /api/...) is exercised by the live server journey at
  // landing / final audit rather than by importing a Next.js route file that does not exist in non-Next apps.
  const runnable = plan.checks.filter((check) => check.surface !== "browser");
  const journeyChecks = runnable.filter((check) => check.gate === "feature_journey" && isDirectLandingCheck(check));
  const nonApiRunnable = runnable.filter((check) => isDirectLandingCheck(check));
  const integrationTask = featureTasks.find((task) => task.taskId.endsWith("feature-integration")) ?? first;
  const integrationContract = collectAcceptancePlan({
    stateDb: runtime.stateDb,
    taskId: integrationTask.taskId,
    featureId,
    requirementIds: integrationTask.implementsRequirementIds,
    writeScope: integrationTask.writeScope,
    taskType: "leaf",
  }).checks.filter((check) => check.surface === "unit");
  const checksToRun =
    journeyChecks.length > 0
      ? journeyChecks
      : nonApiRunnable.length > 0
        ? nonApiRunnable
        : integrationContract.length > 0
          ? integrationContract
          : runnable.length > 0
            ? runnable
            : plan.checks;
  const featureScopes = [...new Set(featureTasks.flatMap((task) => task.writeScope))];
  if (featureScopes.length === 0) {
    self.emit([
      { type: "build.feature_refused", payload: { featureId, reason: "missing_write_scope" } },
    ]);
    return null;
  }
  // A package.json EF itself added a package to is not the worker stepping outside its files.
  const granted = await grantedManifests(runtime.stateDb, git.repo, integrationBase, merged, featureTasks.map((task) => task.taskId));
  const sandbox = await self.createCheckSandbox(runtime);
  let slot = "";
  let checksPass = true;
  const checkIds: string[] = [];
  let staticAuditClean = false;
  let auditedPaths: string[] = [];
  let changedFiles: readonly ChangedFile[] = [];
  try {
    slot = await checkoutForChecks(self, runtime, git, merged, `land-${featureId}-${randomHex(2)}`);
    for (const spec of checksToRun) {
      checkIds.push(spec.checkId);
      const run = await sandbox.runner.run({
        attemptId: `land-${featureId}`,
        checkoutPath: slot,
        spec,
      });
      if (run.status !== "pass") {
        checksPass = false;
        self.emit([
          {
            type: "build.feature_refused",
            payload: { featureId, reason: "landing_check", checkId: spec.checkId, failure: run.failure, detail: run.detail },
          },
        ]);
      }
    }
    if (!(await earlierFeaturesStillPass(self, runtime, git, sandbox, featureId, earlierDone))) checksPass = false;
    // Used like a person would, and held against the cross-cutting rules. Both only report here: a shared menu or
    // route is connected after all features landed, and the final check runs the journey again and blocks on it.
    await journeyAtLanding(self, runtime, slot, featureId);
    await adviseCrossCuttingRules(self, runtime, sandbox, slot, featureId, featureTasks).catch(() => []);
    // Real feature-level static audit over the merged tip (the integrator's own commits included).
    const changed = readChangedWorkspaceFiles(git, integrationBase, merged, slot, true);
    changedFiles = changed.changedFiles;
    auditedPaths = [
      ...new Set([
        ...changed.changedFiles.map((file) => normalizePosixRel(file.path)),
        ...self.existingScopedPaths(
          slot,
          featureTasks.flatMap((task) => task.writeScope),
        ),
      ]),
    ];
    const report = createBuildAuditRunner().runLeafStaticAudit(
      verifierLeafAudit({
        taskId: `feature:${featureId}`,
        featureId,
        baseRef: integrationBase,
        candidateRef: merged,
        writeScope: [...featureScopes, ...granted],
        files: changedFiles,
        workspaceFiles: changed.workspaceFiles,
        vaultSecrets: [],
        ...brownfieldLeafAuditFields(brownfieldGateInput(runtime)),
      }),
    );
    staticAuditClean = report.passed;
    if (!report.passed) {
      self.emit([
        {
          type: "build.feature_refused",
          payload: { featureId, reason: "static_audit", findings: report.findings.slice(0, 5) },
        },
      ]);
    }
  } finally {
    if (slot.length > 0) git.removeSlot(slot);
  }

  // Only scopes that actually exist on the merged tip can be covered by the audit.
  const scopes = [...new Set(featureTasks.flatMap((task) => task.writeScope))].filter((scope) =>
    auditedPaths.some(
      (audited) => audited === scope || audited.startsWith(scope) || scope.startsWith(audited),
    ),
  );
  const screenBearing = plan.checks.some(
    (check) => check.surface === "browser" || check.kind === "ui",
  );
  const entryPoint = (journeyChecks[0] ?? plan.checks[0])?.entryPoint ?? "";
  return {
    featureId,
    featureRef: `refs/heads/harness/f/${featureId}`,
    spec: {
      id: featureId,
      title: featureId,
      text: featureTasks.map((task) => task.title).join("; "),
      contracts: [],
    },
    snapshot: {
      tasks: featureTasks.map((task) => ({
        id: task.taskId,
        state: "MERGED_TO_FEATURE",
        briefVersion: 1,
        acceptedBriefVersion: 1,
        contracts: [],
      })),
      requirements: requirementIds.map((id) => ({ id, kind: "spec_item", status: "passing" })),
      scopes,
      checks: [
        ...featureTasks.map((task) => ({
          id: `static:${task.taskId}`,
          gate: "static_audit" as const,
          version: 1,
          status: staticAuditClean ? "pass" : "fail",
        })),
        ...checkIds.map((id) => ({
          id,
          gate: "feature_journey" as const,
          version: 1,
          status: checksPass ? "pass" : "fail",
        })),
      ],
      screenBearing,
      openCcrIds: [],
      // The queue can only re-run regressions stored as test files under features/<id>/. The rest were re-run above.
      earlierDoneFeatureIds: await withJourneyFiles(git.repo, merged, earlierDone),
    },
    taskIds: featureTasks.map((task) => task.taskId),
    requirementIds,
    checkIds,
    journeyEntryPoint: entryPoint,
    staticAuditPaths:
      auditedPaths.length > 0
        ? auditedPaths
        : await self.diffPaths(runtime.workspaceDir, integrationBase, merged),
    seriousFindingIds: [],
  };
}

/** The features whose journey file is in the tree the queue will judge. The person's folder can hold a newer plan. */
async function withJourneyFiles(repo: string, ref: string, featureIds: readonly string[]): Promise<string[]> {
  const listed = await execGit(["-C", repo, "ls-tree", "-r", "-z", "--name-only", ref, "--", "features/"]);
  const files = new Set(listed.status === 0 ? listed.stdout.split("\0") : []);
  return featureIds.filter((id) => files.has(featureJourneyTestPath(id)));
}

/** Existing files on the merged tip that a declared write scope names or covers. */
export function existingScopedPaths(
  self: BuildCoordinator,
  checkoutPath: string,
  scopes: readonly string[],
): string[] {
  const found: string[] = [];
  for (const scope of scopes) {
    const literal = scope.replaceAll("\\", "/").replace(/^\.\//, "");
    if (literal.length === 0 || /[*?{[!]/.test(literal)) continue;
    const absolute = path.join(checkoutPath, ...literal.split("/"));
    if (fs.existsSync(absolute)) {
      found.push(literal);
      continue;
    }
    // A scope may name a directory; count the files it contains as audited paths.
    if (fs.existsSync(path.dirname(absolute))) {
      try {
        for (const entry of fs.readdirSync(path.dirname(absolute))) {
          const rel = path.posix.join(path.posix.dirname(literal), entry);
          if (fs.statSync(path.join(checkoutPath, ...rel.split("/"))).isFile()) found.push(rel);
        }
      } catch {
        // A vanished directory is simply not audited.
      }
    }
  }
  return [...new Set(found)];
}

/** Paths changed between two commits in the project repository. */
export async function diffPaths(
  self: BuildCoordinator,
  repo: string,
  base: string,
  head: string,
): Promise<string[]> {
  const out = await execGit(["-C", repo, "diff", "--name-only", base, head], { timeoutMs: 20_000 });
  if (out.status !== 0) return [];
  return out.stdout
    .split(/\r?\n/)
    .map((line) => normalizePosixRel(line.trim()))
    .filter((line) => line.length > 0);
}

const INTEGRATION_REF = "refs/heads/harness/integration";
/** Repository setting naming the user's branch `harness/integration` belongs to. */
const BASE_BRANCH_KEY = "harness.basebranch";

/** The user's branch checked out in the folder; null when detached or on a branch EF made. */
async function checkedOutBranch(repo: string): Promise<string | null> {
  const head = await harnessGit(repo, ["symbolic-ref", "-q", "--short", "HEAD"]);
  return head.status === 0 && head.out !== "" && !head.out.startsWith("harness/") ? head.out : null;
}

/**
 * Brings the commits the user made on the base branch into `harness/integration`, so the next build starts from them.
 * Fast-forward or merge only, and only the ref moves: the user's branch, index and files are never touched.
 */
async function catchUpWithBaseBranch(self: BuildCoordinator, repo: string): Promise<void> {
  const branch = await checkedOutBranch(repo);
  if (branch === null) return;
  const recorded = (await harnessGit(repo, ["config", "--get", BASE_BRANCH_KEY])).out;
  // Another branch of the user's is left alone. A recorded branch that is gone was renamed: this one takes its place. A
  // branch EF put an earlier build on (`ef/...`) goes on from the recorded one, so it takes its place too.
  if (recorded !== "" && recorded !== branch && !branch.startsWith("ef/") && (await harnessGit(repo, ["rev-parse", "--verify", "-q", `refs/heads/${recorded}`])).status === 0) {
    self.emit([{ type: "build.other_branch", payload: { branch, base: recorded } }]);
    return;
  }
  if (recorded !== branch) await harnessGit(repo, ["config", BASE_BRANCH_KEY, branch]);

  const head = (await harnessGit(repo, ["rev-parse", "HEAD"])).out;
  const built = (await harnessGit(repo, ["rev-parse", INTEGRATION_REF])).out;
  if ((await harnessGit(repo, ["merge-base", "--is-ancestor", head, built])).status === 0) return;
  let next = head;
  if ((await harnessGit(repo, ["merge-base", "--is-ancestor", built, head])).status !== 0) {
    const tree = await harnessGit(repo, ["merge-tree", "--write-tree", "--name-only", "--no-messages", built, head]);
    const [treeSha = "", ...conflicts] = tree.out.split(/\r?\n/).filter((line) => line !== "");
    if (tree.status !== 0) {
      const named = conflicts.slice(0, 8).join(", ") + (conflicts.length > 8 ? ` and ${String(conflicts.length - 8)} more` : "");
      throw new BuildBlockedError(
        "fix_git",
        tree.status === 1
          ? `Your new commits on ${branch} and the work from the last build change the same lines in: ${named}. To fix it, run "git merge harness/integration" in your folder, fix those files, commit, then start the build again`
          : (await harnessGit(repo, ["merge-base", built, head])).status === 0
          ? `Git could not compare your new commits on ${branch} with the last build. Run "git fsck" in your folder and make sure Git is up to date (2.38 or newer), then start the build again`
          : `Your branch ${branch} no longer shares history with the last build, so EF cannot combine them. Its work is on the branch harness/integration. To keep it under another name, run "git branch -m harness/integration my-last-build", then start the build again`,
      );
    }
    const commit = await harnessGit(repo, ["commit-tree", treeSha, "-p", built, "-p", head, "-m", `Bring in new commits from ${branch}`]);
    if (commit.status !== 0) throw new BuildBlockedError("fix_git", `Git could not combine your new commits on ${branch} with the last build. Check the repository with "git status", then start the build again`);
    next = commit.out;
  }
  const moved = await harnessGit(repo, ["update-ref", INTEGRATION_REF, next, built]);
  if (moved.status !== 0) throw new BuildBlockedError("fix_git", "harness/integration changed while EF was reading it. Start the build again");
  self.emit([{ type: "build.task_debug", payload: { integrationCaughtUp: { branch, from: built, to: next } } }]);
}

/** Guarantees the workspace exists, has a commit, and has a `harness/integration` branch holding the user's commits. */
export async function ensureIntegrationBranch(
  self: BuildCoordinator,
  repoPath: string,
): Promise<void> {
  await self.ensureGitIntegrationRepo(repoPath);
  const has = await execGit(["-C", repoPath, "rev-parse", "--verify", "refs/heads/harness/integration"]);
  if (has.status !== 0) {
    const created = await execGit(["-C", repoPath, "branch", "harness/integration", "HEAD"]);
    self.emit([
      {
        type: "build.task_debug",
        payload: {
          integrationBranch: {
            created: created.status === 0,
            stderr: created.stderr.slice(0, 200),
          },
        },
      },
    ]);
  }
  await catchUpWithBaseBranch(self, repoPath);
}

/** Later harness commits need an author on a computer that has none set. */
async function configureAuthorIfMissing(repoPath: string): Promise<void> {
  if ((await execGit(["-C", repoPath, "config", "user.email"])).status === 0) return;
  await execGit(["-C", repoPath, "config", "user.email", "harness@local.invalid"]);
  await execGit(["-C", repoPath, "config", "user.name", "Harness"]);
}

export async function ensureGitIntegrationRepo(
  self: BuildCoordinator,
  repoPath: string,
): Promise<void> {
  fs.mkdirSync(repoPath, { recursive: true });
  const inspected = await inspectWorkspaceFolder(repoPath);
  if (inspected.primary === "empty") {
    await initializeNewRepo({
      cwd: repoPath,
      userExplicitConsentToken: "harness-init",
    });
  } else if (!fs.existsSync(path.join(repoPath, ".git"))) {
    // Files but no git (N10): make it, with a first commit that leaves keys and `.env` files out.
    const { leftOut } = await setUpGit(repoPath);
    await configureAuthorIfMissing(repoPath);
    if (leftOut.length > 0) {
      self.emit([{ type: "build.baseline_excluded", payload: { files: [...leftOut] } }]);
    }
  }
  const checkHead = await execGit(["rev-parse", "--verify", "HEAD"], { cwd: repoPath });
  if (checkHead.status !== 0) {
    const readme = path.join(repoPath, "README.md");
    if (!fs.existsSync(readme) && fs.readdirSync(repoPath).every((name) => name === ".git")) {
      fs.writeFileSync(readme, "# Project\n", "utf8");
    }
    // The first commit goes through the secret scan: keys and `.env` files stay on disk, out of git.
    const { leftOut } = await setUpGit(repoPath);
    await configureAuthorIfMissing(repoPath);
    if (leftOut.length > 0) {
      self.emit([{ type: "build.baseline_excluded", payload: { files: [...leftOut] } }]);
    }
  }
  const hasIntegration = await execGit(["rev-parse", "--verify", "refs/heads/harness/integration"], { cwd: repoPath });
  if (hasIntegration.status !== 0) {
    await execGit(["branch", "harness/integration", "HEAD"], { cwd: repoPath });
    const branch = await checkedOutBranch(repoPath);
    if (branch !== null) await harnessGit(repoPath, ["config", BASE_BRANCH_KEY, branch]);
  }
  // The workspace itself is never switched to `harness/integration`: that would mutate the
  // developer's checkout. Phase 0 runs in an attached integration worktree instead (see
  // `runPhase0IfNeeded`).
}

/** The merge that put this feature in integration, when its branch is gone; "" otherwise. */
async function mergeAlreadyIn(git: GitWorkspace, featureId: string): Promise<string> {
  const branch = await execGit(["rev-parse", "--verify", "-q", `refs/heads/harness/f/${featureId}`], { cwd: git.repo });
  if (branch.status === 0) return "";
  const log = await execGit(["log", "--merges", "--format=%H%x1f%(trailers:key=EF-Feature,valueonly,separator=%x2C)", "refs/heads/harness/integration"], { cwd: git.repo });
  const hit = log.stdout.split(/\r?\n/).find((line) => line.split("\u001f")[1]?.trim() === featureId);
  return hit?.split("\u001f")[0] ?? "";
}

export async function ensureFeatureBranch(
  self: BuildCoordinator,
  git: GitWorkspace,
  featureId: string,
  baseSha: string,
): Promise<void> {
  const check = await execGit(["rev-parse", "--verify", `refs/heads/harness/f/${featureId}`], { cwd: git.repo });
  if (check.status === 0) return;
  try {
    git.branch(`harness/f/${featureId}`, baseSha);
  } catch (error) {
    // Two tasks of one feature can start together: the other one made the branch between the look and this call.
    const made = await execGit(["rev-parse", "--verify", `refs/heads/harness/f/${featureId}`], { cwd: git.repo });
    if (made.status !== 0) throw error;
  }
}
