/** BuildCoordinator: the wave build loop and the Phase 0 bootstrap. */

import { resetAntigravityBuild } from "./antigravity-build.js";
import { builtAppState } from "@ef-harness/shared-contracts";
import { META_APP_STATE } from "../bootstrap/snapshot-sections.js";
import { readBuildCrew } from "./build-crew.js";
import { stackOverviewOf } from "./stack-overview.js";
import { execGit } from "./git-exec.js";
import os from "node:os";
import path from "node:path";
import { repoProfile } from "@ef-harness/brownfield";
import { ThreePoolCapacityScheduler } from "@ef-harness/governor";
import { agentSlotsFor, warmTierCBroker } from "@ef-harness/sandbox";
import {
  GitWorkspace,
  NodeCommandRunner,
  Phase0ExecutionController,
  createPhase0Stack,
  dependencyStoreRootOf,
  type Phase0RunResult,
} from "@ef-harness/planner";
import { RepoBaselineRunner } from "../brownfield/repo-baseline-runner.js";
import { providerRoute } from "../models/provider-relay.js";
import { META_NETWORK_ALLOWED, sandboxOf, setupIsolation } from "./host-sandbox.js";
import { ApprovalGateStore } from "../pipeline/approval-gate.js";
import type { PersistedPlanSnapshot } from "../pipeline/pipeline-orchestrator.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { fitStoredChecks } from "../pipeline/check-fitting.js";
import { installWaiting, prepareProject, readProjectConfig, renewJourneys, renewPlanDocuments, renewPlannedTables, renewStarter, renewAppFiles } from "./project-setup.js";
import type { BuildCoordinator, BuildRunOptions, BuildRunResult, FinalAuditSummary } from "./build-coordinator.js";
import {
  buildScheduleGraph,
  type PlannedTaskRow,
  projectDataDirOf,
  removeDirectoryWithRetry,
  toProjectKind,
  toTaskHoldReason,
} from "./build-coordinator-support.js";
import { wireSharedFiles } from "./merge-agent.js";
import { readLeftOut } from "./held-tasks.js";
import { preflightPorts } from "./build-coordinator.js";
import { claimBuildFolder, preflightBuild, recordStarterCommit, starterFilesPresent } from "./build-preflight.js";
import fs from "node:fs";
import { plannedWorkerModel } from "./build-swarm-signals.js";
import { repairPlanUnitChecks } from "./acceptance-checks.js";
import { repairAuditFindings } from "./audit-repair.js";
import { takeOutDroppedFeatures } from "./take-out.js";
import { behaviourReport, contractOnlyTasks, readFeatureJourneys, type BehaviourReport } from "./journey-check.js";
import { capReachedMessage, mergeRefusedMessage } from "./build-outcome.js";
import { closeSolvedNotes, markSetupTasksDone } from "./build-coordinator-records.js";

/** A build with no event for this long is reported as slow, and again each time it passes. */
const QUIET_BUILD_MS = 10 * 60_000;

/** Attempt refs whose feature has not landed stay. Everything else is residue from a landed feature. */
async function attemptRefsToKeep(
  repo: string,
  tasks: readonly PlannedTaskRow[],
  landedFeatureIds: ReadonlySet<string>,
): Promise<Set<string>> {
  const keep = new Set<string>();
  const listed = await execGit(["for-each-ref", "--format=%(refname:short)", "refs/heads/harness/t"], { cwd: repo });
  if (listed.status !== 0) return keep;
  const taskById = new Map(tasks.map((task) => [task.taskId, task]));
  for (const name of listed.stdout.split(/\r?\n/)) {
    if (name.length === 0) continue;
    const taskId = name.split("/")[2];
    const task = taskId === undefined ? undefined : taskById.get(taskId);
    if (!task || !landedFeatureIds.has(task.featureId)) keep.add(name);
  }
  return keep;
}

export async function executeBuildLoop(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  options: BuildRunOptions,
): Promise<BuildRunResult> {
  await preflightBuild(runtime.workspaceDir, preflightPorts(self, runtime, options));
  const releaseFolder = claimBuildFolder(runtime.workspaceDir);
  try {
    return await runClaimedBuild(self, runtime, options);
  } finally {
    // Landing, repair and the last checks open sandboxes after the coding wave has closed its own.
    self.disposeCheckSandboxes();
    releaseFolder();
  }
}

async function runClaimedBuild(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  options: BuildRunOptions,
): Promise<BuildRunResult> {
  resetAntigravityBuild(self);
  // Asked beside the next steps. A failure is reported by the first command that needs the answer.
  void sandboxOf(self).catch(() => undefined);
  warmTierCBroker();
  const probe = await self.probeRuntime(options.binaryPath, runtime, {
    ...(options.preferredRuntime !== undefined
      ? { preferredRuntime: options.preferredRuntime }
      : {}),
    ...(options.geminiOptIn !== undefined ? { geminiOptIn: options.geminiOptIn } : {}),
  });
  const acceptedTaskIds: string[] = [];
  const failedTaskIds: string[] = [];
  const heldTaskIds = new Set<string>();
  const integrationCommits: Record<string, string> = {};
  /** Per task: the `harness/f/<feature>` tip its verified leaf was squashed onto. */
  const featureCommits: Record<string, string> = {};
  let gate0Result: Phase0RunResult | null = null;

  self.runOptions = options;
  self.failedMerges.clear();
  self.modelNote = null;
  self.retryAt = null;
  self.heldNotes.clear();
  self.requeued.clear();
  self.modelSubstitutes.clear();
  self.retryCandidates.clear();
  self.failureMemory.clear();
  self.journeyResults.clear();
  self.auditAnswers.clear();
  self.redProofs.clear();
  self.opts.projectRuntime.setPhase("building");

  // Before the first setup, so it too starts from the commits the user made since the last build.
  await self.ensureIntegrationBranch(runtime.workspaceDir);
  const projectData = projectDataDirOf(runtime);
  // Warm dependency pool sized to the agent slot cap. The startup sweep keeps accepted attempt branches still in the ledger.
  const git = new GitWorkspace(runtime.workspaceDir, path.join(projectData, "slots"), {
    storeRoot: dependencyStoreRootOf(projectData),
    capacity: currentAgentSlots,
  });
  git.sweepAttemptBranches(self.attemptBranches.names());
  // Attempt trees a crashed run renamed out of their slots but never deleted: handed to a detached removal.
  git.sweepLeftoverRemovals();

  const planSnapshot = self.opts.pipelineOrchestrator.readPlanSnapshot(runtime.stateDb);
  // Auto-repair any legacy bare-function unit checks (B1) before Phase 0 or task verification runs.
  try {
    repairPlanUnitChecks(runtime.stateDb);
    fitStoredChecks(runtime.stateDb);
  } catch {
    // Best-effort repair; do not abort build loop on read-only or minimal test DBs.
  }
  if (!options.skipPhase0) {
    self.step = "first_setup";
    gate0Result = await self.runPhase0IfNeeded(runtime, planSnapshot);
    if (gate0Result && gate0Result.status !== "gate0_pass") {
      const result: BuildRunResult = {
        status: "failed",
        runtimeMode: probe.activeRuntime,
        fallbackActive: probe.fallbackActive,
        acceptedTaskIds,
        failedTaskIds,
        heldTaskIds: [...heldTaskIds],
        integrationCommits,
        gate0Result,
        finalAudit: {
          ran: false,
          runId: null,
          reason: "completion wave did not run: phase 0 did not pass",
        },
        message: `Phase 0 did not pass (${gate0Result.status}).`,
      };
      self.lastRunResult = result;
      return result;
    }
    if (!repoProfile.isExistingRepo(repoProfile.readRepoProfile(runtime.stateDb))) {
      if (await renewPlannedTables(runtime.workspaceDir)) self.emit([{ type: "build.task_debug", payload: { plannedTables: "renewed" } }]);
      if (await renewStarter(runtime.workspaceDir)) self.emit([{ type: "build.task_debug", payload: { router: "added" } }]);
      if (await renewAppFiles(runtime.workspaceDir)) self.emit([{ type: "build.task_debug", payload: { appFiles: "written" } }]);
      const planned = self.loadWaveTasks(runtime.stateDb).map((task) => task.featureId);
      if (await renewJourneys(runtime.workspaceDir, planned)) self.emit([{ type: "build.task_debug", payload: { journeys: "renewed" } }]);
      if (await renewPlanDocuments(runtime.workspaceDir)) self.emit([{ type: "build.task_debug", payload: { planDocuments: "renewed" } }]);
    }
  }

  self.crew = readBuildCrew(self.opts.getBroker?.());
  await self.ensureIntegrationBranch(runtime.workspaceDir);
  // What the plan dropped and an earlier build made goes before anything new is built on it.
  const takenOut = !options.skipPhase0 && (await takeOutDroppedFeatures(self, runtime, git, planSnapshot));
  const governor = await ThreePoolCapacityScheduler.create({
    totalRamGb: self.totalRamGb,
    dagDisjointWidth: self.crew.maxAgents ?? 4,
  });
  const maxRetries = Math.max(0, options.maxRetriesPerTask ?? 2);
  const retryCounts = new Map<string, number>();
  const inFlightFailures = new Set<string>();
  /** (task, blockers) pairs already announced as blocked in this run, so each block is reported once. */
  const announcedBlocks = new Set<string>();
  const multiProjectBroker = self.opts.multiProjectBroker;
  multiProjectBroker?.registerProject(runtime.projectId, options.priorityClass ?? "background");

  const settle = (outcome: Awaited<ReturnType<BuildCoordinator["runSingleTask"]>>): void => {
    if (outcome.outcome === "accepted") {
      if (!acceptedTaskIds.includes(outcome.taskId)) acceptedTaskIds.push(outcome.taskId);
      // `integrationSha` from a leaf is the feature-branch tip; integration is recorded only
      // after the merge queue lands the feature.
      if (outcome.integrationSha) featureCommits[outcome.taskId] = outcome.integrationSha;
    } else if (outcome.outcome === "held") {
      heldTaskIds.add(outcome.taskId);
      parked.add(outcome.taskId);
    } else if (outcome.outcome !== "retry" || (retryCounts.get(outcome.taskId) ?? 0) > maxRetries) {
      inFlightFailures.add(outcome.taskId);
      if (!failedTaskIds.includes(outcome.taskId)) failedTaskIds.push(outcome.taskId);
    }
  };

  /** Coding agents at work now. A finished one is replaced at once, without waiting for the others. */
  const running = new Map<string, { readonly task: PlannedTaskRow; readonly done: ReturnType<BuildCoordinator["runSingleTask"]> }>();
  /** Tasks this run gave back as held: not offered again until the next run. */
  const parked = new Set<string>();
  const queued = new Set<string>();
  self.runningTasks = running;

  /** Why the allowed package install failed: the build pauses there instead of building on an app it cannot check. */
  let installFailure: string | null = null;
  self.step = "coding";
  try {
    while (!self.paused && !self.stopped) {
      installFailure = await prepareProject(self, runtime, git);
      if (installFailure !== null) break;
      // "Try again" or "Leave it out" pressed while building: what this run remembered about the task is dropped.
      for (const id of self.requeued) {
        parked.delete(id);
        inFlightFailures.delete(id);
        heldTaskIds.delete(id);
        retryCounts.delete(id);
        self.failureMemory.delete(id);
        const failed = failedTaskIds.indexOf(id);
        if (failed >= 0) failedTaskIds.splice(failed, 1);
      }
      self.requeued.clear();
      const allTasks = self.loadWaveTasks(runtime.stateDb);
      const activeHolds = self.loadActiveHolds(runtime.stateDb);
      for (const heldId of activeHolds) heldTaskIds.add(heldId);

      const completedIds = allTasks
        .filter((t) => t.state === "ACCEPTED" || t.state === "MERGED_TO_FEATURE")
        .map((t) => t.taskId);
      for (const id of completedIds) {
        if (!acceptedTaskIds.includes(id)) acceptedTaskIds.push(id);
      }

      const pendingTasks = allTasks.filter(
        (t) =>
          t.state !== "ACCEPTED" &&
          t.state !== "MERGED_TO_FEATURE" &&
          !inFlightFailures.has(t.taskId),
      );
      if (pendingTasks.length === 0 && running.size === 0) break;

      const runnable = pendingTasks.filter((t) => !activeHolds.has(t.taskId) && !running.has(t.taskId) && !parked.has(t.taskId));
      if (runnable.length === 0 && running.size === 0) break;

      const baseCommitSha = git.head("harness/integration");
      const graph = buildScheduleGraph(allTasks, baseCommitSha);
      const heldRecords = [...new Set([...activeHolds, ...running.keys(), ...parked])].map((taskId) => ({
        taskId,
        reason: toTaskHoldReason("user_pause"),
        source: "state.db",
        createdAtMs: self.now(),
      }));
      const admissions = self.scheduler.scheduleReadyWave(graph, options.preset ?? "balanced", {
        hardwarePoolCap: governor.warmExecutionCap,
        worktreeSlotCap: governor.warmExecutionCap,
        governorPressure: governor.currentPressure(),
        completedTaskIds: completedIds,
        holds: heldRecords,
        nowMs: self.now(),
      });

      const runnableMap = new Map(allTasks.map((t) => [t.taskId, t] as const));
      const waveTasks = admissions
        .map((a) => runnableMap.get(a.taskId))
        .filter((t): t is PlannedTaskRow =>
          Boolean(t && !activeHolds.has(t.taskId) && !inFlightFailures.has(t.taskId) && !running.has(t.taskId) && !parked.has(t.taskId)),
        );

      // A task whose dependencies are not complete is blocked: the Reef shows it waiting on its first unmet
      // dependency. Each (task, blockers) pair is announced once per run.
      const doneIds = new Set(completedIds);
      const blockedTasks = pendingTasks.filter((t) => t.dependsOn.some((dep) => !doneIds.has(dep)));
      if (blockedTasks.length > 0) {
        const blockedKeyInfo = await self.readVaultKeyInMemory(runtime);
        for (const task of blockedTasks) {
          const blockedBy = task.dependsOn.filter((dep) => !doneIds.has(dep));
          const key = `${task.taskId}:${blockedBy.join(",")}`;
          if (announcedBlocks.has(key)) continue;
          announcedBlocks.add(key);
          self.emit([
            {
              type: "build.task_blocked",
              payload: {
                taskId: task.taskId,
                title: task.title,
                blockedBy,
                model: plannedWorkerModel(blockedKeyInfo, task, 1),
              },
            },
          ]);
        }
      }

      // Two agents never work on the same files at once — compare against running tasks AND tasks already picked in this round (B8).
      // The scheduler's picks come first; it offers one task per feature, so every other ready task follows. The free
      // agent slots and the file overlap below decide how many of them start.
      const ready = self.fallbackReadyTasks(runnable, new Set(completedIds));
      const candidates = [...waveTasks, ...ready.filter((task) => !waveTasks.some((picked) => picked.taskId === task.taskId))];
      const selected: PlannedTaskRow[] = [];
      for (const task of candidates) {
        const clashesRunning = [...running.values()].some((other) => scopesOverlap(task.writeScope, other.task.writeScope));
        if (clashesRunning) continue;
        const clashesSelected = selected.some((other) => scopesOverlap(task.writeScope, other.writeScope));
        if (clashesSelected) continue;
        selected.push(task);
      }
      if (selected.length === 0 && running.size === 0) break;

      const spendCheck = self.checkGlobalDailySpendCap(self.now());
      if (!spendCheck.allowed && selected.length > 0) {
        for (const task of selected) heldTaskIds.add(task.taskId);
        self.emit([
          {
            type: "build.task_debug",
            payload: {
              taskId: selected[0]!.taskId,
              reason: "global_daily_spend_cap_exceeded",
              spentMicroUsd: spendCheck.spentMicroUsd,
              capMicroUsd: spendCheck.capMicroUsd,
            },
          },
        ]);
        for (const task of selected) parked.add(task.taskId);
        if (running.size === 0) break;
        selected.length = 0;
      }

      const capCheck = self.checkProjectSpendCap(runtime);
      if (!capCheck.allowed && selected.length > 0) {
        self.emit([
          {
            type: "build.task_debug",
            payload: {
              taskId: selected[0]!.taskId,
              reason: "spending_cap_reached",
              spentMicroUsd: capCheck.spentMicroUsd,
              capMicroUsd: capCheck.capMicroUsd,
            },
          },
        ]);
        for (const task of selected) {
          heldTaskIds.add(task.taskId);
          parked.add(task.taskId);
        }
        if (running.size === 0) break;
        selected.length = 0;
      }

      multiProjectBroker?.reclaimExpiredGrants(self.now());
      const pacingBridge = self.getAllowancePacing(runtime.projectId);
      const keyInfo = await self.readVaultKeyInMemory(runtime);
      const pacingProvider = keyInfo?.provider ?? "openai";
      const pacingConnectionId = `conn-${pacingProvider}`;
      const pacingModelId = providerRoute(pacingProvider).model;

      const admittedTasks: Array<{
        readonly task: PlannedTaskRow;
        readonly grantId: string;
        readonly brokerGrantId?: string;
      }> = [];
      // Coding agents are capped by free RAM. Tasks past the cap stay ready for the next pass: they are queued, not held.
      // Free RAM is the ceiling; the developer's own number can only lower it.
      const agentSlots = Math.min(currentAgentSlots(), self.crew.maxAgents ?? Number.MAX_SAFE_INTEGER);
      const free = Math.max(running.size === 0 ? 1 : 0, agentSlots - running.size);
      const next = selected[free];
      if (next !== undefined && !queued.has(next.taskId)) {
        queued.add(next.taskId);
        self.emit([
          {
            type: "build.task_debug",
            payload: {
              taskId: next.taskId,
              reason: "queued_for_agent_slot",
              agentSlots,
              queued: selected.length - free,
            },
          },
        ]);
      }
      for (const task of selected.slice(0, free)) {
        const admission = await pacingBridge.gateSchedulerAdmission({
          governor,
          connectionId: pacingConnectionId,
          provider: pacingProvider,
          modelId: pacingModelId,
          taskId: task.taskId,
        });
        if (!admission.allowed || !admission.grantId) {
          heldTaskIds.add(task.taskId);
          self.emit([
            {
              type: "build.task_debug",
              payload: {
                taskId: task.taskId,
                reason: admission.reason ?? "allowance_pacing_throttled",
                pacingState: admission.pacingState,
                thinkingCap: governor.thinkingCap(),
              },
            },
          ]);
        } else {
          let brokerGrantId: string | undefined;
          if (multiProjectBroker) {
            try {
              const grantResult = multiProjectBroker.requestBudgetGrant(
                {
                  grantId: admission.grantId,
                  projectId: runtime.projectId,
                  connectionId: pacingConnectionId,
                  currency: "micro_usd",
                  requestedAmount: 100_000,
                  nowMs: self.now(),
                },
                options.priorityClass,
              );
              if (grantResult.grantedAmount <= 0) {
                heldTaskIds.add(task.taskId);
                self.emit([
                  {
                    type: "build.task_debug",
                    payload: {
                      taskId: task.taskId,
                      reason: "broker_grant_exhausted",
                    },
                  },
                ]);
                await pacingBridge.completeGrant({ connectionId: pacingConnectionId, grantId: admission.grantId, modelId: pacingModelId, tokensIn: 0, tokensOut: 0 }).catch(() => undefined);
                continue;
              }
              brokerGrantId = grantResult.grantId;
            } catch {
              heldTaskIds.add(task.taskId);
              self.emit([
                {
                  type: "build.task_debug",
                  payload: {
                    taskId: task.taskId,
                    reason: "broker_grant_denied",
                  },
                },
              ]);
              await pacingBridge.completeGrant({ connectionId: pacingConnectionId, grantId: admission.grantId, modelId: pacingModelId, tokensIn: 0, tokensOut: 0 }).catch(() => undefined);
              continue;
            }
          }
          // A task refused a place earlier and given one now is no longer waiting.
          heldTaskIds.delete(task.taskId);
          admittedTasks.push({
            task,
            grantId: admission.grantId,
            ...(brokerGrantId !== undefined ? { brokerGrantId } : {}),
          });
        }
      }

      if (admittedTasks.length === 0 && running.size === 0) {
        break;
      }

      // A refusal closes the thinking pool. Every task already given a place must still get in, or they all wait for ever.
      if (running.size + admittedTasks.length > 0) governor.setThinkingBounds({ providerPacingCap: running.size + admittedTasks.length });

      if (admittedTasks.length > 0) {
        self.liveCapacity = {
          executionCap: governor.warmExecutionCap,
          thinkingCap: governor.thinkingCap(),
          pressure: governor.currentPressure(),
        };
        self.emit([
          {
            type: "build.wave_scheduled",
            payload: {
              waveTaskIds: admittedTasks.map((entry) => entry.task.taskId),
              executionCap: governor.warmExecutionCap,
              thinkingCap: governor.thinkingCap(),
              pressure: governor.currentPressure(),
            },
          },
        ]);
      }

      for (const { task, grantId, brokerGrantId } of admittedTasks) {
        const done = (async () => {
          try {
            return await self.runSingleTask(runtime, git, governor, probe, task, options, retryCounts);
          } finally {
            if (multiProjectBroker && brokerGrantId) {
              try {
                multiProjectBroker.closeGrant(brokerGrantId, 1_500, self.now());
              } catch {
                // Best-effort grant closure when the task ends.
              }
            }
            await pacingBridge
              .completeGrant({
                connectionId: pacingConnectionId,
                grantId,
                modelId: pacingModelId,
                tokensIn: 1_000,
                tokensOut: 500,
              })
              .catch(() => undefined);
          }
        })();
        running.set(task.taskId, { task, done });
      }

      // Tasks can be quiet for long. After a while with no event the person is told, so a stuck build does not look healthy.
      const quietCheck = setInterval(() => {
        const elapsedMs = Date.now() - self.lastEmitAt;
        if (elapsedMs >= QUIET_BUILD_MS) self.emit([{ type: "pipeline.stage", payload: { projectId: runtime.projectId, workItemId: runtime.workItemId, stage: "coding", status: "slow", elapsedMs } }]);
      }, 30_000);
      quietCheck.unref();
      const outcome = await Promise.race([...running.values()].map((entry) => entry.done)).finally(() => clearInterval(quietCheck));
      running.delete(outcome.taskId);
      settle(outcome);
    }
    // Paused or stopped: the agents still at work park themselves.
    for (const entry of [...running.values()]) settle(await entry.done);
    running.clear();
  } finally {
    // After an error, let the other agents end before their sandboxes are taken away.
    await Promise.allSettled([...running.values()].map((entry) => entry.done));
    await self.disposeAdapters();
    self.disposeCheckSandboxes();
  }

  // Feature boundary: accepted features are merged into harness/integration by the serialized
  // merge queue, never by the leaf integrator. `landed` is the only source of integration SHAs.
  // Complete features land even when an unrelated task failed; landAcceptedFeatures holds back the dependent ones.
  let unlandedFeatures: Record<string, string> = {};
  if (!self.paused && !self.stopped && acceptedTaskIds.length > 0) {
    const landing = await self.landAcceptedFeatures(
      runtime,
      git,
      self.loadWaveTasks(runtime.stateDb),
      acceptedTaskIds,
    );
    for (const [featureId, sha] of Object.entries(landing.landed)) {
      for (const task of self.loadWaveTasks(runtime.stateDb)) {
        if (task.featureId === featureId && acceptedTaskIds.includes(task.taskId)) {
          integrationCommits[task.taskId] = sha;
        }
      }
    }
    // Features never edit the menu or route list themselves; what they need there is added once they are all merged.
    // While the plan's own last task still has to put the app together, that task does it, with every feature in place.
    const lastTaskOpen = self.loadWaveTasks(runtime.stateDb).some((task) => task.taskId === "FI-APP" && !acceptedTaskIds.includes(task.taskId) && task.state !== "ACCEPTED" && task.state !== "MERGED_TO_FEATURE");
    const wired = lastTaskOpen ? null : await wireSharedFiles(self, runtime, git, planSnapshot.wiringNeeds ?? [], Object.keys(landing.landed));
    // The audit checks out the last integration commit, which is now the wired one.
    const last = Object.keys(integrationCommits).at(-1);
    // After a removal the features landed long ago: the newest commit is the one to judge.
    if ((wired !== null || takenOut) && last !== undefined) integrationCommits[last] = wired ?? git.head("harness/integration");
    unlandedFeatures = landing.refused;
    if (Object.keys(landing.refused).length > 0) {
      self.emit([
        {
          type: "build.feature_refused",
          payload: { featureId: null, refused: landing.refused, reason: "feature_not_landed" },
        },
      ]);
    }
    // A feature that landed no longer needs its attempt refs. A refused feature keeps its accepted branch.
    git.sweepAttemptBranches(
      await attemptRefsToKeep(git.repo, self.loadWaveTasks(runtime.stateDb), new Set(Object.keys(landing.landed))),
    );
  }

  let finalPhaseStatus: "completed" | "paused" | "stopped" | "failed" = self.stopped
    ? "stopped"
    : self.paused || installFailure !== null
      ? "paused"
      : failedTaskIds.length > 0 || Object.keys(unlandedFeatures).length > 0
        ? "failed"
        : "completed";

  // N9: "completed" means every planned task is done. Held or unstarted work makes it paused, with a count.
  const unfinishedTasks = self
    .loadWaveTasks(runtime.stateDb)
    .filter((t) => t.state !== "ACCEPTED" && t.state !== "MERGED_TO_FEATURE").length;
  const waitingTasks = Math.max(unfinishedTasks, heldTaskIds.size);
  // Work that is waiting on a person, a budget or a hold is not finished work.
  const heldBack = finalPhaseStatus === "completed" && (waitingTasks > 0 || heldTaskIds.size > 0);
  if (heldBack) finalPhaseStatus = "paused";

  // A landed task may have added a package.
  if (finalPhaseStatus === "completed") {
    installFailure = await prepareProject(self, runtime, git);
    if (installFailure !== null) finalPhaseStatus = "paused";
  }

  if (finalPhaseStatus === "completed") self.step = "final_check";
  let finalAudit: FinalAuditSummary =
    finalPhaseStatus === "completed"
      ? await self.completionAudit(
          runtime,
          git,
          integrationCommits,
          planSnapshot.projectKind,
          options,
        )
      : {
          ran: false,
          runId: null,
          reason: `completion wave did not run: build status is ${finalPhaseStatus}`,
        };

  if (finalPhaseStatus === "completed" && finalAudit.ran && (finalAudit.blockingFindingCount ?? 0) > 0) {
    finalAudit = await repairAuditFindings(self, runtime, git, { audit: finalAudit, integrationCommits, projectKind: planSnapshot.projectKind, options });
    await self.disposeAdapters();
    self.disposeCheckSandboxes();
    if (self.stopped) finalPhaseStatus = "stopped";
    else if (self.paused) finalPhaseStatus = "paused";
  }
  const behaviour =
    finalAudit.behaviour ??
    behaviourReport(readFeatureJourneys(runtime.stateDb), self.journeyResults, contractOnlyTasks(runtime.stateDb, self.loadWaveTasks(runtime.stateDb)));

  const blockingAuditFindings = finalAudit.blockingFindingCount ?? 0;
  if (finalPhaseStatus === "completed" && finalAudit.ran && blockingAuditFindings > 0) {
    finalPhaseStatus = "failed";
  }
  // A finished app that could not be checked is not finished: the build waits, and /build runs the check again.
  const finalCheckUnrun = finalPhaseStatus === "completed" && !finalAudit.ran;
  if (finalCheckUnrun) finalPhaseStatus = "paused";

  if (finalPhaseStatus === "completed") {
    new ApprovalGateStore(runtime.stateDb, self.now).markFirstBuildCompleted();
    self.opts.projectRuntime.setPhase("complete");
  } else if (finalPhaseStatus === "paused") {
    self.opts.projectRuntime.setPhase("paused");
  }

  const cap = self.checkProjectSpendCap(runtime);
  const capReached = finalPhaseStatus === "paused" && !cap.allowed;

  const summary: BuildRunResult = {
    status: finalPhaseStatus,
    runtimeMode: probe.activeRuntime,
    fallbackActive: probe.fallbackActive,
    acceptedTaskIds,
    failedTaskIds,
    heldTaskIds: [...heldTaskIds],
    integrationCommits,
    gate0Result,
    finalAudit,
    leftOutTaskIds: [...readLeftOut(runtime.stateDb)],
    behaviour,
    message:
      capReached
        ? capReachedMessage(cap.spentMicroUsd, cap.capMicroUsd)
        : finalPhaseStatus === "paused" && self.modelNote !== null
        ? `Build paused: ${self.modelNote}`
        : finalPhaseStatus === "completed"
        ? `Build completed (${acceptedTaskIds.length} accepted${leftOutNote(runtime.stateDb)}).${finalAudit.notChecked ? ` Not checked: ${finalAudit.notChecked.join(", ")}.` : ""}${untriedNote(behaviour)}${smallProblemsNote(finalAudit.smallProblems)}`
        : finalCheckUnrun
        ? `Build paused: the finished app could not be checked, so it is not marked finished. Say /build to run the check again. Reason: ${(finalAudit.reason ?? "unknown").replace(/^completion wave (?:failed|did not run): /, "").slice(0, 400)}`
        : finalPhaseStatus === "paused"
          ? installFailure !== null
            ? installFailure.startsWith("The packages could not be installed:")
              ? `Build paused. ${installFailure}`
              : `Build paused: the app's packages could not be installed. Check your internet connection, then resume. ${installFailure.slice(0, 600)}`
            : heldBack
            ? `Build paused: ${String(waitingTasks)} task${waitingTasks === 1 ? " is" : "s are"} still waiting (${self.checkGlobalDailySpendCap(self.now()).allowed ? "held back for now" : "today's spending limit is reached"}).`
            : "Build paused safely."
          : finalPhaseStatus === "stopped"
            ? "Build stopped cleanly."
            : blockingAuditFindings > 0
              ? `Build failed final audit (${blockingAuditFindings} unwaived critical/high finding(s)).`
              : failedTaskIds.length === 0 && Object.keys(unlandedFeatures).length > 0
              ? mergeRefusedMessage(unlandedFeatures)
              : `Build finished with ${failedTaskIds.length} failed task(s). Try each one again, or leave it out.`,
  };
  self.lastRunResult = summary;
  if (self.codingStartedAt !== null) {
    const elapsedMs = Math.max(0, self.now() - self.codingStartedAt);
    self.codingStartedAt = null;
    self.emit([
      {
        type: "pipeline.stage",
        payload: {
          projectId: runtime.projectId,
          workItemId: runtime.workItemId,
          stage: "coding",
          // A pause or a stop is what the person asked for, not a failure.
          status: finalPhaseStatus === "completed" ? "complete" : finalPhaseStatus === "failed" ? "failed" : "stopped",
          elapsedMs,
        },
      },
    ]);
  }
  // What the "Your app is ready" card needs. Stopped and paused builds are not ready for anything.
  const runConfig = readProjectConfig(git.repo);
  if (summary.status === "completed") closeSolvedNotes(runtime.stateDb, self.now());
  const ended = {
    ...summary,
    waitingTasks: heldBack ? waitingTasks : 0,
    finalCheckUnrun,
    readyToLand: (finalPhaseStatus === "completed" || finalPhaseStatus === "failed") && Object.keys(integrationCommits).length > 0,
    unlandedFeatures,
    // Packages were never allowed, so the app was not tried: the plugin offers to do that now.
    needsInstall: (finalPhaseStatus === "completed" || finalPhaseStatus === "failed") && installWaiting(runtime),
    hasRunCommand: Boolean(runConfig?.dev ?? runConfig?.start),
    ...(runConfig?.start ? { useCommand: runConfig.start } : {}),
    totalSpentUsd: totalSpentUsd(self),
  };
  if (ended.readyToLand) runtime.stateDb.setMeta(META_APP_STATE, builtAppState(ended));
  self.emit([{ type: "build.completed", payload: ended }]);
  return summary;
}

/** The features nobody used on the finished app, by name. */
function untriedNote(behaviour: BehaviourReport): string {
  const titles = behaviour.notTested.map((feature) => feature.title);
  if (titles.length === 0) return "";
  return ` Not tried: ${titles.slice(0, 12).join(", ")}${titles.length > 12 ? `, and ${String(titles.length - 12)} more` : ""}.`;
}

function leftOutNote(db: ActiveProjectRuntime["stateDb"]): string {
  const count = readLeftOut(db).size;
  return count === 0 ? "" : `, ${String(count)} left out`;
}

/** The project's spend so far, or null when the gateway cannot say. */
function totalSpentUsd(self: BuildCoordinator): number | null {
  try {
    return self.opts.modelGateway.routingSummary().spentMicroUsd / 1_000_000;
  } catch {
    return null;
  }
}

/** Whether two write scopes can name the same file. */
export function scopesOverlap(left: readonly string[], right: readonly string[]): boolean {
  const clean = (scope: string) => scope.replaceAll("\\", "/").replace(/^\.\//, "").replace(/[*?{[].*$/, "").replace(/\/+$/, "");
  return left.some((a) =>
    right.some((b) => {
      const x = clean(a);
      const y = clean(b);
      return x === y || x === "" || y === "" || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
    }),
  );
}

export async function runPhase0IfNeeded(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  planSnapshot: PersistedPlanSnapshot,
): Promise<Phase0RunResult | null> {
  const dataDir = projectDataDirOf(runtime);
  if (runtime.stateDb.getMeta("phase0_gate0_status") === "gate0_pass") {
    const existing = repoProfile.isExistingRepo(repoProfile.readRepoProfile(runtime.stateDb));
    if (await starterFilesPresent(runtime.stateDb, runtime.workspaceDir, existing)) {
      markSetupTasksDone(runtime.stateDb);
      return null;
    }
    // The note says the setup passed, but its files are gone (N10): the controller redoes the lost tasks.
  }
  // Phase 0 must run with HEAD attached to `harness/integration`, and the harness must never
  // switch the developer's own checkout. An attached linked worktree gives both: a real branch
  // checkout outside the workspace, removed again when the gate finishes.
  const integrationWorktree = path.join(dataDir, "phase0-integration");
  removeDirectoryWithRetry(integrationWorktree);
  const added = await execGit(["-C", runtime.workspaceDir, "worktree", "add", "--force", integrationWorktree, "harness/integration"]);
  if (added.status !== 0) {
    const detail = (added.stderr || added.stdout || `exit code ${String(added.status)}`).trim();
    throw new Error(
      `Failed to create Phase 0 integration worktree at ${integrationWorktree}: ${detail}`,
    );
  }
  const phase0Root = integrationWorktree;
  const attached = (await execGit(["-C", phase0Root, "rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
  self.emit([{ type: "build.task_debug", payload: { phase0Worktree: { path: phase0Root, attached } } }]);
  const choice = await sandboxOf(self);
  // An existing repo runs the additive brownfield Phase 0 and its own scripts, never the scaffold.
  const profile = repoProfile.readRepoProfile(runtime.stateDb);
  const existingRepo = repoProfile.isExistingRepo(profile) ? profile : null;
  const { engine, notice } = setupIsolation(choice, runtime.stateDb.getMeta(META_NETWORK_ALLOWED) === "true");
  if (notice !== undefined) self.emit([{ type: "build.unguarded_setup", payload: { message: notice } }]);
  const commandRunner = existingRepo
    ? new NodeCommandRunner(engine ?? {})
    : null;
  const stack = await createPhase0Stack({
    root: phase0Root,
    statePath: path.join(dataDir, "phase0-state.json"),
    slotsRoot: path.join(dataDir, "phase0-slots"),
    initRepo: false,
    baseline:
      existingRepo && commandRunner
        ? new RepoBaselineRunner({ commands: commandRunner, profile: existingRepo })
        : null,
    now: self.now,
    stackOverview: stackOverviewOf(runtime.stateDb, runtime.title, planSnapshot.projectKind ?? ""),
    ...(engine === undefined ? {} : { engine }),
  });
  try {
    const controller: Phase0ExecutionController = stack.controller;
    const result = await controller.run({
      projectId: runtime.projectId,
      projectKind: existingRepo ? "brownfield" : toProjectKind(planSnapshot.projectKind),
    });
    runtime.stateDb.setMeta("phase0_gate0_status", result.status);
    if (result.status === "gate0_pass") {
      await recordStarterCommit(runtime.stateDb, runtime.workspaceDir);
      markSetupTasksDone(runtime.stateDb);
    }
    self.emit([
      {
        type: "build.phase0",
        payload: { status: result.status, wave1Unlocked: result.wave1Unlocked },
      },
    ]);
    return result;
  } finally {
    commandRunner?.close();
    await stack.dispose();
    if (added.status === 0) {
      await execGit(["-C", runtime.workspaceDir, "worktree", "remove", "--force", integrationWorktree], { cwd: runtime.workspaceDir });
      await execGit(["-C", runtime.workspaceDir, "worktree", "prune"], { cwd: runtime.workspaceDir });
    }
  }
}

/** Coding-agent slots this host can run now: free RAM above the reserve, divided by the per-agent budget. */
function currentAgentSlots(): number {
  const reserveRamMb = agentReserveRamMb();
  return agentSlotsFor({
    freeRamMb: Math.floor(os.freemem() / (1024 * 1024)),
    ...(reserveRamMb === undefined ? {} : { reserveRamMb }),
  });
}

/** RAM kept free for the OS and editor before agents are admitted. Override with EF_HARNESS_AGENT_RESERVE_MB. */
function agentReserveRamMb(): number | undefined {
  const raw = Number(process.env.EF_HARNESS_AGENT_RESERVE_MB);
  return Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

/** The small problems the final check found, said once, with what to do about them. */
export function smallProblemsNote(problems: readonly string[] | undefined): string {
  if (problems === undefined || problems.length === 0) return "";
  const short = (text: string): string => (text.length > 240 ? `${text.slice(0, 237)}...` : text);
  return ` Small problems found and not fixed: ${problems.map((text, index) => `${String(index + 1)}) ${short(text)}`).join(" ")} Tell me in the chat which ones to fix.`;
}
