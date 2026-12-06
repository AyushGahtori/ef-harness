import { RUNTIME_LIMITS } from "../config/runtime-limits.js";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CompletenessGateRunner,
  createCompletenessGateRunner,
  type ChangedFile,
  type GateStaticAuditReport,
  type WorkspaceFile,
} from "@ef-harness/completeness-gate";
import type { GlobalBrokerDb, ProjectStateDb, SqlValue } from "@ef-harness/db";
import { initializeNewRepo, inspectWorkspaceFolder } from "@ef-harness/git-engine";
import { ThreePoolCapacityScheduler } from "@ef-harness/governor";
import {
  CompletionWaveController,
  DeterministicRepoAuditor,
  FeatureIntegratorEngine,
  FinalAuditStore,
  InMemoryBudgetLedger,
  InMemoryFeatureLifecycle,
  LiveRouteCrawler,
  ProjectMergeQueue,
  ShardedFinalProjectAuditor,
  bindCompletenessGateStaticAudit,
  combineLayerA,
  createGitRefCas,
  type AppBootPort,
  type BudgetLedgerPort,
  type CanonicalCatalog,
  type CheckRunnerPort,
  type ConfirmedFinding,
  type FeatureIntegrationResult,
  type FinalProjectAuditorModel,
  type LayerAReport,
  type LeafCommitInput,
  type RepoFile,
  type RepoSnapshot,
  type RequirementRef,
  type ShardInputs,
  type ShardRun,
  type ShardSlice,
  type UiPlaywrightContractVerifierPort,
  type WebRoute,
} from "@ef-harness/integrator";
import {
  GitWorkspace,
  HeftCriticalPathScheduler,
  KnowledgePacketSlicer,
  Phase0ExecutionController,
  createPhase0Stack,
  type Phase0RunResult,
  type ProjectKind,
  type ScheduleGraph,
  type ScheduleTask,
  type SliceGraph,
  type TaskHoldReason,
} from "@ef-harness/planner";
import { LocalBudgetLedger } from "@ef-harness/providers";
import { opencode } from "@ef-harness/runtime-adapters";
import { HarnessRunEngine, createMemoryJobManager } from "@ef-harness/sandbox";
import { isUiProjectKind, type RuntimeSnapshotSection } from "@ef-harness/shared-contracts";
import {
  CROSS_CUTTING_RULE_IDS,
  CleanVerifierRunner,
  bindCompletenessGate,
  canonicalJson,
  sealExpectationDocument,
  sha256Hex,
  verifierLeafAudit,
  type AttemptLeaseView,
  type CasBlobStorePort,
  type CheckResultInsert,
  type CheckResultsPort,
  type DispatchFingerprint,
  type ExpectationDocument,
  type HarnessRunEnginePort,
  type HintLadderPayload,
  type RequiredCheckRef,
  type SurfaceVerifierAdapter,
  type TestEnvOrchestratorPort,
  type VerificationOutcome,
  type WorktreeSlotManagerPort,
} from "@ef-harness/verifier";
import { readNewestEnabledProviderKey } from "../connections/usage-and-keys.js";
import { ModelGatewayError, type ModelGateway } from "../models/model-gateway.js";
import { providerRoute, startProviderRelay, type ProviderRelay, type RelayAttemptPolicy } from "../models/provider-relay.js";
import { resolveDeepSeekTaskPolicy, taskProfileForWorkerBand } from "../models/task-model-policy.js";
import { acp as runtimeAcp } from "@ef-harness/runtime-adapters";
import { DaemonAllowancePacingBridge } from "./allowance-pacing-bridge.js";
import { openEnforcingSelector, type EnforcingSandbox } from "./host-sandbox.js";
import { runInvestigationSweep, type InvestigationSweepRequest } from "./sweep-runner.js";
import {
  dispatchForeignRuntimeAttempt,
  probeAllForeignRuntimes,
  type ForeignRuntimeKey,
  type ForeignRuntimeProbeEntry,
  type RuntimeSelectionMode,
} from "./foreign-runtime-registry.js";
import { runNativeWorkerLoopAttempt } from "./native-worker-driver.js";
import { createWindowsCompatibleAcpSpawner, createWindowsCompatibleCommandRunner } from "./opencode-windows.js";
import {
  buildCheckCommand,
  collectAcceptancePlan,
  createCheckSandbox,
  proveRedBeforeGreen,
  type AcceptanceCheckSpec,
  type AcceptancePlan,
  type CheckSandbox,
} from "./acceptance-checks.js";
import type { LiveActivityEvent } from "../diagnostics/live-activity.js";
import { ApprovalGateStore } from "../pipeline/approval-gate.js";
import type { PersistedPlanSnapshot, PipelineOrchestrator } from "../pipeline/pipeline-orchestrator.js";
import type { ActiveProjectRuntime, ProjectRuntimeManager } from "../project/project-runtime.js";

/** Placeholder used only when no provider key is saved; real sessions go through `ProviderRelay`. */
const FALLBACK_PROBE_BASE_URL = "http://127.0.0.1:18080/v1";
const META_RUNTIME_PROBE = "runtime_probe_snapshot";
const META_BUILD_CONTROL = "build_coordinator_control";
/** Project meta. `"true"` is the explicit red-warning opt-in for unsandboxed runs. */
const META_SANDBOX_UNSANDBOXED = "sandbox_run_unsandboxed";
const HARNESS_VERSION = "ef-harness/0.1.0";

export interface BuildCoordinatorEvent {
  readonly type:
    | "runtime.probed"
    | "build.runtime_relay"
    | "build.runtime_degraded"
    | "build.task_debug"
    | "build.relay_call"
    | "build.relay_call"
    | "build.runtime_degraded"
    | "build.task_debug"
    | "build.phase0"
    | "build.wave_scheduled"
    | "build.task_started"
    | "build.task_audit"
    | "build.task_verified"
    | "build.task_red_before_green"
    | "build.check_executed"
    | "build.feature_landed"
    | "build.feature_refused"
    | "build.task_accepted"
    | "build.task_failed"
    | "build.paused"
    | "build.stopped"
    | "build.completed"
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
    readonly passCondition?: (worktreePath: string) => Promise<{ readonly pass: boolean; readonly observed: unknown }>;
  }>;
  readonly finalAuditPorts?: {
    readonly boot?: AppBootPort;
    readonly browser?: UiPlaywrightContractVerifierPort;
    readonly routes?: readonly WebRoute[];
  };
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

interface ActiveSessionTrack {
  readonly sessionId: string;
  readonly taskId: string;
  readonly attemptId: string;
  readonly mode: "wrapped" | "stripped";
  readonly status: string;
  readonly pid: number;
  readonly worktreePath: string;
  readonly branchName: string;
  readonly adapter: opencode.OpenCodeRuntimeAdapter | null;
}

export interface BuildCoordinatorOptions {
  readonly projectRuntime: ProjectRuntimeManager;
  readonly modelGateway: ModelGateway;
  readonly pipelineOrchestrator: PipelineOrchestrator;
  readonly profileDir: string;
  readonly getBroker: () => GlobalBrokerDb | null;
  readonly openCodeBinaryPath?: string;
  readonly totalRamGb?: number;
  readonly now?: () => number;
  readonly onEvents?: (events: readonly BuildCoordinatorEvent[]) => void;
  readonly onActivity?: (event: LiveActivityEvent, opts?: { readonly ephemeral?: boolean }) => void;
  readonly fallbackWorker?: FallbackWorkerPort;
  readonly relayUpstreamBaseUrl?: string;
}

interface PlannedTaskRow {
  readonly taskId: string;
  readonly featureId: string;
  readonly title: string;
  readonly level: string;
  readonly state: string;
  readonly writeScope: readonly string[];
  readonly dependsOn: readonly string[];
  readonly implementsRequirementIds: readonly string[];
  /** `smoke` marks a scaffolding task that may use the file-existence acceptance check. */
  readonly surface: string | null;
}

export interface FinalAuditSummary {
  readonly ran: boolean;
  readonly runId: string | null;
  readonly reason?: string;
  readonly passed?: boolean;
  readonly blockingFindingCount?: number;
  readonly blockingFindings?: readonly {
    readonly id: string;
    readonly severity: string;
    readonly filePath: string | null;
    readonly detail: string;
  }[];
  readonly layerA?: { readonly passed: boolean; readonly findingCount: number };
  readonly layerB?: { readonly ran: boolean; readonly skipped: boolean; readonly reason: string };
  readonly layerC?: {
    readonly ran: boolean;
    readonly reason?: string;
    readonly shardCount: number;
    readonly confirmedFindings: number;
    readonly discardedFindings: number;
    readonly llmTokens: number;
  };
}

export interface BuildRunResult {
  readonly status: "completed" | "paused" | "stopped" | "failed";
  readonly runtimeMode: RuntimeSelectionMode;
  readonly fallbackActive: boolean;
  readonly acceptedTaskIds: readonly string[];
  readonly failedTaskIds: readonly string[];
  readonly heldTaskIds: readonly string[];
  readonly integrationCommits: Readonly<Record<string, string>>;
  readonly gate0Result: Phase0RunResult | null;
  readonly finalAudit: FinalAuditSummary;
  readonly message: string;
}

function defaultOpenCodeBinaryPath(configured?: string): string {
  if (configured && configured.trim().length > 0) return configured.trim();
  const fromEnv = process.env.OPENCODE_BINARY?.trim();
  if (fromEnv && fromEnv.length > 0) return fromEnv;
  if (process.platform !== "win32") return "opencode";
  const npmGlobal = process.env.APPDATA?.trim();
  return npmGlobal && npmGlobal.length > 0 ? path.join(npmGlobal, "npm", "opencode.cmd") : "opencode";
}

function toProviderId(provider: string): opencode.ProviderId {
  if (
    provider === "openai" ||
    provider === "anthropic" ||
    provider === "openrouter" ||
    provider === "gemini" ||
    provider === "deepseek" ||
    provider === "ollama"
  ) {
    return provider;
  }
  return "openai";
}

function toProjectKind(kind: string | null): ProjectKind {
  if (kind === "cli_tool") return "cli_tool";
  if (kind === "api_service") return "api_service";
  return "web_saas";
}

function buildScheduleGraph(tasks: readonly PlannedTaskRow[], baseCommit: string): ScheduleGraph {
  const successorsMap = new Map<string, { readonly to: string; readonly commDelayMs: number }[]>();
  for (const task of tasks) {
    for (const dep of task.dependsOn) {
      const list = successorsMap.get(dep) ?? [];
      list.push({ to: task.taskId, commDelayMs: 0 });
      successorsMap.set(dep, list);
    }
  }
  const scheduleTasks: ScheduleTask[] = tasks.map((task) => ({
    id: task.taskId,
    featureId: task.featureId,
    featureSlug: task.featureId,
    waveIndex: 1,
    writeScope: [...task.writeScope],
    avgExecTimeMs: 60_000,
    successors: successorsMap.get(task.taskId) ?? [],
    explicit: true,
    optionalPolish: false,
    difficulty: task.level === "L3" ? "complex" : task.level === "L2" ? "standard" : "trivial",
    riskTags: [],
    role: "worker",
    hintStep: 0,
    briefVersion: 1,
    baseCommit,
  }));
  return { tasks: scheduleTasks };
}

function toWorkerLevel(level: string): "junior" | "mid" | "senior" | "principal" {
  const lower = level.toLowerCase();
  if (lower === "l3" || lower === "senior") return "senior";
  if (lower === "l2" || lower === "mid") return "mid";
  if (lower === "principal") return "principal";
  return "junior";
}

function toTaskHoldReason(raw: string): TaskHoldReason {
  if (
    raw === "budget" ||
    raw === "user_pause" ||
    raw === "requirement_change" ||
    raw === "ccr" ||
    raw === "governor" ||
    raw === "editor_overlap"
  ) {
    return raw;
  }
  return "user_pause";
}

/**
 * The sealed check reads the feature snapshot's file bytes. The base tree fails because it does
 * not contain the verified leaf. An empty leaf has nothing to prove, so it contributes no check.
 */
function wiringContentChecks(checkId: string, files: readonly WorkspaceFile[]) {
  const expected = files
    .map((file) => ({ path: normalizePosixRel(file.path), content: file.content }))
    .filter((file) => file.path.length > 0);
  if (expected.length === 0) return [];
  return [
    {
      id: checkId,
      run(snapshot: { readonly files: ReadonlyMap<string, string> }) {
        const missing = expected.filter((file) => snapshot.files.get(file.path) !== file.content);
        if (missing.length > 0) {
          return { pass: false, observed: `verified content missing: ${missing.map((file) => file.path).join(",")}` };
        }
        return { pass: true, observed: `feature tree matches ${expected.length} verified files` };
      },
    },
  ];
}

function readChangedWorkspaceFiles(
  git: GitWorkspace,
  baseSha: string,
  candidateSha: string,
  worktreePath: string,
  range = false,
): { readonly workspaceFiles: WorkspaceFile[]; readonly changedFiles: ChangedFile[]; readonly diffText: string } {
  const changedPaths = range ? git.changedPathsBetween(baseSha, candidateSha) : git.changedPaths(candidateSha);
  const diffText = range ? git.showRangePatch(baseSha, candidateSha) : git.showPatch(candidateSha);
  const workspaceFiles: WorkspaceFile[] = [];
  const changedFiles: ChangedFile[] = [];
  for (const rel of changedPaths) {
    const full = path.join(worktreePath, rel);
    const exists = fs.existsSync(full) && fs.statSync(full).isFile();
    const content = exists ? fs.readFileSync(full, "utf8") : "";
    workspaceFiles.push({ path: rel, content });
    changedFiles.push({
      path: rel,
      status: exists ? "added" : "deleted",
      ...(exists ? { afterText: content } : {}),
    });
  }
  if (workspaceFiles.length === 0 && diffText.trim().length === 0) {
    return { workspaceFiles: [], changedFiles: [], diffText: `base:${baseSha}..${candidateSha}` };
  }
  return { workspaceFiles, changedFiles, diffText };
}

function sqlAll(db: ProjectStateDb, sql: string, params: readonly SqlValue[] = []): Array<Record<string, unknown>> {
  return db.writer.prepare(sql).all(params) as Array<Record<string, unknown>>;
}

function sqlRun(db: ProjectStateDb, sql: string, params: readonly SqlValue[] = []): void {
  db.writer.prepare(sql).run(params);
}

function projectDataDirOf(runtime: ActiveProjectRuntime): string {
  return path.dirname(runtime.stateDbPath);
}

function randomHex(bytes: number): string {
  return crypto.randomBytes(bytes).toString("hex");
}

/** Best-effort recursive delete that tolerates Windows holding handles briefly. */
function removeDirectoryWithRetry(directory: string): void {
  try {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
  } catch {
    // A leftover per-attempt config directory is not a task failure; the next run rewrites it.
  }
}

/**
 * Default acceptance script for a task without sealed expectations: every literal path in the
 * task's write scope must exist in the clean checkout, and at least one source file must exist.
 * (A glob-only scope falls back to the non-empty-source marker.)
 *
 * Legacy path: only an explicitly smoke/phase0 task may reach this. Product tasks are verified by
 * the executable checks collected from `state.db` (see `acceptance-checks.ts`).
 */
function buildScopeAcceptanceScript(writeScope: readonly string[]): string {
  const literals = writeScope.filter((entry) => entry.length > 0 && !/[*?{[!]/.test(entry));
  return [
    'import fs from "node:fs";',
    'import path from "node:path";',
    `const required = ${JSON.stringify(literals)};`,
    "const missing = required.filter((rel) => !fs.existsSync(path.join(process.cwd(), rel)));",
    "const files = [];",
    "const walk = (dir) => {",
    "  if (!fs.existsSync(dir)) return;",
    "  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {",
    "    const full = path.join(dir, entry.name);",
    "    if (entry.isDirectory()) { if (!entry.name.startsWith('.')) walk(full); }",
    '    else if (entry.isFile() && /\\.(ts|tsx|js|mjs|cjs|css|html)$/i.test(entry.name)) files.push(full);',
    "  }",
    "};",
    "walk(process.cwd());",
    "const ok = missing.length === 0 && files.length > 0;",
    'process.stdout.write(JSON.stringify({ tests: [{ id: "scope-acceptance", status: ok ? "pass" : "fail", observed: { missing, fileCount: files.length } }] }));',
    "process.exit(ok ? 0 : 1);",
  ].join("\n");
}

function normalizePosixRel(filePath: string): string {
  return filePath.replaceAll("\\", "/");
}

/** `git status --porcelain -uall` for a repository, or null when git cannot answer. */
function readPorcelain(repoPath: string): readonly string[] | null {
  const result = spawnSync("git", ["-C", repoPath, "status", "--porcelain", "-uall"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 20_000,
  });
  if (result.status !== 0 || typeof result.stdout !== "string") return null;
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.slice(3).trim())
    .filter((line) => line.length > 0);
}

function matchWriteScope(file: string, writeScope: readonly string[]): boolean {
  const normalized = normalizePosixRel(file);
  return writeScope.some((entry) => {
    const scope = normalizePosixRel(entry).replace(/\/$/, "");
    if (scope.length === 0) return false;
    if (scope.includes("*")) {
      const pattern = new RegExp(`^${scope.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`);
      return pattern.test(normalized);
    }
    return normalized === scope || normalized.startsWith(`${scope}/`);
  });
}

/**
 * The git diff is the truth: a turn that reports success but leaves the worktree clean has produced
 * nothing, and a write that escaped into the main repository is a containment breach. Both fail the
 * attempt here instead of flowing into the audit as a pass.
 */
function assertAttemptContainment(input: {
  readonly worktreePath: string;
  readonly mainRepoPath: string;
  readonly mainRepoBaseline: readonly string[];
  readonly writeScope: readonly string[];
}): { readonly reason: string; readonly detail: Record<string, unknown> } | null {
  const worktreePaths = readPorcelain(input.worktreePath);
  if (worktreePaths === null) return null;
  if (worktreePaths.length === 0) {
    return { reason: "empty_candidate_diff", detail: { worktreePaths: [] } };
  }
  const mainRepoPaths = (readPorcelain(input.mainRepoPath) ?? []).filter(
    (entry) => !input.mainRepoBaseline.includes(entry),
  );
  if (mainRepoPaths.length > 0) {
    return { reason: "containment_escape_main_repo", detail: { worktreePaths, mainRepoPaths } };
  }
  const outside = worktreePaths.filter((file) => !matchWriteScope(file, input.writeScope));
  if (outside.length > 0) {
    return { reason: "out_of_scope_write", detail: { worktreePaths, outside } };
  }
  return null;
}

/**
 * Coordinates pre-build runtime probing, Phase 0 execution, HEFT + Three-Pool wave
 * scheduling, isolated worktree execution via OpenCode ACP (with explicit worker-loop
 * fallback), completeness gate static audit, CleanVerifierRunner + hint ladder, and
 * FeatureIntegratorEngine integration.
 */
export class BuildCoordinator {
  private readonly now: () => number;
  private readonly totalRamGb: number;
  private readonly jobs: opencode.WindowsJobObjectPort = new opencode.OsOpenCodeJob();
  private degradedNotified = false;
  private readonly attemptTokens = new Map<string, string>();
  private readonly sandboxJobs = createMemoryJobManager();
  private readonly scheduler = new HeftCriticalPathScheduler();
  private readonly slicer = new KnowledgePacketSlicer();
  private readonly activeSessions = new Map<string, ActiveSessionTrack>();
  private readonly activeAdapters = new Set<opencode.OpenCodeRuntimeAdapter>();
  private readonly attemptPolicies = new Map<string, RelayAttemptPolicy>();
  /** Sandbox engines created for check execution; closed when the build stops. */
  private readonly checkSandboxes: HarnessRunEngine[] = [];
  /** `ProjectMergeQueue.recover()` runs once per process (startup/crash recovery), never per drain. */
  private mergeQueueRecovered = false;
  private lastProbe: RuntimeProbeRecord | null = null;
  private relayState: { readonly provider: string; readonly relay: ProviderRelay } | null = null;
  private pacingBridge: DaemonAllowancePacingBridge | null = null;
  private sandboxChoice: EnforcingSandbox | null = null;
  private paused = false;
  private stopped = false;
  private runningPromise: Promise<BuildRunResult> | null = null;
  private lastRunResult: BuildRunResult | null = null;
  private codingStartedAt: number | null = null;

  constructor(private readonly opts: BuildCoordinatorOptions) {
    this.now = opts.now ?? (() => Date.now());
    this.totalRamGb = opts.totalRamGb ?? Math.max(8, Math.round(os.totalmem() / (1024 * 1024 * 1024)));
  }

  getAllowancePacing(projectId = "default"): DaemonAllowancePacingBridge {
    if (!this.pacingBridge) {
      this.pacingBridge = new DaemonAllowancePacingBridge(projectId, this.opts.getBroker, this.now);
    }
    return this.pacingBridge;
  }

  get isRunning(): boolean {
    return this.runningPromise !== null;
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
    const optedIn = runtime.stateDb.getMeta(META_SANDBOX_UNSANDBOXED) === "true";
    return openEnforcingSelector(optedIn).then((choice) => {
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

  /**
   * Probes OpenCode CLI & ACP support (wrapping Windows `.cmd` cleanly). If OpenCode
   * is missing or non-compliant, switches to `@ef-harness/worker-loop` fallback with
   * an explicit user-visible `fallbackNotice`.
   */
  async probeRuntime(
    overrideBinaryPath?: string,
    explicitRuntime?: ActiveProjectRuntime | null,
    options?: { readonly preferredRuntime?: RuntimeSelectionMode; readonly geminiOptIn?: boolean },
  ): Promise<RuntimeProbeRecord> {
    const runtime = explicitRuntime ?? this.opts.projectRuntime.activeProject();
    const binaryPath = defaultOpenCodeBinaryPath(overrideBinaryPath ?? this.opts.openCodeBinaryPath);
    const keyInfo = runtime ? await this.readVaultKeyInMemory(runtime) : null;

    const probeConnection: opencode.ProviderConnection = runtime
      ? await this.providerConnection(runtime, keyInfo)
      : {
          connectionId: "conn-none",
          provider: "openai",
          model: "gpt-4o",
          baseUrl: FALLBACK_PROBE_BASE_URL,
          paid: false,
        };

    const adapter = new opencode.OpenCodeRuntimeAdapter({
      binaryPath,
      commandRunner: createWindowsCompatibleCommandRunner(),
      spawnAcp: createWindowsCompatibleAcpSpawner(),
      jobs: this.jobs,
      connection: probeConnection,
    });

    const probe = await adapter.probe();
    const auth = await adapter.authStatus();
    const foreignRuntimes = await probeAllForeignRuntimes({
      broker: this.opts.getBroker(),
      openCodeBinaryPath: binaryPath,
      openCodeConnection: probeConnection,
      openCodeJobs: this.jobs,
      ...(options?.geminiOptIn !== undefined ? { geminiOptIn: options.geminiOptIn } : {}),
    });

    const openCodeReady = probe.installed && probe.supportsAcp && probe.trust === "conformance_verified";
    const preferred = options?.preferredRuntime;
    let activeRuntime: RuntimeSelectionMode = openCodeReady ? "opencode" : "worker-loop";
    if (preferred === "worker-loop") {
      activeRuntime = "worker-loop";
    } else if (preferred !== undefined) {
      const entry = foreignRuntimes[preferred];
      activeRuntime = entry.enabled && entry.optedIn && entry.installed && entry.compliant ? preferred : "worker-loop";
    }

    const fallbackActive = activeRuntime === "worker-loop";
    const fallbackNotice = fallbackActive
      ? `OpenCode probe unavailable at "${binaryPath}" (${probe.message}); falling back to @ef-harness/worker-loop.`
      : null;

    const record: RuntimeProbeRecord = {
      binaryPath,
      activeRuntime,
      fallbackActive,
      fallbackNotice,
      foreignRuntimes,
      probe: {
        installed: probe.installed,
        version: probe.version,
        supportsAcp: probe.supportsAcp,
        trust: probe.trust,
        status: probe.status,
        compliant: probe.compliant,
        gateReason: probe.gateReason,
        message: probe.message,
      },
      auth: {
        signedIn: auth.signedIn,
        provider: auth.provider,
        source: auth.source,
      },
      lastProbedAt: this.now(),
    };

    this.lastProbe = record;
    if (runtime && runtime.stateDb.mode === "readwrite") {
      runtime.stateDb.setMeta(META_RUNTIME_PROBE, JSON.stringify(record));
    }
    this.emit([
      {
        type: "runtime.probed",
        payload: {
          activeRuntime: record.activeRuntime,
          fallbackActive: record.fallbackActive,
          fallbackNotice: record.fallbackNotice,
          binaryPath: record.binaryPath,
          probe: record.probe,
        },
      },
    ]);
    return record;
  }

  runtimeSnapshotSection(runtime: ActiveProjectRuntime | null): RuntimeSnapshotSection {
    let record = this.lastProbe;
    if (!record && runtime) {
      const persisted = runtime.stateDb.getMeta(META_RUNTIME_PROBE);
      if (persisted) {
        try {
          record = JSON.parse(persisted) as RuntimeProbeRecord;
        } catch {
          record = null;
        }
      }
    }
    return {
      activeRuntime: record ? (record.activeRuntime === "opencode" ? "opencode" : "worker-loop") : "none",
      fallbackActive: record?.fallbackActive ?? false,
      fallbackNotice: record?.fallbackNotice ?? null,
      binaryPath: record?.binaryPath ?? null,
      probe: record?.probe ?? null,
      auth: record?.auth ?? null,
      activeSessions: [...this.activeSessions.values()].map((s) => ({
        sessionId: s.sessionId,
        taskId: s.taskId,
        attemptId: s.attemptId,
        mode: s.mode,
        status: s.status,
        pid: s.pid,
      })),
      paused: this.paused,
      stopped: this.stopped,
      lastProbedAt: record?.lastProbedAt ?? null,
    };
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

    const runPromise = this.executeBuildLoop(runtime, options).finally(() => {
      if (this.runningPromise === runPromise) {
        this.runningPromise = null;
      }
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
    return this.startBuild(runtime, { ...options, skipPhase0: true });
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

  async stop(runtime?: ActiveProjectRuntime | null, reason = "user_stop"): Promise<void> {
    this.stopped = true;
    const targetRuntime = runtime ?? this.opts.projectRuntime.activeProject();
    if (targetRuntime) {
      this.persistControlMeta(targetRuntime.stateDb, { paused: this.paused, stopped: true });
    }
    await this.terminateLiveSessions(targetRuntime, "fenced", reason);
    void this.sandboxJobs;
    this.emit([{ type: "build.stopped", payload: { reason, timestamp: this.now() } }]);
  }

  async waitForIdle(): Promise<void> {
    if (this.runningPromise) {
      await this.runningPromise.catch(() => undefined);
    }
  }

  private async executeBuildLoop(
    runtime: ActiveProjectRuntime,
    options: BuildRunOptions,
  ): Promise<BuildRunResult> {
    const probe = await this.probeRuntime(options.binaryPath, runtime, {
      ...(options.preferredRuntime !== undefined ? { preferredRuntime: options.preferredRuntime } : {}),
      ...(options.geminiOptIn !== undefined ? { geminiOptIn: options.geminiOptIn } : {}),
    });
    const acceptedTaskIds: string[] = [];
    const failedTaskIds: string[] = [];
    const heldTaskIds = new Set<string>();
    const integrationCommits: Record<string, string> = {};
    /** Per task: the `harness/f/<feature>` tip its verified leaf was squashed onto. */
    const featureCommits: Record<string, string> = {};
    let gate0Result: Phase0RunResult | null = null;

    this.opts.projectRuntime.setPhase("building");

    await this.ensureGitIntegrationRepo(runtime.workspaceDir);
    const git = new GitWorkspace(
      runtime.workspaceDir,
      path.join(projectDataDirOf(runtime), "slots"),
    );

    const planSnapshot = this.opts.pipelineOrchestrator.readPlanSnapshot(runtime.stateDb);
    if (!options.skipPhase0) {
      gate0Result = await this.runPhase0IfNeeded(runtime, planSnapshot);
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
        this.lastRunResult = result;
        return result;
      }
    }

    await this.ensureIntegrationBranch(runtime.workspaceDir);
    const governor = await ThreePoolCapacityScheduler.create({
      totalRamGb: this.totalRamGb,
      dagDisjointWidth: 4,
    });
    const maxRetries = Math.max(0, options.maxRetriesPerTask ?? 2);
    const retryCounts = new Map<string, number>();
    const inFlightFailures = new Set<string>();

    try {
      while (!this.paused && !this.stopped) {
        const allTasks = this.loadWaveTasks(runtime.stateDb);
        const activeHolds = this.loadActiveHolds(runtime.stateDb);
        for (const heldId of activeHolds) heldTaskIds.add(heldId);

        const completedIds = allTasks
          .filter((t) => t.state === "ACCEPTED" || t.state === "MERGED_TO_FEATURE")
          .map((t) => t.taskId);
        for (const id of completedIds) {
          if (!acceptedTaskIds.includes(id)) acceptedTaskIds.push(id);
        }

        const pendingTasks = allTasks.filter(
          (t) => t.state !== "ACCEPTED" && t.state !== "MERGED_TO_FEATURE" && !inFlightFailures.has(t.taskId),
        );
        if (pendingTasks.length === 0) break;

        const runnable = pendingTasks.filter((t) => !activeHolds.has(t.taskId));
        if (runnable.length === 0) break;

        const baseCommitSha = git.head("harness/integration");
        const graph = buildScheduleGraph(allTasks, baseCommitSha);
        const heldRecords = [...activeHolds].map((taskId) => ({
          taskId,
          reason: toTaskHoldReason("user_pause"),
          source: "state.db",
          createdAtMs: this.now(),
        }));
        const admissions = this.scheduler.scheduleReadyWave(graph, options.preset ?? "balanced", {
          hardwarePoolCap: governor.warmExecutionCap,
          worktreeSlotCap: governor.warmExecutionCap,
          governorPressure: governor.currentPressure(),
          completedTaskIds: completedIds,
          holds: heldRecords,
          nowMs: this.now(),
        });

        const runnableMap = new Map(allTasks.map((t) => [t.taskId, t] as const));
        const waveTasks = admissions
          .map((a) => runnableMap.get(a.taskId))
          .filter((t): t is PlannedTaskRow => Boolean(t && !activeHolds.has(t.taskId) && !inFlightFailures.has(t.taskId)));

        const selected = waveTasks.length > 0 ? waveTasks : this.fallbackReadyTasks(runnable, new Set(completedIds));
        if (selected.length === 0) break;

        const pacingBridge = this.getAllowancePacing(runtime.projectId);
        const keyInfo = await this.readVaultKeyInMemory(runtime);
        const pacingProvider = keyInfo?.provider ?? "openai";
        const pacingConnectionId = `conn-${pacingProvider}`;
        const pacingModelId = providerRoute(pacingProvider).model;

        const admittedTasks: Array<{ readonly task: PlannedTaskRow; readonly grantId: string }> = [];
        for (const task of selected) {
          const admission = await pacingBridge.gateSchedulerAdmission({
            governor,
            connectionId: pacingConnectionId,
            provider: pacingProvider,
            modelId: pacingModelId,
            taskId: task.taskId,
          });
          if (!admission.allowed || !admission.grantId) {
            heldTaskIds.add(task.taskId);
            this.emit([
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
            admittedTasks.push({ task, grantId: admission.grantId });
          }
        }

        if (admittedTasks.length === 0) {
          break;
        }

        this.emit([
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

        const waveOutcomes = await Promise.all(
          admittedTasks.map(async ({ task, grantId }) => {
            try {
              return await this.runSingleTask(runtime, git, governor, probe, task, options, retryCounts);
            } finally {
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
          }),
        );

        let progressed = false;
        for (const outcome of waveOutcomes) {
          if (outcome.outcome === "accepted") {
            progressed = true;
            if (!acceptedTaskIds.includes(outcome.taskId)) acceptedTaskIds.push(outcome.taskId);
            // `integrationSha` from a leaf is the feature-branch tip; integration is recorded only
            // after the merge queue lands the feature.
            if (outcome.integrationSha) featureCommits[outcome.taskId] = outcome.integrationSha;
          } else if (outcome.outcome === "retry") {
            const tries = retryCounts.get(outcome.taskId) ?? 0;
            if (tries <= maxRetries) {
              progressed = true;
            } else {
              inFlightFailures.add(outcome.taskId);
              if (!failedTaskIds.includes(outcome.taskId)) failedTaskIds.push(outcome.taskId);
            }
          } else if (outcome.outcome === "held") {
            heldTaskIds.add(outcome.taskId);
          } else {
            inFlightFailures.add(outcome.taskId);
            if (!failedTaskIds.includes(outcome.taskId)) failedTaskIds.push(outcome.taskId);
          }
        }

        if (!progressed || this.paused || this.stopped) break;
      }
    } finally {
      await this.disposeAdapters();
      this.disposeCheckSandboxes();
    }

    // Feature boundary: accepted features are merged into harness/integration by the serialized
    // merge queue, never by the leaf integrator. `landed` is the only source of integration SHAs.
    if (!this.paused && !this.stopped && failedTaskIds.length === 0 && acceptedTaskIds.length > 0) {
      const landing = await this.landAcceptedFeatures(
        runtime,
        git,
        this.loadWaveTasks(runtime.stateDb),
        acceptedTaskIds,
      );
      for (const [featureId, sha] of Object.entries(landing.landed)) {
        for (const task of this.loadWaveTasks(runtime.stateDb)) {
          if (task.featureId === featureId && acceptedTaskIds.includes(task.taskId)) {
            integrationCommits[task.taskId] = sha;
          }
        }
      }
      if (Object.keys(landing.landed).length === 0) {
        this.emit([
          {
            type: "build.feature_refused",
            payload: { featureId: null, refused: landing.refused, reason: "no_feature_landed" },
          },
        ]);
      }
    }

    let finalPhaseStatus: "completed" | "paused" | "stopped" | "failed" = this.stopped
      ? "stopped"
      : this.paused
        ? "paused"
        : failedTaskIds.length > 0
          ? "failed"
          : "completed";

    const finalAudit =
      finalPhaseStatus === "completed"
        ? await this.completionAudit(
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

    const blockingAuditFindings = finalAudit.blockingFindingCount ?? 0;
    if (finalPhaseStatus === "completed" && finalAudit.ran && blockingAuditFindings > 0) {
      finalPhaseStatus = "failed";
    }

    if (finalPhaseStatus === "completed") {
      new ApprovalGateStore(runtime.stateDb, this.now).markFirstBuildCompleted();
      this.opts.projectRuntime.setPhase("complete");
    } else if (finalPhaseStatus === "paused") {
      this.opts.projectRuntime.setPhase("paused");
    }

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
      message:
        finalPhaseStatus === "completed"
          ? `Build completed (${acceptedTaskIds.length} accepted).`
          : finalPhaseStatus === "paused"
            ? "Build paused safely."
            : finalPhaseStatus === "stopped"
              ? "Build stopped cleanly."
              : blockingAuditFindings > 0
                ? `Build failed final audit (${blockingAuditFindings} unwaived critical/high finding(s)).`
                : `Build finished with ${failedTaskIds.length} failed task(s).`,
    };
    this.lastRunResult = summary;
    if (this.codingStartedAt !== null) {
      const elapsedMs = Math.max(0, this.now() - this.codingStartedAt);
      this.codingStartedAt = null;
      this.emit([
        {
          type: "pipeline.stage",
          payload: {
            projectId: runtime.projectId,
            workItemId: runtime.workItemId,
            stage: "coding",
            status: finalPhaseStatus === "completed" ? "complete" : "failed",
            elapsedMs,
          },
        },
      ]);
    }
    this.emit([{ type: "build.completed", payload: { ...summary } }]);
    return summary;
  }

  private async runSingleTask(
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
    if (this.paused || this.stopped || this.loadActiveHolds(runtime.stateDb).has(task.taskId)) {
      return { taskId: task.taskId, outcome: "held" };
    }
    if (task.writeScope.length === 0) {
      this.emit([
        { type: "build.task_failed", payload: { taskId: task.taskId, reason: "missing_write_scope" } },
      ]);
      return { taskId: task.taskId, outcome: "failed" };
    }

    const attemptNumber = (retryCounts.get(task.taskId) ?? 0) + 1;
    retryCounts.set(task.taskId, attemptNumber);
    const attemptId = `att-${task.taskId}-${attemptNumber}-${randomHex(3)}`;
    const baseCommitSha = git.head("harness/integration");
    const branchName = `harness/t/${task.taskId}/${attemptId}`;
    const slotName = `wt-${task.taskId}-${attemptId}`;

    await governor.admitThinking(task.taskId);
    const configDir = path.join(projectDataDirOf(runtime), "opencode-configs", attemptId);
    let worktreePath = "";
    let releaseMcp: (() => Promise<void>) | null = null;
    const adapterRef: { current: opencode.OpenCodeRuntimeAdapter | null } = { current: null };
    let sessionId: string | null = null;

    try {
      git.branch(branchName, baseCommitSha);
      worktreePath = git.checkout(branchName, slotName);
      this.ensureFeatureBranch(git, task.featureId, baseCommitSha);
        // Create the directories the write scope names before the worker starts: opencode writes
        // relative to the worktree root, and with no src/ directory it put the file next to README.md,
        // outside the planned path, so every acceptance check then looked for a missing file.
        for (const scopeEntry of task.writeScope) {
          if (scopeEntry.includes("*")) continue;
          const absoluteScope = path.join(worktreePath, scopeEntry);
          const scopeDirectory = path.extname(absoluteScope) === "" ? absoluteScope : path.dirname(absoluteScope);
          try {
            fs.mkdirSync(scopeDirectory, { recursive: true });
          } catch {
            // An entry outside the worktree is rejected by the completeness gate, not here.
          }
        }

      // Capture the main repository state before the turn so a write that escapes the attempt
      // worktree can be detected as a containment breach rather than silently ignored.
      const mainRepoBaseline = readPorcelain(runtime.workspaceDir) ?? [];
      this.recordAttemptClaim(runtime.stateDb, task, attemptId, attemptNumber, probe.activeRuntime, worktreePath, baseCommitSha);
      if (this.codingStartedAt === null) {
        this.codingStartedAt = this.now();
        this.emit([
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
      this.emit([{ type: "build.task_started", payload: { taskId: task.taskId, attemptId, attemptNumber } }]);

      const compiledBrief = this.compileNarrowBrief(runtime, task, attemptId, baseCommitSha, retryCounts.get(`${task.taskId}:hint`));
      const explicitSpec = options.sealedChecksProvider
        ? await options.sealedChecksProvider({ taskId: task.taskId, featureId: task.featureId, worktreePath })
        : {};
      // Real checks come from `state.db`: visible `check` nodes reached through `verifies` edges and
      // sealed held-back cases from the feature's hidden pool. The file-existence acceptance script
      // exists only for a task that is explicitly smoke/phase0 scaffolding.
      const plan = this.resolveAcceptancePlan(runtime, task, explicitSpec.checks);
      const hasRealCheck =
        plan.checks.length > 0 ||
        explicitSpec.checkCommand !== undefined ||
        explicitSpec.passCondition !== undefined;
      const allowSmokeFallback = task.surface === "smoke";
      if (!hasRealCheck && !allowSmokeFallback) {
        this.emit([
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
        this.activeSessions.delete(attemptId);
        return { taskId: task.taskId, outcome: "failed" };
      }

      const firstSpec = plan.checks[0];
      const checkId = firstSpec?.checkId ?? explicitSpec.checkId ?? `chk-${task.taskId}-leaf`;
      const requirementId =
        firstSpec?.requirementId ??
        explicitSpec.requirementId ??
        (task.implementsRequirementIds[0] ?? `req-${task.taskId}`);
      const pinnedCommand =
        firstSpec !== undefined
          ? buildCheckCommand(firstSpec)
          : explicitSpec.checkCommand ?? [process.execPath, "-e", buildScopeAcceptanceScript(task.writeScope)];

      const keyInfo = await this.readVaultKeyInMemory(runtime);
      const baseConnection = await this.providerConnection(runtime, keyInfo);
      // The child only ever sees a per-attempt token; the vault key stays host-side in the relay.
      const attemptToken = crypto.randomBytes(16).toString("hex");
      this.attemptTokens.set(attemptId, attemptToken);
      const workerPolicy =
        keyInfo?.provider === "deepseek"
          ? resolveDeepSeekTaskPolicy(
              taskProfileForWorkerBand(taskBandForPlannedTask(task), attemptNumber),
            )
          : null;
      if (workerPolicy) {
        this.attemptPolicies.set(attemptToken, {
          model: workerPolicy.model,
          reasoningEffort: workerPolicy.reasoningEffort,
        });
      }
      const connection: opencode.ProviderConnection = keyInfo
        ? {
            ...baseConnection,
            ...(workerPolicy ? { model: workerPolicy.model } : {}),
            apiKey: attemptToken,
          }
        : baseConnection;

      // One sandbox per attempt: it serves the leased `harness.run` tool, the red-before-green
      // proof, and candidate verification.
      const sandbox = await this.createCheckSandbox(runtime);
      const mcpLease = await runtimeAcp.openAttemptMcpLease({
        projectId: runtime.projectId,
        taskId: task.taskId,
        attemptId,
        epoch: attemptNumber,
        worktreePath,
        baseCommit: baseCommitSha,
        goal: task.title,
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
          unsandboxedOptIn: this.sandboxChoice?.unsandboxedOptIn === true,
        }),
      });
      releaseMcp = () => mcpLease.close();
      // A real leased MCP endpoint per attempt: the old placeholder
      // (http://127.0.0.1:18081/mcp) accepted nothing, so a live runtime stalled attaching to it.
      const mcp: opencode.LeasedMcpAttachment = {
        url: mcpLease.url,
        bearerToken: mcpLease.bearerToken,
      };

      if (probe.activeRuntime !== "worker-loop") {
        if (probe.activeRuntime === "opencode") {
          fs.mkdirSync(configDir, { recursive: true });
        }
        const dispatched = await dispatchForeignRuntimeAttempt({
          runtime: probe.activeRuntime,
          attemptId,
          taskId: task.taskId,
          worktreePath,
          configDir,
          brief: compiledBrief,
          writeScope: task.writeScope,
          mustChecklist: [task.title, ...task.implementsRequirementIds],
          pinnedBaseCommitSha: baseCommitSha,
          connection,
          mcp,
          openCodeBinaryPath: probe.binaryPath,
          openCodeJobs: this.jobs,
          ...(options.geminiOptIn !== undefined ? { geminiOptIn: options.geminiOptIn } : {}),
          onOpenCodeAdapter: (created) => {
            adapterRef.current = created;
            this.activeAdapters.add(created);
          },
          onOpenCodeSession: (sid, mode, pid) => {
            sessionId = sid;
            this.notifyJobDegradation();
            this.activeSessions.set(attemptId, {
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
            this.recordOpenCodeSessionId(runtime.stateDb, attemptId, sid, mode);
          },
        });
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
          this.emit([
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
              runtimeMode: probe.activeRuntime,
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
            runtimeMode: probe.activeRuntime,
            sessionId,
          });
        }

        // Containment is asserted after every write path, including the injected test executor:
        // a write that escapes the attempt worktree into the main repository must fail the attempt
        // no matter which seam produced it.
        const containment = assertAttemptContainment({
          worktreePath,
          mainRepoPath: runtime.workspaceDir,
          mainRepoBaseline,
          writeScope: task.writeScope,
        });
        if (containment !== null) {
          this.emit([
            {
              type: "build.task_failed",
              payload: { taskId: task.taskId, attemptId, reason: containment.reason, ...containment.detail },
            },
          ]);
          this.activeSessions.delete(attemptId);
          return { taskId: task.taskId, outcome: "failed" };
        }
      } else {
        const worker = options.fallbackWorker ?? this.opts.fallbackWorker;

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
            this.markAttemptOutcome(runtime.stateDb, task.taskId, attemptId, "CODING", "rejected", fallbackRes.summary);
            return { taskId: task.taskId, outcome: "retry" };
          }
        } else {
          await runNativeWorkerLoopAttempt({
            stateDb: runtime.stateDb,
            telemetryDb: runtime.telemetryDb,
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
            provider: baseConnection.provider,
            model: workerPolicy ? workerPolicy.model : baseConnection.model,
            ...(workerPolicy ? { reasoningEffort: workerPolicy.reasoningEffort } : {}),
            baseUrl: baseConnection.baseUrl,
            apiKey: connection.apiKey ?? "",
            now: this.now,
          });
        }
      }

      if (this.paused || this.stopped || this.loadActiveHolds(runtime.stateDb).has(task.taskId)) {
        git.commitAll(worktreePath, `WIP checkpoint ${task.taskId} (${attemptId})`);
        return { taskId: task.taskId, outcome: "held" };
      }

      const candidateSha = git.commitAll(
        worktreePath,
        `feat(${task.featureId}): ${task.title}\n\nEF-Feature: ${task.featureId}\nEF-Task: ${task.taskId}`,
      );
      if (candidateSha === null || candidateSha === baseCommitSha) {
        // An empty candidate diff must never reach the static audit as a pass.
        this.emit([
          { type: "build.task_failed", payload: { taskId: task.taskId, attemptId, reason: "empty_candidate_diff" } },
        ]);
        this.activeSessions.delete(attemptId);
        return { taskId: task.taskId, outcome: "failed" };
      }

      const { workspaceFiles, changedFiles, diffText } = readChangedWorkspaceFiles(
        git,
        baseCommitSha,
        candidateSha,
        worktreePath,
      );
      this.emitCodedFiles(runtime, worktreePath, task.title, changedFiles);
      this.recordCandidateAndDiff(runtime.stateDb, task.taskId, attemptId, candidateSha, diffText);

      // Completeness Gate static audit on candidate diff.
      this.updateTaskState(runtime.stateDb, task.taskId, "STATIC_AUDIT", attemptId, true);
      const gateRunner: CompletenessGateRunner = createCompletenessGateRunner();
      const staticAuditReport: GateStaticAuditReport = gateRunner.runLeafStaticAudit(
        verifierLeafAudit({
          taskId: task.taskId,
          featureId: task.featureId,
          baseRef: baseCommitSha,
          candidateRef: candidateSha,
          writeScope: [...task.writeScope],
          files: changedFiles,
          workspaceFiles,
          vaultSecrets: keyInfo ? [keyInfo.apiKey] : [],
        }),
      );
      this.emit([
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

      if (!staticAuditReport.passed) {
        const findingSummary = staticAuditReport.findings
          .map((f) => `${f.ruleId} ${f.file}:${String(f.line)} ${f.message}`)
          .join("; ");
        this.recordInboxFinding(runtime.stateDb, task.taskId, "Completeness gate rejected candidate", findingSummary);
        this.markAttemptOutcome(runtime.stateDb, task.taskId, attemptId, "CODING", "rejected", findingSummary);
        retryCounts.set(`${task.taskId}:hint`, 1);
        this.emit([
          {
            type: "build.task_failed",
            payload: { taskId: task.taskId, attemptId, stage: "completeness_gate", findings: staticAuditReport.findings },
          },
        ]);
        return { taskId: task.taskId, outcome: "retry" };
      }

      // Red-before-green: a candidate may only be accepted when the same check is genuinely red on
      // the untouched base commit. The base runs in its own immutable slot, which is always released.
      if (plan.checks.length > 0) {
        let baseSlot = "";
        let verdict: Awaited<ReturnType<typeof proveRedBeforeGreen>>;
        try {
          baseSlot = git.checkout(baseCommitSha, `base-${task.taskId}-${attemptId}`);
          verdict = await proveRedBeforeGreen({
            checks: plan.checks,
            runner: sandbox.runner,
            baseCheckoutPath: baseSlot,
            attemptId,
          });
        } finally {
          if (baseSlot.length > 0) git.removeSlot(baseSlot);
        }
        if (!verdict.ok) {
          const detail = `${verdict.reason}: ${verdict.detail}`;
          this.recordInboxFinding(runtime.stateDb, task.taskId, "Red-before-green refused the check", detail);
          this.markAttemptOutcome(runtime.stateDb, task.taskId, attemptId, "CODING", "rejected", detail);
          this.emit([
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
        this.emit([
          {
            type: "build.task_red_before_green",
            payload: { taskId: task.taskId, attemptId, checks: verdict.reds, stubs: verdict.stubs },
          },
        ]);
      } else {
        this.emit([
          {
            type: "build.task_red_before_green",
            payload: { taskId: task.taskId, attemptId, checks: [], smoke: true },
          },
        ]);
      }

      // Clean Verifier in isolated clean worktree slot + hint ladder.
      this.updateTaskState(runtime.stateDb, task.taskId, "CLEAN_VERIFY", attemptId, true);
      const verification = await this.verifyInCleanCheckout(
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

      this.emit([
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
        const ladderSummary = this.buildHintLadderFeedback(verification.sealedHintLadder, attemptNumber);
        this.markAttemptOutcome(
          runtime.stateDb,
          task.taskId,
          attemptId,
          "CODING",
          "rejected",
          ladderSummary || verification.workerFacing.summary,
        );
        retryCounts.set(`${task.taskId}:hint`, attemptNumber);
        return { taskId: task.taskId, outcome: "retry" };
      }

      // Squash the verified leaf onto harness/f/<feature>. Integration is a separate, queued step.
      const screenBearing = plan.checks.some((check) => check.surface === "browser" || check.kind === "ui");
      const integration = await this.integrateLeafCommit(
        runtime.workspaceDir,
        task,
        candidateSha,
        checkId,
        requirementId,
        workspaceFiles,
        { accepted: verification.accepted, screenBearing },
      );

      if (integration.status === "blocked" || integration.commitSha === null) {
        const msg = `Integrator blocked ${task.taskId}: ${integration.failedConditions.join(",")}`;
        this.markAttemptOutcome(runtime.stateDb, task.taskId, attemptId, "CODING", "rejected", msg);
        return { taskId: task.taskId, outcome: "failed" };
      }

      const featureSha = integration.commitSha;
      this.updateTaskState(runtime.stateDb, task.taskId, "MERGED_TO_FEATURE", null, false);
      sqlRun(
        runtime.stateDb,
        "UPDATE attempts SET state = 'accepted', ended_at = ?, outcome = ? WHERE id = ?",
        [this.now(), `merged_to_feature:${featureSha}`, attemptId],
      );
      this.emit([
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
      return { taskId: task.taskId, outcome: "accepted", integrationSha: featureSha };
    } finally {
      // Retire the attempt credential so a finished attempt can never keep spending.
      const retiredToken = this.attemptTokens.get(attemptId);
      if (retiredToken) this.attemptPolicies.delete(retiredToken);
      this.attemptTokens.delete(attemptId);
      this.activeSessions.delete(attemptId);
      if (adapterRef.current && sessionId) {
        try {
          await adapterRef.current.terminate(sessionId);
        } catch {
          // Ignore teardown error if process already exited.
        }
        await adapterRef.current.closeSession(sessionId).catch(() => undefined);
        this.activeAdapters.delete(adapterRef.current);
      }
      if (worktreePath) {
        try {
          git.removeSlot(worktreePath);
        } catch {
          // Worktree slot cleanup best-effort on stop.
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
      governor.releaseThinking(task.taskId);
    }
  }

  /**
   * Reads the task's executable checks from `state.db`. An explicit provider (tests) wins; otherwise
   * visible `check` nodes and sealed held-back cases for the feature are used.
   */
  private resolveAcceptancePlan(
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
      const plan = collectAcceptancePlan({
        stateDb: runtime.stateDb,
        taskId: task.taskId,
        featureId: task.featureId,
        requirementIds: task.implementsRequirementIds,
      });
      this.emit([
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
      this.emit([{ type: "build.task_debug", payload: { taskId: task.taskId, acceptancePlanError: message } }]);
      return { taskId: task.taskId, featureId: task.featureId, checks: [], requirementIds: [], skipped: [message] };
    }
  }

  /**
   * Runs the post-build completion audit against an immutable checkout of `harness/integration`:
   * Layer A deterministic checks, Layer B live route crawl (for UI projects with boot/browser ports),
   * and Layer C sharded LLM audit via `ShardedFinalProjectAuditor`, persisting all results to `FinalAuditStore`.
   */
  private async completionAudit(
    runtime: ActiveProjectRuntime,
    git: GitWorkspace,
    integrationCommits: Readonly<Record<string, string>>,
    rawProjectKind: string | null,
    options: BuildRunOptions,
  ): Promise<FinalAuditSummary> {
    const integrationSha =
      Object.values(integrationCommits).at(-1) ?? this.gitRevParse(runtime.workspaceDir, "harness/integration");
    if (!integrationSha) {
      return {
        ran: false,
        runId: null,
        reason: "completion wave did not run: no integration commit on harness/integration",
      };
    }

    const slotPath = git.checkout(integrationSha, `final-audit-${randomHex(4)}`);
    this.syncKnowledgeGraphLastRev(runtime.stateDb);
    const store = FinalAuditStore.fromState(runtime.stateDb);
    const controller = new CompletionWaveController({ stateDb: runtime.stateDb, store });
    try {
      const runId = store.beginRun(runtime.projectId);
      const snapshot = this.readCheckoutSnapshot(slotPath);
      const catalog = this.readCanonicalCatalog(runtime.stateDb);
      const shardInputs = this.buildShardInputs(runtime.stateDb, slotPath, integrationSha, snapshot);

      const layerA = await this.runLayerAAudit(runtime, store, runId, slotPath, snapshot);
      const layerBResult = await this.runLayerBAudit(
        store,
        runId,
        rawProjectKind,
        options,
      );
      const layerCResult = await this.runLayerCAudit(
        runtime,
        store,
        runId,
        snapshot,
        catalog,
        shardInputs,
        layerA,
      );

      store.completeRun(runId, 0);

      const allFindings: ConfirmedFinding[] = [
        ...layerA.findings,
        ...layerBResult.findings,
        ...layerCResult.findings,
      ];
      const blocking = allFindings.filter(
        (finding) => !finding.advisory && (finding.severity === "critical" || finding.severity === "high"),
      );

      return {
        ran: true,
        runId,
        passed: blocking.length === 0 && layerA.passed,
        blockingFindingCount: blocking.length,
        ...(blocking.length > 0
          ? {
              blockingFindings: blocking.map((item) => ({
                id: item.id,
                severity: item.severity,
                filePath: item.filePath,
                detail: item.detail,
              })),
            }
          : {}),
        layerA: { passed: layerA.passed, findingCount: layerA.findings.length },
        layerB: layerBResult.summary,
        layerC: layerCResult.summary,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ran: false,
        runId: null,
        reason: `completion wave failed: ${message}`,
      };
    } finally {
      controller.close();
      store.close();
      git.removeSlot(slotPath);
    }
  }

  private syncKnowledgeGraphLastRev(db: ProjectStateDb): void {
    const maxRow = db.writer
      .prepare("SELECT COALESCE(MAX(rev), 0) AS max_rev FROM change_sets")
      .get([]) as { max_rev?: unknown } | undefined;
    const maxRev = Number(maxRow?.max_rev ?? 0);
    const metaRow = db.writer
      .prepare("SELECT value FROM meta WHERE key = 'last_rev'")
      .get([]) as { value?: unknown } | undefined;
    const currentLastRev = Number(metaRow?.value ?? 0);
    if (maxRev > currentLastRev) {
      db.writer
        .prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('last_rev', ?)")
        .run([String(maxRev)]);
    }
  }

  private gitRevParse(cwd: string, ref: string): string | null {
    const res = spawnSync("git", ["-C", cwd, "rev-parse", "--verify", ref], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (res.status !== 0) return null;
    const sha = (res.stdout ?? "").trim();
    return sha.length > 0 ? sha : null;
  }

  private readCheckoutSnapshot(slotPath: string): RepoSnapshot {
    const listed = spawnSync("git", ["-C", slotPath, "ls-files", "-z"], {
      encoding: "buffer",
      windowsHide: true,
    });
    const relPaths: string[] = [];
    if (listed.status === 0 && listed.stdout) {
      for (const raw of listed.stdout.toString("utf8").split("\0")) {
        if (raw.length > 0) relPaths.push(raw.replaceAll("\\", "/"));
      }
    }
    const files: RepoFile[] = [];
    for (const relPath of relPaths) {
      const absPath = path.join(slotPath, relPath);
      if (!fs.existsSync(absPath)) continue;
      const stat = fs.statSync(absPath);
      if (!stat.isFile() || stat.size > 512 * 1024) continue;
      files.push({ path: relPath, content: fs.readFileSync(absPath, "utf8") });
    }
    const entryFile = files.find((file) => file.path === "src/index.ts")?.path ?? files[0]?.path ?? "src/index.ts";
    return { files, entryFile };
  }

  private readCanonicalCatalog(db: ProjectStateDb): CanonicalCatalog {
    const reqRows = sqlAll(
      db,
      `SELECT id FROM nodes WHERE kind IN ('requirement','spec_item') AND status = 'active'`,
    ) as Array<{
      id?: unknown;
    }>;
    const ruleRows = sqlAll(db, `SELECT id FROM nodes WHERE kind = 'rule' AND status = 'active'`) as Array<{
      id?: unknown;
    }>;
    const checkNodeRows = sqlAll(
      db,
      `SELECT id FROM nodes WHERE kind IN ('check','contract','acceptance_check') AND status = 'active'`,
    ) as Array<{ id?: unknown }>;
    const checkResultRows = sqlAll(db, `SELECT DISTINCT check_id FROM check_results`) as Array<{
      check_id?: unknown;
    }>;
    const acceptanceRows = (() => {
      try {
        return sqlAll(db, `SELECT DISTINCT check_id FROM acceptance_checks`) as Array<{ check_id?: unknown }>;
      } catch {
        return [];
      }
    })();

    const requirementIds = reqRows.map((row) => row.id).filter((id): id is string => typeof id === "string");
    const ruleIds = ruleRows.map((row) => row.id).filter((id): id is string => typeof id === "string");
    const checkIds = Array.from(
      new Set([
        ...checkNodeRows.map((row) => row.id).filter((id): id is string => typeof id === "string"),
        ...checkResultRows.map((row) => row.check_id).filter((id): id is string => typeof id === "string"),
        ...acceptanceRows.map((row) => row.check_id).filter((id): id is string => typeof id === "string"),
      ]),
    );
    return { requirementIds, ruleIds, checkIds };
  }

  private buildShardInputs(
    db: ProjectStateDb,
    slotPath: string,
    integrationSha: string,
    snapshot: RepoSnapshot,
  ): ShardInputs {
    const featureRows = sqlAll(
      db,
      `SELECT id, title FROM nodes WHERE kind = 'feature' AND status = 'active' ORDER BY id ASC`,
    ) as Array<{ id?: unknown; title?: unknown }>;
    const reqRows = sqlAll(
      db,
      `SELECT id, title, text, fields FROM nodes WHERE kind IN ('requirement','spec_item') AND status = 'active' ORDER BY id ASC`,
    ) as Array<{ id?: unknown; title?: unknown; text?: unknown; fields?: unknown }>;
    const ruleRows = sqlAll(
      db,
      `SELECT id, title, text FROM nodes WHERE kind = 'rule' AND status = 'active' ORDER BY id ASC`,
    ) as Array<{ id?: unknown; title?: unknown; text?: unknown }>;

    const baseSha =
      this.gitRevParse(slotPath, `${integrationSha}~1`) ??
      (() => {
        const root = spawnSync("git", ["-C", slotPath, "rev-list", "--max-parents=0", integrationSha], {
          encoding: "utf8",
          windowsHide: true,
        });
        return root.status === 0 ? (root.stdout ?? "").trim().split(/\r?\n/)[0] ?? null : null;
      })();

    const tasks = this.loadWaveTasks(db);
    const reqsByFeature = new Map<string, RequirementRef[]>();
    for (const row of reqRows) {
      if (typeof row.id !== "string") continue;
      const fields = this.parseJsonValue<Record<string, unknown>>(row.fields, {});
      const featureId = typeof fields.feature === "string" ? fields.feature : "";
      const text =
        (typeof fields.text === "string" && fields.text.trim()) ||
        (typeof row.text === "string" && row.text.trim()) ||
        (typeof row.title === "string" ? row.title : row.id);
      const list = reqsByFeature.get(featureId) ?? [];
      list.push({ id: row.id, text });
      reqsByFeature.set(featureId, list);
    }

    const features: ShardSlice[] = [];
    for (const row of featureRows) {
      if (typeof row.id !== "string") continue;
      const featureId = row.id;
      const featureTasks = tasks.filter((task) => task.featureId === featureId);
      const scopes = new Set(featureTasks.flatMap((task) => task.writeScope));
      const featureFiles =
        scopes.size > 0
          ? snapshot.files.filter((file) => scopes.has(file.path))
          : snapshot.files;
      const reqIdsFromTasks = new Set(featureTasks.flatMap((task) => task.implementsRequirementIds));
      const directReqs = reqsByFeature.get(featureId) ?? [];
      const seenReq = new Set(directReqs.map((r) => r.id));
      const requirements = [...directReqs];
      for (const reqRow of reqRows) {
        if (typeof reqRow.id === "string" && reqIdsFromTasks.has(reqRow.id) && !seenReq.has(reqRow.id)) {
          seenReq.add(reqRow.id);
          const fields = this.parseJsonValue<Record<string, unknown>>(reqRow.fields, {});
          const text =
            (typeof fields.text === "string" && fields.text.trim()) ||
            (typeof reqRow.title === "string" ? reqRow.title : reqRow.id);
          requirements.push({ id: reqRow.id, text });
        }
      }
      const diffPaths = featureFiles.map((file) => file.path);
      const diff = baseSha ? this.gitDiffForPaths(slotPath, baseSha, integrationSha, diffPaths) : "";
      features.push({
        id: featureId,
        requirements,
        files: featureFiles.length > 0 ? featureFiles : snapshot.files,
        diff,
      });
    }

    const rules: ShardSlice[] = [];
    for (const row of ruleRows) {
      if (typeof row.id !== "string") continue;
      const text =
        (typeof row.text === "string" && row.text.trim()) ||
        (typeof row.title === "string" ? row.title : row.id);
      rules.push({
        id: row.id,
        requirements: [{ id: row.id, text }],
        files: snapshot.files,
        diff: "",
        active: true,
      });
    }

    return { features, seams: [], rules };
  }

  private parseJsonValue<T>(raw: unknown, fallback: T): T {
    if (typeof raw !== "string" || raw.trim().length === 0) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  private gitDiffForPaths(slotPath: string, baseSha: string, headSha: string, paths: readonly string[]): string {
    const args = ["-C", slotPath, "diff", `${baseSha}..${headSha}`];
    if (paths.length > 0) {
      args.push("--", ...paths);
    }
    const res = spawnSync("git", args, { encoding: "utf8", windowsHide: true });
    return res.status === 0 ? (res.stdout ?? "") : "";
  }

  private async runLayerAAudit(
    runtime: ActiveProjectRuntime,
    store: FinalAuditStore,
    runId: string,
    slotPath: string,
    snapshot: RepoSnapshot,
  ): Promise<LayerAReport> {
    const auditor = new DeterministicRepoAuditor({
      fixCostUnits: 1n,
      staticAudit: bindCompletenessGateStaticAudit(createCompletenessGateRunner(), {
        fixCostUnits: 1n,
        entryPoints: [snapshot.entryFile],
      }),
    });
    const sandbox = await this.createCheckSandbox(runtime);
    const pkgJsonPath = path.join(slotPath, "package.json");
    const pkgScripts: Record<string, string> = fs.existsSync(pkgJsonPath)
      ? (this.parseJsonValue<{ scripts?: Record<string, string> }>(fs.readFileSync(pkgJsonPath, "utf8"), {}).scripts ?? {})
      : {};

    const scriptNameFor = (kind: "production_build" | "typecheck" | "lint"): string | null => {
      if (kind === "production_build") return typeof pkgScripts.build === "string" ? "build" : null;
      if (kind === "typecheck") return typeof pkgScripts.typecheck === "string" ? "typecheck" : null;
      return typeof pkgScripts.lint === "string" ? "lint" : null;
    };

    const checkRunner: CheckRunnerPort = {
      async run(kind) {
        const script = scriptNameFor(kind);
        if (!script) {
          return { passed: true, detail: `no ${kind} script configured in package.json` };
        }
        const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
        const execResult = await sandbox.engine.executeSandboxedCommand({
          attemptId: `final-audit-${kind}-${randomHex(2)}`,
          worktreePath: slotPath,
          command: [pnpmCmd, "run", script],
          timeoutMs: 60_000,
          priority: "verifier",
        });
        return {
          passed: execResult.exitCode === 0,
          detail: execResult.stdoutSummary || `${script} exited with ${execResult.exitCode}`,
        };
      },
    };

    const checks = [
      await auditor.staticAuditCheck(snapshot),
      await auditor.secretScanCheck(snapshot),
      auditor.migrationCheck(snapshot),
      auditor.envExampleCheck(snapshot),
      await auditor.commandCheck("production_build", checkRunner),
      await auditor.commandCheck("typecheck", checkRunner),
      await auditor.commandCheck("lint", checkRunner),
    ];
    for (const check of checks) {
      store.saveCheck(runId, check);
    }
    return combineLayerA(checks);
  }

  private async runLayerBAudit(
    store: FinalAuditStore,
    runId: string,
    rawProjectKind: string | null,
    options: BuildRunOptions,
  ): Promise<{
    readonly summary: { readonly ran: boolean; readonly skipped: boolean; readonly reason: string };
    readonly findings: readonly ConfirmedFinding[];
  }> {
    const kind = toProjectKind(rawProjectKind);
    if (!isUiProjectKind(kind)) {
      return {
        summary: { ran: false, skipped: true, reason: "non-UI project" },
        findings: [],
      };
    }
    const boot = options.finalAuditPorts?.boot;
    const browser = options.finalAuditPorts?.browser;
    if (!boot || !browser) {
      return {
        summary: { ran: false, skipped: true, reason: "no boot or browser port configured for Layer B" },
        findings: [],
      };
    }
    const crawler = new LiveRouteCrawler();
    const report = await crawler.crawl({
      kind,
      routes: options.finalAuditPorts?.routes ?? [{ path: "/" }],
      commands: [],
      operations: [],
      boot,
      browser,
      commandsExec: {
        async exec(argv) {
          void argv;
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      },
      fixCostUnits: 1n,
      onCheck: (check) => store.saveCheck(runId, check),
    });
    return {
      summary: {
        ran: true,
        skipped: false,
        reason: report.passed ? "all routes clean" : `${report.findings.length} route finding(s)`,
      },
      findings: report.findings,
    };
  }

  private createFinalAuditBudgetLedgerPort(localLedger: LocalBudgetLedger, modelId: string): BudgetLedgerPort {
    const delegate = new InMemoryBudgetLedger();
    const reservations = new Map<string, { readonly scopeId: string; readonly units: bigint; readonly purpose: string }>();
    return {
      ensureCompletionScopes: (input) => delegate.ensureCompletionScopes(input),
      getBudgetRemaining: (scopeId) => delegate.getBudgetRemaining(scopeId),
      getScopeSnapshot: (scopeKind, scopeId) => delegate.getScopeSnapshot(scopeKind, scopeId),
      reserveAcrossScopes: (input) => {
        const res = delegate.reserveAcrossScopes(input);
        if (res) {
          reservations.set(res.reservationId, {
            scopeId: input.scopeId,
            units: input.units,
            purpose: input.purpose,
          });
        }
        return res;
      },
      settleReservation: (reservationId) => {
        delegate.settleReservation(reservationId);
        const meta = reservations.get(reservationId);
        if (meta) {
          localLedger.record({
            entryId: localLedger.nextId(),
            connectionId: null,
            modelId,
            priceTableVersion: "final-audit-v1",
            pricingSource: "estimated",
            pricingStatus: "estimated",
            estimated: true,
            label: `${meta.purpose}:${meta.scopeId}`,
            costMicroUsd: meta.units,
            inputTokens: meta.units,
            outputTokens: 0n,
            cachedReadTokens: 0n,
            cacheWriteTokens: 0n,
            reasoningTokens: 0n,
          });
        }
      },
      releaseReservation: (reservationId) => {
        delegate.releaseReservation(reservationId);
        reservations.delete(reservationId);
      },
    };
  }

  private async runLayerCAudit(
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
    const sharded = new ShardedFinalProjectAuditor();
    const plannedShards = sharded.plan(shardInputs);
    if (plannedShards.length === 0) {
      return {
        summary: {
          ran: false,
          reason: "no shards planned for Layer C audit",
          shardCount: 0,
          confirmedFindings: 0,
          discardedFindings: 0,
          llmTokens: 0,
        },
        findings: [],
      };
    }

    const localLedger = new LocalBudgetLedger();
    const modelId = this.opts.modelGateway.routingSummary().roles.discoveryStrongerReviewer;
    const budgetLedger = this.createFinalAuditBudgetLedgerPort(localLedger, modelId);
    const scopes = await budgetLedger.ensureCompletionScopes({
      projectId: runtime.projectId,
      projectLimitUnits: RUNTIME_LIMITS.finalAuditProjectLimitUnits,
    });
    const receiptSummary = layerA.checks.map((check) => `${check.id}=${check.passed ? "pass" : "fail"}`).join("\n");
    const roleAdapter = this.opts.modelGateway.adapterForRole("discoveryStrongerReviewer");
    const auditorModel: FinalProjectAuditorModel = {
      async audit(input) {
        const isCriticalShard = /\b(auth|payment|stripe|money|secret|security|injection|rls|permission|tenant)\b/i.test(
          input.prompt,
        );
        const response = await roleAdapter.completeTurn({
          zone2: "Return strictly one valid JSON object matching the final project audit shard schema.",
          messages: [{ role: "user", text: input.prompt }],
          expectJson: true,
          allowUnparsedJson: true,
          feature: "final-audit",
          taskProfile: { kind: "final_audit", criticality: isCriticalShard ? "critical" : "high" },
        });
        if (response.parsed) return response.parsed;
        try {
          return JSON.parse(response.text) as unknown;
        } catch {
          return response.text;
        }
      },
    };

    let shardRuns: ShardRun[];
    try {
      shardRuns = await sharded.run(
        {
          projectId: runtime.projectId,
          inputs: shardInputs,
          catalog,
          files: snapshot.files,
          receiptSummary,
          model: auditorModel,
          ledger: budgetLedger,
          auditScopeId: scopes.auditScopeId,
          costPerShardUnits: RUNTIME_LIMITS.finalAuditCostPerShardUnits,
          fixCostUnits: 1n,
          onShard: (run) => {
            store.saveShard(runId, run);
          },
        },
        plannedShards,
      );
    } catch (error) {
      if (error instanceof ModelGatewayError && error.code === "no_provider_key") {
        return {
          summary: {
            ran: false,
            reason: "no model connection for Layer C sharded audit",
            shardCount: plannedShards.length,
            confirmedFindings: 0,
            discardedFindings: 0,
            llmTokens: 0,
          },
          findings: [],
        };
      }
      throw error;
    }

    const findings = shardRuns.flatMap((run) => run.findings);
    const discarded = shardRuns.reduce((sum, run) => sum + run.discarded, 0);
    const llmTokens = shardRuns.reduce((sum, run) => sum + run.llmTokens, 0);
    return {
      summary: {
        ran: true,
        shardCount: shardRuns.length,
        confirmedFindings: findings.length,
        discardedFindings: discarded,
        llmTokens,
      },
      findings,
    };
  }

  /**
   * Sandboxed runner for red-before-green and candidate verification.
   * A, B, and D are enforcing. Tier C cannot run in a checkout that already has files.
   * With no A/B/D tier, unsandboxed execution happens only when the project opted in.
   */
  private async createCheckSandbox(runtime: ActiveProjectRuntime): Promise<CheckSandbox> {
    const choice =
      this.sandboxChoice ??
      (await openEnforcingSelector(runtime.stateDb.getMeta(META_SANDBOX_UNSANDBOXED) === "true"));
    this.sandboxChoice = choice;
    const open = (dataDir: string): CheckSandbox =>
      createCheckSandbox({
        dataDir,
        projectId: runtime.projectId,
        stateDbPath: runtime.stateDbPath,
        isolation: choice.selector,
        tierProvider: choice.provider,
        unsandboxedOptIn: choice.unsandboxedOptIn,
      });
    try {
      const sandbox = open(projectDataDirOf(runtime));
      this.checkSandboxes.push(sandbox.engine);
      return sandbox;
    } catch {
      const fallback = open(fs.mkdtempSync(path.join(os.tmpdir(), "ef-check-sandbox-")));
      this.checkSandboxes.push(fallback.engine);
      return fallback;
    }
  }

  private async verifyInCleanCheckout(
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
    passCondition?: (worktreePath: string) => Promise<{ readonly pass: boolean; readonly observed: unknown }>,
  ): Promise<VerificationOutcome> {
    const blobs = new Map<string, Uint8Array>();
    const cas: CasBlobStorePort = {
      async get(digest: string): Promise<Uint8Array | null> {
        return blobs.get(digest) ?? null;
      },
      async put(bytes: Uint8Array): Promise<string> {
        const digest = sha256Hex(bytes);
        blobs.set(digest, bytes);
        return digest;
      },
    };

    const runnerBytes = Buffer.from("clean-verifier-runner@1", "utf8");
    const runnerDigest = await cas.put(runnerBytes, { retention: "evidence", label: "runner" });
    const configBytes = Buffer.from(canonicalJson({ checkId, taskId: task.taskId }), "utf8");
    const configDigest = await cas.put(configBytes, { retention: "evidence", label: "config" });

    // A smoke/phase0 task keeps the file-existence acceptance script; every other task is verified
    // by the executable checks that were read out of `state.db`.
    const verificationChecks: readonly AcceptanceCheckSpec[] =
      plan.checks.length > 0
        ? plan.checks
        : [
            {
              checkId,
              checkVersion: 1,
              requirementId,
              visibility: "visible",
              kind: "smoke",
              surface: "unit",
              entryPoint: "",
              input: "",
              expected: { ok: true },
              assertion: "write-scope acceptance script",
              command: pinnedCommand,
              legacy: true,
            },
          ];

    const expectationDoc: ExpectationDocument = {
      checks: verificationChecks.map((spec) => ({
        checkId: spec.checkId,
        checkVersion: spec.checkVersion,
        input: { taskId: task.taskId },
        // The kernel is the judge: the sealed document carries the check's real expectation and the
        // surface verifier reports the raw observed value. Comparing inside the sandbox would move
        // a held-back expectation into the untrusted execution environment.
        expected: spec.legacy === true ? { ok: true } : spec.expected,
      })),
      binders: [],
    };
    const sealedBytes = sealExpectationDocument(expectationDoc);
    const sealedSha = sha256Hex(sealedBytes);
    const expectationDigest = await cas.put(sealedBytes, {
      retention: "evidence",
      label: `expectation:${checkId}`,
    });

    const dispatch: DispatchFingerprint = {
      runnerSha256: sha256Hex(runnerBytes),
      commandSha256: sha256Hex(canonicalJson(pinnedCommand)),
      configSha256: sha256Hex(configBytes),
      expectationsSha256: sealedSha,
      pinnedCommand,
      runnerDigest,
      configDigest,
      expectationDigest,
    };

    const requiredChecks: RequiredCheckRef[] = verificationChecks.map((spec) => ({
      checkId: spec.checkId,
      checkVersion: spec.checkVersion,
      requirementId: spec.requirementId,
      visibility: spec.visibility === "sealed" ? "held_back" : "visible",
      ruleId: null,
      surface: "unit",
      flaky: false,
    }));

    const statePort: CheckResultsPort = {
      async readAttemptLease(id: string): Promise<AttemptLeaseView> {
        return {
          attemptId: id,
          ttlMs: 30 * 60 * 1000,
          submissionPending: true,
          epoch: 1,
          state: "CLEAN_VERIFY",
        };
      },
      async listRequiredChecks(): Promise<readonly RequiredCheckRef[]> {
        return requiredChecks;
      },
      async insertCheckResult(row: CheckResultInsert): Promise<void> {
        const payloadJson = JSON.stringify({ feature: task.featureId, checkId: row.checkId, requirementId, status: row.status });
        const csId = `cs-chk-${attemptId}`;
        sqlRun(
          runtime.stateDb,
          `INSERT OR IGNORE INTO change_sets(id, rev, origin, author, created_at, summary)
           VALUES (?, (SELECT COALESCE(MAX(rev), 0) + 1 FROM change_sets), 'kernel', 'clean-verifier', ?, 'clean verifier check node')`,
          [csId, row.recordedAt],
        );
        sqlRun(
          runtime.stateDb,
          `INSERT OR IGNORE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
           VALUES (?, 'check', 1, ?, ?, ?, ?, 'active', ?, 1, 1)`,
          [row.checkId, sha256Hex(payloadJson), `Check ${row.checkId}`, "", payloadJson, csId],
        );
        sqlRun(
          runtime.stateDb,
          `INSERT OR REPLACE INTO check_results(check_id, attempt, check_version, artifact_digest, status, receipt, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [row.checkId, row.attempt, row.checkVersion, row.artifactDigest, row.status, row.receipt, row.recordedAt],
        );
      },
    };

    const slots: WorktreeSlotManagerPort = {
      async checkoutImmutable(req) {
        const slotPath = git.checkout(req.commitSha, `verify-${attemptId}-${randomHex(2)}`);
        return {
          slotId: `verify-${attemptId}`,
          commitSha: req.commitSha,
          worktreePath: slotPath,
          kind: "verifier",
        };
      },
      async attachLockedDependencies(): Promise<void> {
        // Locked node_modules resolution stays isolated per clean checkout.
      },
      async release(slot): Promise<void> {
        git.removeSlot(slot.worktreePath);
      },
    };

    const environments: TestEnvOrchestratorPort = {
      async provision(req) {
        return {
          id: `env-${attemptId}-${req.replay ? "replay" : "primary"}`,
          tier: req.tier,
          isolatedFromAttemptId: req.isolatedFromAttemptId,
          vars: () => ({ EF_EXPECTED_NONEMPTY_SRC: "1" }),
          destroy: async () => undefined,
        };
      },
    };

    const engine: HarnessRunEnginePort = {
      async runPinned(req) {
        return governor.runExecution(
          {
            taskId: task.taskId,
            role: "verifier",
            commandClass: "vitest",
            command: req.command.join(" "),
            timeoutMs: 30_000,
            attemptId: req.attemptId,
          },
          async () => {
            // No bare spawnSync on a check path: the pinned command runs in the same sandbox as the
            // oracle checks, and its full body is read back from the artifact store.
            const raw = await sandbox.engine.executeSandboxedCommand({
              attemptId: `pinned-${req.attemptId}`.replace(/[^A-Za-z0-9._-]+/g, "-"),
              worktreePath: req.cwd,
              command: req.command,
              timeoutMs: 30_000,
              priority: "verifier",
            });
            let stdoutText = raw.stdoutSummary;
            if (raw.artifactId.length > 0) {
              try {
                stdoutText = (await sandbox.artifacts.readRaw(raw.artifactId)).toString("utf8");
              } catch {
                stdoutText = raw.stdoutSummary;
              }
            }
            return {
              exitCode: raw.exitCode,
              reporterBody: stdoutText,
              trace: Buffer.from(stdoutText, "utf8"),
              log: Buffer.from(raw.stderrSummary, "utf8"),
            };
          },
        );
      },
    };

    const gate = bindCompletenessGate(createCompletenessGateRunner(), (input) =>
      verifierLeafAudit({
        taskId: input.taskId,
        featureId: task.featureId,
        candidateRef: input.commitSha,
        writeScope: [...task.writeScope],
        files: changedFiles,
        workspaceFiles,
        vaultSecrets,
      }),
    );

    const runner = new CleanVerifierRunner({
      slots,
      environments,
      engine,
      gate,
      cas,
      state: statePort,
      now: this.now,
    });

    const specsById = new Map(verificationChecks.map((spec) => [spec.checkId, spec]));
    const unitAdapter: SurfaceVerifierAdapter = {
      id: "oracle-surface",
      supports: () => true,
      collect: async (input) => {
        const results = [];
        for (const chk of input.checks) {
          const spec = specsById.get(chk.checkId);
          if (spec === undefined) {
            results.push({
              checkId: chk.checkId,
              observed: { ok: false },
              hasObserved: true,
              reporterStatus: "error" as const,
              signals: null,
              trace: Buffer.from("", "utf8"),
              log: Buffer.from(`no executable specification for ${chk.checkId}`, "utf8"),
            });
            continue;
          }
          // The pinned command runs in the sandbox against the immutable clean checkout; the verdict
          // comes from the oracle body read back out of the artifact store, never from a bare exit code.
          const executed = await sandbox.runner.run({
            attemptId,
            checkoutPath: input.checkoutPath,
            spec,
          });
          let pass = executed.status === "pass";
          if (passCondition !== undefined) {
            const custom = await passCondition(input.checkoutPath);
            pass = pass && custom.pass;
          }
          this.emit([
            {
              type: "build.check_executed",
              payload: {
                taskId: task.taskId,
                attemptId,
                checkId: executed.checkId,
                requirementId: spec.requirementId,
                visibility: spec.visibility,
                status: executed.status,
                failure: executed.failure,
                tier: executed.tier,
                provider: executed.provider,
                unsandboxedOptIn: executed.unsandboxedOptIn,
                artifactId: executed.artifactId,
              },
            },
          ]);
          if (!pass) {
            this.recordInboxFinding(
              runtime.stateDb,
              task.taskId,
              `Check ${executed.checkId} failed`,
              `${String(executed.failure)} on ${spec.entryPoint}: ${executed.detail ?? "no detail"}`,
            );
          }
          results.push({
            checkId: chk.checkId,
            // The oracle reports the raw observed value; `judgeEvidence` compares it to the sealed
            // expectation in the kernel. A legacy smoke script keeps its `{ ok }` contract.
            observed: spec.legacy === true ? { ok: pass } : executed.observed,
            hasObserved: true,
            reporterStatus: pass ? ("pass" as const) : ("fail" as const),
            signals: null,
            trace: Buffer.from(executed.stdout, "utf8"),
            log: Buffer.from(`${executed.stderr}\n${executed.detail ?? ""}`, "utf8"),
          });
        }
        return results;
      },
    };
    runner.registerSurfaceVerifier(unitAdapter);

    const inScopeRuleIds = CROSS_CUTTING_RULE_IDS.filter(() => false);

    return runner.verifyCandidate({
      taskId: task.taskId,
      attemptId,
      commitSha: candidateSha,
      artifactDigest: `sha256:${sha256Hex(candidateSha)}`,
      workerWorktreePath,
      workerWorktreeId: `worker-${attemptId}`,
      dependencyLockDigest: `lock:${sha256Hex("none")}`,
      elapsedMs: 1_000,
      sandboxTier: 0,
      workerLocalCheckIds: [],
      inScopeRuleIds,
      dispatch,
    });
  }

  /**
   * Squashes one verified leaf onto `refs/heads/harness/f/<featureId>`.
   *
   * `mode: "m3_queue"` stops the integrator at `QUEUED_FOR_MERGE`: the leaf reaches the feature
   * branch only, and `harness/integration` moves afterwards through `ProjectMergeQueue`. The DONE
   * claims carry the real verification verdict, never a constant.
   */
  private async integrateLeafCommit(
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
      requirements: [{ id: requirementId, checkStatus: evidence.accepted ? "pass" : "fail", waiverApproved: false }],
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

  /**
   * The feature boundary. Every accepted feature is enqueued on the serialized
   * `ProjectMergeQueue`, which merges `harness/f/<feature>` into `harness/integration` with
   * `--no-ff`, runs the CombinedRegressionGate, and evaluates the seven DONE conditions. A refused
   * feature stays on its own branch and is reported with the queue trace.
   */
  private async landAcceptedFeatures(
    runtime: ActiveProjectRuntime,
    git: GitWorkspace,
    tasks: readonly PlannedTaskRow[],
    acceptedTaskIds: readonly string[],
  ): Promise<{ readonly landed: Record<string, string>; readonly refused: Record<string, string> }> {
    const landed: Record<string, string> = {};
    const refused: Record<string, string> = {};
    const dataDir = projectDataDirOf(runtime);
    const choice =
      this.sandboxChoice ??
      (await openEnforcingSelector(runtime.stateDb.getMeta(META_SANDBOX_UNSANDBOXED) === "true"));
    this.sandboxChoice = choice;
    const queue = new ProjectMergeQueue({
      repo: runtime.workspaceDir,
      stateFile: runtime.stateDbPath,
      now: this.now,
      telemetryDbPath: path.join(dataDir, "telemetry.db"),
      artifactRoot: path.join(dataDir, "check-artifacts"),
      isolation: choice.selector,
      onCommitted: () => runtime.stateDb.adoptDataVersion(),
    });
    try {
      // `recover()` also drops the ref lease and requeues STAGING rows; per the queue contract it
      // belongs to startup/crash recovery, so it runs at most once per process.
      if (!this.mergeQueueRecovered) {
        this.mergeQueueRecovered = true;
        queue.recover();
      }
      const accepted = new Set(acceptedTaskIds);
      const featureIds = [...new Set(tasks.map((task) => task.featureId))];
      const earlierDone: string[] = [];
      for (const featureId of featureIds) {
        if (this.paused || this.stopped) break;
        const featureTasks = tasks.filter((task) => task.featureId === featureId);
        if (featureTasks.length === 0) continue;
        if (!featureTasks.every((task) => accepted.has(task.taskId))) continue;
        const request = await this.buildMergeRequest(runtime, git, featureId, featureTasks, earlierDone);
        if (request === null) {
          refused[featureId] = "feature branch has no landed leaf or no executable check";
          continue;
        }
        try {
          queue.enqueue(request);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (/already landed/i.test(message)) {
            earlierDone.push(featureId);
            continue;
          }
          throw error;
        }
        const report = await queue.drain();
        const hit = report.landed.find((item) => item.featureId === featureId);
        if (hit !== undefined && hit.mergeSha.length > 0) {
          landed[featureId] = hit.mergeSha;
          earlierDone.push(featureId);
          this.emit([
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
            | { readonly trace?: string }
            | undefined;
          refused[featureId] = evicted?.trace ?? report.blocked ?? "merge queue refused the feature";
          this.emit([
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

  /** Builds the merge request from real state: feature tip checks, scopes, and changed paths. */
  private async buildMergeRequest(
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
    const requirementIds = [...new Set(featureTasks.flatMap((task) => task.implementsRequirementIds))];
    const plan = collectAcceptancePlan({
      stateDb: runtime.stateDb,
      taskId: first.taskId,
      featureId,
      requirementIds,
    });
    if (plan.checks.length === 0) return null;

    // The planned journey check gates landing; fall back to every feature check when the plan was
    // materialized before journey tagging existed.
    const journeyChecks = plan.checks.filter((check) => check.gate === "feature_journey");
    const checksToRun = journeyChecks.length > 0 ? journeyChecks : plan.checks;
    const featureScopes = [...new Set(featureTasks.flatMap((task) => task.writeScope))];
    if (featureScopes.length === 0) {
      this.emit([{ type: "build.feature_refused", payload: { featureId, reason: "missing_write_scope" } }]);
      return null;
    }
    const sandbox = await this.createCheckSandbox(runtime);
    let slot = "";
    let checksPass = true;
    const checkIds: string[] = [];
    let staticAuditClean = false;
    let auditedPaths: string[] = [];
    let changedFiles: readonly ChangedFile[] = [];
    try {
      slot = git.checkout(tip, `land-${featureId}-${randomHex(2)}`);
      for (const spec of checksToRun) {
        checkIds.push(spec.checkId);
        const run = await sandbox.runner.run({ attemptId: `land-${featureId}`, checkoutPath: slot, spec });
        if (run.status !== "pass") checksPass = false;
      }
      // Real feature-level static audit over the merged tip (the integrator's own commits included).
      const changed = readChangedWorkspaceFiles(git, integrationBase, tip, slot, true);
      changedFiles = changed.changedFiles;
      auditedPaths = [
        ...new Set([
          ...changed.changedFiles.map((file) => normalizePosixRel(file.path)),
          ...this.existingScopedPaths(slot, featureTasks.flatMap((task) => task.writeScope)),
        ]),
      ];
      const report = createCompletenessGateRunner().runLeafStaticAudit(
        verifierLeafAudit({
          taskId: `feature:${featureId}`,
          featureId,
          baseRef: integrationBase,
          candidateRef: tip,
          writeScope: featureScopes,
          files: changedFiles,
          workspaceFiles: changed.workspaceFiles,
          vaultSecrets: [],
        }),
      );
      staticAuditClean = report.passed;
      if (!report.passed) {
        this.emit([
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
      auditedPaths.some((audited) => audited === scope || audited.startsWith(scope) || scope.startsWith(audited)),
    );
    const screenBearing = plan.checks.some((check) => check.surface === "browser" || check.kind === "ui");
    const entryPoint = (journeyChecks[0] ?? plan.checks[0])?.entryPoint ?? "";
    return {
      featureId,
      featureRef: `refs/heads/harness/f/${featureId}`,
      spec: { id: featureId, title: featureId, text: featureTasks.map((task) => task.title).join("; "), contracts: [] },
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
        earlierDoneFeatureIds: [...earlierDone],
      },
      taskIds: featureTasks.map((task) => task.taskId),
      requirementIds,
      checkIds,
      journeyEntryPoint: entryPoint,
      staticAuditPaths: auditedPaths.length > 0 ? auditedPaths : this.diffPaths(runtime.workspaceDir, integrationBase, tip),
      seriousFindingIds: [],
    };
  }

  /** Existing files on the merged tip that a declared write scope names or covers. */
  private existingScopedPaths(checkoutPath: string, scopes: readonly string[]): string[] {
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
  private diffPaths(repo: string, base: string, head: string): string[] {
    const out = spawnSync("git", ["-C", repo, "diff", "--name-only", base, head], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 20_000,
    });
    if (out.status !== 0 || typeof out.stdout !== "string") return [];
    return out.stdout
      .split(/\r?\n/)
      .map((line) => normalizePosixRel(line.trim()))
      .filter((line) => line.length > 0);
  }

  private buildHintLadderFeedback(ladder: readonly HintLadderPayload[], stepNumber: number): string {
    const first = ladder[0];
    if (!first) return "";
    if (stepNumber <= 1) {
      return `Hint Step 1: check ${first.checkId} failed (${first.failureType}).`;
    }
    return `Hint Step 2: check ${first.checkId} expected=${JSON.stringify(first.expected)} observed=${JSON.stringify(first.observed)}.`;
  }

  private compileNarrowBrief(
    runtime: ActiveProjectRuntime,
    task: PlannedTaskRow,
    attemptId: string,
    baseCommit: string,
    hintStep?: number,
  ): string {
    const taskText = `Implement ${task.title} within write scope ${task.writeScope.join(", ")}.`;
    let persistedCompiledBrief = "";
    try {
      const nodeRow = sqlAll(runtime.stateDb, "SELECT fields FROM nodes WHERE id = ?", [task.taskId])[0] as
        | { fields?: unknown }
        | undefined;
      if (typeof nodeRow?.fields === "string") {
        const parsedFields = JSON.parse(nodeRow.fields) as { compiled_brief_text?: unknown };
        if (typeof parsedFields.compiled_brief_text === "string") {
          persistedCompiledBrief = parsedFields.compiled_brief_text.trim();
        }
      }
    } catch {
      // Ignore malformed stored brief metadata and compile fresh slice brief below.
    }
    if (persistedCompiledBrief.length > 0) {
      const compactBrief = persistedCompiledBrief.replace(/\n{3,}/g, "\n\n");
      return hintStep
        ? `${compactBrief}\n\n[Retry Hint Step ${hintStep}]: Address prior verification findings strictly within ${task.writeScope.join(", ")}.`
        : compactBrief;
    }
    const sliceGraph: SliceGraph = {
      taskId: task.taskId,
      nodes: [
        {
          id: task.taskId,
          kind: "task",
          version: 1,
          contentHash: sha256Hex(taskText),
          title: task.title,
          text: taskText,
          status: "active",
          fields: {
            write_scope: [...task.writeScope],
            implements: [...task.implementsRequirementIds],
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
    const compiled = this.slicer.compileTaskBrief({
      graph: sliceGraph,
      project: {
        projectId: runtime.projectId,
        stackOverview: "TypeScript workspace",
        universalRules: ["Pass static audit and clean verifier checks."],
      },
      attemptId,
      role: "worker",
      level: workerLevel,
    });
    const rawText = "text" in compiled ? compiled.text : `Task ${task.taskId}: ${task.title}`;
    // The attempt MCP lease serves kb.get/kb.search and harness.run, so the brief advertises them.
    const baseText = rawText.replace(/\n{3,}/g, "\n\n");
    return hintStep ? `${baseText}\n[Retry Hint Step ${hintStep}]: Address prior verification findings strictly.` : baseText;
  }

  /** Guarantees the workspace exists, has a commit, and has a `harness/integration` branch. */
  private async ensureIntegrationBranch(repoPath: string): Promise<void> {
    await this.ensureGitIntegrationRepo(repoPath);
    const head = spawnSync("git", ["-C", repoPath, "rev-parse", "--verify", "HEAD"], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (head.status !== 0) {
      const readme = path.join(repoPath, "README.md");
      if (!fs.existsSync(readme)) fs.writeFileSync(readme, "# Project\n", "utf8");
      spawnSync("git", ["-C", repoPath, "config", "user.email", "harness@local.invalid"], { windowsHide: true });
      spawnSync("git", ["-C", repoPath, "config", "user.name", "Harness"], { windowsHide: true });
      spawnSync("git", ["-C", repoPath, "add", "-A"], { windowsHide: true });
      spawnSync("git", ["-C", repoPath, "commit", "-m", "chore: initial harness baseline"], { windowsHide: true });
    }
    const has = spawnSync("git", ["-C", repoPath, "rev-parse", "--verify", "refs/heads/harness/integration"], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (has.status !== 0) {
      const created = spawnSync("git", ["-C", repoPath, "branch", "harness/integration", "HEAD"], {
        encoding: "utf8",
        windowsHide: true,
      });
      this.emit([
        {
          type: "build.task_debug",
          payload: { integrationBranch: { created: created.status === 0, stderr: String(created.stderr ?? "").slice(0, 200) } },
        },
      ]);
    }
  }

  private async runPhase0IfNeeded(
    runtime: ActiveProjectRuntime,
    planSnapshot: PersistedPlanSnapshot,
  ): Promise<Phase0RunResult | null> {
    const existingGate = runtime.stateDb.getMeta("phase0_gate0_status");
    if (existingGate === "gate0_pass") return null;

    const dataDir = projectDataDirOf(runtime);
    // Phase 0 must run with HEAD attached to `harness/integration`, and the harness must never
    // switch the developer's own checkout. An attached linked worktree gives both: a real branch
    // checkout outside the workspace, removed again when the gate finishes.
    const integrationWorktree = path.join(dataDir, "phase0-integration");
    removeDirectoryWithRetry(integrationWorktree);
    const added = spawnSync(
      "git",
      ["-C", runtime.workspaceDir, "worktree", "add", "--force", integrationWorktree, "harness/integration"],
      { encoding: "utf8", windowsHide: true },
    );
    if (added.status !== 0) {
      const detail = (added.stderr || added.stdout || `exit code ${String(added.status)}`).trim();
      throw new Error(`Failed to create Phase 0 integration worktree at ${integrationWorktree}: ${detail}`);
    }
    const phase0Root = integrationWorktree;
    this.emit([
      {
        type: "build.task_debug",
        payload: {
          phase0Worktree: {
            path: phase0Root,
            attached: String(
              spawnSync("git", ["-C", phase0Root, "rev-parse", "--abbrev-ref", "HEAD"], {
                encoding: "utf8",
                windowsHide: true,
              }).stdout ?? "",
            ).trim(),
          },
        },
      },
    ]);
    const choice =
      this.sandboxChoice ??
      (await openEnforcingSelector(runtime.stateDb.getMeta(META_SANDBOX_UNSANDBOXED) === "true"));
    this.sandboxChoice = choice;
    const stack = await createPhase0Stack({
      root: phase0Root,
      statePath: path.join(dataDir, "phase0-state.json"),
      slotsRoot: path.join(dataDir, "phase0-slots"),
      initRepo: false,
      baseline: null,
      now: this.now,
      runUnsandboxed: choice.unsandboxedOptIn,
      stackOverview: `${runtime.title} ${planSnapshot.projectKind ?? ""}`.trim(),
    });
    try {
      const controller: Phase0ExecutionController = stack.controller;
      const result = await controller.run({
        projectId: runtime.projectId,
        projectKind: toProjectKind(planSnapshot.projectKind),
      });
      runtime.stateDb.setMeta("phase0_gate0_status", result.status);
      this.emit([{ type: "build.phase0", payload: { status: result.status, wave1Unlocked: result.wave1Unlocked } }]);
      return result;
    } finally {
      await stack.dispose();
      if (added.status === 0) {
        spawnSync("git", ["-C", runtime.workspaceDir, "worktree", "remove", "--force", integrationWorktree], {
          cwd: runtime.workspaceDir,
          windowsHide: true,
        });
        spawnSync("git", ["-C", runtime.workspaceDir, "worktree", "prune"], { cwd: runtime.workspaceDir, windowsHide: true });
      }
    }
  }

  private async ensureGitIntegrationRepo(repoPath: string): Promise<void> {
    fs.mkdirSync(repoPath, { recursive: true });
    const inspected = await inspectWorkspaceFolder(repoPath);
    if (inspected.primary === "empty" || !fs.existsSync(path.join(repoPath, ".git"))) {
      await initializeNewRepo({
        cwd: repoPath,
        userExplicitConsentToken: "harness-init",
      });
    }
    const checkHead = spawnSync("git", ["rev-parse", "--verify", "HEAD"], {
      cwd: repoPath,
      encoding: "utf8",
      windowsHide: true,
    });
    if (checkHead.status !== 0) {
      const readme = path.join(repoPath, "README.md");
      if (!fs.existsSync(readme)) {
        fs.writeFileSync(readme, "# Project\n", "utf8");
      }
      spawnSync("git", ["config", "user.email", "harness@local.invalid"], { cwd: repoPath, windowsHide: true });
      spawnSync("git", ["config", "user.name", "Harness"], { cwd: repoPath, windowsHide: true });
      spawnSync("git", ["add", "-A"], { cwd: repoPath, windowsHide: true });
      spawnSync("git", ["commit", "-m", "chore: initial harness baseline"], { cwd: repoPath, windowsHide: true });
    }
    const hasIntegration = spawnSync("git", ["rev-parse", "--verify", "refs/heads/harness/integration"], {
      cwd: repoPath,
      encoding: "utf8",
      windowsHide: true,
    });
    if (hasIntegration.status !== 0) {
      spawnSync("git", ["branch", "harness/integration", "HEAD"], { cwd: repoPath, windowsHide: true });
    }
    // The workspace itself is never switched to `harness/integration`: that would mutate the
    // developer's checkout. Phase 0 runs in an attached integration worktree instead (see
    // `runPhase0IfNeeded`).
  }

  private ensureFeatureBranch(git: GitWorkspace, featureId: string, baseSha: string): void {
    const check = spawnSync("git", ["rev-parse", "--verify", `refs/heads/harness/f/${featureId}`], {
      cwd: git.repo,
      encoding: "utf8",
      windowsHide: true,
    });
    if (check.status !== 0) {
      git.branch(`harness/f/${featureId}`, baseSha);
    }
  }

  private loadWaveTasks(db: ProjectStateDb): PlannedTaskRow[] {
    const rows = sqlAll(
      db,
      `SELECT tr.task AS task_id, tr.feature AS feature_id, tr.state AS state, tr.level AS level,
              n.title AS title, n.fields AS fields
         FROM task_runtime tr
         JOIN nodes n ON n.id = tr.task
        WHERE n.kind = 'task' AND n.status = 'active'
        ORDER BY tr.task ASC`,
    ) as Array<{
      task_id?: unknown;
      feature_id?: unknown;
      state?: unknown;
      level?: unknown;
      title?: unknown;
      fields?: unknown;
    }>;

    const depRows = sqlAll(
      db,
      `SELECT src, dst FROM edges WHERE type = 'depends_on' AND valid_to_rev IS NULL`,
    ) as Array<{ src?: unknown; dst?: unknown }>;
    const depsMap = new Map<string, string[]>();
    for (const row of depRows) {
      if (typeof row.src === "string" && typeof row.dst === "string") {
        const list = depsMap.get(row.src) ?? [];
        list.push(row.dst);
        depsMap.set(row.src, list);
      }
    }

    const reqRows = sqlAll(
      db,
      `SELECT src, dst FROM edges WHERE type IN ('implements','obeys','handles_edge_case') AND valid_to_rev IS NULL`,
    ) as Array<{ src?: unknown; dst?: unknown }>;
    const reqMap = new Map<string, string[]>();
    for (const row of reqRows) {
      if (typeof row.src === "string" && typeof row.dst === "string") {
        const list = reqMap.get(row.src) ?? [];
        list.push(row.dst);
        reqMap.set(row.src, list);
      }
    }

    const tasks: PlannedTaskRow[] = [];
    for (const row of rows) {
      if (typeof row.task_id !== "string") continue;
      let writeScope: string[] = [];
      let isPhase0 = false;
      let surface: string | null = null;
      if (typeof row.fields === "string") {
        try {
          const parsed = JSON.parse(row.fields) as Record<string, unknown>;
          if (Array.isArray(parsed.write_scope)) {
            writeScope = parsed.write_scope.filter((x): x is string => typeof x === "string");
          } else if (Array.isArray(parsed.writeScope)) {
            writeScope = parsed.writeScope.filter((x): x is string => typeof x === "string");
          }
          if (parsed.band === "phase0" || parsed.phase === "phase0") isPhase0 = true;
          if (typeof parsed.surface === "string") surface = parsed.surface;
        } catch {
          // Ignore malformed node fields JSON.
        }
      }
      if (isPhase0) continue;
      tasks.push({
        taskId: row.task_id,
        featureId: typeof row.feature_id === "string" ? row.feature_id : "feature",
        title: typeof row.title === "string" ? row.title : row.task_id,
        level: typeof row.level === "string" ? row.level : "L1",
        state: typeof row.state === "string" ? row.state : "READY",
        writeScope,
        dependsOn: depsMap.get(row.task_id) ?? [],
        implementsRequirementIds: reqMap.get(row.task_id) ?? [],
        surface,
      });
    }
    return tasks;
  }

  private fallbackReadyTasks(tasks: readonly PlannedTaskRow[], completedIds: ReadonlySet<string>): PlannedTaskRow[] {
    return tasks.filter((task) => task.dependsOn.every((dep) => completedIds.has(dep)));
  }

  private loadActiveHolds(db: ProjectStateDb): Set<string> {
    const rows = sqlAll(db, "SELECT task FROM task_holds") as Array<{ task?: unknown }>;
    const set = new Set<string>();
    for (const row of rows) {
      if (typeof row.task === "string") set.add(row.task);
    }
    return set;
  }

  private recordAttemptClaim(
    db: ProjectStateDb,
    task: PlannedTaskRow,
    attemptId: string,
    attemptNumber: number,
    runtimeMode: string,
    worktreeSlot: string,
    baseCommit: string,
  ): void {
    const now = this.now();
    sqlRun(
      db,
      `INSERT INTO attempts(id, task, n, epoch, brief_version, runtime, model, connection, worktree_slot, base_commit, state, started_at)
       VALUES (?, ?, ?, ?, 1, ?, 'default', 'vault', ?, ?, 'running', ?)`,
      [attemptId, task.taskId, attemptNumber, attemptNumber, runtimeMode, worktreeSlot, baseCommit, now],
    );
    // `task_runtime.epoch` must track the attempt epoch the MCP lease validates; leaving it at 0/1
    // fenced the second attempt immediately (`LeaseFencedError`) so a retry could never run.
    sqlRun(db, "UPDATE task_runtime SET epoch = ? WHERE task = ?", [attemptNumber, task.taskId]);
    this.updateTaskState(db, task.taskId, "CODING", attemptId, false);
  }

  private updateTaskState(
    db: ProjectStateDb,
    taskId: string,
    state: string,
    attemptId: string | null,
    submissionPending: boolean,
  ): void {
    sqlRun(
      db,
      `UPDATE task_runtime
          SET state = ?,
              holder_attempt = COALESCE(?, holder_attempt),
              submission_pending = ?,
              updated_rev = updated_rev + 1
        WHERE task = ?`,
      [state, attemptId, submissionPending ? 1 : 0, taskId],
    );
  }

  private recordOpenCodeSessionId(
    db: ProjectStateDb,
    attemptId: string,
    sessionId: string,
    mode: "wrapped" | "stripped",
  ): void {
    sqlRun(
      db,
      `INSERT OR REPLACE INTO turn_log(attempt, step, request_digest, items_artifact, tool_call, result_summary)
       VALUES (?, 0, ?, NULL, 'opencode.startSession', ?)`,
      [attemptId, sessionId, JSON.stringify({ opencodeSessionId: sessionId, mode })],
    );
  }

  private recordCandidateAndDiff(
    db: ProjectStateDb,
    taskId: string,
    attemptId: string,
    commitSha: string,
    diffText: string,
  ): void {
    const now = this.now();
    const candidateId = `cand-${attemptId}`;
    const payload = JSON.stringify({ commitSha, diffBytes: Buffer.byteLength(diffText, "utf8") });
    sqlRun(
      db,
      `INSERT OR REPLACE INTO candidates(id, task, attempt, epoch, commit_sha, payload, received_at)
       VALUES (?, ?, ?, 1, ?, ?, ?)`,
      [candidateId, taskId, attemptId, commitSha, payload, now],
    );

    const artifactId = `art-diff-${attemptId}`;
    const hash = sha256Hex(diffText);
    const bytes = Buffer.byteLength(diffText, "utf8");
    sqlRun(
      db,
      `INSERT OR REPLACE INTO artifacts(id, hash, kind, bytes, mime, retention, line_index, created_at)
       VALUES (?, ?, 'diff', ?, 'text/x-diff', 'evidence', ?, ?)`,
      [artifactId, hash, bytes, diffText.slice(0, 8192), now],
    );
    sqlRun(
      db,
      `INSERT OR REPLACE INTO artifact_refs(artifact, owner_kind, owner_id)
       VALUES (?, 'task', ?)`,
      [artifactId, taskId],
    );
  }

  private recordInboxFinding(
    db: ProjectStateDb,
    taskId: string,
    subject: string,
    detail: string,
  ): void {
    const id = `inbox-${taskId}-${this.now()}`;
    sqlRun(
      db,
      `INSERT INTO inbox_items(id, kind, subject, owner_role, priority, status, payload, created_at)
       VALUES (?, 'fyi', ?, 'developer', 80, 'open', ?, ?)`,
      [id, subject, JSON.stringify({ taskId, detail }), this.now()],
    );
    sqlRun(
      db,
      `INSERT OR IGNORE INTO inbox_subscribers(item, task) VALUES (?, ?)`,
      [id, taskId],
    );
  }

  private markAttemptOutcome(
    db: ProjectStateDb,
    taskId: string,
    attemptId: string,
    nextTaskState: string,
    attemptState: "rejected" | "parked" | "fenced",
    outcome: string,
  ): void {
    sqlRun(
      db,
      "UPDATE attempts SET state = ?, ended_at = ?, outcome = ? WHERE id = ?",
      [attemptState, this.now(), outcome, attemptId],
    );
    this.updateTaskState(db, taskId, nextTaskState, null, false);
  }

  private async readVaultKeyInMemory(
    runtime: ActiveProjectRuntime,
  ): Promise<{ readonly provider: string; readonly apiKey: string } | null> {
    const broker = this.opts.getBroker();
    if (!broker) return null;
    const fromVault = await readNewestEnabledProviderKey({
      broker,
      project: runtime.stateDb,
      profileDir: this.opts.profileDir,
    });
    if (fromVault) return fromVault;
    return null;
  }

  /**
   * Provider connection handed to the OpenCode child: a loopback relay URL (never the real origin),
   * the model that matches the saved provider, and the vault key for the child env only.
   */
  private async providerConnection(
    runtime: ActiveProjectRuntime,
    keyInfo: { readonly provider: string; readonly apiKey: string } | null,
  ): Promise<opencode.ProviderConnection> {
    if (!keyInfo) {
      return {
        connectionId: "conn-local",
        provider: "openai",
        model: "gpt-4o",
        baseUrl: FALLBACK_PROBE_BASE_URL,
        paid: false,
      };
    }
    void runtime;
    const route = providerRoute(keyInfo.provider);
    const relay = await this.ensureProviderRelay(keyInfo.provider, keyInfo.apiKey);
    return {
      connectionId: `conn-${keyInfo.provider}`,
      provider: toProviderId(keyInfo.provider),
      model: route.model,
      baseUrl: relay.baseUrl,
      apiKey: keyInfo.apiKey,
      paid: true,
    };
  }

  /**
   * Surfaces a degraded containment state once per run. The real Win32 job object is the normal
   * path; when it cannot be installed (ERROR_NOT_SUPPORTED inside a foreign job) Stop/Pause still
   * works, but only through the `taskkill /T /F` backstop, and the UI must say so.
   */
  private notifyJobDegradation(): void {
    if (this.degradedNotified) return;
    const reason = this.jobs.degradedReason?.() ?? null;
    if (reason === null) return;
    this.degradedNotified = true;
    this.emit([
      {
        type: "build.runtime_degraded",
        payload: { capability: "job_object", reason, backstop: "taskkill /T /F" },
      },
    ]);
  }

  private async ensureProviderRelay(provider: string, apiKey: string): Promise<ProviderRelay> {
    if (this.relayState !== null && this.relayState.provider === provider) return this.relayState.relay;
    if (this.relayState !== null) {
      await this.relayState.relay.close();
      this.relayState = null;
    }
    const route = providerRoute(provider);
    const relay = await startProviderRelay({
      provider,
      apiKey,
      upstreamBaseUrl: this.opts.relayUpstreamBaseUrl ?? route.upstreamBaseUrl,
      basePath: route.basePath,
      attemptTokens: () => [...this.attemptTokens.values()],
      attemptPolicy: (token) => this.attemptPolicies.get(token) ?? null,
      onUpstream: (info) => {
        const forwardedModel = info.model ?? route.model;
        // Proves the model id was accepted upstream without ever logging the key.
        this.emit([
          {
            type: "build.relay_call",
            payload: { provider, model: forwardedModel, path: info.path, status: info.status, elapsedMs: info.elapsedMs },
          },
        ]);
        void this.getAllowancePacing().observeProviderResponse({
          connectionId: `conn-${provider}`,
          provider,
          modelId: forwardedModel,
          status: info.status,
          ...(info.headers !== undefined ? { headers: info.headers } : {}),
        });
      },
    });
    this.relayState = { provider, relay };
    this.emit([{ type: "build.runtime_relay", payload: { provider, upstream: relay.upstream } }]);
    return relay;
  }

  private async terminateLiveSessions(
    runtime: ActiveProjectRuntime | null,
    attemptState: "parked" | "fenced",
    reason: string,
  ): Promise<void> {
    const entries = [...this.activeSessions.entries()];
    for (const [attemptId, session] of entries) {
      if (session.adapter) {
        try {
          await session.adapter.interrupt(session.sessionId);
        } catch {
          // Interrupt best-effort before terminate.
        }
        try {
          await session.adapter.terminate(session.sessionId);
        } catch {
          // Terminate best-effort.
        }
      }
      if (runtime) {
        try {
          sqlRun(
            runtime.stateDb,
            "UPDATE attempts SET state = ?, ended_at = ?, outcome = ? WHERE id = ? AND state = 'running'",
            [attemptState, this.now(), reason, attemptId],
          );
        } catch {
          // Database might already be closed during shutdown.
        }
      }
      this.activeSessions.delete(attemptId);
    }
    await this.disposeAdapters();
  }

  /** Closes every sandbox engine opened for check execution (telemetry handles included). */
  private disposeCheckSandboxes(): void {
    while (this.checkSandboxes.length > 0) {
      const engine = this.checkSandboxes.pop();
      try {
        engine?.close();
      } catch {
        // Telemetry may already be closed during shutdown; closing is best effort.
      }
    }
  }

  private async disposeAdapters(): Promise<void> {
    for (const adapter of this.activeAdapters) {
      try {
        await adapter.dispose();
      } catch {
        // Dispose best-effort.
      }
    }
    this.activeAdapters.clear();
    if (this.relayState !== null) {
      try {
        await this.relayState.relay.close();
      } catch {
        // The relay is a loopback listener; a failed close must not block shutdown.
      }
      this.relayState = null;
    }
  }

  private persistControlMeta(db: ProjectStateDb, state: { readonly paused: boolean; readonly stopped: boolean }): void {
    db.setMeta(META_BUILD_CONTROL, JSON.stringify({ ...state, updatedAt: this.now() }));
  }

  private emitCodedFiles(
    runtime: ActiveProjectRuntime,
    worktreePath: string,
    taskTitle: string,
    changedFiles: readonly ChangedFile[],
  ): void {
    if (!this.opts.onActivity || changedFiles.length === 0) return;
    const createdAt = this.now();
    for (const file of changedFiles) {
      try {
        const relativePath = normalizePosixRel(file.path);
        const filePath = path.resolve(worktreePath, file.path);
        this.opts.onActivity({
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

  private emit(events: readonly BuildCoordinatorEvent[]): void {
    if (!this.opts.onEvents || events.length === 0) return;
    this.opts.onEvents(events);
  }
}

function taskBandForPlannedTask(task: { readonly title: string; readonly writeScope: readonly string[] }): "S" | "M" | "L" {
  if (/auth|migrat|schema|security|payment|realtime|sync|concurrency/i.test(task.title) || task.writeScope.length >= 6) {
    return "L";
  }
  if (task.writeScope.length <= 2 && !/integrat|pipeline|architect/i.test(task.title)) {
    return "S";
  }
  return "M";
}

function evaluateScreenWorkspaceEvidence(
  workspaceFiles: readonly WorkspaceFile[],
  accepted: boolean,
): { readonly accessibilityClean: boolean; readonly layoutClean: boolean } {
  if (!accepted) return { accessibilityClean: false, layoutClean: false };
  const uiFiles = workspaceFiles.filter((f) => /\.(?:tsx|jsx|html)$/i.test(f.path));
  for (const file of uiFiles) {
    if (file.content.includes("EF_HARNESS_CONTRACT_STUB_NOT_IMPLEMENTED")) {
      return { accessibilityClean: false, layoutClean: false };
    }
    if (/<(?:button|a)\b[^>]*>\s*<\/(?:button|a)>/i.test(file.content) && !/aria-label/i.test(file.content)) {
      return { accessibilityClean: false, layoutClean: true };
    }
  }
  return { accessibilityClean: true, layoutClean: true };
}
