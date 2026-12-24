import { execFile, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  CLI_COMMAND_CATALOG,
  buildRefreshedEnvPath,
  buildSafeSpawnCommand,
  noteClaudeAuthStatus,
  resolveCliBinary,
  type ReasoningEffortLevel,
  type SubscriptionCliId,
} from "./cli-command-catalog.js";
import {
  sharedCliOutputLog,
  stripAnsiAndRedact,
  type CliFailureClass,
  type CliOutputRingBuffer,
} from "./cli-output-log.js";

/**
 * Runs a headless structured turn (Discovery, Research, Architecture, Feature Planning, Task Authoring,
 * Final Audit, or Smoke Test) or a worktree coding turn through any subscription CLI in `CLI_COMMAND_CATALOG`.
 *
 * Engineered for every production edge case:
 * - Prompts are piped via `stdin` (never argv), avoiding Windows 8,191-char `cmd.exe` limits.
 * - Live `stream-json` / NDJSON parsing + guaranteed 5s progress heartbeats so OpenCode chat & EF Center
 *   always show smooth progress even if a CLI buffers stdout until exit.
 * - Full Windows process-tree kill (`taskkill /T /F`) on abort/timeout/interactive-prompt hang.
 * - Deterministic 9-class failure classification with automatic `flag_incompatible` fallback & `rate_limited` backoff.
 */

export interface CliTurnRequest {
  readonly cliId: SubscriptionCliId;
  readonly mode: "structured" | "worker";
  readonly stage: string;
  readonly role: string;
  readonly prompt: string;
  readonly model?: string | undefined;
  readonly effort?: ReasoningEffortLevel | undefined;
  readonly cwd?: string | undefined;
  readonly expectJson?: boolean | undefined;
  readonly responseSchema?: Record<string, unknown> | undefined;
  readonly timeoutMs?: number | undefined;
  readonly stallTimeoutMs?: number | undefined;
  readonly envOverrides?: Readonly<Record<string, string>> | undefined;
  readonly extraSecrets?: readonly string[] | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly maxConcurrency?: number | undefined;
  /** Optional override for unit tests with fake CLI executables. */
  readonly binaryOverride?: string | undefined;
  readonly outputLog?: CliOutputRingBuffer | undefined;
  readonly onProgressDelta?: (delta: {
    readonly textDelta: string;
    readonly outputDelta?: string;
    readonly elapsedMs: number;
    readonly outputChars: number;
  }) => void;
}

export interface CliTurnUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly cachedInputTokens: number;
}

export interface CliTurnResult {
  readonly runId: string;
  readonly cliId: SubscriptionCliId;
  readonly model: string;
  readonly effort: ReasoningEffortLevel;
  readonly text: string;
  readonly parsedJson: unknown;
  readonly rawStdout: string;
  readonly rawStderr: string;
  readonly exitCode: number;
  readonly elapsedMs: number;
  readonly usage: CliTurnUsage;
  /** What the CLI says the turn cost at list price, whoever pays it. */
  readonly listCostUsd?: number;
  /** Set when the CLI is signed in with a key billed per token, so the turn counts against the project's cap. */
  readonly billedCostUsd?: number;
}

export class CliTurnError extends Error {
  readonly failureClass: CliFailureClass;
  readonly hint: string;
  readonly runId: string;
  readonly exitCode: number | null;
  readonly retryAfterMs: number | null;
  /** What the failed turn cost at list price, and what of it was billed. */
  listCostUsd = 0;
  billedCostUsd = 0;

  constructor(input: {
    readonly message: string;
    readonly failureClass: CliFailureClass;
    readonly hint: string;
    readonly runId: string;
    readonly exitCode?: number | null;
    readonly retryAfterMs?: number | null;
  }) {
    super(input.message);
    this.name = "CliTurnError";
    this.failureClass = input.failureClass;
    this.hint = input.hint;
    this.runId = input.runId;
    this.exitCode = input.exitCode ?? null;
    this.retryAfterMs = input.retryAfterMs ?? null;
  }
}

// Per-CLI concurrency gate so parallel sub-agents do not overwhelm consumer subscription plans.
const activeCounts = new Map<SubscriptionCliId, number>();
const waitQueues = new Map<SubscriptionCliId, Array<() => void>>();

async function acquireCliSlot(cliId: SubscriptionCliId, maxConcurrency: number, signal?: AbortSignal): Promise<() => void> {
  const cap = Math.max(1, maxConcurrency);
  const current = activeCounts.get(cliId) ?? 0;
  if (current < cap) {
    activeCounts.set(cliId, current + 1);
  } else {
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error("Aborted while waiting for CLI concurrency slot"));
        return;
      }
      const onAbort = (): void => {
        const q = waitQueues.get(cliId);
        if (q) {
          const idx = q.indexOf(wake);
          if (idx >= 0) q.splice(idx, 1);
        }
        reject(new Error("Aborted while waiting for CLI concurrency slot"));
      };
      const wake = (): void => {
        signal?.removeEventListener("abort", onAbort);
        activeCounts.set(cliId, (activeCounts.get(cliId) ?? 0) + 1);
        resolve();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      const q = waitQueues.get(cliId) ?? [];
      q.push(wake);
      waitQueues.set(cliId, q);
    });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const nextCount = Math.max(0, (activeCounts.get(cliId) ?? 1) - 1);
    activeCounts.set(cliId, nextCount);
    const q = waitQueues.get(cliId);
    const next = q?.shift();
    if (next) next();
  };
}

function killProcessTree(pid: number | undefined): void {
  if (!pid || pid <= 0) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 4_000 });
    } else {
      process.kill(pid, "SIGKILL");
    }
  } catch {
    // Process already exited.
  }
}

const INTERACTIVE_PROMPT_RE =
  /(?:do you trust|trust this (?:folder|directory|workspace)|press enter to continue|accept (?:terms|license)|confirm\s*\([yn]\/[yn]\)|continue\?\s*\[[yn]\/[yn]\])/i;

export function classifyCliFailure(input: {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut?: boolean;
  readonly interactiveHang?: boolean;
  readonly cliDisplayName: string;
  readonly loginCmd: string;
}): { readonly failureClass: CliFailureClass; readonly hint: string; readonly retryAfterMs: number | null } {
  const combined = `${input.stderr}\n${input.stdout}`;
  const lower = combined.toLowerCase();

  // What the Gemini CLI prints when Google has moved a personal account to another product.
  if (/^gemini\b/.test(input.loginCmd) && !input.timedOut && !input.interactiveHang && /\bplease migrate to\b/.test(lower)) {
    return {
      failureClass: "auth_required",
      hint: `Google no longer lets personal Google accounts (also AI Pro and Ultra) use ${input.cliDisplayName}. Sign in to it with a Gemini API key or a Code Assist seat, or pick another connection.`,
      retryAfterMs: null,
    };
  }

  if (input.interactiveHang) {
    return {
      failureClass: "interactive_prompt_hang",
      hint: `${input.cliDisplayName} paused waiting for a one-time interactive confirmation. Open Login Terminal in EF Center → Connections, run '${input.loginCmd}', approve the prompt once, then retry.`,
      retryAfterMs: null,
    };
  }
  if (input.timedOut) {
    return {
      failureClass: "timeout_or_stall",
      hint: `${input.cliDisplayName} timed out without finishing. Check your network/CLI status in EF Center → Connections or switch models.`,
      retryAfterMs: null,
    };
  }
  if (
    /enoent|not recognized as an internal or external command|command not found|cannot find the path/.test(lower)
  ) {
    return {
      failureClass: "binary_not_found",
      hint: `${input.cliDisplayName} binary was not found on PATH. Open EF Center → Connections to install it and click Refresh Probes.`,
      retryAfterMs: null,
    };
  }
  if (
    /unknown option|unrecognized (?:option|argument|flag)|unexpected argument|invalid option|flag provided but not defined/.test(
      lower,
    )
  ) {
    return {
      failureClass: "flag_incompatible",
      hint: `${input.cliDisplayName} rejected a CLI flag (version mismatch). EF Harness will retry using compatibility flags.`,
      retryAfterMs: null,
    };
  }
  if (
    /unauthorized|unauthenticated|not logged in|please (?:log ?in|sign ?in)|invalid api key|authentication (?:failed|required)|token expired|401\b/.test(
      lower,
    )
  ) {
    return {
      failureClass: "auth_required",
      hint: `${input.cliDisplayName} needs sign-in or your session expired. Open EF Center → Connections and click Open Login Terminal ('${input.loginCmd}').`,
      retryAfterMs: null,
    };
  }
  if (
    /subscription_sharing_usage_limit_exceeded|quota exceeded|weekly (?:limit|cap)|usage limit reached|insufficient[_ ]quota|out of (?:credits|premium requests)|plan limit|credit balance is too low|hit your (?:[a-z-]+ )?limit/.test(
      lower,
    )
  ) {
    return {
      failureClass: "quota_exhausted",
      hint: `${input.cliDisplayName} hit its subscription plan allowance limit. Work is safely paused — switch to another subscription/API in EF Center → Connections or wait for reset.`,
      retryAfterMs: null,
    };
  }
  if (/model[^\n]{0,80}(?:not found|does not exist|not supported|not available|deprecated|retired)|(?:unknown|invalid) model/.test(lower)) {
    return {
      failureClass: "nonzero_exit_crash",
      hint: `${input.cliDisplayName} does not serve this model. Pick another model for it in EF Center → Connections.`,
      retryAfterMs: null,
    };
  }
  if (/rate limit|too many requests|429\b|overloaded|503\b|try again in (\d+)/.test(lower)) {
    const secMatch = /try again in (\d+)\s*s/i.exec(combined) ?? /retry[- ]after[:\s]+(\d+)/i.exec(combined);
    const retryAfterMs = secMatch?.[1] ? Math.min(60_000, Number(secMatch[1]) * 1000) : 5_000;
    return {
      failureClass: "rate_limited",
      hint: `${input.cliDisplayName} is temporarily rate-limited. Backing off before retrying.`,
      retryAfterMs,
    };
  }
  return {
    failureClass: "nonzero_exit_crash",
    hint: `${input.cliDisplayName} exited with code ${String(input.exitCode ?? "unknown")}. Inspect the CLI Terminal Log in EF Center → Connections.`,
    retryAfterMs: null,
  };
}

/**
 * Parses one NDJSON / `stream-json` line emitted by Cursor, Codex, Claude Code, or Gemini CLI.
 */
function parseStreamJsonLine(line: string): {
  readonly textDelta?: string;
  readonly thinkingDelta?: string;
  readonly finalResult?: string;
  /** What the CLI says the turn cost at list price (Claude Code). */
  readonly costUsd?: number;
  /** What one step of the turn cost (OpenCode reports each step). */
  readonly stepCostUsd?: number;
  /** The CLI said the turn failed. */
  readonly failure?: string;
  /** An error event a CLI may recover from; it only counts when no answer follows. */
  readonly warning?: string;
  readonly usage?: Partial<CliTurnUsage>;
} | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }

  // Token usage extraction across common CLI schemas
  const usageRaw = (obj.usage ?? (obj.stats as Record<string, unknown> | undefined)?.usage) as
    | Record<string, unknown>
    | undefined;
  const usage: Partial<CliTurnUsage> | undefined = usageRaw
    ? {
        inputTokens: Number(usageRaw.input_tokens ?? usageRaw.prompt_tokens ?? usageRaw.inputTokens ?? 0) || 0,
        outputTokens: Number(usageRaw.output_tokens ?? usageRaw.completion_tokens ?? usageRaw.outputTokens ?? 0) || 0,
        reasoningTokens: Number(usageRaw.reasoning_tokens ?? usageRaw.reasoningTokens ?? 0) || 0,
        cachedInputTokens: Number(usageRaw.cached_input_tokens ?? usageRaw.cache_read_input_tokens ?? 0) || 0,
      }
    : undefined;

  const type = typeof obj.type === "string" ? obj.type.toLowerCase() : "";

  const errorText = (value: unknown): string => {
    if (typeof value === "string") return value;
    const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    const data = record.data && typeof record.data === "object" ? (record.data as Record<string, unknown>) : {};
    const text = record.message ?? data.message ?? record.type ?? record.name;
    return typeof text === "string" ? text : "";
  };
  // Claude Code `is_error`, Gemini `status: "error"`, Codex `turn.failed`.
  if (type === "turn.failed" || (type === "result" && (obj.is_error === true || obj.status === "error"))) {
    const detail = errorText(obj.error) || (typeof obj.result === "string" ? obj.result : "") || String(obj.subtype ?? "");
    return { failure: detail || "the turn failed", ...(usage ? { usage } : {}) };
  }
  if (type === "error") {
    const detail = errorText(obj.error) || errorText(obj);
    return obj.severity === "warning" ? null : { warning: detail };
  }

  // Claude Code and Cursor repeat the prompt as a `user` event, Gemini as a `user` message.
  const sender = obj.message && typeof obj.message === "object" ? (obj.message as Record<string, unknown>).role : undefined;
  if (type === "user" || type === "system" || obj.role === "user" || sender === "user") return usage ? { usage } : null;

  // Gemini CLI `message` events.
  if (type === "message" && obj.role === "assistant" && typeof obj.content === "string") {
    return { textDelta: obj.content, ...(usage ? { usage } : {}) };
  }

  // OpenCode `--format json`: the answer and its token counts sit under `part`.
  if (obj.part && typeof obj.part === "object") {
    const part = obj.part as Record<string, unknown>;
    if (typeof part.text === "string") {
      return type === "reasoning" ? { thinkingDelta: part.text } : { textDelta: part.text };
    }
    const tokens = part.tokens as Record<string, unknown> | undefined;
    if (tokens) {
      const cache = tokens.cache as Record<string, unknown> | undefined;
      return {
        ...(typeof part.cost === "number" && part.cost > 0 ? { stepCostUsd: part.cost } : {}),
        usage: {
          inputTokens: Number(tokens.input ?? 0) || 0,
          outputTokens: Number(tokens.output ?? 0) || 0,
          reasoningTokens: Number(tokens.reasoning ?? 0) || 0,
          cachedInputTokens: Number(cache?.read ?? 0) || 0,
        },
      };
    }
  }

  if (type === "result" && typeof obj.total_cost_usd === "number" && typeof obj.result === "string") {
    return { finalResult: obj.result, costUsd: obj.total_cost_usd, ...(usage ? { usage } : {}) };
  }

  // With `--json-schema`, Claude Code puts the object in `structured_output`.
  if (type === "result" && obj.structured_output && typeof obj.structured_output === "object") {
    return { finalResult: JSON.stringify(obj.structured_output), ...(usage ? { usage } : {}) };
  }

  // Final result envelopes (Claude Code `result`, Cursor `result`, Gemini `response`)
  if (type === "result" && typeof obj.result === "string") {
    return { finalResult: obj.result, ...(usage ? { usage } : {}) };
  }
  if (typeof obj.response === "string" && obj.response.length > 0) {
    return { finalResult: obj.response, ...(usage ? { usage } : {}) };
  }

  // Codex `item.completed` / `agent_message` / `reasoning`
  const item = obj.item && typeof obj.item === "object" ? (obj.item as Record<string, unknown>) : null;
  if (item) {
    const itemType = typeof item.type === "string" ? item.type.toLowerCase() : "";
    const itemText = typeof item.text === "string" ? item.text : "";
    if (itemText.length > 0) {
      if (itemType.includes("reason") || itemType.includes("think")) {
        return { thinkingDelta: itemText, ...(usage ? { usage } : {}) };
      }
      if (itemType.includes("message") || itemType.includes("text") || itemType.includes("output")) {
        return { textDelta: itemText, ...(usage ? { usage } : {}) };
      }
    }
  }

  // Assistant / message / content_block_delta envelopes (Claude Code / Cursor / Gemini stream-json)
  if (typeof obj.delta === "string") {
    return type.includes("think") || type.includes("reason")
      ? { thinkingDelta: obj.delta, ...(usage ? { usage } : {}) }
      : { textDelta: obj.delta, ...(usage ? { usage } : {}) };
  }
  if (obj.delta && typeof obj.delta === "object") {
    const d = obj.delta as Record<string, unknown>;
    if (typeof d.thinking === "string") return { thinkingDelta: d.thinking, ...(usage ? { usage } : {}) };
    if (typeof d.text === "string") return { textDelta: d.text, ...(usage ? { usage } : {}) };
  }
  const msg = obj.message && typeof obj.message === "object" ? (obj.message as Record<string, unknown>) : null;
  if (msg && Array.isArray(msg.content)) {
    const texts: string[] = [];
    const thoughts: string[] = [];
    for (const part of msg.content) {
      if (!part || typeof part !== "object") continue;
      const p = part as Record<string, unknown>;
      if (p.type === "thinking" && typeof p.thinking === "string") thoughts.push(p.thinking);
      else if (typeof p.text === "string") texts.push(p.text);
    }
    if (texts.length > 0 || thoughts.length > 0) {
      return {
        ...(texts.length > 0 ? { textDelta: texts.join("") } : {}),
        ...(thoughts.length > 0 ? { thinkingDelta: thoughts.join("") } : {}),
        ...(usage ? { usage } : {}),
      };
    }
  }
  if (typeof obj.text === "string" && obj.text.length > 0 && type !== "system") {
    return { textDelta: obj.text, ...(usage ? { usage } : {}) };
  }
  return usage ? { usage } : null;
}

/** True when stdout is only JSON events, so printing it back would not be an answer. */
function isEventStream(stdout: string): boolean {
  const lines = stdout.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
  return (
    lines.length > 0 &&
    lines.every((line) => {
      try {
        return typeof (JSON.parse(line) as { type?: unknown }).type === "string";
      } catch {
        return false;
      }
    })
  );
}

/**
 * Extracts a JSON object/array from raw CLI text (handles plain JSON, fenced ```json blocks,
 * or prose wrapping a JSON object).
 */
export function extractJsonFromCliText(text: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(trimmed) as unknown };
  } catch {
    // Try fenced ```json ... ```
  }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced?.[1]) {
    try {
      return { ok: true, value: JSON.parse(fenced[1].trim()) as unknown };
    } catch {
      // Fall through to balanced brace scan.
    }
  }
  const firstObj = trimmed.indexOf("{");
  const lastObj = trimmed.lastIndexOf("}");
  if (firstObj >= 0 && lastObj > firstObj) {
    try {
      return { ok: true, value: JSON.parse(trimmed.slice(firstObj, lastObj + 1)) as unknown };
    } catch {
      // Try array scan
    }
  }
  const firstArr = trimmed.indexOf("[");
  const lastArr = trimmed.lastIndexOf("]");
  if (firstArr >= 0 && lastArr > firstArr) {
    try {
      return { ok: true, value: JSON.parse(trimmed.slice(firstArr, lastArr + 1)) as unknown };
    } catch {
      return { ok: false };
    }
  }
  return { ok: false };
}

async function executeSingleAttempt(
  request: CliTurnRequest,
  resolvedBinary: string,
  effectivePath: string,
  compatFallback: boolean,
): Promise<CliTurnResult> {
  const spec = CLI_COMMAND_CATALOG[request.cliId];
  const log = request.outputLog ?? sharedCliOutputLog;
  const runId = `cli-${request.cliId}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
  const model = request.model && request.model.trim().length > 0 ? request.model.trim() : spec.defaultModel;
  const effort: ReasoningEffortLevel = request.effort ?? "high";
  const cwd = request.cwd && fs.existsSync(request.cwd) ? request.cwd : process.cwd();
  // Most CLIs print nothing while the model is still writing, and a long document takes minutes at high effort.
  const timeoutMs = request.timeoutMs ?? (request.mode === "worker" ? 900_000 : 600_000);
  const stallTimeoutMs = request.stallTimeoutMs ?? 300_000;

  // Optional schema file for CLIs that accept `--output-schema <file>` (e.g., Codex CLI)
  let tempSchemaFile: string | undefined;
  let schemaJson: string | undefined;
  if (request.responseSchema && !compatFallback) {
    schemaJson = JSON.stringify(request.responseSchema);
    if (request.cliId === "codex") {
      const tmpDir = path.join(os.tmpdir(), "ef-harness-cli-schemas");
      fs.mkdirSync(tmpDir, { recursive: true });
      tempSchemaFile = path.join(tmpDir, `${runId}.schema.json`);
      fs.writeFileSync(tempSchemaFile, schemaJson, "utf8");
    }
  }

  // Embed schema & JSON discipline cleanly inside the prompt as defense-in-depth (especially on compatFallback).
  let finalPrompt = request.prompt;
  if (request.expectJson) {
    const schemaNote = request.responseSchema
      ? `\n\nReturn ONLY one valid JSON object conforming to this JSON Schema (no prose, no markdown fences):\n${JSON.stringify(request.responseSchema)}`
      : "\n\nReturn ONLY valid JSON (no prose, no markdown fences).";
    if (!finalPrompt.includes("Return ONLY")) finalPrompt += schemaNote;
  }

  const cliArgs =
    request.mode === "worker"
      ? spec.buildWorkerArgs({ model, effort, cwd, compatFallback })
      : spec.buildStructuredArgs({
          model,
          effort,
          schemaFilePath: tempSchemaFile,
          schemaJson,
          compatFallback,
        });

  const invocation = buildSafeSpawnCommand(resolvedBinary, cliArgs);
  const commandDisplay = `${path.basename(resolvedBinary)} ${cliArgs.join(" ")}`;
  const startedAt = Date.now();

  log.startRun({
    runId,
    cliId: request.cliId,
    stage: request.stage,
    role: request.role,
    model,
    effort,
    commandDisplay,
    startedAt,
  });

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: effectivePath,
    Path: effectivePath,
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    CI: "1",
    TERM: "dumb",
    PYTHONUTF8: "1",
    ...(request.envOverrides ?? {}),
  };

  try {
    return await new Promise<CliTurnResult>((resolve, reject) => {
      const child = spawn(invocation.command, invocation.args, {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments: invocation.windowsVerbatimArguments,
        stdio: ["pipe", "pipe", "pipe"],
      });

      const stdoutDecoder = new StringDecoder("utf8");
      const stderrDecoder = new StringDecoder("utf8");
      let rawStdout = "";
      let rawStderr = "";
      let lineBuf = "";
      let collectedDeltas = "";
      let finalEnvelopeText: string | null = null;
      let listCostUsd = 0;
      let failureText: string | null = null;
      let warningText: string | null = null;
      let usage: CliTurnUsage = { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cachedInputTokens: 0 };
      let lastActivityAt = Date.now();
      let lastProgressEmitAt = Date.now();
      let settled = false;
      let timedOut = false;
      let interactiveHang = false;
      let interactiveDetectedAt: number | null = null;

      const cleanupTimers = (): void => {
        clearTimeout(hardTimer);
        clearInterval(heartbeatTimer);
        request.signal?.removeEventListener("abort", onAbort);
      };

      const failWith = (error: CliTurnError): void => {
        if (settled) return;
        settled = true;
        error.listCostUsd = listCostUsd;
        cleanupTimers();
        killProcessTree(child.pid);
        log.finishRun(runId, {
          status: "failed",
          exitCode: error.exitCode,
          failureClass: error.failureClass,
          failureHint: error.hint,
        });
        reject(error);
      };

      const onAbort = (): void => {
        failWith(
          new CliTurnError({
            message: `${spec.displayName} run aborted.`,
            failureClass: "timeout_or_stall",
            hint: "Run was cancelled.",
            runId,
          }),
        );
      };
      if (request.signal?.aborted) {
        onAbort();
        return;
      }
      request.signal?.addEventListener("abort", onAbort, { once: true });

      const hardTimer = setTimeout(() => {
        timedOut = true;
        const classified = classifyCliFailure({
          exitCode: null,
          stdout: rawStdout,
          stderr: rawStderr,
          timedOut: true,
          cliDisplayName: spec.displayName,
          loginCmd: [spec.loginCommand.bin, ...spec.loginCommand.args].join(" "),
        });
        failWith(
          new CliTurnError({
            message: `${spec.displayName} exceeded ${String(Math.round(timeoutMs / 1000))}s wall-clock timeout.`,
            failureClass: classified.failureClass,
            hint: classified.hint,
            runId,
          }),
        );
      }, timeoutMs);

      // Guaranteed 5-second live progress heartbeat + stall / interactive-prompt watchdog
      const heartbeatTimer = setInterval(() => {
        if (settled) return;
        const now = Date.now();
        const elapsedMs = now - startedAt;

        if (interactiveDetectedAt !== null && now - interactiveDetectedAt >= 8_000) {
          interactiveHang = true;
          const classified = classifyCliFailure({
            exitCode: null,
            stdout: rawStdout,
            stderr: rawStderr,
            interactiveHang: true,
            cliDisplayName: spec.displayName,
            loginCmd: [spec.loginCommand.bin, ...spec.loginCommand.args].join(" "),
          });
          failWith(
            new CliTurnError({
              message: `${spec.displayName} stalled on interactive confirmation prompt.`,
              failureClass: classified.failureClass,
              hint: classified.hint,
              runId,
            }),
          );
          return;
        }

        if (now - lastActivityAt >= stallTimeoutMs) {
          timedOut = true;
          const classified = classifyCliFailure({
            exitCode: null,
            stdout: rawStdout,
            stderr: rawStderr,
            timedOut: true,
            cliDisplayName: spec.displayName,
            loginCmd: [spec.loginCommand.bin, ...spec.loginCommand.args].join(" "),
          });
          failWith(
            new CliTurnError({
              message: `${spec.displayName} produced no output for ${String(Math.round(stallTimeoutMs / 1000))}s.`,
              failureClass: classified.failureClass,
              hint: classified.hint,
              runId,
            }),
          );
          return;
        }

        // Emit heartbeat so OpenCode Updates & EF Center always show smooth progress
        if (now - lastProgressEmitAt >= 4_800) {
          lastProgressEmitAt = now;
          const kb = (Buffer.byteLength(rawStdout + rawStderr, "utf8") / 1024).toFixed(1);
          const secs = Math.max(1, Math.round(elapsedMs / 1000));
          const msg = `Running ${spec.displayName} (${model} · ${secs}s elapsed · ${kb} KB received)…`;
          log.appendChunk(runId, "info", msg, request.extraSecrets);
          request.onProgressDelta?.({
            textDelta: `${msg}\n`,
            elapsedMs,
            outputChars: collectedDeltas.length || rawStdout.length,
          });
        }
      }, 2_500);

      const processStdoutLine = (line: string): void => {
        const parsed = parseStreamJsonLine(line);
        if (!parsed) return;
        if (parsed.usage) {
          usage = {
            inputTokens: Math.max(usage.inputTokens, parsed.usage.inputTokens ?? 0),
            outputTokens: Math.max(usage.outputTokens, parsed.usage.outputTokens ?? 0),
            reasoningTokens: Math.max(usage.reasoningTokens, parsed.usage.reasoningTokens ?? 0),
            cachedInputTokens: Math.max(usage.cachedInputTokens, parsed.usage.cachedInputTokens ?? 0),
          };
        }
        if (parsed.costUsd !== undefined) listCostUsd = parsed.costUsd;
        if (parsed.stepCostUsd !== undefined) listCostUsd += parsed.stepCostUsd;
        if (parsed.failure !== undefined) failureText = parsed.failure;
        if (parsed.warning) warningText = parsed.warning;
        if (parsed.finalResult !== undefined) {
          finalEnvelopeText = parsed.finalResult;
        }
        if (parsed.thinkingDelta) {
          lastProgressEmitAt = Date.now();
          request.onProgressDelta?.({
            textDelta: parsed.thinkingDelta,
            elapsedMs: Date.now() - startedAt,
            outputChars: collectedDeltas.length,
          });
        }
        if (parsed.textDelta) {
          collectedDeltas += parsed.textDelta;
          lastProgressEmitAt = Date.now();
          request.onProgressDelta?.({
            textDelta: "",
            outputDelta: parsed.textDelta,
            elapsedMs: Date.now() - startedAt,
            outputChars: collectedDeltas.length,
          });
        }
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        lastActivityAt = Date.now();
        const text = stdoutDecoder.write(chunk);
        rawStdout += text;
        log.appendChunk(runId, "stdout", text, request.extraSecrets);
        if (spec.streamFormat === "stream_json" && !compatFallback) {
          lineBuf += stripAnsiAndRedact(text, request.extraSecrets);
          let nl = lineBuf.indexOf("\n");
          while (nl >= 0) {
            const line = lineBuf.slice(0, nl);
            lineBuf = lineBuf.slice(nl + 1);
            processStdoutLine(line);
            nl = lineBuf.indexOf("\n");
          }
        }
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        lastActivityAt = Date.now();
        const text = stderrDecoder.write(chunk);
        rawStderr += text;
        log.appendChunk(runId, "stderr", text, request.extraSecrets);
        if (interactiveDetectedAt === null && INTERACTIVE_PROMPT_RE.test(text)) {
          interactiveDetectedAt = Date.now();
        }
      });

      child.on("error", (err) => {
        const classified = classifyCliFailure({
          exitCode: null,
          stdout: rawStdout,
          stderr: `${rawStderr}\n${err.message}`,
          cliDisplayName: spec.displayName,
          loginCmd: [spec.loginCommand.bin, ...spec.loginCommand.args].join(" "),
        });
        failWith(
          new CliTurnError({
            message: `${spec.displayName} spawn error: ${err.message}`,
            failureClass: classified.failureClass,
            hint: classified.hint,
            runId,
          }),
        );
      });

      child.on("close", (code) => {
        if (settled) return;
        const tailOut = stdoutDecoder.end();
        const tailErr = stderrDecoder.end();
        if (tailOut) {
          rawStdout += tailOut;
          lineBuf += stripAnsiAndRedact(tailOut, request.extraSecrets);
        }
        if (tailErr) rawStderr += tailErr;
        if (lineBuf.trim().length > 0 && spec.streamFormat === "stream_json" && !compatFallback) {
          processStdoutLine(lineBuf);
        }

        const exitCode = code ?? 1;
        const elapsedMs = Date.now() - startedAt;
        // Resolve final clean answer text
        const cleanStdout = stripAnsiAndRedact(rawStdout, request.extraSecrets).trim();
        let text = (finalEnvelopeText ?? collectedDeltas).trim();
        if (text.length === 0 && failureText === null) {
          // Handle single JSON envelope (`--output-format json`) if present
          const single = parseStreamJsonLine(cleanStdout);
          failureText = single?.failure ?? null;
          listCostUsd = single?.costUsd ?? listCostUsd;
          const events = isEventStream(cleanStdout);
          text = (single?.finalResult ?? single?.textDelta ?? (events || failureText !== null ? "" : cleanStdout)).trim();
          if (text.length === 0 && failureText === null && events) failureText = warningText ?? "it sent no answer";
        }
        const said = failureText ?? (exitCode !== 0 ? warningText : null);
        if (exitCode !== 0 || failureText !== null) {
          const classified = classifyCliFailure({
            exitCode,
            // The CLI's own words when it gave them: the transcript may quote "401" or "rate limit" from the work itself.
            stdout: said ?? rawStdout,
            stderr: rawStderr,
            timedOut,
            interactiveHang,
            cliDisplayName: spec.displayName,
            loginCmd: [spec.loginCommand.bin, ...spec.loginCommand.args].join(" "),
          });
          const words = said === null ? "" : ` It said: ${stripAnsiAndRedact(said, request.extraSecrets).slice(0, 200)}`;
          failWith(
            new CliTurnError({
              message: `${spec.displayName} failed${exitCode === 0 ? "" : ` (exit ${String(exitCode)})`}: ${classified.hint}${words}`,
              failureClass: classified.failureClass,
              hint: classified.hint,
              runId,
              exitCode,
              retryAfterMs: classified.retryAfterMs,
            }),
          );
          return;
        }

        let parsedJson: unknown = null;
        if (request.expectJson) {
          const extracted = extractJsonFromCliText(text);
          if (!extracted.ok) {
            failWith(
              new CliTurnError({
                message: `${spec.displayName} returned non-JSON output for a structured turn.`,
                failureClass: "malformed_json",
                hint: `Output could not be parsed as JSON. Raw preview: ${text.slice(0, 180)}`,
                runId,
                exitCode: 0,
              }),
            );
            return;
          }
          parsedJson = extracted.value;
          text = JSON.stringify(parsedJson);
        }

        settled = true;
        cleanupTimers();
        log.finishRun(runId, { status: "completed", exitCode: 0 });
        resolve({
          runId,
          cliId: request.cliId,
          model,
          effort,
          text,
          parsedJson,
          rawStdout: cleanStdout,
          rawStderr: stripAnsiAndRedact(rawStderr, request.extraSecrets).trim(),
          exitCode: 0,
          elapsedMs,
          usage,
          ...(listCostUsd > 0 ? { listCostUsd } : {}),
        });
      });

      // Deliver prompt cleanly via stdin so Windows 8191-char command-line limits never apply (W1)
      try {
        child.stdin?.write(finalPrompt, "utf8");
        child.stdin?.end();
      } catch {
        // Ignore broken pipe if child exited immediately; close handler reports the real error.
      }
    });
  } finally {
    if (tempSchemaFile) {
      try {
        fs.unlinkSync(tempSchemaFile);
      } catch {
        // Best-effort temp schema cleanup.
      }
    }
  }
}

const billingByBinary = new Map<string, { readonly perToken: boolean; readonly at: number }>();

/** `claude auth status` names how it is signed in; a failed read counts as a plan. */
async function billsPerToken(binary: string, effectivePath: string, overrides: Readonly<Record<string, string>> | undefined): Promise<boolean> {
  const key = `${binary}\n${JSON.stringify(overrides ?? {})}`;
  const known = billingByBinary.get(key);
  if (known && Date.now() - known.at < 5 * 60_000) return known.perToken;
  const invocation = buildSafeSpawnCommand(binary, ["auth", "status"]);
  const output = await new Promise<string>((resolve) => {
    execFile(
      invocation.command,
      invocation.args,
      { env: { ...process.env, PATH: effectivePath, Path: effectivePath, ...(overrides ?? {}) }, windowsHide: true, timeout: 10_000, windowsVerbatimArguments: invocation.windowsVerbatimArguments },
      (_error, stdout) => resolve(String(stdout)),
    ).stdin?.end();
  });
  const perToken = /claude/i.test(path.basename(binary))
    ? noteClaudeAuthStatus(output)
    : /"authMethod"\s*:\s*"(?:api_key|api_key_helper|third_party)"/.test(output);
  billingByBinary.set(key, { perToken, at: Date.now() });
  return perToken;
}

/**
 * Executes a CLI turn with automatic concurrency control, `flag_incompatible` compatibility retry,
 * and exponential backoff on transient `rate_limited` errors.
 */
export async function runCliTurn(request: CliTurnRequest): Promise<CliTurnResult> {
  const spec = CLI_COMMAND_CATALOG[request.cliId];
  const effectivePath = await buildRefreshedEnvPath();
  const resolvedBinary =
    request.binaryOverride ?? (await resolveCliBinary(spec.binaries, effectivePath));

  if (!resolvedBinary) {
    const runId = `cli-${request.cliId}-missing-${Date.now().toString(36)}`;
    throw new CliTurnError({
      message: `${spec.displayName} is not installed on PATH.`,
      failureClass: "binary_not_found",
      hint: `Install ${spec.displayName} in EF Center → Connections (${spec.install.windows}), then click Refresh Probes.`,
      runId,
    });
  }

  const release = await acquireCliSlot(
    request.cliId,
    request.maxConcurrency ?? spec.defaultMaxConcurrency,
    request.signal,
  );

  try {
    let compatFallback = false;
    let rateRetries = 0;
    /** Billed by attempts that failed: a retry does not give that money back. */
    let lostUsd = 0;
    // A plan sign-in also gets a list-price figure, which is not a bill: ask how the CLI is signed in. OpenCode reports a
    // cost only for what its provider bills.
    const isBilled = async (): Promise<boolean> => request.cliId === "opencode" || (await billsPerToken(resolvedBinary, effectivePath, request.envOverrides));

    for (;;) {
      try {
        const result = await executeSingleAttempt(request, resolvedBinary, effectivePath, compatFallback);
        const billed = (result.listCostUsd !== undefined && (await isBilled()) ? result.listCostUsd : 0) + lostUsd;
        return billed > 0 ? { ...result, billedCostUsd: billed } : result;
      } catch (error) {
        if (!(error instanceof CliTurnError)) throw error;
        if (error.listCostUsd > 0 && (await isBilled())) lostUsd += error.listCostUsd;
        error.billedCostUsd = lostUsd;

        // Automatic fallback if a vendor CLI renamed/removed a flag (D6)
        if (error.failureClass === "flag_incompatible" && !compatFallback) {
          compatFallback = true;
          continue;
        }

        // Exponential backoff on transient 429 rate limits (D3)
        if (error.failureClass === "rate_limited" && rateRetries < 2 && !request.signal?.aborted) {
          rateRetries += 1;
          const waitMs = Math.min(30_000, (error.retryAfterMs ?? 3_000) * rateRetries);
          await new Promise<void>((r) => setTimeout(r, waitMs));
          continue;
        }

        // Single lightweight JSON-repair pass if CLI wrapped valid content in prose (D7)
        if (error.failureClass === "malformed_json" && request.expectJson && !compatFallback) {
          compatFallback = true;
          continue;
        }

        throw error;
      }
    }
  } finally {
    release();
  }
}

/** Whether this signed-in command-line tool bills each call, for a worker that runs outside `runCliTurn`. */
export async function cliBillsPerToken(cliId: SubscriptionCliId): Promise<boolean> {
  const effectivePath = await buildRefreshedEnvPath();
  const binary = await resolveCliBinary(CLI_COMMAND_CATALOG[cliId].binaries, effectivePath);
  return binary !== null && billsPerToken(binary, effectivePath, undefined);
}
