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
  FeatureIntegratorEngine,
  InMemoryFeatureLifecycle,
  createGitRefCas,
  type FeatureIntegrationResult,
  type LeafCommitInput,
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
import { createMemoryJobManager } from "@ef-harness/sandbox";
import type { RuntimeSnapshotSection } from "@ef-harness/shared-contracts";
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
import type { ModelGateway } from "../models/model-gateway.js";
import { providerRoute, startProviderRelay, type ProviderRelay } from "../models/provider-relay.js";
import { acp as runtimeAcp } from "@ef-harness/runtime-adapters";
import { createWindowsCompatibleAcpSpawner, createWindowsCompatibleCommandRunner } from "./opencode-windows.js";
import { ApprovalGateStore } from "../pipeline/approval-gate.js";
import type { PersistedPlanSnapshot, PipelineOrchestrator } from "../pipeline/pipeline-orchestrator.js";
import type { ActiveProjectRuntime, ProjectRuntimeManager } from "../project/project-runtime.js";

/** Placeholder used only when no provider key is saved; real sessions go through `ProviderRelay`. */
const FALLBACK_PROBE_BASE_URL = "http://127.0.0.1:18080/v1";
const META_RUNTIME_PROBE = "runtime_probe_snapshot";
const META_BUILD_CONTROL = "build_coordinator_control";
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
    | "build.task_accepted"
    | "build.task_failed"
    | "build.paused"
    | "build.stopped"
    | "build.completed";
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
  readonly runtimeMode: "opencode" | "worker-loop";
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
    readonly expectedFiles?: readonly string[];
    readonly checkCommand?: readonly string[];
    readonly checkId?: string;
    readonly requirementId?: string;
    readonly passCondition?: (worktreePath: string) => Promise<{ readonly pass: boolean; readonly observed: unknown }>;
  }>;
}

export interface RuntimeProbeRecord {
  readonly binaryPath: string;
  readonly activeRuntime: "opencode" | "worker-loop";
  readonly fallbackActive: boolean;
  readonly fallbackNotice: string | null;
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
  readonly fallbackWorker?: FallbackWorkerPort;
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

export interface BuildRunResult {
  readonly status: "completed" | "paused" | "stopped" | "failed";
  readonly runtimeMode: "opencode" | "worker-loop";
  readonly fallbackActive: boolean;
  readonly acceptedTaskIds: readonly string[];
  readonly failedTaskIds: readonly string[];
  readonly heldTaskIds: readonly string[];
  readonly integrationCommits: Readonly<Record<string, string>>;
  readonly gate0Result: Phase0RunResult | null;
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

function readChangedWorkspaceFiles(
  git: GitWorkspace,
  baseSha: string,
  candidateSha: string,
  worktreePath: string,
): { readonly workspaceFiles: WorkspaceFile[]; readonly changedFiles: ChangedFile[]; readonly diffText: string } {
  const changedPaths = git.changedPaths(candidateSha);
  const diffText = git.showPatch(candidateSha);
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
 * Runs the task's pinned acceptance command inside the clean checkout and interprets it.
 *
 * A check passes only when the command exits 0 *and* every entry of a JSON reporter body (the
 * harness check script format `{ tests: [{ status }] }`) reports `pass`. Exit codes alone are not
 * enough because a reporter can pass while the runner still failed a case in its body; and a
 * command that cannot run is a failure, never a silent pass.
 */
function runPinnedCheck(
  checkoutPath: string,
  command: readonly string[],
): { readonly pass: boolean; readonly observed: unknown; readonly stdout: string; readonly stderr: string } {
  const result = spawnSync(command[0] ?? process.execPath, [...command.slice(1)], {
    cwd: checkoutPath,
    encoding: "utf8",
    windowsHide: true,
    timeout: 25_000,
    env: { ...process.env, EF_EXPECTED_NONEMPTY_SRC: "1" },
  });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  const timedOut = result.error !== undefined && (result.error as { code?: string }).code === "ETIMEDOUT";
  const exitOk = result.status === 0;
  const reported = parseReporterStatuses(stdout);
  const reporterOk = reported === null || reported.every((status) => status === "pass");
  const pass = exitOk && reporterOk && !timedOut;
  return {
    pass,
    observed: {
      exitCode: result.status,
      timedOut,
      reporter: reported,
      command: command.join(" ").slice(0, 200),
      ...(stderr.length > 0 ? { stderr: stderr.slice(0, 400) } : {}),
    },
    stdout,
    stderr,
  };
}

function parseReporterStatuses(stdout: string): readonly string[] | null {
  const trimmed = stdout.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed) as { tests?: unknown };
    if (!Array.isArray(parsed.tests)) return null;
    const statuses: string[] = [];
    for (const entry of parsed.tests) {
      if (entry === null || typeof entry !== "object") continue;
      const status = (entry as { status?: unknown }).status;
      if (typeof status === "string") statuses.push(status);
    }
    return statuses.length > 0 ? statuses : null;
  } catch {
    return null;
  }
}

/**
 * Default acceptance script for a task without sealed expectations: every literal path in the
 * task's write scope must exist in the clean checkout, and at least one source file must exist.
 * (A glob-only scope falls back to the non-empty-source marker.)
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
  private lastProbe: RuntimeProbeRecord | null = null;
  private relayState: { readonly provider: string; readonly relay: ProviderRelay } | null = null;
  private paused = false;
  private stopped = false;
  private runningPromise: Promise<BuildRunResult> | null = null;
  private lastRunResult: BuildRunResult | null = null;

  constructor(private readonly opts: BuildCoordinatorOptions) {
    this.now = opts.now ?? (() => Date.now());
    this.totalRamGb = opts.totalRamGb ?? Math.max(8, Math.round(os.totalmem() / (1024 * 1024 * 1024)));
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

  /**
   * Probes OpenCode CLI & ACP support (wrapping Windows `.cmd` cleanly). If OpenCode
   * is missing or non-compliant, switches to `@ef-harness/worker-loop` fallback with
   * an explicit user-visible `fallbackNotice`.
   */
  async probeRuntime(
    overrideBinaryPath?: string,
    explicitRuntime?: ActiveProjectRuntime | null,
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
    const ready = probe.installed && probe.supportsAcp && probe.trust === "conformance_verified";
    const fallbackActive = !ready;
    const fallbackNotice = fallbackActive
      ? `OpenCode probe unavailable at "${binaryPath}" (${probe.message}); falling back to @ef-harness/worker-loop.`
      : null;

    const record: RuntimeProbeRecord = {
      binaryPath,
      activeRuntime: ready ? "opencode" : "worker-loop",
      fallbackActive,
      fallbackNotice,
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
    if (runtime) {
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
      activeRuntime: record ? record.activeRuntime : "none",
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
    const probe = await this.probeRuntime(options.binaryPath, runtime);
    const acceptedTaskIds: string[] = [];
    const failedTaskIds: string[] = [];
    const heldTaskIds = new Set<string>();
    const integrationCommits: Record<string, string> = {};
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
          message: `Phase 0 did not pass (${gate0Result.status}).`,
        };
        this.lastRunResult = result;
        return result;
      }
    }

    const governor = await ThreePoolCapacityScheduler.create({
      totalRamGb: this.totalRamGb,
      dagDisjointWidth: 4,
    });
    const maxRetries = Math.max(0, options.maxRetriesPerTask ?? 1);
    const retryCounts = new Map<string, number>();
    const inFlightFailures = new Set<string>();

    try {
      while (!this.paused && !this.stopped) {
        const allTasks = this.loadWaveTasks(runtime.stateDb);
        const activeHolds = this.loadActiveHolds(runtime.stateDb);
        for (const heldId of activeHolds) heldTaskIds.add(heldId);

        const completedIds = allTasks
          .filter((t) => t.state === "ACCEPTED")
          .map((t) => t.taskId);
        for (const id of completedIds) {
          if (!acceptedTaskIds.includes(id)) acceptedTaskIds.push(id);
        }

        const pendingTasks = allTasks.filter(
          (t) => t.state !== "ACCEPTED" && !inFlightFailures.has(t.taskId),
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

        this.emit([
          {
            type: "build.wave_scheduled",
            payload: {
              waveTaskIds: selected.map((t) => t.taskId),
              executionCap: governor.warmExecutionCap,
              pressure: governor.currentPressure(),
            },
          },
        ]);

        const waveOutcomes = await Promise.all(
          selected.map((task) =>
            this.runSingleTask(runtime, git, governor, probe, task, options, retryCounts),
          ),
        );

        let progressed = false;
        for (const outcome of waveOutcomes) {
          if (outcome.outcome === "accepted") {
            progressed = true;
            if (!acceptedTaskIds.includes(outcome.taskId)) acceptedTaskIds.push(outcome.taskId);
            if (outcome.integrationSha) integrationCommits[outcome.taskId] = outcome.integrationSha;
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
    }

    const finalPhaseStatus = this.stopped
      ? "stopped"
      : this.paused
        ? "paused"
        : failedTaskIds.length > 0
          ? "failed"
          : "completed";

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
      message:
        finalPhaseStatus === "completed"
          ? `Build completed (${acceptedTaskIds.length} accepted).`
          : finalPhaseStatus === "paused"
            ? "Build paused safely."
            : finalPhaseStatus === "stopped"
              ? "Build stopped cleanly."
              : `Build finished with ${failedTaskIds.length} failed task(s).`,
    };
    this.lastRunResult = summary;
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
    let adapter: opencode.OpenCodeRuntimeAdapter | null = null;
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
      this.emit([{ type: "build.task_started", payload: { taskId: task.taskId, attemptId, attemptNumber } }]);

      const compiledBrief = this.compileNarrowBrief(runtime, task, attemptId, baseCommitSha, retryCounts.get(`${task.taskId}:hint`));
      const sealedSpec = options.sealedChecksProvider
        ? await options.sealedChecksProvider({ taskId: task.taskId, featureId: task.featureId, worktreePath })
        : {};

      // A real product task must be verified by a real check: the file-existence acceptance script is
      // only legitimate for an explicitly smoke/phase0 task (or the injected test executor).
      const hasRealCheck =
        sealedSpec.checkCommand !== undefined ||
        sealedSpec.passCondition !== undefined ||
        (sealedSpec.expectedFiles?.length ?? 0) > 0;
      const allowSmokeFallback = task.surface === "smoke" || options.taskExecutor !== undefined;
      if (!hasRealCheck && !allowSmokeFallback) {
        this.emit([
          {
            type: "build.task_failed",
            payload: { taskId: task.taskId, attemptId, reason: "missing_required_checks" },
          },
        ]);
        this.activeSessions.delete(attemptId);
        return { taskId: task.taskId, outcome: "failed" };
      }

      const checkId = sealedSpec.checkId ?? `chk-${task.taskId}-leaf`;
      const requirementId = sealedSpec.requirementId ?? (task.implementsRequirementIds[0] ?? `req-${task.taskId}`);
      const pinnedCommand =
        sealedSpec.checkCommand ?? [process.execPath, "-e", buildScopeAcceptanceScript(task.writeScope)];

      const keyInfo = await this.readVaultKeyInMemory(runtime);
      const baseConnection = await this.providerConnection(runtime, keyInfo);
      // The child only ever sees a per-attempt token; the vault key stays host-side in the relay.
      const attemptToken = crypto.randomBytes(16).toString("hex");
      this.attemptTokens.set(attemptId, attemptToken);
      const connection: opencode.ProviderConnection = keyInfo
        ? { ...baseConnection, apiKey: attemptToken }
        : baseConnection;

      const mcpLease = await runtimeAcp.openAttemptMcpLease({
        projectId: runtime.projectId,
        taskId: task.taskId,
        attemptId,
        epoch: attemptNumber,
        worktreePath,
        baseCommit: baseCommitSha,
        goal: task.title,
        writeScope: task.writeScope.length > 0 ? task.writeScope : ["src/**"],
        tools: ["kb.get"],
      });
      releaseMcp = () => mcpLease.close();
      // A real leased MCP endpoint per attempt: the old placeholder
      // (http://127.0.0.1:18081/mcp) accepted nothing, so a live runtime stalled attaching to it.
      const mcp: opencode.LeasedMcpAttachment = {
        url: mcpLease.url,
        bearerToken: mcpLease.bearerToken,
      };

      if (probe.activeRuntime === "opencode") {
        fs.mkdirSync(configDir, { recursive: true });
        adapter = new opencode.OpenCodeRuntimeAdapter({
          binaryPath: probe.binaryPath,
          commandRunner: createWindowsCompatibleCommandRunner(),
          spawnAcp: createWindowsCompatibleAcpSpawner(),
          jobs: this.jobs,
          connection,
        });
        this.activeAdapters.add(adapter);
        // A session that never becomes ready must not stall a build (or a live smoke run) forever:
        // bound the ACP handshake, then fail the attempt with a reason instead of waiting.
        const started = await Promise.race([
          adapter.startSession({
            attemptId,
            taskId: task.taskId,
            worktreePath,
            configDir,
            brief: compiledBrief,
            writeScope: task.writeScope.length > 0 ? task.writeScope : ["src/**"],
            mustChecklist: [task.title, ...task.implementsRequirementIds],
            pinnedBaseCommitSha: baseCommitSha,
            contextCeilingTokens: 64_000,
            connection,
            mcp,
          }),
          new Promise<never>((_resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("session_start_timeout")), 90_000);
            timer.unref?.();
          }),
        ]);
        sessionId = started.sessionId;
        this.notifyJobDegradation();
        this.activeSessions.set(attemptId, {
          sessionId,
          taskId: task.taskId,
          attemptId,
          mode: started.mode,
          status: "running",
          pid: started.pid,
          worktreePath,
          branchName,
          adapter,
        });
        this.recordOpenCodeSessionId(runtime.stateDb, attemptId, sessionId, started.mode);

        // The brief already travels in the session start packet; sending it again doubles the prompt.
        await adapter.sendTurn(sessionId, "Implement the task brief within the write scope using your file tools, then stop.");

        // Evidence of what the worker actually did: without this the coordinator closes the session
        // blind and an empty worktree looks identical to a denied permission or a crashed toolbox.
        const inspected = adapter.inspect(sessionId) as unknown as {
          readonly decisions?: readonly unknown[];
          readonly events?: readonly { readonly type?: string; readonly text?: string }[];
          readonly stderr?: string;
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

        // The injected test executor writes after the turn, so containment is asserted only for a real
        // run, where the worker's writes have already happened by the time the turn returns.
        if (options.taskExecutor === undefined) {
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
        }

        if (options.taskExecutor) {
          await options.taskExecutor({
            taskId: task.taskId,
            featureId: task.featureId,
            attemptId,
            worktreePath,
            brief: compiledBrief,
            writeScope: task.writeScope,
            baseCommitSha,
            runtimeMode: "opencode",
            sessionId,
            childEnv: adapter.inspect(sessionId).childEnv,
          });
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
          await this.runGatewayFallbackTurn(runtime, task, compiledBrief);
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
          writeScope: task.writeScope.length > 0 ? [...task.writeScope, "**"] : ["**"],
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
        checkId,
        requirementId,
        pinnedCommand,
        workspaceFiles,
        changedFiles,
        keyInfo ? [keyInfo.apiKey] : [],
        sealedSpec.passCondition,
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

      // FeatureIntegratorEngine integration + CAS landing onto harness/integration.
      const integration = await this.integrateLeafCommit(
        runtime.workspaceDir,
        task,
        candidateSha,
        checkId,
        requirementId,
        workspaceFiles,
      );

      if (integration.status === "blocked" || !integration.integrationSha) {
        const msg = `Integrator blocked ${task.taskId}: ${integration.failedConditions.join(",")}`;
        this.markAttemptOutcome(runtime.stateDb, task.taskId, attemptId, "CODING", "rejected", msg);
        return { taskId: task.taskId, outcome: "failed" };
      }

      this.updateTaskState(runtime.stateDb, task.taskId, "ACCEPTED", null, false);
      sqlRun(
        runtime.stateDb,
        "UPDATE attempts SET state = 'accepted', ended_at = ?, outcome = ? WHERE id = ?",
        [this.now(), `integrated:${integration.integrationSha}`, attemptId],
      );
      this.emit([
        {
          type: "build.task_accepted",
          payload: {
            taskId: task.taskId,
            attemptId,
            commitSha: candidateSha,
            integrationSha: integration.integrationSha,
          },
        },
      ]);
      return { taskId: task.taskId, outcome: "accepted", integrationSha: integration.integrationSha };
    } finally {
      // Retire the attempt credential so a finished attempt can never keep spending.
      this.attemptTokens.delete(attemptId);
      this.activeSessions.delete(attemptId);
      if (adapter && sessionId) {
        try {
          await adapter.terminate(sessionId);
        } catch {
          // Ignore teardown error if process already exited.
        }
        await adapter.closeSession(sessionId).catch(() => undefined);
        this.activeAdapters.delete(adapter);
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

  private async verifyInCleanCheckout(
    runtime: ActiveProjectRuntime,
    git: GitWorkspace,
    governor: ThreePoolCapacityScheduler,
    task: PlannedTaskRow,
    attemptId: string,
    workerWorktreePath: string,
    candidateSha: string,
    checkId: string,
    requirementId: string,
    pinnedCommand: readonly string[],
    workspaceFiles: readonly WorkspaceFile[],
    changedFiles: readonly ChangedFile[],
    vaultSecrets: readonly string[],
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

    const expectationDoc: ExpectationDocument = {
      checks: [
        {
          checkId,
          checkVersion: 1,
          input: { taskId: task.taskId },
          // The sealed expectation must match the shape the surface verifier reports back
          // (`unitAdapter` answers `{ ok: boolean }`); the previous `{ ok: true }` sealed document
          // could never equal the observed `{ exitCode, reporter, command }`, so every candidate was
          // rejected no matter how clean the checkout was.
          expected: { ok: true },
        },
      ],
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

    const requiredChecks: RequiredCheckRef[] = [
      {
        checkId,
        checkVersion: 1,
        requirementId,
        visibility: "visible",
        ruleId: null,
        surface: "unit",
        flaky: false,
      },
    ];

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
            const out = spawnSync(req.command[0] ?? process.execPath, [...req.command.slice(1)], {
              cwd: req.cwd,
              encoding: "utf8",
              windowsHide: true,
              timeout: 25_000,
              env: {
                ...process.env,
                ...(req.envId ? { EF_ENV_ID: req.envId } : {}),
                EF_EXPECTED_NONEMPTY_SRC: "1",
              },
            });
            const stdoutText = out.stdout ?? "";
            const stderrText = out.stderr ?? "";
            return {
              exitCode: out.status,
              reporterBody: stdoutText,
              trace: Buffer.from(stdoutText, "utf8"),
              log: Buffer.from(stderrText, "utf8"),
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
        writeScope: task.writeScope.length > 0 ? [...task.writeScope, "**"] : ["**"],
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

    const unitAdapter: SurfaceVerifierAdapter = {
      id: "unit-surface",
      supports: (check) => check.surface === "unit",
      collect: async (input) => {
        const results = [];
        for (const chk of input.checks) {
          // Acceptance needs evidence: the pinned command runs in the clean checkout, and an
          // optional oracle must also agree. Previously a check with no observed result was
          // reported as "pass", so a task that produced nothing could still be accepted.
          const executed = runPinnedCheck(input.checkoutPath, pinnedCommand);
          let pass = executed.pass;
          // Report the sealed expectation shape, not the raw process record: the judge compares
          // `observed` to `expected` deeply, so extra fields (exitCode, reporter, command) made every
          // honest pass look like a mismatch. Diagnostics travel in `trace`/`log` instead.
          let observed: { ok: boolean } = { ok: pass };
          if (passCondition) {
            const custom = await passCondition(input.checkoutPath);
            pass = pass && custom.pass;
            observed = { ok: pass };
          }
          results.push({
            checkId: chk.checkId,
            observed,
            hasObserved: true,
            reporterStatus: pass ? ("pass" as const) : ("fail" as const),
            signals: null,
            trace: Buffer.from(executed.stdout, "utf8"),
            log: Buffer.from(executed.stderr, "utf8"),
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

  private async integrateLeafCommit(
    repoPath: string,
    task: PlannedTaskRow,
    candidateSha: string,
    checkId: string,
    requirementId: string,
    workspaceFiles: readonly WorkspaceFile[],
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
      writeScope: task.writeScope.length > 0 ? task.writeScope : ["src/**"],
      wiringNeeds: [],
    };
    const filePaths = new Set(workspaceFiles.map((f) => normalizePosixRel(f.path)));
    return engine.integrate({
      repoPath,
      featureId: task.featureId,
      expectedEpoch: 1,
      holder: `build-coordinator:${task.taskId}`,
      mode: "m2_sequential",
      history: "preserve",
      harnessVersion: HARNESS_VERSION,
      leaves: [leaf],
      sealedChecks: [
        {
          id: checkId,
          run: (snapshot) => {
            const matched = [...snapshot.files.keys()].some((p) => filePaths.has(normalizePosixRel(p)));
            return {
              pass: snapshot.label === "feature" && (matched || filePaths.size === 0),
              observed: `verified:${checkId}:${snapshot.label}`,
            };
          },
        },
      ],
      seamJourneys: [],
      viewportChecks: [],
      requirements: [{ id: requirementId, checkStatus: "pass", waiverApproved: false }],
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
      accessibilityClean: true,
      layoutClean: true,
      lifecycle,
      cas,
      modelOutput: {
        resolved_conflicts: [],
        wiring_done: [],
        rerun_checks: [],
      },
    });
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
    const taskText = `Implement ${task.title} within write scope ${task.writeScope.join(", ") || "src/**"}.`;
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
    // The leased toolbox does not serve knowledge pulls yet, so do not advertise them in the brief.
    const baseText = rawText.replace(/^\s*-\s*kb\.[a-z_.]+.*$/gm, "").replace(/\n{3,}/g, "\n\n");
    return hintStep ? `${baseText}\n[Retry Hint Step ${hintStep}]: Address prior verification findings strictly.` : baseText;
  }

  private async runPhase0IfNeeded(
    runtime: ActiveProjectRuntime,
    planSnapshot: PersistedPlanSnapshot,
  ): Promise<Phase0RunResult | null> {
    const existingGate = runtime.stateDb.getMeta("phase0_gate0_status");
    if (existingGate === "gate0_pass") return null;

    const dataDir = projectDataDirOf(runtime);
    const stack = await createPhase0Stack({
      root: runtime.workspaceDir,
      statePath: path.join(dataDir, "phase0-state.json"),
      slotsRoot: path.join(dataDir, "phase0-slots"),
      initRepo: false,
      baseline: null,
      now: this.now,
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

  private async runGatewayFallbackTurn(
    runtime: ActiveProjectRuntime,
    task: PlannedTaskRow,
    brief: string,
  ): Promise<void> {
    const ledger = new LocalBudgetLedger();
    void ledger;
    const adapter = this.opts.modelGateway.adapterForRole("worker");
    await adapter.completeTurn({
      feature: `${runtime.projectId}:${task.featureId}:${task.taskId}`,
      messages: [
        { role: "system", text: "You are a scoped implementation worker." },
        { role: "user", text: `${task.title}\n\n${brief}` },
      ],
    });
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
      upstreamBaseUrl: route.upstreamBaseUrl,
      basePath: route.basePath,
      attemptTokens: () => [...this.attemptTokens.values()],
      onUpstream: (info) => {
        // Proves the model id was accepted upstream without ever logging the key.
        this.emit([
          {
            type: "build.relay_call",
            payload: { provider, model: route.model, path: info.path, status: info.status, elapsedMs: info.elapsedMs },
          },
        ]);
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

  private emit(events: readonly BuildCoordinatorEvent[]): void {
    if (!this.opts.onEvents || events.length === 0) return;
    this.opts.onEvents(events);
  }
}
