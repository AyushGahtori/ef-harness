import { execFile, spawn, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { GlobalBrokerDb } from "@ef-harness/db";
import { batchCommandArgs } from "@ef-harness/governor";
import {
  claudeCode,
  codex,
  copilot,
  cursor,
  geminiCli,
  opencode,
} from "@ef-harness/runtime-adapters";
import { createWindowsCompatibleAcpSpawner, createWindowsCompatibleCommandRunner } from "./opencode-windows.js";
import { PermissionRelay, type PermissionCard } from "./permission-relay.js";
import { cliBillsPerToken, CliTurnError, runCliTurn, type CliTurnResult } from "../connections/cli-structured-turn.js";
import { buildRefreshedEnvPath, CLI_COMMAND_CATALOG, resolveCliBinary } from "../connections/cli-command-catalog.js";

export const FOREIGN_RUNTIME_KEYS = [
  "opencode",
  "codex",
  "copilot",
  "cursor",
  "claude-code",
  "gemini",
  "antigravity",
] as const;

export type ForeignRuntimeKey = (typeof FOREIGN_RUNTIME_KEYS)[number];
export type RuntimeSelectionMode = ForeignRuntimeKey | "worker-loop";

export interface ForeignRuntimeProbeEntry {
  readonly runtime: ForeignRuntimeKey;
  readonly displayName: string;
  readonly authKind: string;
  readonly enabled: boolean;
  readonly optedIn: boolean;
  readonly installed: boolean;
  readonly version: string | null;
  readonly status: "ready" | "missing" | "version_too_old" | "non_compliant" | "disabled";
  readonly compliant: boolean;
  readonly gateReason: string;
  readonly signedIn: boolean;
  readonly message: string;
}

export interface ForeignRuntimeProbeInput {
  readonly broker: GlobalBrokerDb | null;
  readonly openCodeBinaryPath: string;
  readonly openCodeConnection: opencode.ProviderConnection;
  readonly openCodeJobs: opencode.WindowsJobObjectPort;
  /** The OpenCode command runner the caller already uses for this binary; the synchronous one when omitted. */
  readonly openCodeCommandRunner?: opencode.CommandRunner;
  readonly geminiOptIn?: boolean;
  readonly antigravityOptIn?: boolean;
  readonly copilotSdk?: copilot.CopilotSdkClientPort | null;
  readonly cursorSdk?: cursor.CursorRuntimeDeps["sdk"] | null;
}

export interface ReportedSpend {
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
}

function reportCliSpend(input: ForeignRuntimeDispatchInput, result: CliTurnResult): void {
  if (result.billedCostUsd === undefined) return;
  input.onBilled?.({
    costUsd: result.billedCostUsd,
    inputTokens: result.usage.inputTokens,
    outputTokens: result.usage.outputTokens,
    cachedTokens: result.usage.cachedInputTokens,
  });
}

export interface ForeignRuntimeDispatchInput {
  readonly runtime: ForeignRuntimeKey;
  readonly attemptId: string;
  readonly taskId: string;
  /** A shell ask from the runtime became a card; the host answers it through the relay. */
  readonly onPermissionRequest?: (card: PermissionCard) => void;
  /** The live relay of this attempt, so the coordinator can route the user's answer to it. */
  readonly onPermissionRelay?: (relay: PermissionRelay) => void;
  readonly worktreePath: string;
  readonly configDir: string;
  readonly brief: string;
  readonly writeScope: readonly string[];
  readonly mustChecklist: readonly string[];
  readonly pinnedBaseCommitSha: string;
  readonly connection: opencode.ProviderConnection;
  readonly mcp: opencode.LeasedMcpAttachment;
  readonly openCodeBinaryPath: string;
  readonly openCodeJobs: opencode.WindowsJobObjectPort;
  readonly geminiOptIn?: boolean;
  /** Antigravity CLI runs only when the owner turned it on. */
  readonly antigravityOptIn?: boolean;
  /** Antigravity only: the conversation to go on in, what to say next, and what the build listens to. */
  readonly antigravity?: {
    readonly conversation?: { readonly id: string; readonly model: string } | null;
    readonly followUp: string;
    readonly maxConcurrency?: number | undefined;
    readonly signal?: AbortSignal;
    readonly onConversation: (conversation: { readonly id: string; readonly model: string }) => void;
    readonly onToolStep?: (model: string, name: string, parameters: Record<string, unknown>) => void;
  };
  /** The owner's stored answer to "may packages be installed" for this project. */
  readonly packageInstallAllowed?: boolean;
  /** Money a command-line worker reports it spent on a per-token key; a plan's list price is not a bill. */
  readonly onBilled?: (spend: ReportedSpend) => void;
  readonly onOpenCodeAdapter?: (adapter: opencode.OpenCodeRuntimeAdapter) => void;
  readonly onOpenCodeSession?: (sessionId: string, mode: "wrapped" | "stripped", pid: number) => void;
}

export function resolveCliInvocation(
  command: string,
  args: readonly string[],
): ReturnType<typeof opencode.commandForBinary> {
  const invoked = opencode.commandForBinary(command, args);
  if (process.platform === "win32" && invoked.command === command) {
    const lower = command.toLowerCase();
    // Bare CLI names (e.g. "codex", "gh") may resolve to .cmd/.bat shims on Windows PATH;
    // invoke via ComSpec with shell: false to avoid Node DEP0190 (args with shell: true).
    if (!lower.endsWith(".exe")) {
      const comspec = process.env.ComSpec && process.env.ComSpec.trim().length > 0 ? process.env.ComSpec : "cmd.exe";
      return { command: comspec, args: batchCommandArgs(command, args), windowsVerbatimArguments: true };
    }
  }
  return invoked;
}

/** The probe and the build start Claude Code the same way: npm installs it as claude.cmd, which needs the shell. */
export const claudeSpawner: claudeCode.ProcessSpawner = {
  spawn: (cmd, args, opts) => safeCliSpawn(cmd, args, { ...opts, stdio: ["pipe", "pipe", "pipe"] }) as ReturnType<claudeCode.ProcessSpawner["spawn"]>,
};

function safeCliSpawn(
  command: string,
  args: readonly string[],
  options: SpawnOptions,
): ReturnType<typeof spawn> {
  const invoked = resolveCliInvocation(command, args);
  const child = spawn(invoked.command, invoked.args, {
    ...options,
    // The shell looks in the current folder first, and that is the project: its own claude.cmd must never run instead.
    env: { ...(options.env ?? process.env), NoDefaultCurrentDirectoryInExePath: "1" },
    windowsHide: true,
    shell: false,
    windowsVerbatimArguments: invoked.windowsVerbatimArguments,
  });
  child.on("error", () => {
    // Prevent uncaught ENOENT when a CLI binary is not installed.
  });
  return child;
}

/**
 * Version of a CLI on PATH, or null. Asynchronous: the probes run during daemon boot, and a
 * synchronous spawn would block the event loop (and every client's hello) for up to 3 s per binary.
 */
function readCliVersion(binary: string, args: readonly string[] = ["--version"]): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const invoked = resolveCliInvocation(binary, args);
      execFile(
        invoked.command,
        [...invoked.args],
        { encoding: "utf8", timeout: 3_000, windowsHide: true, shell: false, windowsVerbatimArguments: invoked.windowsVerbatimArguments },
        (error, stdout, stderr) => {
          // A non-zero exit, a missing binary, or a timeout all mean "no version", as the synchronous probe reported.
          if (error) {
            resolve(null);
            return;
          }
          const out = `${stdout ?? ""}\n${stderr ?? ""}`.trim();
          const match = /\d+\.\d+\.\d+/.exec(out);
          resolve(match ? match[0] : out.length > 0 ? out.split(/\r?\n/)[0]!.trim() : null);
        },
      );
    } catch {
      resolve(null);
    }
  });
}

/** Where `gh` keeps what it installs for the user, as its own documentation names it. */
function ghDataDirs(): string[] {
  const home = os.homedir();
  return [
    ...(process.env.XDG_DATA_HOME ? [path.join(process.env.XDG_DATA_HOME, "gh")] : []),
    ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, "GitHub CLI")] : []),
    path.join(home, ".local", "share", "gh"),
  ];
}

/**
 * Copilot on its own, or inside `gh`. A `gh` without it offers to download it and then waits for an answer nobody
 * gives, which held every build for three seconds. So `gh` is asked only when it has Copilot.
 */
async function readCopilotVersion(): Promise<string | null> {
  const version = await readCliVersion("copilot");
  if (version !== null) return version;
  const inGh = ghDataDirs().some((dir) => ["copilot", path.join("extensions", "gh-copilot")].some((name) => fs.existsSync(path.join(dir, name))));
  return inGh ? readCliVersion("gh", ["copilot", "--version"]) : null;
}

function hasBrokerConnection(broker: GlobalBrokerDb | null, providers: readonly string[]): boolean {
  if (!broker) return false;
  return broker.listConnections().some((c) => c.enabled && providers.includes(c.provider));
}

function isGeminiOptedIn(broker: GlobalBrokerDb | null, explicitOptIn?: boolean): boolean {
  if (explicitOptIn !== undefined) return explicitOptIn;
  if (!broker) return false;
  const row = broker.writer.get("SELECT value FROM settings WHERE key = ?", [geminiCli.SETTINGS_KEY]) as
    | { value?: unknown }
    | undefined;
  if (typeof row?.value !== "string") return false;
  try {
    const parsed = JSON.parse(row.value) as { enabled?: unknown; optedIn?: unknown };
    return parsed.enabled === true && parsed.optedIn === true;
  } catch {
    return false;
  }
}

/**
 * Probes all the foreign runtime adapters honestly without faking availability.
 * `gemini` is off by default and requires explicit opt-in.
 */
export async function probeAllForeignRuntimes(
  input: ForeignRuntimeProbeInput,
): Promise<Readonly<Record<ForeignRuntimeKey, ForeignRuntimeProbeEntry>>> {
  const openCodeAdapter = new opencode.OpenCodeRuntimeAdapter({
    binaryPath: opencode.resolveOpenCodeBinaryPath(input.openCodeBinaryPath),
    commandRunner: input.openCodeCommandRunner ?? createWindowsCompatibleCommandRunner(),
    spawnAcp: createWindowsCompatibleAcpSpawner(),
    jobs: input.openCodeJobs,
    connection: input.openCodeConnection,
  });
  const codexAdapter = new codex.CodexRuntimeAdapter({
    versionReader: async () => readCliVersion("codex"),
  });
  const claudeAdapter = new claudeCode.ClaudeCodeRuntimeAdapter({ spawner: claudeSpawner });
  // Asked side by side: a build waits for these answers, and none needs another.
  const [[ocProbe, ocAuth], codexProbe, copilotVersion, cursorVersion, claudeProbe, antigravityEntry] = await Promise.all([
    openCodeAdapter.probe().then(async (probe) => [probe, await openCodeAdapter.authStatus()] as const),
    codexAdapter.probe(),
    readCopilotVersion(),
    readCliVersion("cursor-agent").then(async (version) => version ?? (await readCliVersion("agent"))),
    claudeAdapter.probe(),
    probeAntigravity(input.antigravityOptIn === true),
  ]);
  const codexSignedIn = hasBrokerConnection(input.broker, ["openai", "codex", "siwc"]);

  const copilotInstalled = Boolean(input.copilotSdk) || copilotVersion !== null;
  const copilotSignedIn = hasBrokerConnection(input.broker, ["copilot", "github"]);

  const cursorInstalled = Boolean(input.cursorSdk) || cursorVersion !== null;
  const cursorSignedIn = hasBrokerConnection(input.broker, ["cursor"]);

  const claudeSignedIn = hasBrokerConnection(input.broker, ["anthropic"]);

  const geminiOptedIn = isGeminiOptedIn(input.broker, input.geminiOptIn);
  let geminiEntry: ForeignRuntimeProbeEntry;
  if (!geminiOptedIn) {
    geminiEntry = {
      runtime: "gemini",
      displayName: "Gemini CLI",
      authKind: "cli_login",
      enabled: false,
      optedIn: false,
      installed: false,
      version: null,
      status: "disabled",
      compliant: false,
      gateReason: "opt_in_required",
      signedIn: false,
      message: "Gemini CLI is off by default; enable explicit opt-in to probe or dispatch.",
    };
  } else {
    const optInPayload = JSON.stringify({
      optedInAt: new Date().toISOString(),
      noticeVersion: geminiCli.NOTICE_VERSION,
      enabled: true,
    });
    const geminiAdapter = new geminiCli.GeminiCliRuntimeAdapter({
      spawner: (req) => safeCliSpawn(req.command, req.args, { cwd: req.cwd, env: req.env }),
      gate: new geminiCli.GeminiOptInComplianceGate({
        store: {
          get: (key) => (key === geminiCli.SETTINGS_KEY ? optInPayload : null),
          set: () => undefined,
        },
      }),
    });
    const gProbe = await geminiAdapter.probe();
    const gAuth = await geminiAdapter.authStatus();
    const gInstalled = gProbe.version.trim().length > 0 && gProbe.reason !== "unparseable";
    geminiEntry = {
      runtime: "gemini",
      displayName: "Gemini CLI",
      authKind: gAuth.mode,
      enabled: true,
      optedIn: true,
      installed: gInstalled,
      version: gProbe.version || null,
      status: gProbe.allowed ? "ready" : gInstalled ? "version_too_old" : "missing",
      compliant: gProbe.allowed,
      gateReason: gProbe.reason,
      signedIn: hasBrokerConnection(input.broker, ["gemini"]),
      message: gProbe.allowed
        ? `Gemini CLI ${gProbe.version} ready.`
        : `Gemini CLI unavailable (${gProbe.reason}).`,
    };
  }

  return {
    opencode: {
      runtime: "opencode",
      displayName: "OpenCode",
      authKind: "provider_key",
      enabled: true,
      optedIn: true,
      installed: ocProbe.installed,
      version: ocProbe.version,
      status: ocProbe.status,
      compliant: ocProbe.compliant && ocProbe.supportsAcp && ocProbe.trust === "conformance_verified",
      gateReason: ocProbe.gateReason,
      signedIn: ocAuth.signedIn,
      message: ocProbe.message,
    },
    codex: {
      runtime: "codex",
      displayName: "Codex CLI",
      authKind: "sign_in_with_chatgpt",
      enabled: true,
      optedIn: true,
      installed: codexProbe.installedVersion !== null,
      version: codexProbe.installedVersion,
      status: codexProbe.status === "ready" ? "ready" : codexProbe.installedVersion ? "version_too_old" : "missing",
      compliant: codexProbe.status === "ready",
      gateReason: codexProbe.status === "ready" ? "ok" : codexProbe.installedVersion ? "below_minimum" : "missing",
      signedIn: codexSignedIn,
      message:
        codexProbe.status === "ready"
          ? `Codex CLI ${codexProbe.installedVersion ?? ""} ready.`
          : `Codex CLI unavailable (${codexProbe.status}).`,
    },
    copilot: {
      runtime: "copilot",
      displayName: "Copilot SDK",
      authKind: "github_device_flow",
      enabled: true,
      optedIn: true,
      installed: copilotInstalled,
      version: copilotVersion,
      status: copilotInstalled ? "ready" : "missing",
      compliant: copilotInstalled && copilotSignedIn,
      gateReason: copilotInstalled ? "ok" : "missing",
      signedIn: copilotSignedIn,
      message: copilotInstalled ? "Copilot CLI/SDK available." : "Copilot CLI/SDK not installed.",
    },
    cursor: {
      runtime: "cursor",
      displayName: "Cursor SDK",
      authKind: "cursor_browser_auth",
      enabled: true,
      optedIn: true,
      installed: cursorInstalled,
      version: cursorVersion,
      status: cursorInstalled ? "ready" : "missing",
      compliant: cursorInstalled && cursorSignedIn,
      gateReason: cursorInstalled ? "ok" : "missing",
      signedIn: cursorSignedIn,
      message: cursorInstalled ? "Cursor CLI/SDK available." : "Cursor CLI/SDK not installed.",
    },
    "claude-code": {
      runtime: "claude-code",
      displayName: "Claude Code",
      authKind: "anthropic_api_key",
      enabled: true,
      optedIn: true,
      installed: claudeProbe.installed,
      version: claudeProbe.version,
      status: claudeProbe.status === "ready" ? "ready" : claudeProbe.installed ? "version_too_old" : "missing",
      compliant: claudeProbe.status === "ready",
      gateReason: claudeProbe.status === "ready" ? "ok" : claudeProbe.installed ? "below_minimum" : "missing",
      signedIn: claudeSignedIn,
      message: claudeProbe.reason,
    },
    gemini: geminiEntry,
    antigravity: antigravityEntry,
  };
}

/** Installed and turned on. No `usage` or model call: EF asks Google nothing until there is a task. */
async function probeAntigravity(optedIn: boolean): Promise<ForeignRuntimeProbeEntry> {
  const binary = optedIn ? await resolveCliBinary(CLI_COMMAND_CATALOG.antigravity.binaries, await buildRefreshedEnvPath()) : null;
  const installed = binary !== null;
  return {
    runtime: "antigravity",
    displayName: "Antigravity CLI",
    authKind: "cli_login",
    enabled: optedIn,
    optedIn,
    installed,
    version: binary ? await readCliVersion(binary) : null,
    status: !optedIn ? "disabled" : installed ? "ready" : "missing",
    compliant: installed,
    gateReason: !optedIn ? "opt_in_required" : installed ? "ok" : "missing",
    signedIn: installed,
    message: !optedIn
      ? "Antigravity CLI is off until you turn it on in Connections."
      : installed
        ? "Antigravity CLI found."
        : "Antigravity CLI is not installed.",
  };
}

/** What each worker conversation was told, so a repair of the same task in the same worktree continues it. */
const workerPrompts = new Map<string, readonly string[]>();

async function runWorkerCli(
  input: ForeignRuntimeDispatchInput,
  cliId: "copilot" | "cursor",
  model: string | undefined,
  env: Readonly<Record<string, string>> | undefined,
): Promise<{ readonly sessionId: string; readonly mode: "wrapped"; readonly pid: number }> {
  const prompt = `${input.brief}\n\nWrite scope: ${input.writeScope.join(", ")}. Edit only files within the write scope, then stop.`;
  const conversationKey = `worker\n${input.taskId}\n${input.worktreePath}`;
  const key = `${cliId}\n${conversationKey}`;
  const messages = [...(workerPrompts.get(key) ?? []), prompt];
  const result = await runCliTurn({
    cliId,
    mode: "worker",
    stage: "coding",
    role: "worker",
    prompt,
    messages,
    conversationKey,
    model,
    cwd: input.worktreePath,
    envOverrides: env,
    extraSecrets: env ? Object.values(env) : undefined,
  });
  workerPrompts.delete(key);
  workerPrompts.set(key, messages);
  const oldest = workerPrompts.keys().next().value;
  if (workerPrompts.size > 100 && oldest !== undefined) workerPrompts.delete(oldest);
  reportCliSpend(input, result);
  return { sessionId: result.runId, mode: "wrapped", pid: 0 };
}

const ANTIGRAVITY_MCP_FILE = path.join(".agents", "mcp_config.json");

/** `agy` reads the attempt's MCP server from the workspace. The file is there only while it runs, never in a commit. */
function mountAntigravityMcp(worktree: string, mcp: opencode.LeasedMcpAttachment): () => void {
  const file = path.join(worktree, ANTIGRAVITY_MCP_FILE);
  const folderExisted = fs.existsSync(path.dirname(file));
  const before = fs.existsSync(file) ? fs.readFileSync(file) : null;
  let servers: Record<string, unknown> = {};
  try {
    servers = (JSON.parse(before?.toString("utf8") ?? "{}") as { mcpServers?: Record<string, unknown> }).mcpServers ?? {};
  } catch {
    // A project file that does not parse is put back as it was.
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({ mcpServers: { ...servers, "ef-harness": { serverUrl: mcp.url, headers: { Authorization: `Bearer ${mcp.bearerToken}` } } } }),
  );
  return () => {
    if (before) fs.writeFileSync(file, before);
    else fs.rmSync(file, { force: true });
    if (!folderExisted) {
      try {
        fs.rmdirSync(path.dirname(file));
      } catch {
        // Not empty: the worker put its own files there, and the scope check sees them.
      }
    }
  };
}

/** One whole task for the owner's own `agy`, which edits the worktree itself. */
async function runAntigravityTask(input: ForeignRuntimeDispatchInput): Promise<{ readonly sessionId: string; readonly mode: "wrapped"; readonly pid: number }> {
  const host = input.antigravity;
  if (!host) throw new Error("Antigravity needs the build's conversation record.");
  // A model of another provider means nothing to it; a Claude model in it is only ever the owner's own choice.
  const model = /^(?:gemini-(?:\d|helium|pro)|claude-)/.test(input.connection.model)
    ? input.connection.model
    : CLI_COMMAND_CATALOG.antigravity.defaultModel;
  const brief = `${input.brief}\n\nWrite scope: ${input.writeScope.join(", ")}. Edit only files within the write scope, then stop. EF's knowledge and check tools are on the "ef-harness" MCP server. Run every command with its harness.run tool, not with your own shell tool. Finish with one short sentence saying what you did.`;
  let conversationId = host.conversation?.model === model ? host.conversation.id : undefined;
  const unmount = mountAntigravityMcp(input.worktreePath, input.mcp);
  const spent = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
  try {
    let message = conversationId ? host.followUp : brief;
    for (let crashed = false; ; ) {
      try {
        const result = await runCliTurn({
          cliId: "antigravity",
          mode: "worker",
          stage: "coding",
          role: "worker",
          // Sent whole only when the conversation is new, or is gone.
          prompt: conversationId ? `${brief}\n\n${message}` : message,
          // The first entry stands for what the conversation already holds: only `message` is sent on resume.
          messages: ["", message],
          ...(conversationId ? { resume: { conversationId, sentMessages: 1, model, effort: "high" as const } } : {}),
          model,
          cwd: input.worktreePath,
          maxConcurrency: host.maxConcurrency,
          signal: host.signal,
          onConversation: (id) => {
            conversationId = id;
            host.onConversation({ id, model });
          },
          onToolStep: (step) => host.onToolStep?.(model, step.name, step.parameters),
        });
        spent.inputTokens += result.usage.inputTokens;
        spent.outputTokens += result.usage.outputTokens;
        spent.cachedTokens += result.usage.cachedInputTokens;
        return { sessionId: result.conversationId ?? result.runId, mode: "wrapped", pid: 0 };
      } catch (error) {
        // A process that died part way is continued once; a refusal, a quota or a stop never is.
        if (crashed || !(error instanceof CliTurnError) || error.failureClass !== "nonzero_exit_crash" || !conversationId || host.signal?.aborted) {
          throw error;
        }
        crashed = true;
        message = "You were interrupted before you finished. Look at the files in this folder and complete the task.";
      }
    }
  } finally {
    unmount();
    if (spent.inputTokens > 0) input.onBilled?.({ costUsd: 0, ...spent });
  }
}

/**
 * Dispatches a coding attempt to the selected foreign runtime adapter.
 */
export async function dispatchForeignRuntimeAttempt(
  input: ForeignRuntimeDispatchInput,
): Promise<{ readonly sessionId: string; readonly mode: "wrapped" | "stripped"; readonly pid: number }> {
  if (input.runtime === "opencode") {
    const adapter = new opencode.OpenCodeRuntimeAdapter({
      binaryPath: opencode.resolveOpenCodeBinaryPath(input.openCodeBinaryPath),
      commandRunner: createWindowsCompatibleCommandRunner(),
      spawnAcp: createWindowsCompatibleAcpSpawner(),
      jobs: input.openCodeJobs,
      connection: input.connection,
    });
    input.onOpenCodeAdapter?.(adapter);
    const started = await Promise.race([
      adapter.startSession({
        attemptId: input.attemptId,
        taskId: input.taskId,
        worktreePath: input.worktreePath,
        configDir: input.configDir,
        brief: input.brief,
        writeScope: input.writeScope,
        mustChecklist: input.mustChecklist,
        pinnedBaseCommitSha: input.pinnedBaseCommitSha,
        contextCeilingTokens: 64_000,
        connection: input.connection,
        mcp: input.mcp,
        packageInstallAllowed: input.packageInstallAllowed === true,
      }),
      new Promise<never>((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("session_start_timeout")), 90_000);
        timer.unref?.();
      }),
    ]);
    input.onOpenCodeSession?.(started.sessionId, started.mode, started.pid);
    // Shell asks are held by the adapter until answered: the relay shows each one and carries the answer back.
    const relay = new PermissionRelay({
      adapter,
      sessionId: started.sessionId,
      attemptId: input.attemptId,
      taskId: input.taskId,
      emit: (card) => input.onPermissionRequest?.(card),
    });
    input.onPermissionRelay?.(relay);
    relay.start();
    try {
      await adapter.sendTurn(
        started.sessionId,
        "Implement the task brief within the write scope using your file tools, then stop.",
      );
    } finally {
      relay.stop();
    }
    return { sessionId: started.sessionId, mode: started.mode, pid: started.pid };
  }

  if (input.runtime === "codex") {
    const adapter = new codex.CodexRuntimeAdapter({
      versionReader: async () => readCliVersion("codex"),
    });
    const session = await adapter.startSession({
      attemptId: input.attemptId,
      worktreeRoot: input.worktreePath,
      writeScope: input.writeScope,
      brief: input.brief,
      modelId: input.connection.model,
      mcpEndpoint: input.mcp.url,
      connection: {
        kind: "openai_api_key",
        connectionId: input.connection.connectionId,
        apiKey: input.connection.apiKey ?? "",
      },
    });
    await adapter.sendTurn(session.sessionId, input.brief);
    await adapter.dispose();
    return { sessionId: session.sessionId, mode: "wrapped", pid: 0 };
  }

  if (input.runtime === "claude-code") {
    const adapter = new claudeCode.ClaudeCodeRuntimeAdapter({ spawner: claudeSpawner });
    const session = await adapter.startSession({
      attemptId: input.attemptId,
      worktreeRoot: input.worktreePath,
      writeScope: input.writeScope,
      connectionId: input.connection.connectionId,
      modelId: input.connection.model,
      budgetMicroUsd: 5_000_000n,
    });
    try {
      await adapter.sendTurn(session.sessionId, input.brief);
    } finally {
      // A turn that failed part way was still paid for.
      const usage = await adapter.usage(session.sessionId).catch(() => null);
      if (
        usage?.costMicroUsd !== undefined &&
        usage.costMicroUsd > 0 &&
        (adapter.sessionDiagnostics(session.sessionId).childEnvHasConsoleKey || (await cliBillsPerToken("claude-code")))
      ) {
        input.onBilled?.({
          costUsd: usage.costMicroUsd / 1_000_000,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cachedTokens: usage.cachedInputTokens,
        });
      }
      await adapter.dispose();
    }
    return { sessionId: session.sessionId, mode: "wrapped", pid: 0 };
  }

  if (input.runtime === "gemini") {
    const optInPayload =
      input.geminiOptIn === true
        ? JSON.stringify({
            optedInAt: new Date().toISOString(),
            noticeVersion: geminiCli.NOTICE_VERSION,
            enabled: true,
          })
        : null;
    const gate = new geminiCli.GeminiOptInComplianceGate({
      store: {
        get: (key) => (key === geminiCli.SETTINGS_KEY ? optInPayload : null),
        set: () => undefined,
      },
    });
    gate.assertCanStart();
    const adapter = new geminiCli.GeminiCliRuntimeAdapter({ gate });
    const session = await adapter.startSession({
      attemptId: input.attemptId,
      worktree: input.worktreePath,
      writeScope: input.writeScope,
      auth: input.connection.apiKey
        ? { mode: "api_key", apiKey: input.connection.apiKey }
        : { mode: "cli_login" },
    });
    await adapter.sendTurn(session.sessionId, input.brief);
    await adapter.terminate(session.sessionId);
    return { sessionId: session.sessionId, mode: session.mode, pid: 0 };
  }

  const apiKey = input.connection.apiKey;

  if (input.runtime === "copilot") {
    return runWorkerCli(input, "copilot", input.connection.model, apiKey ? { GH_TOKEN: apiKey } : undefined);
  }

  if (input.runtime === "antigravity") {
    if (input.antigravityOptIn !== true) throw new Error("Antigravity CLI is off until you turn it on in Connections.");
    return runAntigravityTask(input);
  }

  return runWorkerCli(input, "cursor", input.connection.model, apiKey ? { CURSOR_API_KEY: apiKey } : undefined);
}
