import type { proveRedBeforeGreen } from "./acceptance-checks.js";
import type { BuildCrew } from "./build-crew.js";
import { type FailureMemoryEntry } from "./retry-recovery.js";
import { prepareProject } from "./project-setup.js";
import { credentialProblem, nodeProblem } from "./required-tools.js";
import os from "node:os";
import path from "node:path";
import { type ChangedFile, type WorkspaceFile } from "@ef-harness/completeness-gate";
import type { GlobalBrokerDb, ProjectStateDb, TelemetryDb } from "@ef-harness/db";
import type { broker as portabilityBroker } from "@ef-harness/portability";
import { UsageReceiptTail } from "../connections/usage-and-keys.js";
import { readBudgetCap } from "../models/budget-status.js";
import { DEFAULT_PROJECT_BUDGET_CAP_MICRO_USD } from "../models/model-gateway.js";
import { ThreePoolCapacityScheduler } from "@ef-harness/governor";
import {
  FinalAuditStore,
  ProjectMergeQueue,
  type AppBootPort,
  type BudgetLedgerPort,
  type CanonicalCatalog,
  type ConfirmedFinding,
  type FeatureIntegrationResult,
  type LayerAReport,
  type RepoSnapshot,
  type ShardInputs,
  type UiPlaywrightContractVerifierPort,
  type WebRoute,
} from "@ef-harness/integrator";
import {
  GitWorkspace,
  HeftCriticalPathScheduler,
  KnowledgePacketSlicer,
  type Phase0RunResult,
} from "@ef-harness/planner";
import { LocalBudgetLedger } from "@ef-harness/providers";
import { opencode } from "@ef-harness/runtime-adapters";
import { HarnessRunEngine, createMemoryJobManager } from "@ef-harness/sandbox";
import { type RuntimeSnapshotSection } from "@ef-harness/shared-contracts";
import { type HintLadderPayload, type VerificationOutcome } from "@ef-harness/verifier";
import { type ModelGateway } from "../models/model-gateway.js";
import { type ProviderRelay, type RelayAttemptPolicy } from "../models/provider-relay.js";
import { DaemonAllowancePacingBridge } from "./allowance-pacing-bridge.js";
import { openEnforcingSelector, type EnforcingSandbox } from "./host-sandbox.js";
import { runInvestigationSweep, type InvestigationSweepRequest } from "./sweep-runner.js";
import {
  type ForeignRuntimeKey,
  type ForeignRuntimeProbeEntry,
  type RuntimeSelectionMode,
} from "./foreign-runtime-registry.js";
import {
  type AcceptanceCheckSpec,
  type AcceptancePlan,
  type CheckSandbox,
} from "./acceptance-checks.js";
import type { LiveActivityEvent } from "../diagnostics/live-activity.js";
import { ApprovalGateStore } from "../pipeline/approval-gate.js";
import type {
  PersistedPlanSnapshot,
  PipelineOrchestrator,
} from "../pipeline/pipeline-orchestrator.js";
import type { ActiveProjectRuntime, ProjectRuntimeManager } from "../project/project-runtime.js";
import {
  type ActiveSessionTrack,
  buildScheduleGraph,
  type PlannedTaskRow,
  projectDataDirOf,
  toTaskHoldReason,
} from "./build-coordinator-support.js";
import {
  disposeAdapters,
  disposeCheckSandboxes,
  ensureProviderRelay,
  notifyJobDegradation,
  probeRuntime,
  providerConnection,
  readVaultKeyInMemory,
  runtimeSnapshotSection,
  terminateLiveSessions,
} from "./build-coordinator-runtime.js";
import { executeBuildLoop, runPhase0IfNeeded } from "./build-coordinator-loop.js";
import {
  buildHintLadderFeedback,
  compileNarrowBrief,
  emitCodedFiles,
  resolveAcceptancePlan,
  runSingleTask,
} from "./build-coordinator-task.js";
import {
  buildShardInputs,
  completionAudit,
  createFinalAuditBudgetLedgerPort,
  gitDiffForPaths,
  gitRevParse,
  parseJsonValue,
  readCanonicalCatalog,
  readCheckoutSnapshot,
  runLayerAAudit,
  runLayerBAudit,
  type LayerBContext,
  type LayerBSummary,
  runLayerCAudit,
  syncKnowledgeGraphLastRev,
} from "./build-coordinator-final-audit.js";
import { createCheckSandboxImpl, verifyInCleanCheckout } from "./build-coordinator-verify.js";
import {
  buildMergeRequest,
  diffPaths,
  ensureFeatureBranch,
  ensureGitIntegrationRepo,
  ensureIntegrationBranch,
  existingScopedPaths,
  integrateLeafCommit,
  landAcceptedFeatures,
} from "./build-coordinator-merge.js";
import {
  fallbackReadyTasks,
  loadActiveHolds,
  loadWaveTasks,
  markAttemptOutcome,
  persistControlMeta,
  recordAttemptClaim,
  recordCandidateAndDiff,
  recordInboxFinding,
  recordOpenCodeSessionId,
  updateTaskState,
} from "./build-coordinator-records.js";
import type { KnowledgeCallObserver } from "./knowledge-call-observer.js";
import { AttemptBranchLedger } from "./attempt-branch-ledger.js";
import type { PermissionRelay } from "./permission-relay.js";
import { projectSpendSince } from "./daily-spend.js";
import { freeOrphanedTasks, releasePauseHolds, settleBuild, settleBuildFailure, type BuildStep } from "./build-outcome.js";
import type { PreflightPorts } from "./build-preflight.js";

export interface BuildCoordinatorEvent {
  readonly type:
    | "runtime.probed"
    | "build.failed"
    | "build.runtime_relay"
    | "build.runtime_degraded"
    | "build.task_debug"
    | "build.rate_limit_wait"
    | "build.baseline_excluded"
    | "build.other_branch"
    | "build.permission_requested"
    | "build.permission_decided"
    | "build.relay_call"
    | "build.relay_call"
    | "build.runtime_degraded"
    | "build.task_debug"
    | "build.phase0"
    | "build.wave_scheduled"
    | "build.task_started"
    | "build.task_brief"
    | "build.task_held"
    | "build.task_blocked"
    | "build.task_audit"
    | "build.task_verified"
    | "build.task_red_before_green"
    | "build.check_executed"
    | "build.task_test_dropped"
    | "build.feature_landed"
    | "build.feature_refused"
    | "build.project_prepared"
    | "build.unguarded_setup"
    | "build.install_needs_permission"
    | "build.install_started"
    | "build.install_completed"
    | "build.install_failed"
    | "assumption.recorded"
    | "build.typecheck_failed"
    | "build.wiring_started"
    | "build.wiring_done"
    | "build.wiring_rejected"
    | "build.wiring_skipped"
    | "build.merge_started"
    | "build.merge_resolved"
    | "build.merge_rejected"
    | "build.journey"
    | "build.repair_started"
    | "build.repair_done"
    | "build.repair_rejected"
    | "build.repair_skipped"
    | "build.rules_advisory"
    | "build.task_accepted"
    | "build.task_failed"
    | "build.paused"
    | "build.stopped"
    | "build.completed"
    | "build.failed"
    | "pipeline.stage"
    | "sweep.progress"
    | "sweep.verified"
    | "sweep.landed"
    | "sweep.failed";
  readonly payload: Record<string, unknown>;
}

export interface TaskWorkExecutionInput {
  readonly taskId: string;
  readonly featureId: string;
  readonly attemptId: string;
  readonly worktreePath: string;
  readonly brief: string;
  readonly writeScope: readonly string[];
  readonly baseCommitSha: string;
  readonly runtimeMode: RuntimeSelectionMode;
  readonly sessionId: string | null;
  readonly childEnv?: Readonly<Record<string, string>>;
  readonly hint?: string;
}

export interface FallbackWorkerPort {
  executeTask(input: TaskWorkExecutionInput): Promise<{
    readonly ok: boolean;
    readonly summary: string;
    readonly costMicroUsd?: number;
  }>;
}

export interface BuildRunOptions {
  readonly binaryPath?: string;
  readonly preferredRuntime?: RuntimeSelectionMode;
  readonly geminiOptIn?: boolean;
  readonly skipPhase0?: boolean;
  readonly preset?: string;
  readonly maxRetriesPerTask?: number;
  readonly priorityClass?: portabilityBroker.PriorityClass;
  readonly taskExecutor?: (input: TaskWorkExecutionInput) => Promise<void>;
  readonly fallbackWorker?: FallbackWorkerPort;
  readonly sealedChecksProvider?: (input: {
    readonly taskId: string;
    readonly featureId: string;
    readonly worktreePath: string;
  }) => Promise<{
    readonly checkCommand?: readonly string[];
    readonly checkId?: string;
    readonly requirementId?: string;
    readonly checks?: readonly AcceptanceCheckSpec[];
    readonly passCondition?: (
      worktreePath: string,
    ) => Promise<{ readonly pass: boolean; readonly observed: unknown }>;
  }>;
  readonly finalAuditPorts?: {
    readonly boot?: AppBootPort;
    readonly browser?: UiPlaywrightContractVerifierPort;
    readonly routes?: readonly WebRoute[];
    /** The browser journeys are clicked through in. Tests pass a double. */
    readonly launch?: () => Promise<import("./playwright-browser-port.js").AuditBrowser>;
  };
  /** Repair rounds after a failed final check: at most 2, the default. */
  readonly repairRounds?: number;
}

export interface RuntimeProbeRecord {
  readonly binaryPath: string;
  readonly activeRuntime: RuntimeSelectionMode;
  readonly fallbackActive: boolean;
  readonly fallbackNotice: string | null;
  readonly foreignRuntimes?: Readonly<Record<ForeignRuntimeKey, ForeignRuntimeProbeEntry>>;
  readonly probe: {
    readonly installed: boolean;
    readonly version: string | null;
    readonly supportsAcp: boolean;
    readonly trust: "conformance_verified" | "disabled";
    readonly status: "ready" | "missing" | "version_too_old" | "non_compliant";
    readonly compliant: boolean;
    readonly gateReason: "ok" | "missing" | "below_minimum" | "unknown_runtime";
    readonly message: string;
  };
  readonly auth: {
    readonly signedIn: boolean;
    readonly provider: string | null;
    readonly source: "injected" | "none";
  };
  readonly lastProbedAt: number;
}

export interface BuildCoordinatorOptions {
  readonly projectRuntime: ProjectRuntimeManager;
  readonly modelGateway: ModelGateway;
  readonly pipelineOrchestrator: PipelineOrchestrator;
  readonly profileDir: string;
  readonly getBroker: () => GlobalBrokerDb | null;
  readonly getTelemetry?: () => TelemetryDb | null;
  /** Test seam: replaces the package manager call that writes the lockfile. */
  readonly lockfileRunner?: import("./project-setup.js").LockfileRunner;
  readonly openCodeBinaryPath?: string;
  readonly totalRamGb?: number;
  readonly now?: () => number;
  readonly onEvents?: (events: readonly BuildCoordinatorEvent[]) => void;
  readonly onActivity?: (event: LiveActivityEvent, opts?: { readonly ephemeral?: boolean }) => void;
  /** Observes each builder tool call (the Reef swarm log). Passed to the native worker driver. */
  readonly onToolCall?: (call: {
    readonly taskId: string;
    readonly model: string;
    readonly name: string;
    readonly args: Record<string, unknown>;
  }) => void;
  readonly fallbackWorker?: FallbackWorkerPort;
  readonly relayUpstreamBaseUrl?: string;
  /** Where the local model servers answer. Tests point these at a fake. */
  readonly localModelUrls?: Partial<Record<"ollama" | "lmstudio", string>>;
  /** Used to ask a provider which models a key may use. Tests pass a fake. */
  readonly providerFetch?: typeof fetch;
  readonly hostBridge?: import("../models/model-gateway.js").HostModelBridge;
  readonly multiProjectBroker?: portabilityBroker.GlobalMultiProjectBroker;
  readonly globalDailySpendCapMicroUsd?: number;
  /** Observes each builder knowledge-base call (the Reef swarm log). Passed to the native worker driver. */
  readonly onKnowledgeCall?: KnowledgeCallObserver;
  /** The plain reason no model can do the work, or null. Asked before each run (N10). */
  readonly modelCheck?: (runtime: ActiveProjectRuntime) => Promise<string | null>;
  /** The plain reason the internet question is still open, or null. */
  readonly networkCheck?: (runtime: ActiveProjectRuntime) => Promise<string | null>;
}

export interface FinalAuditSummary {
  readonly ran: boolean;
  readonly runId: string | null;
  readonly reason?: string;
  readonly passed?: boolean;
  /** Checks that could not run, in words for the person. */
  readonly notChecked?: readonly string[];
  /** Real problems the check found that do not stop the app from being used. */
  readonly smallProblems?: readonly string[];
  readonly blockingFindingCount?: number;
  readonly blockingFindings?: readonly {
    readonly id: string;
    readonly severity: string;
    readonly filePath: string | null;
    readonly detail: string;
    /** The feature whose journey failed. */
    readonly featureId?: string;
  }[];
  /** What happened when each feature was used. */
  readonly behaviour?: import("./journey-check.js").BehaviourReport;
  readonly layerA?: { readonly passed: boolean; readonly findingCount: number };
  readonly layerB?: LayerBSummary;
  /** Pictures of each checked page at both widths, and how many pages were visited. */
  readonly screenshots?: LayerBSummary["screenshots"];
  readonly routesChecked?: number;
  readonly layerC?: {
    readonly ran: boolean;
    readonly reason?: string;
    readonly shardCount: number;
    /** Parts the reviewer did not read to the end. */
    readonly incompleteShards?: number;
    readonly confirmedFindings: number;
    readonly discardedFindings: number;
    readonly llmTokens: number;
  };
}

export interface BuildRunResult {
  /** Tasks the person chose to leave out of this app. */
  readonly leftOutTaskIds?: readonly string[];
  readonly status: "completed" | "paused" | "stopped" | "failed";
  readonly runtimeMode: RuntimeSelectionMode;
  readonly fallbackActive: boolean;
  readonly acceptedTaskIds: readonly string[];
  readonly failedTaskIds: readonly string[];
  readonly heldTaskIds: readonly string[];
  readonly integrationCommits: Readonly<Record<string, string>>;
  readonly gate0Result: Phase0RunResult | null;
  readonly finalAudit: FinalAuditSummary;
  readonly behaviour?: import("./journey-check.js").BehaviourReport;
  readonly message: string;
}

/** The checks before a run (N10), with what only the daemon can answer. */
export function preflightPorts(self: BuildCoordinator, runtime: ActiveProjectRuntime, options: BuildRunOptions = {}): PreflightPorts {
  // A run that brings its own worker needs no connected model.
  const needsModel = !options.taskExecutor && !options.fallbackWorker && !self.opts.fallbackWorker;
  return {
    nodeCheck: () => nodeProblem(),
    // Nor does it start agent processes, so the memory floor does not apply to it.
    ...(needsModel ? {} : { freeMemoryBytes: () => Number.POSITIVE_INFINITY }),
    // A connected model means a saved key or sign-in has to be read.
    ...(needsModel && self.opts.profileDir ? { credentialCheck: () => credentialProblem(path.join(self.opts.profileDir, "vault")) } : {}),
    ...(self.opts.modelCheck && needsModel ? { modelCheck: () => self.opts.modelCheck!(runtime) } : {}),
    ...(self.opts.networkCheck ? { networkCheck: () => self.opts.networkCheck!(runtime) } : {}),
  };
}

/**
 * Coordinates pre-build runtime probing, Phase 0 execution, HEFT + Three-Pool wave
 * scheduling, isolated worktree execution via OpenCode ACP (with explicit worker-loop
 * fallback), completeness gate static audit, CleanVerifierRunner + hint ladder, and
 * FeatureIntegratorEngine integration.
 */
export class BuildCoordinator {
  readonly now: () => number;
  readonly totalRamGb: number;
  readonly jobs: opencode.WindowsJobObjectPort = new opencode.OsOpenCodeJob();
  degradedNotified = false;
  readonly attemptTokens = new Map<string, string>();
  /** Task id to the reason its last attempt was rejected, quoted into the next brief. */
  readonly retryFeedback = new Map<string, string>();
  /** Task id to the commit of its rejected work, put back for the first retry (S5), and the files it put back. */
  readonly retryCandidates = new Map<string, string>();
  /** What a worker named when it was blocked and then got more files: later tries must not have to find it again. */
  readonly foundWhenBlocked = new Map<string, string>();
  readonly carriedFiles = new Map<string, readonly string[]>();
  /** V2 P0.4: per-task failure fingerprint memory for failure-classified recovery & post-mortem resets. */
  readonly failureMemory = new Map<string, FailureMemoryEntry>();
  /** A retired or unlisted model id to the one used instead, for the rest of this run. */
  readonly modelSubstitutes = new Map<string, string>();
  /** What a model did that paused the build or set a task aside; quoted in the build's last message. */
  modelNote: string | null = null;
  /** When the model's rate limit ends (epoch ms): the screen counts down to it. */
  retryAt: number | null = null;
  /** Why each task is being kept for later, for the buttons beside it. */
  readonly heldNotes = new Map<string, { readonly reason: string; readonly message: string }>();
  /** Tasks the person put back or left out: a running build drops what it remembered about them. */
  readonly requeued = new Set<string>();
  /** The tasks agents are building right now. */
  runningTasks: ReadonlyMap<string, unknown> = new Map();
  /** Each feature's journey as run when it landed in this build. */
  readonly journeyResults = new Map<string, import("./journey-check.js").JourneyResult>();
  /** The last refusal status a coding agent's relay saw (401, 402, 403, 429). */
  upstreamFailure: number | null = null;
  /** Agents at once, and model and thinking per level, as saved by `/build`. Read when a build starts. */
  crew: BuildCrew = {};
  /** Serialises leaf integration so parallel tasks of one feature cannot race on its branch. */
  integrationQueue: Promise<void> = Promise.resolve();
  private readonly sandboxJobs = createMemoryJobManager();
  readonly scheduler = new HeftCriticalPathScheduler();
  readonly slicer = new KnowledgePacketSlicer();
  /** Accepted attempt branches, kept until their feature integrates into harness/integration. */
  readonly attemptBranches = new AttemptBranchLedger();
  readonly activeSessions = new Map<string, ActiveSessionTrack>();
  readonly activeAdapters = new Set<opencode.OpenCodeRuntimeAdapter>();
  /** The live permission relay of each foreign-runtime attempt, keyed by attemptId (shell asks wait on it). */
  readonly permissionRelays = new Map<string, PermissionRelay>();

  /** Routes the user's answer for a shell ask to the attempt's relay, which sends it to the adapter. */
  async answerPermission(attemptId: string, requestId: string, decision: "allow" | "deny"): Promise<unknown> {
    const relay = this.permissionRelays.get(attemptId);
    if (!relay) throw new Error(`no live permission relay for attempt ${attemptId}`);
    const answered = await relay.answer(requestId, decision);
    this.emit([{ type: "build.permission_decided", payload: { attemptId, requestId, decision, decidedAt: this.now() } }]);
    return answered;
  }
  readonly attemptPolicies = new Map<string, RelayAttemptPolicy>();
  /** Sandbox engines created for check execution; closed when the build stops. */
  readonly checkSandboxes: HarnessRunEngine[] = [];
  /** `ProjectMergeQueue.recover()` runs once per process (startup/crash recovery), never per drain. */
  mergeQueueRecovered = false;
  /** The options of the run in progress, for agent work that starts outside a task (the merge agent). */
  runOptions: BuildRunOptions | null = null;
  /** Type errors of an attempt that failed them, so its retry is told. */
  readonly typeErrors = new Map<string, string>();
  /** Merges are resolved one at a time, and a conflict two tries could not solve is not tried again. */
  mergeChain: Promise<unknown> = Promise.resolve();
  readonly failedMerges = new Set<string>();
  /** Final check answers by the question asked: an unchanged part is not sent to the model again. */
  readonly auditAnswers = new Map<string, unknown>();
  /** Base commits (by their files) whose checks were already seen to fail: a second attempt does not run them again. */
  readonly redProofs = new Map<string, Extract<Awaited<ReturnType<typeof proveRedBeforeGreen>>, { ok: true }>>();
  lastProbe: RuntimeProbeRecord | null = null;
  relayState: { readonly identity: string; readonly relay: ProviderRelay } | null = null;
  private pacingBridge: DaemonAllowancePacingBridge | null = null;
  /** Spend per UTC day, built from receipts once and topped up with new rows only. */
  private dailySpend: { readonly tail: UsageReceiptTail; readonly byDay: Map<number, number> } | null = null;
  sandboxChoice: EnforcingSandbox | null = null;
  paused = false;
  stopped = false;
  private runningPromise: Promise<BuildRunResult> | null = null;
  /** The running build's governor limits, set at each scheduled wave; null outside a build. */
  liveCapacity: { readonly thinkingCap: number; readonly executionCap: number; readonly pressure: "GREEN" | "YELLOW" | "ORANGE" | "RED" } | null = null;
  private taskSpend: { readonly tail: UsageReceiptTail; readonly byTask: Map<string, number> } | null = null;
  lastRunResult: BuildRunResult | null = null;
  /** Why the last build broke off before it could report a result; null when it did not. */
  lastCrash: string | null = null;
  codingStartedAt: number | null = null;
  /** Where the run is, so a failure can say it. */
  step: BuildStep = "checks";
  stopReason: string | null = null;

  constructor(readonly opts: BuildCoordinatorOptions) {
    this.dailySpendCapMicroUsd = opts.globalDailySpendCapMicroUsd;
    this.now = opts.now ?? (() => Date.now());
    this.totalRamGb =
      opts.totalRamGb ?? Math.max(8, Math.round(os.totalmem() / (1024 * 1024 * 1024)));
  }

  /** The daily spend cap in micro-USD; undefined or zero means no daily cap. Set by `budget.setDailyCap`. */
  private dailySpendCapMicroUsd: number | undefined;

  setGlobalDailySpendCapMicroUsd(next: number): void {
    this.dailySpendCapMicroUsd = next;
  }

  get globalDailySpendCapMicroUsd(): number | undefined {
    return this.dailySpendCapMicroUsd;
  }

  getAllowancePacing(projectId = "default"): DaemonAllowancePacingBridge {
    if (!this.pacingBridge) {
      this.pacingBridge = new DaemonAllowancePacingBridge(projectId, this.opts.getBroker, this.now);
    }
    return this.pacingBridge;
  }

  private projectSpend: { readonly tail: UsageReceiptTail; readonly byProject: Map<string, number> } | null = null;

  /** The project spending cap, against everything recorded for this project: planning, chat and coding. */
  checkProjectSpendCap(runtime: ActiveProjectRuntime): {
    readonly allowed: boolean;
    readonly spentMicroUsd: number;
    readonly capMicroUsd: number;
  } {
    const broker = this.opts.getBroker();
    const capMicroUsd = (broker ? readBudgetCap(broker) : undefined) ?? DEFAULT_PROJECT_BUDGET_CAP_MICRO_USD;
    const telemetry = runtime.telemetryDb;
    if (!telemetry) return { allowed: true, spentMicroUsd: 0, capMicroUsd };
    try {
      if (this.projectSpend?.tail.telemetry !== telemetry) this.projectSpend = { tail: new UsageReceiptTail(telemetry), byProject: new Map() };
      const { tail, byProject } = this.projectSpend;
      for (const row of tail.readNew()) byProject.set(row.project, (byProject.get(row.project) ?? 0) + row.costMicroUsd);
      const spentMicroUsd = byProject.get(runtime.projectId) ?? 0;
      return { allowed: spentMicroUsd < capMicroUsd, spentMicroUsd, capMicroUsd };
    } catch {
      // Spend that cannot be read is not spend that may continue.
      return { allowed: false, spentMicroUsd: 0, capMicroUsd };
    }
  }

  checkGlobalDailySpendCap(nowMs = this.now()): {
    readonly allowed: boolean;
    readonly spentMicroUsd: number;
    readonly capMicroUsd: number;
  } {
    const capMicroUsd = this.dailySpendCapMicroUsd;
    if (capMicroUsd === undefined || capMicroUsd <= 0) {
      return { allowed: true, spentMicroUsd: 0, capMicroUsd: 0 };
    }
    const telemetry = this.opts.getTelemetry?.() ?? null;
    const d = new Date(nowMs);
    const dayStartMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    try {
      let spentMicroUsd = 0;
      if (telemetry) {
        if (this.dailySpend?.tail.telemetry !== telemetry) this.dailySpend = { tail: new UsageReceiptTail(telemetry), byDay: new Map() };
        const { tail, byDay } = this.dailySpend;
        for (const row of tail.readNew()) {
          const day = Date.UTC(new Date(row.timestamp).getUTCFullYear(), new Date(row.timestamp).getUTCMonth(), new Date(row.timestamp).getUTCDate());
          byDay.set(day, (byDay.get(day) ?? 0) + row.costMicroUsd);
        }
        spentMicroUsd = byDay.get(dayStartMs) ?? 0;
      }
      // Planning, chat and coding record in each project's own database.
      if (this.opts.profileDir) spentMicroUsd += projectSpendSince(this.opts.profileDir, dayStartMs, telemetry?.filePath);
      return { allowed: spentMicroUsd < capMicroUsd, spentMicroUsd, capMicroUsd };
    } catch {
      return { allowed: false, spentMicroUsd: 0, capMicroUsd };
    }
  }

  get isRunning(): boolean {
    return this.runningPromise !== null;
  }

  /** What the board cannot read from the project database. */
  boardLive(projectId: string): { capacity: BuildCoordinator["liveCapacity"]; maxRetries: number; spendByTask: ReadonlyMap<string, number> } {
    return {
      capacity: this.isRunning ? this.liveCapacity : null,
      maxRetries: Math.max(0, this.runOptions?.maxRetriesPerTask ?? 2),
      spendByTask: this.spendByTask(projectId),
    };
  }

  /** Recorded model cost per task of one project, from the usage receipts. */
  private spendByTask(projectId: string): ReadonlyMap<string, number> {
    const telemetry = this.opts.getTelemetry?.();
    if (!telemetry) return new Map();
    if (this.taskSpend?.tail.telemetry !== telemetry) this.taskSpend = { tail: new UsageReceiptTail(telemetry), byTask: new Map() };
    const { tail, byTask } = this.taskSpend;
    try {
      for (const row of tail.readNew()) {
        const key = `${row.project}\n${row.taskId}`;
        byTask.set(key, (byTask.get(key) ?? 0) + row.costMicroUsd);
      }
    } catch {
      return new Map();
    }
    const mine = new Map<string, number>();
    const prefix = `${projectId}\n`;
    for (const [key, spent] of byTask) if (key.startsWith(prefix)) mine.set(key.slice(prefix.length), spent);
    return mine;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  get latestProbe(): RuntimeProbeRecord | null {
    return this.lastProbe;
  }

  get latestRunResult(): BuildRunResult | null {
    return this.lastRunResult;
  }

  /** Bug-fix and rename sweeps: real path lease, verifier, and merge queue. */
  runInvestigationSweep(
    runtime: ActiveProjectRuntime,
    request: InvestigationSweepRequest,
  ): ReturnType<typeof runInvestigationSweep> {
    const choiceReady = this.sandboxChoice !== null ? Promise.resolve(this.sandboxChoice) : openEnforcingSelector();
    return choiceReady.then((choice) => {
      this.sandboxChoice = choice;
      return runInvestigationSweep({
        stateDb: runtime.stateDb,
        stateDbPath: runtime.stateDbPath,
        workspaceDir: runtime.workspaceDir,
        slotsRoot: path.join(projectDataDirOf(runtime), "slots"),
        dataDir: projectDataDirOf(runtime),
        sandbox: choice,
        request,
        now: this.now,
        onEvent: (event) => this.emit([event]),
      });
    });
  }

  probeRuntime(
    overrideBinaryPath?: string,
    explicitRuntime?: ActiveProjectRuntime | null,
    options?: {
      readonly preferredRuntime?: RuntimeSelectionMode;
      readonly geminiOptIn?: boolean;
      readonly prefetchOpenCode?: (binaryPath: string) => Promise<opencode.CommandRunner>;
    },
  ): Promise<RuntimeProbeRecord> {
    return probeRuntime(this, overrideBinaryPath, explicitRuntime, options);
  }

  runtimeSnapshotSection(runtime: ActiveProjectRuntime | null): RuntimeSnapshotSection {
    return runtimeSnapshotSection(this, runtime);
  }

  /**
   * Computes a HEFT + ThreePoolCapacityScheduler wave admission plan without running tasks.
   */
  async planWaveSchedule(
    tasks: readonly PlannedTaskRow[],
    options: {
      readonly preset?: string;
      readonly completedTaskIds?: readonly string[];
      readonly heldTaskIds?: readonly string[];
      readonly baseCommit?: string;
    } = {},
  ): Promise<{
    readonly admissions: ReturnType<HeftCriticalPathScheduler["scheduleReadyWave"]>;
    readonly snapshot: ReturnType<ThreePoolCapacityScheduler["snapshot"]>;
    readonly executionCap: number;
  }> {
    const governor = await ThreePoolCapacityScheduler.create({
      totalRamGb: this.totalRamGb,
      dagDisjointWidth: Math.max(1, tasks.length),
    });
    const graph = buildScheduleGraph(tasks, options.baseCommit ?? "HEAD");
    const heldRecords = (options.heldTaskIds ?? []).map((taskId) => ({
      taskId,
      reason: toTaskHoldReason("user_pause"),
      source: "steering",
      createdAtMs: this.now(),
    }));
    const admissions = this.scheduler.scheduleReadyWave(graph, options.preset ?? "balanced", {
      hardwarePoolCap: governor.warmExecutionCap,
      worktreeSlotCap: governor.warmExecutionCap,
      governorPressure: governor.currentPressure(),
      completedTaskIds: options.completedTaskIds ?? [],
      holds: heldRecords,
      nowMs: this.now(),
    });
    return {
      admissions,
      snapshot: governor.snapshot(),
      executionCap: governor.warmExecutionCap,
    };
  }

  async startBuild(
    runtime: ActiveProjectRuntime,
    options: BuildRunOptions = {},
  ): Promise<BuildRunResult> {
    if (this.runningPromise) {
      return this.runningPromise;
    }
    const gate = new ApprovalGateStore(runtime.stateDb, this.now);
    const canStart = gate.canStartBuild();
    if (!canStart.allowed) {
      const error = new Error(canStart.reason);
      (error as Error & { code?: string }).code = "FIRST_BUILD_APPROVAL_REQUIRED";
      throw error;
    }

    this.paused = false;
    this.stopped = false;
    this.persistControlMeta(runtime.stateDb, { paused: false, stopped: false });
    releasePauseHolds(runtime.stateDb);
    freeOrphanedTasks(runtime.stateDb);
    this.step = "checks";
    this.stopReason = null;

    this.lastCrash = null;
    const runPromise: Promise<BuildRunResult> = this.executeBuildLoop(runtime, options)
      .then(
        (result) => settleBuild(this, runtime, result),
        (error: unknown) => {
          this.lastCrash = (error instanceof Error ? error.message : String(error)).slice(0, 300);
          // Cleared first, so a page that refreshes on build.failed does not still read "building".
          if (this.runningPromise === runPromise) this.runningPromise = null;
          settleBuildFailure(this, runtime, error);
          throw error;
        },
      )
      .finally(() => {
        if (this.runningPromise === runPromise) this.runningPromise = null;
      });
    this.runningPromise = runPromise;
    return runPromise;
  }

  resume(runtime: ActiveProjectRuntime): Promise<BuildRunResult> {
    return this.resumeBuild(runtime);
  }

  async resumeBuild(
    runtime: ActiveProjectRuntime,
    options: BuildRunOptions = {},
  ): Promise<BuildRunResult> {
    this.paused = false;
    this.stopped = false;
    this.persistControlMeta(runtime.stateDb, { paused: false, stopped: false });
    // The first setup runs again only if it never finished or its files are gone (`runPhase0IfNeeded`).
    return this.startBuild(runtime, options);
  }

  async pauseAll(runtime?: ActiveProjectRuntime | null, reason = "user_pause"): Promise<void> {
    this.paused = true;
    const targetRuntime = runtime ?? this.opts.projectRuntime.activeProject();
    if (targetRuntime) {
      this.persistControlMeta(targetRuntime.stateDb, { paused: true, stopped: this.stopped });
    }
    await this.terminateLiveSessions(targetRuntime, "parked", reason);
    this.emit([{ type: "build.paused", payload: { reason, timestamp: this.now() } }]);
  }

  private stopping = new AbortController();

  /** Ends a model call still waiting for its answer when the person stops the build. */
  stopSignal(): AbortSignal {
    if (this.stopping.signal.aborted && !this.stopped) this.stopping = new AbortController();
    return this.stopping.signal;
  }

  async stop(runtime?: ActiveProjectRuntime | null, reason = "user_stop"): Promise<void> {
    // With no build going or paused there is nothing to report as stopped.
    const worked = this.isRunning || this.paused;
    this.stopped = true;
    this.stopping.abort();
    this.stopReason = reason;
    const targetRuntime = runtime ?? this.opts.projectRuntime.activeProject();
    if (targetRuntime) {
      this.persistControlMeta(targetRuntime.stateDb, { paused: this.paused, stopped: true });
    }
    await this.terminateLiveSessions(targetRuntime, "fenced", reason);
    void this.sandboxJobs;
    if (worked) this.emit([{ type: "build.stopped", payload: { reason, timestamp: this.now() } }]);
  }

  async waitForIdle(): Promise<void> {
    if (this.runningPromise) {
      await this.runningPromise.catch(() => undefined);
    }
  }

  private executeBuildLoop(
    runtime: ActiveProjectRuntime,
    options: BuildRunOptions,
  ): Promise<BuildRunResult> {
    return executeBuildLoop(this, runtime, options);
  }

  runSingleTask(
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
    return runSingleTask(this, runtime, git, governor, probe, task, options, retryCounts);
  }

  resolveAcceptancePlan(
    runtime: ActiveProjectRuntime,
    task: PlannedTaskRow,
    override?: readonly AcceptanceCheckSpec[],
  ): AcceptancePlan {
    return resolveAcceptancePlan(this, runtime, task, override);
  }

  completionAudit(
    runtime: ActiveProjectRuntime,
    git: GitWorkspace,
    integrationCommits: Readonly<Record<string, string>>,
    rawProjectKind: string | null,
    options: BuildRunOptions,
  ): Promise<FinalAuditSummary> {
    return completionAudit(this, runtime, git, integrationCommits, rawProjectKind, options);
  }

  syncKnowledgeGraphLastRev(db: ProjectStateDb): void {
    return syncKnowledgeGraphLastRev(this, db);
  }

  gitRevParse(cwd: string, ref: string): Promise<string | null> {
    return gitRevParse(this, cwd, ref);
  }

  readCheckoutSnapshot(slotPath: string): Promise<RepoSnapshot> {
    return readCheckoutSnapshot(this, slotPath);
  }

  readCanonicalCatalog(db: ProjectStateDb): CanonicalCatalog {
    return readCanonicalCatalog(this, db);
  }

  buildShardInputs(
    db: ProjectStateDb,
    slotPath: string,
    integrationSha: string,
    snapshot: RepoSnapshot,
  ): Promise<ShardInputs> {
    return buildShardInputs(this, db, slotPath, integrationSha, snapshot);
  }

  parseJsonValue<T>(raw: unknown, fallback: T): T {
    return parseJsonValue(this, raw, fallback);
  }

  gitDiffForPaths(
    slotPath: string,
    baseSha: string,
    headSha: string,
    paths: readonly string[],
  ): Promise<string> {
    return gitDiffForPaths(this, slotPath, baseSha, headSha, paths);
  }

  runLayerAAudit(
    runtime: ActiveProjectRuntime,
    store: FinalAuditStore,
    runId: string,
    slotPath: string,
    snapshot: RepoSnapshot,
  ): Promise<LayerAReport> {
    return runLayerAAudit(this, runtime, store, runId, slotPath, snapshot);
  }

  runLayerBAudit(
    store: FinalAuditStore,
    runId: string,
    rawProjectKind: string | null,
    options: BuildRunOptions,
    context?: LayerBContext,
  ): Promise<{ readonly summary: LayerBSummary; readonly findings: readonly ConfirmedFinding[] }> {
    return runLayerBAudit(this, store, runId, rawProjectKind, options, context);
  }

  createFinalAuditBudgetLedgerPort(
    localLedger: LocalBudgetLedger,
    modelId: string,
  ): BudgetLedgerPort {
    return createFinalAuditBudgetLedgerPort(this, localLedger, modelId);
  }

  runLayerCAudit(
    runtime: ActiveProjectRuntime,
    store: FinalAuditStore,
    runId: string,
    snapshot: RepoSnapshot,
    catalog: CanonicalCatalog,
    shardInputs: ShardInputs,
    layerA: LayerAReport,
  ): Promise<{
    readonly summary: NonNullable<FinalAuditSummary["layerC"]>;
    readonly findings: readonly ConfirmedFinding[];
  }> {
    return runLayerCAudit(this, runtime, store, runId, snapshot, catalog, shardInputs, layerA);
  }

  createCheckSandbox(runtime: ActiveProjectRuntime, unguardedFallback?: boolean): Promise<CheckSandbox> {
    return createCheckSandboxImpl(this, runtime, unguardedFallback);
  }

  verifyInCleanCheckout(
    runtime: ActiveProjectRuntime,
    git: GitWorkspace,
    governor: ThreePoolCapacityScheduler,
    task: PlannedTaskRow,
    attemptId: string,
    workerWorktreePath: string,
    candidateSha: string,
    plan: AcceptancePlan,
    checkId: string,
    requirementId: string,
    pinnedCommand: readonly string[],
    workspaceFiles: readonly WorkspaceFile[],
    changedFiles: readonly ChangedFile[],
    vaultSecrets: readonly string[],
    sandbox: CheckSandbox,
    passCondition?: (
      worktreePath: string,
    ) => Promise<{ readonly pass: boolean; readonly observed: unknown }>,
  ): Promise<VerificationOutcome> {
    return verifyInCleanCheckout(
      this,
      runtime,
      git,
      governor,
      task,
      attemptId,
      workerWorktreePath,
      candidateSha,
      plan,
      checkId,
      requirementId,
      pinnedCommand,
      workspaceFiles,
      changedFiles,
      vaultSecrets,
      sandbox,
      passCondition,
    );
  }

  integrateLeafCommit(
    repoPath: string,
    task: PlannedTaskRow,
    candidateSha: string,
    checkId: string,
    requirementId: string,
    workspaceFiles: readonly WorkspaceFile[],
    evidence: { readonly accepted: boolean; readonly screenBearing: boolean },
  ): Promise<FeatureIntegrationResult> {
    return integrateLeafCommit(
      this,
      repoPath,
      task,
      candidateSha,
      checkId,
      requirementId,
      workspaceFiles,
      evidence,
    );
  }

  landAcceptedFeatures(
    runtime: ActiveProjectRuntime,
    git: GitWorkspace,
    tasks: readonly PlannedTaskRow[],
    acceptedTaskIds: readonly string[],
  ): Promise<{
    readonly landed: Record<string, string>;
    readonly refused: Record<string, string>;
  }> {
    return landAcceptedFeatures(this, runtime, git, tasks, acceptedTaskIds);
  }

  buildMergeRequest(
    runtime: ActiveProjectRuntime,
    git: GitWorkspace,
    featureId: string,
    featureTasks: readonly PlannedTaskRow[],
    earlierDone: readonly string[],
  ): Promise<Parameters<ProjectMergeQueue["enqueue"]>[0] | null> {
    return buildMergeRequest(this, runtime, git, featureId, featureTasks, earlierDone);
  }

  existingScopedPaths(checkoutPath: string, scopes: readonly string[]): string[] {
    return existingScopedPaths(this, checkoutPath, scopes);
  }

  diffPaths(repo: string, base: string, head: string): Promise<string[]> {
    return diffPaths(this, repo, base, head);
  }

  buildHintLadderFeedback(ladder: readonly HintLadderPayload[], stepNumber: number): string {
    return buildHintLadderFeedback(this, ladder, stepNumber);
  }

  compileNarrowBrief(
    runtime: ActiveProjectRuntime,
    task: PlannedTaskRow,
    attemptId: string,
    baseCommit: string,
    hintStep?: number,
  ): string {
    return compileNarrowBrief(this, runtime, task, attemptId, baseCommit, hintStep);
  }

  /** Writes the project file and, when allowed, the lockfile, outside a build run. */
  async prepareProjectNow(runtime: ActiveProjectRuntime): Promise<void> {
    await this.ensureIntegrationBranch(runtime.workspaceDir);
    await prepareProject(this, runtime, new GitWorkspace(runtime.workspaceDir, path.join(projectDataDirOf(runtime), "slots")));
  }

  ensureIntegrationBranch(repoPath: string): Promise<void> {
    return ensureIntegrationBranch(this, repoPath);
  }

  runPhase0IfNeeded(
    runtime: ActiveProjectRuntime,
    planSnapshot: PersistedPlanSnapshot,
  ): Promise<Phase0RunResult | null> {
    return runPhase0IfNeeded(this, runtime, planSnapshot);
  }

  ensureGitIntegrationRepo(repoPath: string): Promise<void> {
    return ensureGitIntegrationRepo(this, repoPath);
  }

  ensureFeatureBranch(git: GitWorkspace, featureId: string, baseSha: string): Promise<void> {
    return ensureFeatureBranch(this, git, featureId, baseSha);
  }

  loadWaveTasks(db: ProjectStateDb, options: { readonly includeLeftOut?: boolean } = {}): PlannedTaskRow[] {
    return loadWaveTasks(this, db, options);
  }

  fallbackReadyTasks(
    tasks: readonly PlannedTaskRow[],
    completedIds: ReadonlySet<string>,
  ): PlannedTaskRow[] {
    return fallbackReadyTasks(this, tasks, completedIds);
  }

  loadActiveHolds(db: ProjectStateDb): Set<string> {
    return loadActiveHolds(this, db);
  }

  recordAttemptClaim(
    db: ProjectStateDb,
    task: PlannedTaskRow,
    attemptId: string,
    attemptNumber: number,
    runtimeMode: string,
    worktreeSlot: string,
    baseCommit: string,
  ): void {
    return recordAttemptClaim(
      this,
      db,
      task,
      attemptId,
      attemptNumber,
      runtimeMode,
      worktreeSlot,
      baseCommit,
    );
  }

  updateTaskState(
    db: ProjectStateDb,
    taskId: string,
    state: string,
    attemptId: string | null,
    submissionPending: boolean,
  ): void {
    return updateTaskState(this, db, taskId, state, attemptId, submissionPending);
  }

  recordOpenCodeSessionId(
    db: ProjectStateDb,
    attemptId: string,
    sessionId: string,
    mode: "wrapped" | "stripped",
  ): void {
    return recordOpenCodeSessionId(this, db, attemptId, sessionId, mode);
  }

  recordCandidateAndDiff(
    db: ProjectStateDb,
    taskId: string,
    attemptId: string,
    commitSha: string,
    diffText: string,
  ): void {
    return recordCandidateAndDiff(this, db, taskId, attemptId, commitSha, diffText);
  }

  recordInboxFinding(db: ProjectStateDb, taskId: string, subject: string, detail: string): void {
    return recordInboxFinding(this, db, taskId, subject, detail);
  }

  markAttemptOutcome(
    db: ProjectStateDb,
    taskId: string,
    attemptId: string,
    nextTaskState: string,
    attemptState: "rejected" | "parked" | "fenced",
    outcome: string,
  ): void {
    return markAttemptOutcome(this, db, taskId, attemptId, nextTaskState, attemptState, outcome);
  }

  readVaultKeyInMemory(
    runtime: ActiveProjectRuntime,
  ): Promise<{ readonly provider: string; readonly apiKey: string } | null> {
    return readVaultKeyInMemory(this, runtime);
  }

  providerConnection(
    runtime: ActiveProjectRuntime,
    keyInfo: { readonly provider: string; readonly apiKey: string } | null,
    upstream?: string,
  ): Promise<opencode.ProviderConnection> {
    return providerConnection(this, runtime, keyInfo, upstream);
  }

  notifyJobDegradation(): void {
    return notifyJobDegradation(this);
  }

  ensureProviderRelay(provider: string, apiKey: string, upstream?: string): Promise<ProviderRelay> {
    return ensureProviderRelay(this, provider, apiKey, upstream);
  }

  private terminateLiveSessions(
    runtime: ActiveProjectRuntime | null,
    attemptState: "parked" | "fenced",
    reason: string,
  ): Promise<void> {
    return terminateLiveSessions(this, runtime, attemptState, reason);
  }

  disposeCheckSandboxes(): void {
    return disposeCheckSandboxes(this);
  }

  disposeAdapters(): Promise<void> {
    return disposeAdapters(this);
  }

  persistControlMeta(
    db: ProjectStateDb,
    state: { readonly paused: boolean; readonly stopped: boolean },
  ): void {
    return persistControlMeta(this, db, state);
  }

  emitCodedFiles(
    runtime: ActiveProjectRuntime,
    worktreePath: string,
    taskTitle: string,
    changedFiles: readonly ChangedFile[],
  ): void {
    return emitCodedFiles(this, runtime, worktreePath, taskTitle, changedFiles);
  }

  /** Tasks whose worker already said once that it is blocked. */
  readonly blockedOnce = new Set<string>();

  /** Final checks of this run that could not run. */
  auditNotChecked: string[] = [];
  /** What the app printed during the last final check. */
  auditServerOutput = "";

  /** When the build last reported anything. */
  lastEmitAt = Date.now();

  emit(events: readonly BuildCoordinatorEvent[]): void {
    this.lastEmitAt = Date.now();
    if (!this.opts.onEvents || events.length === 0) return;
    this.opts.onEvents(events);
  }
}
