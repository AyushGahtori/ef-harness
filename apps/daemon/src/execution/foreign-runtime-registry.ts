import { execFile, spawn, type SpawnOptions } from "node:child_process";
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
import { cliBillsPerToken, runCliTurn, type CliTurnResult } from "../connections/cli-structured-turn.js";

export const FOREIGN_RUNTIME_KEYS = [
  "opencode",
  "codex",
  "copilot",
  "cursor",
  "claude-code",
  "gemini",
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
  /** `antigravity` can code here; no build selects it until the runtime-mode contract lists it. */
  readonly runtime: ForeignRuntimeKey | "antigravity";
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
 * Version of a CLI on PATH, or null. Asynchronous: the probes run one after another during daemon boot, and a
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
 * Probes all 6 foreign runtime adapters honestly without faking availability.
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
  const ocProbe = await openCodeAdapter.probe();
  const ocAuth = await openCodeAdapter.authStatus();

  const codexAdapter = new codex.CodexRuntimeAdapter({
    versionReader: async () => readCliVersion("codex"),
  });
  const codexProbe = await codexAdapter.probe();
  const codexSignedIn = hasBrokerConnection(input.broker, ["openai", "codex", "siwc"]);

  const copilotVersion = (await readCliVersion("copilot")) ?? (await readCliVersion("gh", ["copilot", "--version"]));
  const copilotInstalled = Boolean(input.copilotSdk) || copilotVersion !== null;
  const copilotSignedIn = hasBrokerConnection(input.broker, ["copilot", "github"]);

  const cursorVersion = (await readCliVersion("cursor-agent")) ?? (await readCliVersion("agent"));
  const cursorInstalled = Boolean(input.cursorSdk) || cursorVersion !== null;
  const cursorSignedIn = hasBrokerConnection(input.broker, ["cursor"]);

  const claudeAdapter = new claudeCode.ClaudeCodeRuntimeAdapter({ spawner: claudeSpawner });
  const claudeProbe = await claudeAdapter.probe();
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
  };
}

/** What each worker conversation was told, so a repair of the same task in the same worktree continues it. */
const workerPrompts = new Map<string, readonly string[]>();

async function runWorkerCli(
  input: ForeignRuntimeDispatchInput,
  cliId: "copilot" | "cursor" | "antigravity",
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
    // Signed in inside `agy`: no key of EF's is handed to it. A model of another provider means nothing to it,
    // and a Claude model in it is only ever the user's own choice in Connections.
    const model = /^gemini-(?:4|helium|pro)/.test(input.connection.model) ? input.connection.model : undefined;
    return runWorkerCli(input, "antigravity", model, undefined);
  }

  return runWorkerCli(input, "cursor", input.connection.model, apiKey ? { CURSOR_API_KEY: apiKey } : undefined);
}
