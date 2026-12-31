/** BuildCoordinator: one task attempt, from brief to verified candidate. */

import { antigravityBuild, antigravityChosenForWorkers, antigravityFollowUp, readAntigravityConversation, refuseAntigravity, saveAntigravityConversation } from "./antigravity-build.js";
import { CliTurnError } from "../connections/cli-structured-turn.js";
import { readConnectionRouting } from "../connections/routing-settings.js";
import type { ForeignRuntimeKey } from "./foreign-runtime-registry.js";
import { testFileOf } from "@ef-harness/planner";
import { repoProfile } from "@ef-harness/brownfield";
import { decideRetryRecovery } from "./retry-recovery.js";
import { dropFailingOwnTest, mayDropOwnTest, takeOutOfCommit } from "./test-reminder.js";
import { crashOf } from "./build-coordinator-verify.js";
import { checkoutForChecks, META_PACKAGE_INSTALL } from "./project-setup.js";
import { createBuildAuditRunner } from "./audit-blocking.js";
import { decisionSection } from "../pipeline/owner-answers.js";
import { stackOverviewOf } from "./stack-overview.js";
import { composeWithMergeAgent } from "./merge-agent.js";
import { grantedManifests } from "./dependency-grant.js";
import { alreadyFits } from "./already-fits.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  CompletenessGateRunner,
  type ChangedFile,
  type GateStaticAuditReport,
} from "@ef-harness/completeness-gate";
import { ThreePoolCapacityScheduler } from "@ef-harness/governor";
import type { broker as portabilityBroker } from "@ef-harness/portability";
import { GitWorkspace, parseTaskDetail, type SliceGraph } from "@ef-harness/planner";
import { opencode } from "@ef-harness/runtime-adapters";
import { brownfieldGateInput, brownfieldLeafAuditFields } from "../brownfield/brownfield-gate-input.js";
import { sha256Hex, verifierLeafAudit, type HintLadderPayload } from "@ef-harness/verifier";
import {
  resolveDeepSeekTaskPolicy,
  taskProfileForWorkerBand,
} from "../models/task-model-policy.js";
import { acp as runtimeAcp } from "@ef-harness/runtime-adapters";
import { dispatchForeignRuntimeAttempt } from "./foreign-runtime-registry.js";
import { codingEndpoint, runCodingWorker, recordReportedSpend } from "./coding-run.js";
import { taskModelOverride } from "./held-tasks.js";
import { connectionName, resolveCodingConnection } from "./coding-connection.js";
import { codingStop, pauseForModel, type CodingStop } from "./coding-failures.js";
import { execGit } from "./git-exec.js";
import { widenScope } from "./widen-scope.js";
import { briefSourceIds, holdReasonFor } from "./build-swarm-signals.js";
import { workerRoleModel } from "./build-coordinator-runtime.js";
import {
  buildCheckCommand,
  collectAcceptancePlan,
  proveRedBeforeGreen,
  type AcceptanceCheckSpec,
  type AcceptancePlan,
} from "./acceptance-checks.js";
import { journeyForWorker } from "./journey-check.js";
import { fixesForWorker } from "../pipeline/plan-walk.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import type { BuildCoordinator, BuildRunOptions, RuntimeProbeRecord } from "./build-coordinator.js";
import {
  assertAttemptContainment,
  buildScopeAcceptanceScript,
  normalizePosixRel,
  type PlannedTaskRow,
  projectDataDirOf,
  randomHex,
  readChangedWorkspaceFiles,
  readPorcelain,
  removeDirectoryWithRetry,
  sqlAll,
  sqlRun,
  taskBandForPlannedTask,
  toWorkerLevel,
  limitBrief,
  taskGoal,
} from "./build-coordinator-support.js";

/** Maps plan level labels (`Junior`, `Mid`, `Senior`, `Principal`) to settings keys (`L1`, `L2`, `L3`) (B6). */
export function normalizeCrewLevel(level: string): "L1" | "L2" | "L3" {
  const normalized = level.trim().toLowerCase();
  if (normalized === "l1" || normalized === "junior") return "L1";
  if (normalized === "l2" || normalized === "mid" || normalized === "middle") return "L2";
  if (normalized === "l3" || normalized === "senior" || normalized === "principal") return "L3";
  return "L2";
}

/** The model, effort and credentials one coding attempt runs on. */
export async function attemptConnection(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  attemptId: string,
  task: PlannedTaskRow,
  attemptNumber: number,
) {
  // The developer's choice for this task level wins, then the Workers model from EF settings, then the built-in policy.
  const chosen = self.crew.levels?.[normalizeCrewLevel(task.level)];
  // The model picked for this one task ("Try a stronger model") is over both.
  const override = taskModelOverride(runtime.stateDb, task.taskId);
  const picked = override ?? chosen?.model ?? workerRoleModel(self);
  const resolved = await resolveCodingConnection(self, runtime, picked);
  // A local server or a subscription takes its model from the connection, so this task's own choice goes there.
  const target =
    override !== undefined && !override.startsWith("opencode:") && (resolved.kind === "local" || resolved.kind === "subscription")
      ? { ...resolved, model: override }
      : resolved;
  const keyInfo = target.kind === "key" ? { provider: target.provider, apiKey: target.apiKey } : null;
  // The child only ever sees a per-attempt token; the vault key stays host-side in the relay.
  const attemptToken = crypto.randomBytes(16).toString("hex");
  self.attemptTokens.set(attemptId, attemptToken);
  const workerPolicy =
    keyInfo?.provider === "deepseek"
      ? resolveDeepSeekTaskPolicy(
          taskProfileForWorkerBand(taskBandForPlannedTask(task), attemptNumber),
        )
      : null;
  // An app model name means nothing to a provider's own API.
  const named = picked?.startsWith("opencode:") ? undefined : picked;
  let workerModel =
    target.kind === "key" ? (named ?? target.model ?? workerPolicy?.model) : target.kind === "none" ? picked : target.model;
  if (keyInfo && workerModel !== undefined) {
    workerModel = self.modelSubstitutes.get(`${keyInfo.provider}:${workerModel}`) ?? workerModel;
  }
  const baseWorkerEffort = chosen?.effort ?? workerPolicy?.reasoningEffort;
  // If a task failed its first attempt at low effort, step up to high on retry so complex tasks don't exhaust prematurely.
  const workerEffort =
    attemptNumber >= 2 && baseWorkerEffort === "low" ? "high" : baseWorkerEffort;
  const { baseConnection, connection, driver } = await codingEndpoint(self, runtime, target, {
    token: attemptToken,
    taskId: task.taskId,
    ...(workerModel !== undefined ? { model: workerModel } : {}),
    ...(workerEffort !== undefined ? { effort: workerEffort } : {}),
  });
  if (workerModel !== undefined || workerEffort !== undefined) {
    self.attemptPolicies.set(attemptToken, {
      model: workerModel ?? baseConnection.model,
      ...(workerEffort !== undefined ? { reasoningEffort: workerEffort } : {}),
    });
  }
  return { target, keyInfo, baseConnection, workerModel, workerEffort, connection, driver };
}

export async function runSingleTask(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  governor: ThreePoolCapacityScheduler,
  probe: RuntimeProbeRecord,
  task: PlannedTaskRow,
  options: BuildRunOptions,
  retryCounts: Map<string, number>,
): Promise<{
  readonly taskId: string;
  readonly outcome: "accepted" | "retry" | "failed" | "held";
  readonly integrationSha?: string;
}> {
  if (self.paused || self.stopped || self.loadActiveHolds(runtime.stateDb).has(task.taskId)) {
    self.emit([
      {
        type: "build.task_held",
        payload: { taskId: task.taskId, reason: holdReasonFor({ paused: self.paused, stopped: self.stopped }) },
      },
    ]);
    return { taskId: task.taskId, outcome: "held" };
  }
  if (task.writeScope.length === 0) {
    self.emit([
      {
        type: "build.task_failed",
        payload: { taskId: task.taskId, reason: "missing_write_scope" },
      },
    ]);
    return { taskId: task.taskId, outcome: "failed" };
  }

  // The retry budget is per run. The number is not: a restart or resume must not reuse a saved attempt's number.
  const tried = (retryCounts.get(task.taskId) ?? 0) + 1;
  retryCounts.set(task.taskId, tried);
  const saved = runtime.stateDb.writer.prepare("SELECT COALESCE(MAX(n), 0) AS n FROM attempts WHERE task = ?").get([task.taskId]) as { n?: unknown } | undefined;
  const attemptNumber = Math.max(tried, Number(saved?.n ?? 0) + 1);
  const attemptId = `att-${task.taskId}-${attemptNumber}-${randomHex(3)}`;
  await self.ensureFeatureBranch(git, task.featureId, git.head("harness/integration"));
  const base = await composeWithMergeAgent(self, runtime, git, {
    featureId: task.featureId,
    dependencyFeatureIds: self
      .loadWaveTasks(runtime.stateDb)
      .filter((other) => task.dependsOn.includes(other.taskId))
      .map((other) => other.featureId),
  });
  if (!base.ok) {
    // The merge agent stopped because the model did: the task waits.
    if (self.paused || self.stopped) return { taskId: task.taskId, outcome: "held" };
    self.emit([
      { type: "build.task_failed", payload: { taskId: task.taskId, reason: "dependency_merge_conflict", conflictWith: base.conflictWith } },
    ]);
    return { taskId: task.taskId, outcome: "failed" };
  }
  const baseCommitSha = base.sha;
  const branchName = `harness/t/${task.taskId}/${attemptId}`;
  // Antigravity's conversation names its files by path, so its tries of one task use one folder.
  const slotName = probe.activeRuntime === "antigravity" ? `wt-${task.taskId}-agy` : `wt-${task.taskId}-${attemptId}`;

  await governor.admitThinking(task.taskId);
  const slotToken: portabilityBroker.SlotToken | null = self.opts.multiProjectBroker
    ? await self.opts.multiProjectBroker.acquireExecutionSlot({
        requestId: attemptId,
        projectId: runtime.projectId,
        priorityClass: options.priorityClass ?? "foreground",
        enqueuedAtMs: self.now(),
        executionRole: "worker",
        needsHeavyLane: false,
      }).catch((error: unknown) => {
        // Everything after this gives the thinking place back at the end; a refused slot must do it here.
        governor.releaseThinking(task.taskId);
        throw error;
      })
    : null;
  const configDir = path.join(projectDataDirOf(runtime), "opencode-configs", attemptId);
  let worktreePath = "";
  // Set only when this attempt is accepted: its branch then stays until the feature integrates.
  let keepBranch = false;
  let releaseMcp: (() => Promise<void>) | null = null;
  const adapterRef: { current: opencode.OpenCodeRuntimeAdapter | null } = { current: null };
  let sessionId: string | null = null;
  let spendStopped = false;
  /** The worker said it cannot do this task. Its half-done work is not judged as if it were finished. */
  let blockedBecause: string | null = null;
  let modelStop: CodingStop | null = null;
  let workerTimedOut = false;
  let workerOutcomeNote = "";
  self.upstreamFailure = null;

  try {
    git.branch(branchName, baseCommitSha);
    worktreePath = await git.checkout(branchName, slotName);
    const population = git.populationFor(worktreePath);
    // Only projects with a package manager can miss or fail here: a project with no lockfile has nothing to report.
    if (population !== null && population.manager !== null && population.method !== "pool-hit") {
      self.emit([
        {
          type: "build.task_debug",
          payload: {
            taskId: task.taskId,
            reason: population.method === "pool-miss" ? "dependency_pool_miss" : "dependency_population_none",
            detail: population.detail,
            populateMs: population.ms,
          },
        },
      ]);
    }
    // Create the directories the write scope names before the worker starts: opencode writes
    // relative to the worktree root, and with no src/ directory it put the file next to README.md,
    // outside the planned path, so every acceptance check then looked for a missing file.
    for (const scopeEntry of task.writeScope) {
      if (scopeEntry.includes("*")) continue;
      const absoluteScope = path.join(worktreePath, scopeEntry);
      const scopeDirectory =
        path.extname(absoluteScope) === "" ? absoluteScope : path.dirname(absoluteScope);
      try {
        fs.mkdirSync(scopeDirectory, { recursive: true });
      } catch {
        // An entry outside the worktree is rejected by the completeness gate, not here.
      }
    }

    // The try after a rejection starts from the rejected work and fixes it (S5); when that one is rejected too, the next
    // starts clean. A try that stopped as blocked left nothing to carry and does not count.
    const rejected = !self.carriedFiles.has(task.taskId) ? self.retryCandidates.get(task.taskId) : undefined;
    self.retryCandidates.delete(task.taskId);
    self.carriedFiles.delete(task.taskId);
    if (rejected !== undefined) {
      const carried = await putBack(worktreePath, rejected);
      if (carried.length > 0) self.carriedFiles.set(task.taskId, carried);
    }

    // Capture the main repository state before the turn so a write that escapes the attempt
    // worktree can be detected as a containment breach rather than silently ignored.
    const mainRepoBaseline = (await readPorcelain(runtime.workspaceDir)) ?? [];
    self.recordAttemptClaim(
      runtime.stateDb,
      task,
      attemptId,
      attemptNumber,
      probe.activeRuntime,
      worktreePath,
      baseCommitSha,
    );
    if (self.codingStartedAt === null) {
      self.codingStartedAt = self.now();
      self.emit([
        {
          type: "pipeline.stage",
          payload: {
            projectId: runtime.projectId,
            workItemId: runtime.workItemId,
            stage: "coding",
            status: "started",
            elapsedMs: 0,
          },
        },
      ]);
    }
    self.emit([
      { type: "build.task_started", payload: { taskId: task.taskId, attemptId, attemptNumber } },
    ]);

    const compiledBrief = self.compileNarrowBrief(
      runtime,
      task,
      attemptId,
      baseCommitSha,
      retryCounts.get(`${task.taskId}:hint`),
    );
    const explicitSpec = options.sealedChecksProvider
      ? await options.sealedChecksProvider({
          taskId: task.taskId,
          featureId: task.featureId,
          worktreePath,
        })
      : {};
    // Real checks come from `state.db`: visible `check` nodes reached through `verifies` edges and
    // sealed held-back cases from the feature's hidden pool. The file-existence acceptance script
    // exists only for a task that is explicitly smoke/phase0 scaffolding.
    const plan = self.resolveAcceptancePlan(runtime, task, explicitSpec.checks);
    const hasRealCheck =
      plan.checks.length > 0 ||
      explicitSpec.checkCommand !== undefined ||
      explicitSpec.passCondition !== undefined;
    const allowSmokeFallback = task.surface === "smoke";
    if (!hasRealCheck && !allowSmokeFallback) {
      self.emit([
        {
          type: "build.task_failed",
          payload: {
            taskId: task.taskId,
            attemptId,
            reason: "missing_required_checks",
            requirements: task.implementsRequirementIds,
            skipped: plan.skipped,
          },
        },
      ]);
      self.activeSessions.delete(attemptId);
      return { taskId: task.taskId, outcome: "failed" };
    }

    const firstSpec = plan.checks[0];
    const checkId = firstSpec?.checkId ?? explicitSpec.checkId ?? `chk-${task.taskId}-leaf`;
    const requirementId =
      firstSpec?.requirementId ??
      explicitSpec.requirementId ??
      task.implementsRequirementIds[0] ??
      `req-${task.taskId}`;
    const pinnedCommand =
      firstSpec !== undefined
        ? buildCheckCommand(firstSpec)
        : (explicitSpec.checkCommand ?? [
            process.execPath,
            "-e",
            buildScopeAcceptanceScript(task.writeScope),
          ]);

    const { target, keyInfo, baseConnection, workerModel, workerEffort, connection, driver } = await attemptConnection(self, runtime, attemptId, task, attemptNumber);
    sqlRun(runtime.stateDb, "UPDATE attempts SET model = ? WHERE id = ?", [workerModel ?? baseConnection.model, attemptId]);

    // The brief is the context this builder is handed before its first action. The swarm log records the
    // builder (with the model the attempt runs) and the slice it received from this event.
    self.emit([
      {
        type: "build.task_brief",
        payload: {
          taskId: task.taskId,
          title: task.title,
          attemptId,
          attemptNumber,
          model: workerModel ?? baseConnection.model,
          itemIds: briefSourceIds(task),
          briefChars: compiledBrief.length,
        },
      },
    ]);

    // One sandbox per attempt: it serves the leased `harness.run` tool, the red-before-green
    // proof, and candidate verification.
    const sandbox = await self.createCheckSandbox(runtime);
    const mcpLease = await runtimeAcp.openAttemptMcpLease({
      projectId: runtime.projectId,
      taskId: task.taskId,
      attemptId,
      epoch: attemptNumber,
      worktreePath,
      baseCommit: baseCommitSha,
      goal: taskGoal(task),
      writeScope: task.writeScope,
      tools: ["kb.get", "kb.search", "harness.run", "harness.read_result"],
      dependencies: runtimeAcp.createAttemptToolbox({
        stateDb: runtime.stateDb,
        projectId: runtime.projectId,
        taskId: task.taskId,
        attemptId,
        epoch: attemptNumber,
        worktreePath,
        engine: sandbox.engine,
        artifacts: sandbox.artifacts,
      }),
    });
    releaseMcp = () => mcpLease.close();
    // A real leased MCP endpoint per attempt: the old placeholder
    // (http://127.0.0.1:18081/mcp) accepted nothing, so a live runtime stalled attaching to it.
    const mcp: opencode.LeasedMcpAttachment = {
      url: mcpLease.url,
      bearerToken: mcpLease.bearerToken,
    };

    // A local or subscription model is reached by EF's own worker only. Antigravity is the other way round: it is
    // never one step of EF's worker, so it takes the whole task itself.
    const antigravity = target.kind === "subscription" && target.id === "antigravity";
    if (antigravity || (probe.activeRuntime !== "worker-loop" && probe.activeRuntime !== "antigravity" && target.kind !== "local" && target.kind !== "subscription")) {
      const foreignRuntime: ForeignRuntimeKey = antigravity ? "antigravity" : (probe.activeRuntime as ForeignRuntimeKey);
      const stopped = antigravity ? antigravityBuild(self).refused : null;
      if (stopped !== null) {
        return holdForModel(self, runtime, task.taskId, { reason: "antigravity_stopped", scope: "build", message: stopped });
      }
      if (probe.activeRuntime === "opencode") {
        fs.mkdirSync(configDir, { recursive: true });
      }
      let dispatched: Awaited<ReturnType<typeof dispatchForeignRuntimeAttempt>>;
      try {
        dispatched = await dispatchForeignRuntimeAttempt({
        runtime: foreignRuntime,
        ...(antigravity
          ? {
              antigravityOptIn: antigravityChosenForWorkers(self),
              antigravity: {
                conversation: readAntigravityConversation(runtime, task.taskId),
                followUp: antigravityFollowUp(self.retryFeedback.get(task.taskId), self.carriedFiles.get(task.taskId)),
                maxConcurrency: self.opts.getBroker() ? readConnectionRouting(self.opts.getBroker()!).connectionDefaults["cli:antigravity"]?.maxConcurrency : undefined,
                signal: AbortSignal.any([self.stopSignal(), antigravityBuild(self).abort.signal]),
                onConversation: (conversation: { readonly id: string; readonly model: string }) => saveAntigravityConversation(runtime, task.taskId, conversation),
                onToolStep: (model: string, name: string, args: Record<string, unknown>) =>
                  self.opts.onToolCall?.({ taskId: task.taskId, model, name, args }),
              },
            }
          : {}),
        attemptId,
        taskId: task.taskId,
        worktreePath,
        configDir,
        brief: compiledBrief,
        writeScope: task.writeScope,
        mustChecklist: [taskGoal(task), ...task.implementsRequirementIds],
        pinnedBaseCommitSha: baseCommitSha,
        connection,
        mcp,
        openCodeBinaryPath: probe.binaryPath,
        openCodeJobs: self.jobs,
        ...(options.geminiOptIn !== undefined ? { geminiOptIn: options.geminiOptIn } : {}),
        packageInstallAllowed: runtime.stateDb.getMeta(META_PACKAGE_INSTALL) === "allowed",
        onBilled: (spend) =>
          recordReportedSpend(runtime, { featureId: task.featureId, taskId: task.taskId, tool: foreignRuntime, model: connection.model, at: self.now() }, spend),
        onOpenCodeAdapter: (created) => {
          adapterRef.current = created;
          self.activeAdapters.add(created);
        },
        onPermissionRelay: (relay) => {
          self.permissionRelays.set(attemptId, relay);
        },
        onPermissionRequest: (card) => {
          self.emit([{ type: "build.permission_requested", payload: { ...card } }]);
        },
        onOpenCodeSession: (sid, mode, pid) => {
          sessionId = sid;
          self.notifyJobDegradation();
          self.activeSessions.set(attemptId, {
            sessionId: sid,
            taskId: task.taskId,
            attemptId,
            mode,
            status: "running",
            pid,
            worktreePath,
            branchName,
            adapter: adapterRef.current,
          });
          self.recordOpenCodeSessionId(runtime.stateDb, attemptId, sid, mode);
        },
        });
      } catch (error) {
        if (!antigravity) throw error;
        if (self.stopped || self.paused) {
          return { taskId: task.taskId, outcome: "held" };
        }
        const said = error instanceof Error ? error.message : String(error);
        const kind = error instanceof CliTurnError ? error.failureClass : null;
        // Google's quota or refusal ends it for this build: no retry, and the owner is told why.
        if (kind === "quota_exhausted" || kind === "account_refused" || kind === "auth_required" || kind === "binary_not_found") {
          refuseAntigravity(self, `EF stopped using Antigravity for this build. ${said}`);
        }
        const refused = antigravityBuild(self).refused;
        if (refused !== null) {
          return holdForModel(self, runtime, task.taskId, { reason: "antigravity_stopped", scope: "build", message: refused });
        }
        self.markAttemptOutcome(runtime.stateDb, task.taskId, attemptId, "CODING", "rejected", said);
        self.retryFeedback.set(task.taskId, said);
        self.emit([{ type: "build.task_failed", payload: { taskId: task.taskId, attemptId, reason: "worker_error", detail: said } }]);
        return { taskId: task.taskId, outcome: tried <= 1 ? "retry" : "failed" };
      }
      sessionId = dispatched.sessionId;

      if (adapterRef.current !== null && sessionId !== null) {
        const inspected = adapterRef.current.inspect(sessionId) as unknown as {
          readonly decisions?: readonly unknown[];
          readonly events?: readonly { readonly type?: string; readonly text?: string }[];
          readonly stderr?: string;
          readonly childEnv?: Readonly<Record<string, string>>;
        };
        const assistantText = (inspected.events ?? [])
          .filter((event) => event.type === "assistant_delta")
          .map((event) => event.text ?? "")
          .join("");
        self.emit([
          {
            type: "build.task_debug",
            payload: {
              taskId: task.taskId,
              attemptId,
              decisions: (inspected.decisions ?? []).length,
              events: (inspected.events ?? []).length,
              assistant: assistantText.slice(0, 400),
              stderr: (inspected.stderr ?? "").slice(-400),
            },
          },
        ]);

        if (options.taskExecutor) {
          await options.taskExecutor({
            taskId: task.taskId,
            featureId: task.featureId,
            attemptId,
            worktreePath,
            brief: compiledBrief,
            writeScope: task.writeScope,
            baseCommitSha,
            runtimeMode: foreignRuntime,
            sessionId,
            ...(inspected.childEnv !== undefined ? { childEnv: inspected.childEnv } : {}),
          });
        }
      } else if (options.taskExecutor) {
        await options.taskExecutor({
          taskId: task.taskId,
          featureId: task.featureId,
          attemptId,
          worktreePath,
          brief: compiledBrief,
          writeScope: task.writeScope,
          baseCommitSha,
          runtimeMode: foreignRuntime,
          sessionId,
        });
      }

      // Containment is asserted after every write path, including the injected test executor:
      // a write that escapes the attempt worktree into the main repository must fail the attempt
      // no matter which seam produced it.
      const containment = await assertAttemptContainment({
        worktreePath,
        mainRepoPath: runtime.workspaceDir,
        mainRepoBaseline,
        writeScope: task.writeScope,
      });
      if (containment !== null) {
        self.emit([
          {
            type: "build.task_failed",
            payload: {
              taskId: task.taskId,
              attemptId,
              reason: containment.reason,
              ...containment.detail,
            },
          },
        ]);
        self.activeSessions.delete(attemptId);
        return { taskId: task.taskId, outcome: "failed" };
      }
    } else {
      const worker = options.fallbackWorker ?? self.opts.fallbackWorker;

      if (options.taskExecutor) {
        await options.taskExecutor({
          taskId: task.taskId,
          featureId: task.featureId,
          attemptId,
          worktreePath,
          brief: compiledBrief,
          writeScope: task.writeScope,
          baseCommitSha,
          runtimeMode: "worker-loop",
          sessionId: null,
        });
      } else if (worker) {
        const fallbackRes = await worker.executeTask({
          taskId: task.taskId,
          featureId: task.featureId,
          attemptId,
          worktreePath,
          brief: compiledBrief,
          writeScope: task.writeScope,
          baseCommitSha,
          runtimeMode: "worker-loop",
          sessionId: null,
        });
        if (!fallbackRes.ok) {
          self.markAttemptOutcome(
            runtime.stateDb,
            task.taskId,
            attemptId,
            "CODING",
            "rejected",
            fallbackRes.summary,
          );
          self.retryFeedback.set(task.taskId, fallbackRes.summary);
          return { taskId: task.taskId, outcome: "retry" };
        }
      } else {
        if (target.kind === "none") {
          pauseForModel(self, runtime, target.reason);
          self.emit([{ type: "build.task_held", payload: { taskId: task.taskId, reason: "no_ai_connection", message: target.reason } }]);
          return { taskId: task.taskId, outcome: "held" };
        }
        const run = await runCodingWorker(self, runtime, driver, task.title, {
          git,
          sandboxEngine: sandbox.engine,
          sandboxArtifacts: sandbox.artifacts,
          worktreePath,
          taskId: task.taskId,
          featureId: task.featureId,
          attemptId,
          attemptNumber,
          epoch: attemptNumber,
          baseCommitSha,
          title: task.title,
          brief: compiledBrief,
          writeScope: task.writeScope,
          requirements: task.implementsRequirementIds,
          level: task.level,
          ...(workerEffort !== undefined ? { reasoningEffort: workerEffort } : {}),
        });
        modelStop = run.stop;
        workerTimedOut = Boolean(run.timedOut);
        if (run.result) workerOutcomeNote = `${run.result.outcome}:${run.result.reason}`;
        spendStopped = run.result?.outcome === "budget_exhausted";
        if (run.result?.outcome === "blocked") blockedBecause = run.result.reason.trim() || "it gave no reason";
      }
    }

    if (modelStop) return holdForModel(self, runtime, task.taskId, modelStop);

    if (self.paused || self.stopped || self.loadActiveHolds(runtime.stateDb).has(task.taskId)) {
      self.emit([
        {
          type: "build.task_held",
          payload: { taskId: task.taskId, reason: holdReasonFor({ paused: self.paused, stopped: self.stopped }) },
        },
      ]);
      git.commitAll(worktreePath, `WIP checkpoint ${task.taskId} (${attemptId})`);
      return { taskId: task.taskId, outcome: "held" };
    }

    if (spendStopped) {
      self.emit([{ type: "build.task_held", payload: { taskId: task.taskId, reason: "spending_cap_reached" } }]);
      git.commitAll(worktreePath, `WIP checkpoint ${task.taskId} (${attemptId})`);
      return { taskId: task.taskId, outcome: "held" };
    }

    if (blockedBecause !== null) {
      // Once more with its own words in the brief; a second time the person decides (stronger model, retry, leave out).
      const again = !self.blockedOnce.has(task.taskId);
      self.blockedOnce.add(task.taskId);
      const more = again
        ? await widenScope({ db: runtime.stateDb, repo: runtime.workspaceDir, base: baseCommitSha, taskId: task.taskId, scope: task.writeScope, reason: blockedBecause })
        : [];
      if (more.length > 0) self.foundWhenBlocked.set(task.taskId, blockedBecause);
      const said = `The last worker stopped and said it was blocked: ${blockedBecause}${more.length > 0 ? ` You may now write ${more.join(", ")} too.` : ""}`;
      self.recordInboxFinding(runtime.stateDb, task.taskId, "The worker says it is blocked", said);
      self.markAttemptOutcome(runtime.stateDb, task.taskId, attemptId, "CODING", "rejected", said);
      self.retryFeedback.set(task.taskId, said);
      self.emit([{ type: "build.task_failed", payload: { taskId: task.taskId, attemptId, reason: "worker_blocked", detail: blockedBecause } }]);
      return { taskId: task.taskId, outcome: again ? "retry" : "failed" };
    }

    let candidateSha = git.commitAll(
      worktreePath,
      `feat(${task.featureId}): ${task.title}\n\nEF-Feature: ${task.featureId}\nEF-Task: ${task.taskId}`,
    );
    if (candidateSha === null || candidateSha === baseCommitSha) {
      // A coding agent that was refused by the provider changed nothing: that is not the task's failure.
      // EF's own worker reports its errors itself; only an outside coding agent needs what the relay saw.
      const refused: number | null = probe.activeRuntime !== "worker-loop" ? self.upstreamFailure : null;
      if (refused !== null) {
        const kind = refused === 429 ? "rate_limit" : refused === 402 ? "billing" : "auth";
        const stop = codingStop(null, Object.assign(new Error(`HTTP ${String(refused)}`), { kind }), {
          connection: connectionName(target),
          model: workerModel ?? baseConnection.model,
          taskTitle: task.title,
        });
        if (stop) return holdForModel(self, runtime, task.taskId, stop);
      }
      // Built before and opened again: the code can be there already, and then the checks say the task is done.
      const fit = await alreadyFits(self, runtime, git, sandbox, task, plan.checks, baseCommitSha);
      if (fit.kind === "fits") {
        self.updateTaskState(runtime.stateDb, task.taskId, "MERGED_TO_FEATURE", null, false);
        sqlRun(runtime.stateDb, "UPDATE attempts SET state = 'accepted', ended_at = ?, outcome = ? WHERE id = ?", [self.now(), `already_built:${fit.sha}`, attemptId]);
        self.emit([{ type: "build.task_accepted", payload: { taskId: task.taskId, attemptId, commitSha: fit.sha, featureSha: fit.sha, checkId, requirementId, alreadyBuilt: true } }]);
        self.activeSessions.delete(attemptId);
        return { taskId: task.taskId, outcome: "accepted" };
      }
      // An empty candidate diff must never reach the static audit as a pass.
      const emptyReason = workerTimedOut ? "task_wall_timeout" : "empty_candidate_diff";
      const outcomeSuffix = workerOutcomeNote ? ` (worker=${workerOutcomeNote})` : "";
      const emptyDetail = workerTimedOut
        ? `The previous attempt timed out before saving file changes${outcomeSuffix}. Implement the task directly with concise tool edits within your write scope.`
        : fit.kind === "no"
          ? `${fit.why}${outcomeSuffix}`
          : `Your previous attempt produced no file changes${outcomeSuffix}. Use write_new_file or edit tools directly within your write scope to implement the task.`;
      const canRetryEmpty = tried <= 1;
      self.markAttemptOutcome(
        runtime.stateDb,
        task.taskId,
        attemptId,
        canRetryEmpty ? "READY" : "EXHAUSTED",
        "rejected",
        emptyDetail,
      );
      if (canRetryEmpty) {
        self.retryFeedback.set(task.taskId, emptyDetail);
      }
      self.emit([
        {
          type: "build.task_failed",
          payload: { taskId: task.taskId, attemptId, reason: emptyReason, ...(fit.kind === "no" || workerTimedOut ? { detail: emptyDetail } : {}) },
        },
      ]);
      self.activeSessions.delete(attemptId);
      return { taskId: task.taskId, outcome: canRetryEmpty ? "retry" : "failed" };
    }

    let { workspaceFiles, changedFiles, diffText } = readChangedWorkspaceFiles(
      git,
      baseCommitSha,
      candidateSha,
      worktreePath,
    );
    self.emitCodedFiles(runtime, worktreePath, task.title, changedFiles);
    self.recordCandidateAndDiff(runtime.stateDb, task.taskId, attemptId, candidateSha, diffText);

    // Completeness Gate static audit on candidate diff.
    self.updateTaskState(runtime.stateDb, task.taskId, "STATIC_AUDIT", attemptId, true);
    const gateRunner: CompletenessGateRunner = createBuildAuditRunner();
    // A package.json EF itself added a package to is not the worker stepping outside its files.
    const granted = await grantedManifests(runtime.stateDb, git.repo, `${candidateSha}^`, candidateSha, [task.taskId]);
    const staticAuditReport: GateStaticAuditReport = gateRunner.runLeafStaticAudit(
      verifierLeafAudit({
        taskId: task.taskId,
        featureId: task.featureId,
        baseRef: baseCommitSha,
        candidateRef: candidateSha,
        writeScope: [...task.writeScope, ...granted],
        files: changedFiles,
        workspaceFiles,
        vaultSecrets: keyInfo ? [keyInfo.apiKey] : [],
        ...brownfieldLeafAuditFields(brownfieldGateInput(runtime)),
      }),
    );
    self.emit([
      {
        type: "build.task_audit",
        payload: {
          taskId: task.taskId,
          attemptId,
          passed: staticAuditReport.passed,
          findingsCount: staticAuditReport.findings.length,
        },
      },
    ]);

    // On the last attempt a fault that is only in the worker's own test does not fail the task: the test goes, and
    // the plan's checks judge the code.
    const ownTest = testFileOf(task.writeScope);
    const existing = repoProfile.isExistingRepo(repoProfile.readRepoProfile(runtime.stateDb));
    const mayDrop = !existing && mayDropOwnTest({ tried, maxRetries: Math.max(0, self.runOptions?.maxRetriesPerTask ?? 2), checks: plan.checks });
    const onlyTheTest = mayDrop && ownTest !== null && staticAuditReport.findings.every((finding) => finding.file === ownTest);
    if (!staticAuditReport.passed && onlyTheTest) {
      candidateSha = await takeOutOfCommit(worktreePath, ownTest, baseCommitSha);
      workspaceFiles = workspaceFiles.filter((file) => file.path !== ownTest);
      changedFiles = changedFiles.filter((file) => file.path !== ownTest);
      noteDroppedTest(self, runtime, task, attemptId, ownTest, staticAuditReport.findings.map((finding) => finding.message).join(" "));
    } else if (!staticAuditReport.passed) {
      const findingSummary = staticAuditReport.findings
        .map((f) => `${f.ruleId} ${f.file}:${String(f.line)} ${f.message}${f.remediation ? ` Fix: ${f.remediation}` : ""}`)
        .join("; ");
      self.recordInboxFinding(
        runtime.stateDb,
        task.taskId,
        "Completeness gate rejected candidate",
        findingSummary,
      );
      self.markAttemptOutcome(
        runtime.stateDb,
        task.taskId,
        attemptId,
        "CODING",
        "rejected",
        findingSummary,
      );
      retryCounts.set(`${task.taskId}:hint`, 1);
      const recovery = decideRetryRecovery({
        previous: self.failureMemory.get(task.taskId),
        stage: "completeness_gate",
        fingerprintKey: staticAuditReport.fingerprint || findingSummary,
        summary: findingSummary,
        changedFiles: changedFiles.map((f) => f.path),
      });
      self.failureMemory.set(task.taskId, recovery.memory);
      self.retryFeedback.set(task.taskId, recovery.feedback);
      self.carriedFiles.delete(task.taskId);
      if (recovery.action === "carry") {
        self.retryCandidates.set(task.taskId, candidateSha);
      } else {
        self.retryCandidates.delete(task.taskId);
      }
      self.emit([
        {
          type: "build.task_failed",
          payload: {
            taskId: task.taskId,
            attemptId,
            stage: "completeness_gate",
            findings: staticAuditReport.findings,
          },
        },
      ]);
      return { taskId: task.taskId, outcome: "retry" };
    }

    // Red-before-green: a candidate may only be accepted when the same check is genuinely red on
    // the untouched base commit. The base runs in its own immutable slot, which is always released.
    if (plan.checks.length > 0) {
      const verdict = await proveRedOnce(self, runtime, git, sandbox.runner, plan.checks, baseCommitSha, task.taskId, attemptId);
      if (!verdict.ok) {
        const detail = `${verdict.reason}: ${verdict.detail}`;
        self.recordInboxFinding(
          runtime.stateDb,
          task.taskId,
          "Red-before-green refused the check",
          detail,
        );
        self.markAttemptOutcome(
          runtime.stateDb,
          task.taskId,
          attemptId,
          "CODING",
          "rejected",
          detail,
        );
        self.emit([
          {
            type: "build.task_failed",
            payload: {
              taskId: task.taskId,
              attemptId,
              stage: "red_before_green",
              reason: verdict.reason,
              checkId: verdict.checkId,
              failure: verdict.failure,
              detail: verdict.detail,
              stubs: verdict.stubs,
            },
          },
        ]);
        // A check that is already green, or that fails without proving behavior, is a defect in the
        // check rather than in the worker: fail loudly instead of burning retries and tokens.
        return { taskId: task.taskId, outcome: "failed" };
      }
      self.emit([
        {
          type: "build.task_red_before_green",
          payload: { taskId: task.taskId, attemptId, checks: verdict.reds, stubs: verdict.stubs },
        },
      ]);
    } else {
      self.emit([
        {
          type: "build.task_red_before_green",
          payload: { taskId: task.taskId, attemptId, checks: [], smoke: true },
        },
      ]);
    }

    // Clean Verifier in isolated clean worktree slot + hint ladder.
    self.updateTaskState(runtime.stateDb, task.taskId, "CLEAN_VERIFY", attemptId, true);
    const verification = await self.verifyInCleanCheckout(
      runtime,
      git,
      governor,
      task,
      attemptId,
      worktreePath,
      candidateSha,
      plan,
      checkId,
      requirementId,
      pinnedCommand,
      workspaceFiles,
      changedFiles,
      keyInfo ? [keyInfo.apiKey] : [],
      sandbox,
      explicitSpec.passCondition,
    );

    self.emit([
      {
        type: "build.task_verified",
        payload: {
          taskId: task.taskId,
          attemptId,
          accepted: verification.accepted,
          requirementResolution: verification.requirementResolution,
        },
      },
    ]);

    if (!verification.accepted) {
      const ladderSummary = self.buildHintLadderFeedback(
        verification.sealedHintLadder,
        attemptNumber,
      );
      self.markAttemptOutcome(
        runtime.stateDb,
        task.taskId,
        attemptId,
        "CODING",
        "rejected",
        ladderSummary || verification.workerFacing.summary,
      );
      retryCounts.set(`${task.taskId}:hint`, attemptNumber);
      // Only what the worker is allowed to see: the hint ladder or the worker-facing summary, never a sealed case.
      const verifyFeedback = [
        ladderSummary,
        verification.workerFacing.summary,
        ...verification.workerFacing.checks.filter((c) => c.status !== "pass").map((c) => `${c.checkId}: ${c.message}`),
        ...verification.workerFacing.messages,
        ...(self.typeErrors.has(attemptId) ? [`Errors in the code:\n${self.typeErrors.get(attemptId)}`] : []),
      ]
        .filter(Boolean)
        .join("\n");
      const verifyKey = verification.workerFacing.checks
        .filter((c) => c.status !== "pass")
        .map((c) => `${c.checkId}:${c.status}:${c.message.slice(0, 80)}`)
        .join("|") || verifyFeedback;
      const recovery = decideRetryRecovery({
        previous: self.failureMemory.get(task.taskId),
        stage: "clean_verify",
        fingerprintKey: verifyKey,
        summary: verifyFeedback,
        changedFiles: changedFiles.map((f) => f.path),
      });
      self.failureMemory.set(task.taskId, recovery.memory);
      self.retryFeedback.set(task.taskId, recovery.feedback);
      self.carriedFiles.delete(task.taskId);
      if (recovery.action === "carry") {
        self.retryCandidates.set(task.taskId, candidateSha);
      } else {
        self.retryCandidates.delete(task.taskId);
      }
      return { taskId: task.taskId, outcome: "retry" };
    }

    const dropped = await dropFailingOwnTest({ engine: sandbox.engine, attemptId, featureId: task.featureId, worktreePath, writeScope: task.writeScope, baseSha: baseCommitSha, drop: mayDrop });
    if (dropped !== null && dropped.commitSha === null) {
      // Not the last try, or nothing but the file's presence was checked: the test still counts.
      const said = `Your test file ${dropped.file} fails. Fix the test or the code.\n${dropped.output}`;
      self.markAttemptOutcome(runtime.stateDb, task.taskId, attemptId, "CODING", "rejected", said);
      const recovery = decideRetryRecovery({
        previous: self.failureMemory.get(task.taskId),
        stage: "own_test_fails",
        fingerprintKey: `${dropped.file}:${dropped.output.split(/\r?\n/).find((l) => /error|fail|assert/i.test(l)) ?? dropped.output.slice(0, 120)}`,
        summary: said,
        changedFiles: changedFiles.map((f) => f.path),
      });
      self.failureMemory.set(task.taskId, recovery.memory);
      self.retryFeedback.set(task.taskId, recovery.feedback);
      self.carriedFiles.delete(task.taskId);
      if (recovery.action === "carry") {
        self.retryCandidates.set(task.taskId, candidateSha);
      } else {
        self.retryCandidates.delete(task.taskId);
      }
      self.emit([{ type: "build.task_failed", payload: { taskId: task.taskId, attemptId, reason: "own_test_fails", detail: dropped.output } }]);
      return { taskId: task.taskId, outcome: "retry" };
    }
    if (dropped !== null) noteDroppedTest(self, runtime, task, attemptId, dropped.file, dropped.output);

    // Squash the verified leaf onto harness/f/<feature>. Integration is a separate, queued step.
    const screenBearing = plan.checks.some(
      (check) => check.surface === "browser" || check.kind === "ui",
    );
    // Leaves finishing together must not move the same feature branch at once.
    const integrating = self.integrationQueue.then(() =>
      self.integrateLeafCommit(
        runtime.workspaceDir,
        task,
        dropped?.commitSha ?? candidateSha,
        checkId,
        requirementId,
        dropped === null ? workspaceFiles : workspaceFiles.filter((file) => file.path !== dropped.file),
        { accepted: verification.accepted, screenBearing },
      ),
    );
    self.integrationQueue = integrating.then(
      () => undefined,
      () => undefined,
    );
    const integration = await integrating;

    if (integration.status === "blocked" || integration.commitSha === null) {
      const msg = `Integrator blocked ${task.taskId}: ${integration.failedConditions.join(",")}`;
      self.markAttemptOutcome(runtime.stateDb, task.taskId, attemptId, "CODING", "rejected", msg);
      return { taskId: task.taskId, outcome: "failed" };
    }

    const featureSha = integration.commitSha;
    self.updateTaskState(runtime.stateDb, task.taskId, "MERGED_TO_FEATURE", null, false);
    sqlRun(
      runtime.stateDb,
      "UPDATE attempts SET state = 'accepted', ended_at = ?, outcome = ? WHERE id = ?",
      [self.now(), `merged_to_feature:${featureSha}`, attemptId],
    );
    self.emit([
      {
        type: "build.task_accepted",
        payload: {
          taskId: task.taskId,
          attemptId,
          commitSha: candidateSha,
          featureSha,
          checkId,
          requirementId,
        },
      },
    ]);
    keepBranch = true;
    if (probe.activeRuntime === "antigravity") saveAntigravityConversation(runtime, task.taskId, null);
    self.retryFeedback.delete(task.taskId);
    self.failureMemory.delete(task.taskId);
    self.attemptBranches.retain(task.featureId, branchName);
    return { taskId: task.taskId, outcome: "accepted", integrationSha: featureSha };
  } finally {
    // Retire the attempt credential so a finished attempt can never keep spending.
    const retiredToken = self.attemptTokens.get(attemptId);
    if (retiredToken) self.attemptPolicies.delete(retiredToken);
    self.attemptTokens.delete(attemptId);
    self.activeSessions.delete(attemptId);
    self.permissionRelays.delete(attemptId);
    if (adapterRef.current && sessionId) {
      try {
        await adapterRef.current.terminate(sessionId);
      } catch {
        // Ignore teardown error if process already exited.
      }
      await adapterRef.current.closeSession(sessionId).catch(() => undefined);
      self.activeAdapters.delete(adapterRef.current);
    }
    if (worktreePath) {
      try {
        git.removeSlot(worktreePath);
      } catch {
        // Worktree slot cleanup best-effort on stop.
      }
    }
    // The worktree goes first, so the branch is free to delete. A stale ref never blocks a later attempt: each attempt
    // has a new id and therefore a new branch name.
    if (!keepBranch) {
      try {
        git.dropBranch(branchName);
      } catch {
        // Best-effort ref cleanup.
      }
    }
    // The ACP child can still hold the config directory for a moment after terminate() on
    // Windows; a bare rmSync here threw EPERM and masked the task outcome.
    removeDirectoryWithRetry(configDir);
    if (releaseMcp !== null) {
      try {
        await releaseMcp();
      } catch {
        // The MCP lease is loopback-only; a failed close must not fail the task.
      }
    }
    slotToken?.release();
    governor.releaseThinking(task.taskId);
  }
}

/** Red-before-green on the base. A second attempt from the same files with the same checks already has the answer. */
export async function proveRedOnce(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  runner: Parameters<typeof proveRedBeforeGreen>[0]["runner"],
  checks: readonly AcceptanceCheckSpec[],
  baseCommitSha: string,
  taskId: string,
  attemptId: string,
): ReturnType<typeof proveRedBeforeGreen> {
  const baseFiles = (await execGit(["-C", runtime.workspaceDir, "rev-parse", `${baseCommitSha}^{tree}`])).stdout.trim();
  const proof = `${baseFiles}\n${JSON.stringify(checks)}`;
  const proven = baseFiles === "" ? undefined : self.redProofs.get(proof);
  if (proven !== undefined) return proven;
  const baseSlot = await checkoutForChecks(self, runtime, git, baseCommitSha, `base-${taskId}-${attemptId}`);
  try {
    const verdict = await proveRedBeforeGreen({ checks, runner, baseCheckoutPath: baseSlot, attemptId });
    if (verdict.ok && baseFiles !== "") self.redProofs.set(proof, verdict);
    return verdict;
  } finally {
    git.removeSlot(baseSlot);
  }
}

/**
 * Reads the task's executable checks from `state.db`. An explicit provider (tests) wins; otherwise
 * visible `check` nodes and sealed held-back cases for the feature are used.
 */
export function resolveAcceptancePlan(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  task: PlannedTaskRow,
  override?: readonly AcceptanceCheckSpec[],
): AcceptancePlan {
  if (override !== undefined && override.length > 0) {
    return {
      taskId: task.taskId,
      featureId: task.featureId,
      checks: override,
      requirementIds: [...new Set(override.map((check) => check.requirementId))],
      skipped: [],
    };
  }
  try {
    const isCompletion = task.taskId.toUpperCase().startsWith("FI-");
    const isIntegration = task.taskId.includes("integration") || isCompletion;
    const plan = collectAcceptancePlan({
      stateDb: runtime.stateDb,
      taskId: task.taskId,
      featureId: task.featureId,
      requirementIds: task.implementsRequirementIds,
      writeScope: task.writeScope,
      taskType: isCompletion ? "completion" : isIntegration ? "feature_integration" : "leaf",
      phase: "task",
    });
    self.emit([
      {
        type: "build.task_debug",
        payload: {
          taskId: task.taskId,
          acceptanceChecks: plan.checks.map((check) => ({
            checkId: check.checkId,
            requirementId: check.requirementId,
            visibility: check.visibility,
            entryPoint: check.entryPoint,
            surface: check.surface,
          })),
          skipped: plan.skipped,
        },
      },
    ]);
    return plan;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    self.emit([
      { type: "build.task_debug", payload: { taskId: task.taskId, acceptancePlanError: message } },
    ]);
    return {
      taskId: task.taskId,
      featureId: task.featureId,
      checks: [],
      requirementIds: [],
      skipped: [message],
    };
  }
}

export function buildHintLadderFeedback(
  self: BuildCoordinator,
  ladder: readonly HintLadderPayload[],
  stepNumber: number,
): string {
  const first = ladder[0];
  if (!first) return "";
  if (stepNumber <= 1) {
    const crash = crashOf(first.observed);
    return `Hint Step 1: check ${first.checkId} failed (${first.failureType}).${crash === null ? "" : ` With one of the inputs ${crash}`}`;
  }
  return `Hint Step 2: check ${first.checkId} expected=${JSON.stringify(first.expected)} observed=${JSON.stringify(first.observed)}.`;
}

const RETRY_FEEDBACK_CHARS = 3_000;

function retryFeedbackSection(feedback: string | undefined, carried: readonly string[] | undefined, found?: string): string {
  if (!feedback) return "";
  const before = found === undefined || feedback.includes(found) ? "" : `\nAn earlier try found this, and it is still part of the work: ${found.slice(0, 1_000)}`;
  const next = carried
    ? `Your files from that attempt are still in the worktree: ${carried.join(", ")}. Read them, fix only what is reported, then submit.`
    : "The worktree has been reset, so write the complete change again.";
  return `\n\n## Why your last attempt was rejected\n${feedback.slice(0, RETRY_FEEDBACK_CHARS)}\nFix exactly this. ${next}${before}`;
}

/** Puts a rejected attempt's changes back, uncommitted. Empty when they no longer apply. */
async function putBack(worktreePath: string, commit: string): Promise<string[]> {
  const git = (...args: string[]) => execGit(["-C", worktreePath, ...args]);
  if ((await git("cherry-pick", "--no-commit", commit)).status !== 0) {
    await git("reset", "--hard", "HEAD");
    return [];
  }
  return (await git("diff", "--cached", "--name-only")).stdout.split(/\r?\n/).filter(Boolean);
}

/** A task the model could not do is kept for later, never failed. */
function holdForModel(self: BuildCoordinator, runtime: ActiveProjectRuntime, taskId: string, stop: CodingStop) {
  self.heldNotes.set(taskId, { reason: stop.reason, message: stop.message });
  if (stop.scope === "build") pauseForModel(self, runtime, stop.message, stop.retryAfterMs);
  else self.modelNote = stop.message;
  self.emit([{ type: "build.task_held", payload: { taskId, reason: stop.reason, message: stop.message } }]);
  return { taskId, outcome: "held" as const };
}

/** What the tasks this one builds on export, and where, so no worker has to guess an import. */
function finishedModules(runtime: ActiveProjectRuntime, task: PlannedTaskRow): string {
  const lines = task.dependsOn.flatMap((id) => {
    const row = sqlAll(runtime.stateDb, "SELECT fields FROM nodes WHERE id = ?", [id])[0];
    if (typeof row?.fields !== "string") return [];
    const fields = JSON.parse(row.fields) as { detail?: unknown; write_scope?: unknown };
    const { detail } = parseTaskDetail(fields.detail);
    if (detail === null || detail.exports.length === 0) return [];
    const files = Array.isArray(fields.write_scope) ? fields.write_scope.join(", ") : id;
    return [`- ${files}`, ...detail.exports.map((item) => `  - ${item.signature === "" ? item.name : item.signature}`)];
  });
  return lines.length === 0 ? "" : `\n\n## What the finished parts export\nRead a file before you import from it: its code is what counts.\n${lines.join("\n")}`;
}

export function compileNarrowBrief(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  task: PlannedTaskRow,
  attemptId: string,
  baseCommit: string,
  hintStep?: number,
): string {
  const taskText = `Implement ${taskGoal(task)} within write scope ${task.writeScope.join(", ")}.`;
  const decisions = decisionSection(runtime.stateDb, task.featureId);
  // Seen before the first line of code: what will be done to the finished app, and what must show.
  const feedback = `${fixesForWorker(runtime.stateDb, task.taskId)}${journeyForWorker(runtime.stateDb, task.taskId === "FI-APP" ? null : task.featureId)}${decisions && `\n\n${decisions}`}${retryFeedbackSection(self.retryFeedback.get(task.taskId), self.carriedFiles.get(task.taskId), self.foundWhenBlocked.get(task.taskId))}`;
  let persistedCompiledBrief = "";
  let detail: unknown;
  let planned = "";
  try {
    const nodeRow = sqlAll(runtime.stateDb, "SELECT fields, text FROM nodes WHERE id = ?", [
      task.taskId,
    ])[0] as { fields?: unknown; text?: unknown } | undefined;
    if (typeof nodeRow?.text === "string") planned = nodeRow.text.trim();
    if (typeof nodeRow?.fields === "string") {
      const parsedFields = JSON.parse(nodeRow.fields) as { compiled_brief_text?: unknown; detail?: unknown };
      detail = parsedFields.detail;
      if (typeof parsedFields.compiled_brief_text === "string") {
        persistedCompiledBrief = parsedFields.compiled_brief_text.trim();
      }
    }
  } catch {
    // Ignore malformed stored brief metadata and compile fresh slice brief below.
  }
  if (persistedCompiledBrief.length > 0) {
    // The stored brief predates anything the user asked to change (B5), so those words are added to it.
    const asked = (task.changes ?? []).map((change) => `\nChange you must make: ${change}`).join("");
    const compactBrief = `${limitBrief(persistedCompiledBrief.replace(/\n{3,}/g, "\n\n"))}${asked}${finishedModules(runtime, task)}`;
    return hintStep
      ? `${compactBrief}\n\n[Retry Hint Step ${hintStep}]: Address prior verification findings strictly within ${task.writeScope.join(", ")}.${feedback}`
      : `${compactBrief}${feedback}`;
  }
  const sliceGraph: SliceGraph = {
    taskId: task.taskId,
    nodes: [
      {
        id: task.taskId,
        kind: "task",
        version: 1,
        contentHash: sha256Hex(taskText),
        title: taskGoal(task),
        text: planned === "" || planned === taskGoal(task) ? taskText : `${taskText}\n${planned}`,
        status: "active",
        fields: {
          write_scope: [...task.writeScope],
          implements: [...task.implementsRequirementIds],
          // The steps the plan wrote for this task (the final wiring task has no prepared brief, only these).
          ...(detail === undefined ? {} : { detail: detail as SliceGraph["nodes"][number]["fields"][string] }),
        },
      },
    ],
    edges: [],
    writeScope: [...task.writeScope],
    readScope: [],
    moduleCards: [],
    level: toWorkerLevel(task.level),
    featureId: task.featureId,
    baseBranch: "harness/integration",
    baseCommit,
    epoch: 1,
  };
  const workerLevel = toWorkerLevel(task.level);
  const compiled = self.slicer.compileTaskBrief({
    graph: sliceGraph,
    project: {
      projectId: runtime.projectId,
      stackOverview: stackOverviewOf(runtime.stateDb, runtime.title, self.opts.pipelineOrchestrator.readPlanSnapshot(runtime.stateDb).projectKind ?? ""),
      universalRules: ["Pass static audit and clean verifier checks."],
    },
    attemptId,
    role: "worker",
    level: workerLevel,
  });
  const rawText = "text" in compiled ? compiled.text : `Task ${task.taskId}: ${task.title}`;
  // The attempt MCP lease serves kb.get/kb.search and harness.run, so the brief advertises them.
  const baseText = limitBrief(`${rawText}${finishedModules(runtime, task)}`.replace(/\n{3,}/g, "\n\n"));
  return hintStep
    ? `${baseText}\n[Retry Hint Step ${hintStep}]: Address prior verification findings strictly.${feedback}`
    : `${baseText}${feedback}`;
}

export function emitCodedFiles(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  worktreePath: string,
  taskTitle: string,
  changedFiles: readonly ChangedFile[],
): void {
  if (!self.opts.onActivity || changedFiles.length === 0) return;
  const createdAt = self.now();
  for (const file of changedFiles) {
    try {
      const relativePath = normalizePosixRel(file.path);
      const filePath = path.resolve(worktreePath, file.path);
      self.opts.onActivity({
        type: "artifact.file_created",
        payload: {
          projectId: runtime.projectId,
          stage: "coding",
          kind: "code",
          filePath,
          relativePath,
          label: taskTitle,
          createdAt,
        },
      });
    } catch {
      // A file-list listener must not stall the worker.
    }
  }
}

/** A removed test is never removed quietly: it is in the inbox and in the activity list. */
function noteDroppedTest(self: BuildCoordinator, runtime: ActiveProjectRuntime, task: PlannedTaskRow, attemptId: string, file: string, detail: string): void {
  const note = `The test ${file}, written by the worker of "${task.title}", stayed wrong on its last try. EF removed that file so the build could go on; the plan's own checks judge the task.`;
  self.recordInboxFinding(runtime.stateDb, task.taskId, note, detail);
  self.emit([{ type: "build.task_test_dropped", payload: { taskId: task.taskId, attemptId, file, detail } }]);
}
