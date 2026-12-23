import { DEFAULT_IDLE_PING_GRACE_MS, idleTimeoutForEffort, watchTurnIdle } from "./idle-watchdog.js";
import fs from "node:fs";
import { assertAgentRuntimeAdapter } from "../core/interface.js";
import type { PermissionReply } from "../core/types.js";
import { AcpConnection, LocalGenericAcpClient, type AcpSpawnRequest, type JsonRpcRequest } from "./acp-client.js";
import { OpenCodeGenericAcp } from "./generic-acp.js";
import { OsOpenCodeJob } from "./os-ports.js";
import { OpenCodeCompactionController, type CompactionAssessment } from "./compaction-controller.js";
import { OpenCodeConfigGenerator, type GeneratedOpenCodeConfig } from "./config-generator.js";
import { OpenCodeAdapterError } from "./errors.js";
import { isRecord, readString } from "./json.js";
import type { WindowsJobObjectPort } from "./job-object.js";
import { LocalDeterministicSupervisionPolicyEngine, type PolicyDecision } from "./policy-engine.js";
import {
  AllowAllPacing,
  InMemoryBudgetLedger,
  InMemoryCheckpointStore,
  InMemorySandboxSelector,
  PrefixSteeringClassifier,
  type AllowancePacingPort,
  type AttemptCheckpointStorePort,
  type BudgetLedgerPort,
  type SandboxTierSelectorPort,
  type SteeringClassifierPort,
} from "./ports.js";
import { providerFailure } from "./provider-failure.js";
import { buildOpenCodeChildEnv, redactSecrets } from "./provider-route.js";
import { OpenCodeSkillMounter, type SkillMountResult } from "./skill-mount.js";
import {
  EMPTY_USAGE,
  parseAcpUsageUpdate,
  parsePromptUsage,
  readCostMicroUsd,
  toReceipt,
} from "./usage.js";
import { resolveOpenCodeBinaryPath } from "./spawn.js";
import { probeOpenCodeBinary } from "./version-gate.js";
import {
  DEFAULT_OPENCODE_MAX_VERSION,
  DEFAULT_OPENCODE_MIN_VERSION,
  LABELED_WIP_HEADER,
  type AuthStatus,
  type CliVersionPolicy,
  type CommandRunner,
  type ExecutionMode,
  type NormalizedRuntimeEvent,
  type NormalizedUsageReceipt,
  type ProviderConnection,
  type ResumeResult,
  type StartSessionSpec,
  type SteerResult,
  type StoredDecision,
  type UsageTotals,
  type VersionProbe,
} from "./types.js";

export interface CheckpointRef {
  readonly nativeSessionId: string;
  readonly delta: "none" | "additive" | "contradictory";
}

export interface TurnResult {
  readonly stopReason: string;
  readonly compaction: CompactionAssessment;
  readonly usage: NormalizedUsageReceipt;
  readonly sessionId: string;
  readonly turnId: string;
  readonly deliveredPrompt: string;
}

export interface SessionInspection {
  readonly events: readonly NormalizedRuntimeEvent[];
  readonly decisions: readonly StoredDecision[];
  readonly prompts: readonly string[];
  readonly childEnv: Readonly<Record<string, string>>;
  readonly stderr: string;
  readonly configPath: string;
}

export interface OpenCodeRuntimeAdapterOptions {
  readonly binaryPath?: string;
  readonly versionPolicy?: CliVersionPolicy;
  readonly commandRunner?: CommandRunner;
  readonly sandbox?: SandboxTierSelectorPort;
  readonly pacing?: AllowancePacingPort;
  readonly ledger?: BudgetLedgerPort;
  readonly checkpoints?: AttemptCheckpointStorePort;
  readonly jobs?: WindowsJobObjectPort;
  readonly steering?: SteeringClassifierPort;
  readonly hostEnv?: Readonly<Record<string, string | undefined>>;
  readonly connection?: ProviderConnection;
  readonly spawnAcp?: (request: AcpSpawnRequest) => AcpConnection;
  /**
   * Wall-clock budget for one agent turn (`session/prompt`). A real coding turn takes tens of
   * seconds to minutes; the protocol default of 15s aborted every real session. Stop/Pause still
   * terminate the child immediately through the job object, so this only bounds a stalled turn.
   */
  readonly turnTimeoutMs?: number;
  /**
   * A live coding turn keeps producing ACP notifications. Silence longer than this means the turn
   * is stalled, so it is cancelled and its tree terminated instead of occupying the slot.
   */
  readonly idleTimeoutMs?: number;
  /** Sets the default idle budget by effort (off/low 120 s, high 240 s, max 480 s). */
  readonly reasoningEffort?: string;
  /** How long to wait for the single status ping before a silent turn is failed. Default 30 s. */
  readonly idlePingGraceMs?: number;
}

interface ParsedPermission {
  readonly requestId: string;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly path: string;
  readonly command: string;
  readonly options: readonly { readonly optionId: string; readonly kind: string }[];
}

interface LiveSession {
  readonly spec: StartSessionSpec;
  readonly mode: ExecutionMode;
  readonly connection: AcpConnection;
  readonly version: string;
  readonly config: GeneratedOpenCodeConfig;
  readonly childEnv: Record<string, string>;
  readonly secrets: readonly string[];
  readonly events: NormalizedRuntimeEvent[];
  readonly decisions: StoredDecision[];
  readonly prompts: string[];
  steering: string[];
  usage: UsageTotals;
  lastCostMicroUsd: number;
  lastActivityAt: number;
  readonly repeats: Map<string, number>;
  compaction: CompactionAssessment | null;
  interrupted: boolean;
  settled: boolean;
  wake: (() => void) | null;
  skills: SkillMountResult | null;
  loadSession: boolean;
  nativeSessionId: string;
}

/**
 * The harness MCP server, sent on every `session/new` and `session/load`. The binary decodes
 * `mcpServers` as a required field on `session/load`, so a load without it is rejected with
 * "Invalid params" (`mcpServers: Required value is missing`).
 */
function harnessMcpServers(spec: StartSessionSpec): readonly Record<string, unknown>[] {
  return [
    {
      name: "ef-harness",
      type: "http",
      url: spec.mcp.url,
      headers: [{ name: "Authorization", value: `Bearer ${spec.mcp.bearerToken}` }],
    },
  ];
}

/**
 * The `<provider>/<model>` reference the binary's `model` config option takes. An unset model is
 * an error: the binary silently falls back to another model when the configured one is not in
 * its catalog, so the adapter never sends a session without a pinned model.
 */
function modelRef(connection: StartSessionSpec["connection"]): string {
  const model = connection.model.trim();
  if (model.length === 0) {
    throw new OpenCodeAdapterError(
      "model_not_configured",
      `no model is configured for provider ${connection.provider}; set the connection's model id`,
    );
  }
  return `${connection.provider}/${model}`;
}

/** The `model` option's current value in a `session/set_config_option` reply, or null. */
function currentModelOf(result: unknown): string | null {
  if (!isRecord(result) || !Array.isArray(result.configOptions)) return null;
  const option = result.configOptions.find((item) => isRecord(item) && item.id === "model");
  return isRecord(option) && typeof option.currentValue === "string" ? option.currentValue : null;
}

/**
 * Field-wise maximum of the streamed `usage_update` totals and the prompt reply's usage. Neither
 * source is complete on its own: v2 `usage_update` reports the context total with no output, and
 * the prompt reply is the only place the turn's output tokens appear.
 */
function maxUsage(current: UsageTotals, reply: UsageTotals): UsageTotals {
  return {
    input: Math.max(current.input, reply.input),
    output: Math.max(current.output, reply.output),
    cacheRead: Math.max(current.cacheRead, reply.cacheRead),
    cacheWrite: Math.max(current.cacheWrite, reply.cacheWrite),
    reasoning: Math.max(current.reasoning, reply.reasoning),
  };
}

function readStopReason(result: unknown): string {
  if (isRecord(result) && typeof result.stopReason === "string") return result.stopReason;
  return "end_turn";
}

function permissionArgs(raw: unknown): Record<string, unknown> {
  return isRecord(raw) ? raw : {};
}

/**
 * The task packet that must ride on the first `session/prompt`. A live run proved the model cannot
 * see `spec.brief` any other way: opencode starts from an empty session, so a brief-less prompt
 * makes it report that the task is missing and write nothing.
 */
function taskPacket(spec: StartSessionSpec): string {
  const scope = spec.writeScope.filter((entry) => entry.trim().length > 0);
  const lines = [
    "TASK BRIEF:",
    spec.brief.trim(),
    "",
    `WRITE SCOPE (only these paths may be written): ${scope.length > 0 ? scope.join(", ") : "(none)"}`,
  ];
  if (spec.packageInstallAllowed !== true) {
    lines.push(
      "",
      "PACKAGES: the owner has not allowed installs, so npm, pnpm, yarn and pip install commands are refused. Use the packages already installed and what the language provides. If one is truly needed, add it to package.json and say so: the owner is asked before it is installed.",
    );
  }
  if (spec.mustChecklist.length > 0) {
    lines.push("", "MUST CHECKLIST:");
    for (const item of spec.mustChecklist) lines.push(`- ${item}`);
  }
  return lines.join("\n");
}

/** ACP `session/update` content entries carry the landed diff paths of a completed tool call. */
function toolCallDiffPaths(update: Record<string, unknown>): readonly string[] {
  const content = Array.isArray(update.content) ? update.content : [];
  const paths = new Set<string>();
  for (const entry of content) {
    if (!isRecord(entry) || entry.type !== "diff") continue;
    const path = readString(entry.path);
    if (path) paths.add(path);
  }
  return [...paths];
}

/** opencode 1.19.x reports ACP kind "edit" for both its `edit` and `write` file tools. */
const TOOL_BY_KIND: Readonly<Record<string, string>> = {
  edit: "edit",
  write: "edit",
  read: "read",
  glob: "search",
  grep: "search",
  list: "list",
  search: "search",
};

function parsePermission(params: unknown): ParsedPermission {
  const record = isRecord(params) ? params : {};
  const toolCall = isRecord(record.toolCall) ? record.toolCall : record;
  const rawInput = permissionArgs(toolCall.rawInput ?? record.rawInput);
  const requestId = readString(toolCall.toolCallId) ?? readString(record.requestId) ?? "permission";
  const kind = readString(toolCall.kind) ?? "";
  // opencode sets `title` to the file path and `kind` to the ACP tool kind, so a title-first
  // classifier would reject every file tool as "unclassified tool". Classify by kind instead.
  // A shell request carries the command it runs; its title is the command, not a tool name.
  const tool =
    readString(rawInput.tool) ??
    (typeof rawInput.command === "string" ? "shell" : undefined) ??
    TOOL_BY_KIND[kind.toLowerCase()] ??
    readString(toolCall.title) ??
    readString(toolCall.kind) ??
    "unknown";
  const locations = Array.isArray(toolCall.locations) ? toolCall.locations : [];
  const location = isRecord(locations[0]) ? locations[0] : {};
  const optionsRaw = Array.isArray(record.options) ? record.options : [];
  const options = optionsRaw.flatMap((option) => {
    if (!isRecord(option) || typeof option.optionId !== "string") return [];
    return [{ optionId: option.optionId, kind: typeof option.kind === "string" ? option.kind : "" }];
  });
  const path =
    readString(rawInput.path) ??
    readString(rawInput.file) ??
    readString(rawInput.filePath) ??
    readString(rawInput.filepath) ??
    readString(location.path) ??
    readString(location.filePath) ??
    "";
  return {
    requestId,
    tool,
    args: path.length > 0 ? { ...rawInput, path } : rawInput,
    path,
    command: readString(rawInput.command) ?? "",
    options,
  };
}

function acpPermissionResult(decision: PolicyDecision, options: ParsedPermission["options"]): unknown {
  const wanted = decision.acpOutcome;
  const match =
    options.find((option) => option.kind === wanted) ??
    options.find((option) => option.optionId === (decision.decision === "allow" ? "once" : "reject"));
  // opencode only honours "once"/"always"; least privilege means an allow is always "once".
  const optionId = match?.optionId ?? (decision.decision === "allow" ? "once" : "reject");
  return { outcome: { outcome: "selected", optionId } };
}
/** How long a shell request waits for the host's answer before it is denied (fail closed). */
const SHELL_ANSWER_TIMEOUT_MS = 120_000;
/** Wall-clock budget for one agent turn; Stop/Pause still terminates the child immediately. */
const DEFAULT_TURN_TIMEOUT_MS = 600_000;

export class OpenCodeRuntimeAdapter {
  readonly runtime = "opencode" as const;
  private readonly binaryPath: string;
  private readonly versionPolicy: CliVersionPolicy;
  private readonly commandRunner: CommandRunner | undefined;
  private readonly sandbox: SandboxTierSelectorPort;
  private readonly pacing: AllowancePacingPort;
  private readonly ledger: BudgetLedgerPort;
  private readonly checkpoints: AttemptCheckpointStorePort;
  private readonly jobs: WindowsJobObjectPort;
  private readonly steering: SteeringClassifierPort;
  private readonly hostEnv: Readonly<Record<string, string | undefined>>;
  private readonly spawnAcp: ((request: AcpSpawnRequest) => AcpConnection) | undefined;
  private readonly acp = new LocalGenericAcpClient();
  private readonly genericAcp = new OpenCodeGenericAcp();
  /** Shell requests waiting for the host's answer, per session and request id (see answerShellRequest). */
  private readonly hostAnswers = new Map<LiveSession, Map<string, (effect: "allow" | "deny") => void>>();
  private readonly generator = new OpenCodeConfigGenerator();
  private readonly skillMounter = new OpenCodeSkillMounter();
  private readonly policy = new LocalDeterministicSupervisionPolicyEngine();
  private readonly compactionController = new OpenCodeCompactionController();
  private readonly sessions = new Map<string, LiveSession>();
  private readonly connection: ProviderConnection | undefined;
  private readonly turnTimeoutMs: number;
  private readonly explicitIdleTimeoutMs: number | undefined;
  private readonly reasoningEffort: string | undefined;
  private readonly idlePingGraceMs: number;

  constructor(options: OpenCodeRuntimeAdapterOptions = {}) {
    this.binaryPath = resolveOpenCodeBinaryPath(
      options.binaryPath,
      options.hostEnv ? { env: options.hostEnv } : undefined,
    );
    this.versionPolicy = options.versionPolicy ?? {
      minVersion: DEFAULT_OPENCODE_MIN_VERSION,
      maxVersion: DEFAULT_OPENCODE_MAX_VERSION,
      denylist: [],
    };
    this.commandRunner = options.commandRunner;
    this.sandbox = options.sandbox ?? new InMemorySandboxSelector();
    this.pacing = options.pacing ?? new AllowAllPacing();
    this.ledger = options.ledger ?? new InMemoryBudgetLedger();
    this.checkpoints = options.checkpoints ?? new InMemoryCheckpointStore();
    this.jobs = options.jobs ?? new OsOpenCodeJob();
    assertAgentRuntimeAdapter(this);
    this.steering = options.steering ?? new PrefixSteeringClassifier();
    this.hostEnv = options.hostEnv ?? process.env;
    this.spawnAcp = options.spawnAcp;
    this.turnTimeoutMs = options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
    this.explicitIdleTimeoutMs = options.idleTimeoutMs;
    this.reasoningEffort = options.reasoningEffort;
    this.idlePingGraceMs = options.idlePingGraceMs ?? DEFAULT_IDLE_PING_GRACE_MS;
    this.connection = options.connection;
  }

  async probe(): Promise<VersionProbe & {
    readonly runtime: "opencode";
    readonly status: "ready" | "missing" | "version_too_old" | "non_compliant";
    readonly compliant: boolean;
    readonly complianceReason: string;
    readonly minVersion: string | null;
    readonly gateReason: "ok" | "missing" | "below_minimum" | "unknown_runtime";
    readonly modes: readonly ("wrapped" | "stripped")[];
    readonly launchCodingTasks: boolean;
  }> {
    const probed = probeOpenCodeBinary(this.binaryPath, this.versionPolicy, this.commandRunner);
    const status = probed.trust === "conformance_verified" ? "ready" : probed.installed ? "version_too_old" : "missing";
    return {
      ...probed,
      runtime: "opencode",
      status,
      compliant: probed.trust === "conformance_verified",
      complianceReason: probed.message,
      minVersion: this.versionPolicy.minVersion,
      gateReason: !probed.installed ? "missing" : status === "ready" ? "ok" : "below_minimum",
      modes: ["wrapped", "stripped"],
      launchCodingTasks: status === "ready",
    };
  }

  async authStatus(): Promise<AuthStatus & {
    readonly expiresAt: null;
    readonly quota: null;
    readonly source: "injected" | "none";
  }> {
    if (!this.connection) {
      return {
        runtime: "opencode",
        signedIn: false,
        provider: null,
        scrapedHomeDirectory: false,
        destructive: false,
        expiresAt: null,
        quota: null,
        source: "none",
      };
    }
    return {
      runtime: "opencode",
      signedIn: true,
      provider: this.connection.provider,
      scrapedHomeDirectory: false,
      destructive: false,
      expiresAt: null,
      quota: null,
      source: "injected",
    };
  }

  async startSession(spec: StartSessionSpec): Promise<{
    readonly sessionId: string;
    readonly attemptId: string;
    readonly mode: ExecutionMode;
    readonly trust: "conformance_verified";
    readonly configPath: string;
    readonly runtime: "opencode";
    readonly modeReason: ExecutionMode;
    readonly jobId: string;
    readonly sandboxTier: "A" | "B" | "C" | "D";
    readonly proxyEndpoint: string;
    readonly mcpLeaseId: string;
    readonly mcpEndpoint: string;
    readonly mcpTools: readonly string[];
    readonly pid: number;
    readonly nativeFileTools: boolean;
    readonly nativeShell: false;
    readonly nativeWeb: false;
    readonly environment: Readonly<Record<string, string>>;
  }> {
    const pinned = modelRef(spec.connection);
    const probed = await this.probe();
    if (probed.trust !== "conformance_verified" || !probed.version) {
      throw new OpenCodeAdapterError("version_blocked", probed.message);
    }
    const mode = spec.mode ?? "wrapped";
    const sandbox = this.sandbox.select({ taskId: spec.taskId, mode });
    if (sandbox.hold) {
      throw new OpenCodeAdapterError("sandbox_hold", sandbox.reason);
    }
    this.policy.warm(spec.worktreePath);
    const generated = this.generator.generate({
      configDir: spec.configDir,
      worktreePath: spec.worktreePath,
      mode,
      connection: spec.connection,
      mcp: spec.mcp,
      ...(spec.userConfig !== undefined ? { userConfig: spec.userConfig } : {}),
      ...(spec.repoConfig !== undefined ? { repoConfig: spec.repoConfig } : {}),
      ...(spec.preservePaths !== undefined ? { preservePaths: spec.preservePaths } : {}),
      ...(spec.packageInstallAllowed !== undefined ? { packageInstallAllowed: spec.packageInstallAllowed } : {}),
    });
    let mounted: SkillMountResult | null = null;
    let connection: AcpConnection | null = null;
    const jobKeys = new Set<string>([spec.attemptId]);
    try {
      mounted = this.skillMounter.mount({
        worktreePath: spec.worktreePath,
        configDir: spec.configDir,
        skills: spec.skills ?? [],
      });
      const childEnv = buildOpenCodeChildEnv({
        hostEnv: this.hostEnv,
        configPath: generated.configPath,
        configDir: generated.configDir,
        providerEnv: generated.providerEnv,
      });
      connection = this.openProcess({
        binaryPath: this.binaryPath,
        env: childEnv,
        cwd: spec.worktreePath,
      });
      const session = this.bindSession({
        spec,
        mode,
        connection,
        version: probed.version,
        config: generated,
        childEnv,
        skills: mounted,
      });
      jobKeys.add(session.nativeSessionId);
      if (connection.pid !== undefined) this.jobs.attach(session.nativeSessionId, connection.pid);
      const initialized = await connection.request("initialize", {
        protocolVersion: 1,
        // We do not implement fs/* or terminal/* handlers, so we must not advertise them:
        // claiming `fs.writeTextFile` made the runtime delegate its edit to a client that could
        // only answer garbage, and a phantom capability is worse than an absent one.
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "ef-harness", version: "0.0.0" },
      });
      session.loadSession = isRecord(initialized) && isRecord(initialized.agentCapabilities)
        ? initialized.agentCapabilities.loadSession !== false
        : true;
      const created = await connection.request("session/new", {
        cwd: spec.worktreePath,
        mcpServers: harnessMcpServers(spec),
      });
      const nativeSessionId = isRecord(created) && typeof created.sessionId === "string" ? created.sessionId : "";
      if (!nativeSessionId) {
        throw new OpenCodeAdapterError("protocol", "opencode acp did not return a sessionId");
      }
      if (this.sessions.has(nativeSessionId)) {
        throw new OpenCodeAdapterError("session_exists", "session id is already live");
      }
      await this.pinModel(connection, nativeSessionId, pinned);
      session.nativeSessionId = nativeSessionId;
      jobKeys.add(nativeSessionId);
      if (connection.pid !== undefined) this.jobs.attach(nativeSessionId, connection.pid);
      this.sessions.set(nativeSessionId, session);
      this.checkpoints.save({
        attemptId: spec.attemptId,
        adapterId: "opencode",
        adapterVersion: probed.version,
        nativeSessionId,
        pinnedBaseCommitSha: spec.pinnedBaseCommitSha,
        mustChecklist: spec.mustChecklist,
        writeScope: spec.writeScope,
        lastStepSummary: "session_started",
      });
      return {
        sessionId: nativeSessionId,
        attemptId: spec.attemptId,
        mode,
        trust: "conformance_verified" as const,
        configPath: generated.configPath,
        runtime: "opencode" as const,
        modeReason: mode,
        jobId: nativeSessionId,
        sandboxTier: sandbox.tier,
        proxyEndpoint: spec.mcp.url,
        mcpLeaseId: spec.attemptId,
        mcpEndpoint: spec.mcp.url,
        mcpTools: ["kb.*", "harness.run", "harness.read_result"] as const,
        pid: connection.pid ?? 0,
        nativeFileTools: mode === "wrapped",
        nativeShell: false,
        nativeWeb: false,
        environment: childEnv,
      };
    } catch (error) {
      // Closing ends only the process that was started. Behind a .cmd launcher that is the shell, and the tool itself
      // would stay, holding the folder.
      for (const key of jobKeys) await this.jobs.terminateTree(key).catch(() => undefined);
      connection?.close();
      if (mounted) this.skillMounter.cleanup(mounted);
      fs.rmSync(generated.configPath, { force: true });
      throw error;
    }
  }

  async sendTurn(sessionId: string, briefOrPrompt: string): Promise<TurnResult> {
    const session = this.require(sessionId);
    const pacing = this.pacing.mayStartTurn(session.spec.connection.connectionId);
    if (!pacing.allowed) {
      throw new OpenCodeAdapterError("pacing_blocked", pacing.reason);
    }
    const prompt = this.composePrompt(session, briefOrPrompt);
    session.prompts.push(prompt);
    session.interrupted = false;
    this.push(session, { type: "turn_started", sessionId });
    let result: unknown;
    try {
      result = await this.awaitTurn(session, sessionId, prompt);
    } catch (error) {
      const failure = providerFailure(error, session.spec.connection.provider);
      if (!failure) throw error;
      this.push(session, { type: "session_error", sessionId, message: failure.message });
      throw failure;
    }
    const stopReason = readStopReason(result);
    const promptUsage = parsePromptUsage(result);
    if (promptUsage) session.usage = maxUsage(session.usage, promptUsage);
    const compaction = this.compactionController.assess({
      usage: session.usage,
      contextCeilingTokens: session.spec.contextCeilingTokens,
      mustChecklist: session.spec.mustChecklist,
      writeScope: session.spec.writeScope,
      brief: session.spec.brief,
      transcript: this.transcript(session),
    });
    session.compaction = compaction;
    const usage = this.receipt(session);
    this.push(session, { type: "turn_completed", sessionId, stopReason });
    this.checkpoints.save({
      attemptId: session.spec.attemptId,
      adapterId: "opencode",
      adapterVersion: session.version,
      nativeSessionId: sessionId,
      pinnedBaseCommitSha: session.spec.pinnedBaseCommitSha,
      mustChecklist: session.spec.mustChecklist,
      writeScope: session.spec.writeScope,
      lastStepSummary: stopReason,
    });
    return {
      stopReason,
      compaction,
      usage,
      sessionId,
      turnId: `${sessionId}:${session.prompts.length}`,
      deliveredPrompt: prompt,
    };
  }

  steer(sessionId: string, deltaNote: string): SteerResult {
    const session = this.require(sessionId);
    if (this.steering.classify(deltaNote) === "contradictory") {
      return {
        accepted: false,
        queued: false,
        reason: "contradictory",
        fallback: "fresh_session_labeled_wip",
        labeledWip: this.labeledWip(session),
      };
    }
    session.steering.push(deltaNote);
    return {
      accepted: true,
      queued: true,
      reason: "additive",
      fallback: "none",
      labeledWip: "",
    };
  }

  async interrupt(sessionId: string): Promise<{
    readonly sessionId: string;
    readonly denied: readonly { readonly requestId: string; readonly reason: string }[];
    readonly killedPids: readonly number[];
    readonly elapsedMs: number;
  }> {
    const session = this.require(sessionId);
    session.interrupted = true;
    let timedOut = false;
    const cancel = session.connection.request("session/cancel", { sessionId }, 500);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        timedOut = true;
        resolve();
      }, 500);
      cancel.then(
        () => {
          clearTimeout(timer);
          resolve();
        },
        () => {
          clearTimeout(timer);
          resolve();
        },
      );
    });
    const killed = timedOut ? await this.jobs.terminateTree(sessionId) : { killedPids: [] as readonly number[] };
    return { sessionId, denied: [], killedPids: killed.killedPids, elapsedMs: 0 };
  }

  async resume(sessionId: string, checkpointRef: CheckpointRef | string): Promise<ResumeResult> {
    const ref = typeof checkpointRef === "string" ? { nativeSessionId: checkpointRef, delta: "none" as const } : checkpointRef;
    const session = this.require(sessionId);
    if (ref.delta === "contradictory") {
      return this.freshSession(session, "contradictory");
    }
    if (!session.loadSession) {
      return this.freshSession(session, "load_unsupported");
    }
    try {
      await session.connection.request("session/load", {
        sessionId: ref.nativeSessionId,
        cwd: session.spec.worktreePath,
        mcpServers: harnessMcpServers(session.spec),
      });
      return {
        supported: true,
        sessionId: ref.nativeSessionId,
        fallback: "none",
        reason: "loaded",
        labeledWip: "",
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "load_failed";
      return this.freshSession(session, message);
    }
  }

  async *events(sessionId: string): AsyncIterable<NormalizedRuntimeEvent> {
    const session = this.require(sessionId);
    let index = 0;
    while (true) {
      if (index < session.events.length) {
        const event = session.events[index];
        index += 1;
        if (event) yield event;
        continue;
      }
      if (session.settled) return;
      await new Promise<void>((resolve) => {
        if (index < session.events.length || session.settled) {
          resolve();
          return;
        }
        session.wake = resolve;
      });
    }
  }

  async respondPermission(
    sessionId: string,
    requestId: string,
    decision: "allow" | "deny" | PermissionReply,
  ): Promise<StoredDecision & PermissionReply> {
    const effect = typeof decision === "string" ? decision : decision.effect;
    const session = this.require(sessionId);
    const waiting = this.hostAnswers.get(session)?.get(requestId);
    if (waiting) {
      const answer: "allow" | "deny" = effect === "allow" ? "allow" : "deny";
      waiting(answer);
      return {
        requestId,
        tool: "shell",
        decision: answer,
        acpOutcome: answer === "allow" ? "allow_once" : "reject_once",
        reason: "host answer",
        elapsedMs: 0,
        effect: answer,
      };
    }
    const stored = session.decisions.find((item) => item.requestId === requestId);
    if (!stored) {
      throw new OpenCodeAdapterError("permission", "unknown permission request");
    }
    if (effect === "allow" && stored.decision === "deny") return { ...stored, effect: stored.decision };
    if (effect === "deny" && stored.decision === "allow") {
      return { ...stored, decision: "deny", acpOutcome: "reject_once", reason: stored.reason, effect: "deny" };
    }
    return { ...stored, effect: stored.decision };
  }

  async usage(sessionId: string): Promise<NormalizedUsageReceipt & {
    readonly cachedInputTokens: number;
    readonly cacheReadInputTokens: number;
    readonly cacheCreationInputTokens: number;
  }> {
    const receipt = this.receipt(this.require(sessionId));
    return {
      ...receipt,
      cachedInputTokens: receipt.cacheReadTokens,
      cacheReadInputTokens: receipt.cacheReadTokens,
      cacheCreationInputTokens: receipt.cacheWriteTokens,
    };
  }

  async terminate(sessionId: string): Promise<{
    readonly sessionId: string;
    readonly denied: readonly [];
    readonly killedPids: readonly number[];
    readonly elapsedMs: number;
  }> {
    const closed = await this.closeSession(sessionId);
    return { sessionId, denied: [], killedPids: closed.leakedPids, elapsedMs: 0 };
  }

  async dispose(): Promise<void> {
    await this.genericAcp.adapter.dispose();
    for (const sessionId of [...this.sessions.keys()]) {
      try {
        await this.closeSession(sessionId);
      } catch {
        /* a session that already exited still leaves the map */
      }
    }
  }

  inspect(sessionId: string): SessionInspection {
    const session = this.require(sessionId);
    return {
      events: [...session.events],
      decisions: [...session.decisions],
      prompts: [...session.prompts],
      childEnv: { ...session.childEnv },
      stderr: redactSecrets(session.connection.stderr, session.secrets),
      configPath: session.config.configPath,
    };
  }

  trackDescendant(sessionId: string, pid: number): void {
    this.require(sessionId);
    this.jobs.attach(sessionId, pid);
  }

  async closeSession(sessionId: string): Promise<{ readonly leakedPids: readonly number[] }> {
    const session = this.require(sessionId);
    try {
      await session.connection.request("session/cancel", { sessionId }, 500);
    } catch {
      /* the child may already have exited */
    }
    session.connection.close();
    const job = await this.jobs.terminateTree(sessionId);
    if (session.skills) this.skillMounter.cleanup(session.skills);
    fs.rmSync(session.config.configPath, { force: true });
    session.settled = true;
    this.push(session, { type: "session_exited", sessionId, exitCode: job.leakedPids.length === 0 ? 0 : 1 });
    this.sessions.delete(sessionId);
    if (job.leakedPids.length > 0) {
      throw new OpenCodeAdapterError("orphan_process", "OpenCode left surviving child processes");
    }
    return { leakedPids: job.leakedPids };
  }

  private openProcess(request: AcpSpawnRequest): AcpConnection {
    if (this.spawnAcp) return this.spawnAcp(request);
    return this.acp.spawn(request);
  }

  private bindSession(input: {
    readonly spec: StartSessionSpec;
    readonly mode: ExecutionMode;
    readonly connection: AcpConnection;
    readonly version: string;
    readonly config: GeneratedOpenCodeConfig;
    readonly childEnv: Record<string, string>;
    readonly skills: SkillMountResult | null;
  }): LiveSession {
    const secrets = [input.spec.mcp.bearerToken];
    if (input.spec.connection.apiKey) secrets.push(input.spec.connection.apiKey);
    const session: LiveSession = {
      spec: input.spec,
      mode: input.mode,
      connection: input.connection,
      version: input.version,
      config: input.config,
      childEnv: input.childEnv,
      secrets,
      events: [],
      decisions: [],
      prompts: [],
      steering: [],
      usage: { ...EMPTY_USAGE },
      lastCostMicroUsd: 0,
      lastActivityAt: Date.now(),
      repeats: new Map(),
      compaction: null,
      interrupted: false,
      settled: false,
      wake: null,
      skills: input.skills,
      loadSession: true,
      nativeSessionId: input.spec.attemptId,
    };
    input.connection.onAgentRequest((request) => this.onAgentRequest(session, request));
    input.connection.onNotification((method, params) => {
      this.onNotification(session, method, params);
    });
    input.connection.onProtocolError((error) => {
      this.push(session, { type: "session_error", sessionId: session.nativeSessionId, message: error.message });
    });
    if (input.connection.pid !== undefined) {
      this.jobs.attach(input.spec.attemptId, input.connection.pid);
    }
    return session;
  }

  private async onAgentRequest(session: LiveSession, request: JsonRpcRequest): Promise<unknown> {
    session.lastActivityAt = Date.now();
    if (request.method !== "session/request_permission") {
      // We advertise no fs/terminal capabilities. If a runtime calls one anyway, answer with a
      // JSON-RPC error instead of a shape it cannot parse (the old `{outcome:"cancelled"}` reply
      // looked like a successful write to nobody and silently dropped the request).
      if (request.method.startsWith("terminal/")) {
        throw new OpenCodeAdapterError(
          "unsupported_request",
          `${request.method} is disabled; route commands through harness.run`,
        );
      }
      throw new OpenCodeAdapterError("unsupported_request", `${request.method} is not implemented by the EF Harness ACP client`);
    }
    if (session.interrupted) {
      return { outcome: { outcome: "cancelled" } };
    }
    const parsed = parsePermission(request.params);
    const fingerprint = `${parsed.tool}\n${parsed.command}\n${parsed.path}`;
    const repeatCount = (session.repeats.get(fingerprint) ?? 0) + 1;
    session.repeats.set(fingerprint, repeatCount);
    if (parsed.tool === "shell" || parsed.tool === "bash") return this.answerShellRequest(session, parsed, repeatCount);
    const decision = this.policy.decide({
      worktreePath: session.spec.worktreePath,
      writeScope: session.spec.writeScope,
      tool: parsed.tool,
      args: parsed.args,
      repeatCount,
    });
    const stored: StoredDecision = {
      requestId: parsed.requestId,
      tool: parsed.tool,
      decision: decision.decision,
      acpOutcome: decision.acpOutcome,
      reason: decision.reason,
      elapsedMs: decision.elapsedMs,
    };
    session.decisions.push(stored);
    const sessionId = session.nativeSessionId;
    this.push(session, { type: "permission_requested", sessionId, requestId: parsed.requestId, tool: parsed.tool });
    this.push(session, {
      type: "permission_decided",
      sessionId,
      requestId: parsed.requestId,
      decision: decision.decision,
      reason: decision.reason,
    });
    this.push(session, { type: "tool_call_requested", sessionId, requestId: parsed.requestId, tool: parsed.tool });
    if (decision.decision === "allow") {
      this.push(session, { type: "tool_call_started", sessionId, requestId: parsed.requestId, tool: parsed.tool });
      // No `file_edited` here: this adapter never writes bytes itself, so an approval is not
      // evidence of a landed write. The worktree diff is the only truthful signal.
      this.push(session, { type: "tool_call_finished", sessionId, requestId: parsed.requestId, tool: parsed.tool });
    }
    return acpPermissionResult(decision, parsed.options);
  }

  /**
   * A shell request reaches the adapter only when a generated shell ask rule matches (allow and deny are decided by the
   * binary). The host answers it through respondPermission; no answer within SHELL_ANSWER_TIMEOUT_MS is a deny.
   */
  private async answerShellRequest(session: LiveSession, parsed: ParsedPermission, repeatCount: number): Promise<unknown> {
    const sessionId = session.nativeSessionId;
    this.push(session, {
      type: "permission_requested",
      sessionId,
      requestId: parsed.requestId,
      tool: parsed.tool,
      detail: parsed.command.length > 0 ? parsed.command : parsed.path,
    });
    this.push(session, { type: "tool_call_requested", sessionId, requestId: parsed.requestId, tool: parsed.tool });
    let answer: "allow" | "deny" = "deny";
    let reason = "host did not answer in time";
    if (repeatCount >= 3) {
      reason = "doom_loop";
    } else {
      answer = await new Promise<"allow" | "deny">((resolve) => {
        const waiting = this.hostAnswers.get(session) ?? new Map<string, (effect: "allow" | "deny") => void>();
        this.hostAnswers.set(session, waiting);
        const timer = setTimeout(() => {
          waiting.delete(parsed.requestId);
          resolve("deny");
        }, SHELL_ANSWER_TIMEOUT_MS);
        waiting.set(parsed.requestId, (effect) => {
          clearTimeout(timer);
          waiting.delete(parsed.requestId);
          resolve(effect);
        });
      });
      reason = answer === "allow" ? "host answered allow" : "host answered deny";
    }
    const decision: PolicyDecision = {
      decision: answer,
      acpOutcome: answer === "allow" ? "allow_once" : "reject_once",
      reason,
      elapsedMs: 0,
    };
    session.decisions.push({
      requestId: parsed.requestId,
      tool: parsed.tool,
      decision: decision.decision,
      acpOutcome: decision.acpOutcome,
      reason: decision.reason,
      elapsedMs: decision.elapsedMs,
    });
    this.push(session, {
      type: "permission_decided",
      sessionId,
      requestId: parsed.requestId,
      decision: decision.decision,
      reason: decision.reason,
    });
    if (decision.decision === "allow") {
      this.push(session, { type: "tool_call_started", sessionId, requestId: parsed.requestId, tool: parsed.tool });
      this.push(session, { type: "tool_call_finished", sessionId, requestId: parsed.requestId, tool: parsed.tool });
    }
    return acpPermissionResult(decision, parsed.options);
  }

  private onNotification(session: LiveSession, method: string, params: unknown): void {
    if (method !== "session/update") return;
    const record = isRecord(params) ? params : {};
    const update = isRecord(record.update) ? record.update : record;
    const usage = parseAcpUsageUpdate(update);
    if (usage) {
      session.usage = usage;
      session.lastCostMicroUsd = readCostMicroUsd(update, session.spec.connection.provider);
      const receipt = this.receipt(session);
      this.ledger.record(receipt);
      this.push(session, { type: "usage_reported", sessionId: session.nativeSessionId, usage: receipt });
    }
    if (update.sessionUpdate === "agent_message_chunk") {
      const content = isRecord(update.content) ? update.content : {};
      const text = readString(content.text) ?? "";
      if (text) {
        this.push(session, { type: "assistant_delta", sessionId: session.nativeSessionId, text });
      }
    }
    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      if (readString(update.status) === "completed") {
        // Only now are the bytes on disk, so only now is `file_edited` truthful evidence.
        const paths = toolCallDiffPaths(update);
        if (paths.length > 0) {
          this.push(session, { type: "file_edited", sessionId: session.nativeSessionId, paths });
        }
      }
    }
  }

  private composePrompt(session: LiveSession, text: string): string {
    const parts: string[] = [];
    if (session.compaction?.action === "pinned_compaction") {
      parts.push(session.compaction.compactedBrief);
    }
    // The first prompt must carry the task packet. opencode has no other channel for the brief, so
    // a bare "implement the brief" turn left the model with nothing to implement (it answered that
    // it could not retrieve the brief and wrote no files).
    if (session.prompts.length === 0) parts.push(taskPacket(session.spec));
    parts.push(text);
    if (session.steering.length > 0) {
      parts.push(session.steering.map((note) => `STEERING: ${note}`).join("\n"));
      session.steering = [];
    }
    return parts.join("\n\n");
  }

  private transcript(session: LiveSession): string {
    const lines: string[] = [];
    for (const event of session.events) {
      if (event.type === "assistant_delta") lines.push(event.text);
    }
    return lines.join("\n");
  }

  private receipt(session: LiveSession): NormalizedUsageReceipt {
    return toReceipt({
      attemptId: session.spec.attemptId,
      connectionId: session.spec.connection.connectionId,
      provider: session.spec.connection.provider,
      usage: session.usage,
      costMicroUsd: session.lastCostMicroUsd,
    });
  }

  private labeledWip(session: LiveSession): string {
    return `${LABELED_WIP_HEADER}\n${session.spec.writeScope.join("\n")}`;
  }

  private freshSession(session: LiveSession, reason: string): ResumeResult {
    return {
      supported: false,
      sessionId: null,
      fallback: "fresh_session_labeled_wip",
      reason,
      labeledWip: this.labeledWip(session),
    };
  }

  private push(session: LiveSession, event: NormalizedRuntimeEvent): void {
    session.events.push(event);
    session.lastActivityAt = Date.now();
    const wake = session.wake;
    session.wake = null;
    wake?.();
  }

  /**
   * Runs one `session/prompt` under an idle watchdog and a hard wall-clock cap. A live turn keeps
   * emitting ACP notifications, so prolonged silence is a stall: cancel it and reap the tree
   * rather than letting Stop-less runs occupy the slot for the whole cap.
   */
  private async awaitTurn(session: LiveSession, sessionId: string, prompt: string): Promise<unknown> {
    const request = session.connection.request(
      "session/prompt",
      { sessionId, prompt: [{ type: "text", text: prompt }] },
      this.turnTimeoutMs,
    );
    let cancelled = false;
    const watchdog = watchTurnIdle({
      now: () => Date.now(),
      sleep: (ms) =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, ms).unref();
        }),
      pollMs: 500,
      idleTimeoutMs: this.idleTimeoutFor(session),
      pingGraceMs: this.idlePingGraceMs,
      lastActivityAt: () => session.lastActivityAt,
      markActive: (at) => {
        session.lastActivityAt = at;
      },
      ping: async () => {
        try {
          await session.connection.request("session/ping", {}, this.idlePingGraceMs);
        } catch (error) {
          // A JSON-RPC error reply (for example "method not found") still proves the process is
          // alive. Only a timeout or an exited process counts as no answer.
          const message = error instanceof Error ? error.message : "";
          if (/timed out|exited/.test(message)) throw error;
        }
      },
      done: () => cancelled || session.settled || session.interrupted,
      onIdle: (idleMs) => {
        this.push(session, {
          type: "session_error",
          sessionId,
          message: `turn idle for ${String(idleMs)} ms; cancelling and reaping the process tree`,
        });
        void this.interrupt(sessionId).catch(() => undefined);
      },
    }).then(() => new Promise<never>(() => undefined));
    try {
      return await Promise.race([request, watchdog]);
    } finally {
      cancelled = true;
      request.catch(() => undefined);
      watchdog.catch(() => undefined);
    }
  }

  private idleTimeoutFor(session: LiveSession): number {
    return this.explicitIdleTimeoutMs ?? idleTimeoutForEffort(session.spec.reasoningEffort ?? this.reasoningEffort);
  }

  /**
   * Pins the configured model on the new session. The binary's own default (the config's `model`
   * key is ignored when that model is not in its catalog) would otherwise answer the session with
   * another provider's model. The reply must report the pinned value, or the pin did not happen.
   */
  private async pinModel(connection: AcpConnection, sessionId: string, modelRefValue: string): Promise<void> {
    let result: unknown;
    try {
      result = await connection.request("session/set_config_option", {
        sessionId,
        configId: "model",
        value: modelRefValue,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "request failed";
      throw new OpenCodeAdapterError("model_pin_failed", `could not pin model ${modelRefValue}: ${reason}`);
    }
    const applied = currentModelOf(result);
    if (applied !== modelRefValue) {
      throw new OpenCodeAdapterError(
        "model_pin_failed",
        `model pin not applied: asked for ${modelRefValue}, the binary reports ${applied ?? "no model"}`,
      );
    }
  }

  private require(sessionId: string): LiveSession {
    const session = this.sessions.get(sessionId);
    if (!session) throw new OpenCodeAdapterError("session_not_found", `unknown session ${sessionId}`);
    return session;
  }
}
