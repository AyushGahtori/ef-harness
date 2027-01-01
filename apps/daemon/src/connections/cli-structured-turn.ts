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
import { answerFolder } from "./cli-answer-folders.js";
import { antigravityRefusal, noteAntigravityRefusal } from "./cli-antigravity-policy.js";

/**
 * Runs a headless structured turn (Discovery, Research, Architecture, Feature Planning, Task Authoring,
 * Final Audit, or Smoke Test) or a worktree coding turn through any subscription CLI in `CLI_COMMAND_CATALOG`.
 *
 * Engineered for every production edge case:
 * - Prompts are piped via `stdin` (never argv), avoiding Windows 8,191-char `cmd.exe` limits.
 * - Live `stream-json` / NDJSON parsing + guaranteed 5s progress heartbeats so OpenCode chat & EF Center
 *   always show smooth progress even if a CLI buffers stdout until exit.
 * - Full Windows process-tree kill (`taskkill /T /F`) on abort/timeout/interactive-prompt hang.
 * - Deterministic failure classification with automatic `flag_incompatible` fallback & `rate_limited` backoff.
 * - A CLI that can continue its own conversation is sent only what is new, and started afresh when that is gone.
 */

/** Running totals of one CLI conversation, for the CLIs that report those and not what one turn used. */
export interface CliConversationTotals extends CliTurnUsage {
  readonly costUsd: number;
}

/** Where to pick a conversation up again. Hand back `CliTurnResult.resume` as it is. */
export interface CliResume {
  readonly conversationId: string;
  /** How many of `CliTurnRequest.messages` the conversation already holds. */
  readonly sentMessages: number;
  /** The prompt cache belongs to one model and effort: a change starts a new conversation. */
  readonly model?: string | undefined;
  readonly effort?: ReasoningEffortLevel | undefined;
  readonly totals?: CliConversationTotals | undefined;
}

export interface CliTurnRequest {
  readonly cliId: SubscriptionCliId;
  readonly mode: "structured" | "worker";
  readonly stage: string;
  readonly role: string;
  /** The whole prompt, sent when a conversation starts. */
  readonly prompt: string;
  /** The same conversation in order. Needed to resume: only those after `sentMessages` are sent then. */
  readonly messages?: readonly string[] | undefined;
  readonly resume?: CliResume | undefined;
  /** With `messages`: the conversation is remembered under this name and resumed by itself on the next call. */
  readonly conversationKey?: string | undefined;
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
  /** The CLI's conversation id, as soon as it says it: a crash can then be continued. */
  readonly onConversation?: ((conversationId: string) => void) | undefined;
  /** A tool the CLI started by itself (Antigravity). */
  readonly onToolStep?: ((step: { readonly name: string; readonly parameters: Record<string, unknown> }) => void) | undefined;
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
  /** The CLI's own id for this conversation, when it gave one. */
  readonly conversationId?: string;
  /** Set when the next turn can continue this conversation. */
  readonly resume?: CliResume;
  /** True when this turn continued an earlier conversation. */
  readonly resumed?: boolean;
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
  /** The conversation that was to be resumed no longer exists. */
  conversationGone = false;
  /** The conversation the failed turn ran in, when the CLI said. */
  conversationId: string | undefined;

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

  // Antigravity's own words. Scoped to it: other CLIs' transcripts may say the same of the work.
  if (/^agy\b/.test(input.loginCmd) && !input.timedOut && !input.interactiveHang) {
    // Google refusing the account is never retried.
    if (/\b403\b|permission[_ ]denied|terms of service|account[^\n]{0,40}(?:suspended|disabled|banned)|violat/.test(lower)) {
      return {
        failureClass: "account_refused",
        hint: `Google refused this request for your account. EF has stopped using ${input.cliDisplayName}. Check your account with Google, or choose another AI.`,
        retryAfterMs: null,
      };
    }
    if (/resource_exhausted|out of quota|quota (?:is )?(?:exceeded|exhausted|reached)|exhausted your [^\n]{0,40}quota/.test(lower)) {
      return {
        failureClass: "quota_exhausted",
        hint: `${input.cliDisplayName} hit its plan allowance limit. Switch to another connection in EF Center → Connections or wait for reset.`,
        retryAfterMs: null,
      };
    }
    if (/not (?:signed|logged) in|sign[- ]?in (?:is )?required|please (?:sign|log) ?in|unauthenticated/.test(lower)) {
      return {
        failureClass: "auth_required",
        hint: `${input.cliDisplayName} needs sign-in. Open EF Center → Connections and click Open Login Terminal ('${input.loginCmd}').`,
        retryAfterMs: null,
      };
    }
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
 * Parses one NDJSON / `stream-json` line emitted by Cursor, Codex, Claude Code, Gemini, OpenCode or Antigravity CLI.
 */
function parseStreamJsonLine(line: string): ParsedLine | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof obj.event === "string" || (typeof obj.conversation_id === "string" && typeof obj.status === "string")) {
    return parseAntigravityEvent(obj);
  }
  const conversationId = [obj.session_id, obj.sessionID, obj.thread_id].find((id): id is string => typeof id === "string" && id.length > 0);
  const parsed = parseEventObject(obj);
  return conversationId ? { ...parsed, conversationId } : parsed;
}

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const num = (value: unknown): number => Number(value ?? 0) || 0;

/** Antigravity's `input_tokens` leaves the cache reads out; EF counts them in for every provider but Anthropic. */
function antigravityUsage(raw: unknown): CliTurnUsage {
  const usage = asObject(raw);
  const cached = num(usage.cache_read_tokens);
  return {
    inputTokens: num(usage.input_tokens) + cached,
    outputTokens: num(usage.output_tokens),
    reasoningTokens: num(usage.thinking_tokens),
    cachedInputTokens: cached,
  };
}

function parseAntigravityEvent(obj: Record<string, unknown>): ParsedLine | null {
  const id = (value: unknown): { conversationId?: string } => (typeof value === "string" && value ? { conversationId: value } : {});
  if (obj.event === "init") return id(obj.conversation_id);
  if (obj.event === "step_update") {
    const step = asObject(obj.step_update);
    const answering = step.step_type === "agent_response" && typeof step.text_delta === "string" && step.text_delta.length > 0;
    return {
      ...id(step.conversation_id),
      ...(answering ? { textDelta: step.text_delta as string } : {}),
      // A step reports its own usage, so a turn is the sum of its steps.
      ...(step.usage ? { stepUsage: { key: String(step.step_index ?? ""), usage: antigravityUsage(step.usage) } } : {}),
      ...(typeof step.tool_name === "string" && step.state === "ACTIVE"
        ? { thinkingDelta: `Using ${step.tool_name}\n`, toolStep: { name: step.tool_name, parameters: asObject(asObject(step.tool_info).parameters) } }
        : {}),
    };
  }
  // The `result` event, or the same envelope on its own. Its usage is the whole conversation's.
  const envelope = obj.event === "result" ? asObject(obj.result) : obj.event === undefined ? obj : null;
  if (envelope === null) return null;
  const response = typeof envelope.response === "string" ? envelope.response : "";
  const base = { ...id(envelope.conversation_id), ...(envelope.usage ? { conversationUsage: antigravityUsage(envelope.usage) } : {}) };
  if (envelope.status !== "SUCCESS") {
    return { ...base, failure: typeof envelope.error === "string" && envelope.error ? envelope.error : "the turn failed" };
  }
  return response.trim().length > 0 ? { ...base, finalResult: response } : { ...base, emptyAnswer: true };
}

interface ParsedLine {
  readonly conversationId?: string;
  /** Usage of one step of the turn; the turn is their sum. */
  readonly stepUsage?: { readonly key: string; readonly usage: CliTurnUsage };
  /** Running total of the whole conversation, not of this turn. */
  readonly conversationUsage?: CliTurnUsage;
  /** The CLI reported success and said nothing. */
  readonly emptyAnswer?: boolean;
  readonly toolStep?: { readonly name: string; readonly parameters: Record<string, unknown> };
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
}

function parseEventObject(obj: Record<string, unknown>): ParsedLine | null {
  // Token usage extraction across common CLI schemas
  // Gemini CLI puts its counts directly in `stats`.
  const usageRaw = (obj.usage ?? (obj.stats as Record<string, unknown> | undefined)?.usage ?? obj.stats) as
    | Record<string, unknown>
    | undefined;
  const usage: Partial<CliTurnUsage> | undefined = usageRaw
    ? {
        inputTokens: Number(usageRaw.input_tokens ?? usageRaw.prompt_tokens ?? usageRaw.inputTokens ?? 0) || 0,
        outputTokens: Number(usageRaw.output_tokens ?? usageRaw.completion_tokens ?? usageRaw.outputTokens ?? 0) || 0,
        reasoningTokens: Number(usageRaw.reasoning_tokens ?? usageRaw.reasoning_output_tokens ?? usageRaw.reasoningTokens ?? 0) || 0,
        cachedInputTokens: Number(usageRaw.cached_input_tokens ?? usageRaw.cache_read_input_tokens ?? usageRaw.cached ?? 0) || 0,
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

  // Codex counts the whole thread here, also after a resume.
  if (type === "turn.completed" && usage) {
    return { conversationUsage: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cachedInputTokens: 0, ...usage } };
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
        // OpenCode's `input` leaves out what was read from or written to the cache.
        stepUsage: {
          key: String(part.id ?? JSON.stringify(part)),
          usage: {
            inputTokens: num(tokens.input) + num(cache?.read) + num(cache?.write),
            outputTokens: num(tokens.output),
            reasoningTokens: num(tokens.reasoning),
            cachedInputTokens: num(cache?.read),
          },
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
        const event = JSON.parse(line) as { type?: unknown; event?: unknown };
        return typeof event.type === "string" || typeof event.event === "string";
      } catch {
        return false;
      }
    })
  );
}

/**
 * The last of several whole objects in a row. `agy --json-schema` sends the model's own answer and then the checked one
 * in the same reply. What comes before must itself be whole, so a piece of a cut-off answer is never taken for one.
 */
function lastOfWholeObjects(text: string): unknown {
  for (let at = text.indexOf("{"); at >= 0; at = text.indexOf("{", at + 1)) {
    try {
      const value = JSON.parse(text.slice(at)) as unknown;
      const before = text.slice(0, at).trim();
      return at === text.indexOf("{") || (before.endsWith("}") && lastOfWholeObjects(before) !== undefined) ? value : undefined;
    } catch {
      // Not where the last one starts.
    }
  }
  return undefined;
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
  const last = lastOfWholeObjects(trimmed);
  if (last !== undefined) return { ok: true, value: last };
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

const NO_USAGE: CliTurnUsage = { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cachedInputTokens: 0 };

function addUsage(a: CliTurnUsage, b: CliTurnUsage): CliTurnUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
  };
}

/** What this turn used, from a running total. A figure below the earlier total was already per turn. */
function sinceTotals(total: CliTurnUsage, before: CliTurnUsage | undefined): CliTurnUsage {
  if (!before || total.inputTokens < before.inputTokens) return total;
  return {
    inputTokens: total.inputTokens - before.inputTokens,
    outputTokens: Math.max(0, total.outputTokens - before.outputTokens),
    reasoningTokens: Math.max(0, total.reasoningTokens - before.reasoningTokens),
    cachedInputTokens: Math.max(0, total.cachedInputTokens - before.cachedInputTokens),
  };
}

/** Copilot's `--usage-output-file`: the whole session, per model. Its input count includes the cache reads. */
function readCopilotUsage(file: string): CliTurnUsage | null {
  try {
    const report = asObject(JSON.parse(fs.readFileSync(file, "utf8")));
    return Object.values(asObject(report.modelMetrics)).reduce<CliTurnUsage>((sum, entry) => {
      const usage = asObject(asObject(entry).usage);
      return addUsage(sum, {
        inputTokens: num(usage.inputTokens),
        outputTokens: num(usage.outputTokens),
        reasoningTokens: num(usage.reasoningTokens),
        cachedInputTokens: num(usage.cacheReadTokens),
      });
    }, NO_USAGE);
  } catch {
    return null;
  }
}

/** What each CLI says when asked to resume a conversation it no longer has. Antigravity's wording is a guess. */
const CONVERSATION_GONE: Readonly<Record<SubscriptionCliId, RegExp | null>> = {
  codex: /no rollout found for thread/i,
  "claude-code": /no conversation found with session id/i,
  opencode: /session not found/i,
  copilot: /no session, task, or name matched/i,
  gemini: /error resuming session/i,
  antigravity: /conversation[^\n]{0,80}(?:not found|does not exist|no longer|unknown|invalid)|(?:unknown|invalid|no such|failed to (?:load|resume))[^\n]{0,20}conversation/i,
  cursor: null,
};

async function executeSingleAttempt(
  request: CliTurnRequest,
  resolvedBinary: string,
  effectivePath: string,
  compatFallback: boolean,
  resume: CliResume | undefined,
): Promise<CliTurnResult> {
  const spec = CLI_COMMAND_CATALOG[request.cliId];
  const log = request.outputLog ?? sharedCliOutputLog;
  const runId = `cli-${request.cliId}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
  const model = request.model && request.model.trim().length > 0 ? request.model.trim() : spec.defaultModel;
  const effort: ReasoningEffortLevel = request.effort ?? "high";
    // A single answer from `agy` is asked in an empty folder of EF's own, with no MCP file: there is nothing to explore.
  const cwd =
    request.cliId === "antigravity" && request.mode !== "worker"
      ? answerFolder()
      : request.cwd && fs.existsSync(request.cwd) ? request.cwd : process.cwd();
  // Most CLIs print nothing while the model is still writing, and a long document takes minutes at high effort.
  const timeoutMs = request.timeoutMs ?? (request.mode === "worker" ? 900_000 : 600_000);
  const stallTimeoutMs = request.stallTimeoutMs ?? 300_000;

  // Optional schema file for CLIs that accept `--output-schema <file>` (e.g., Codex CLI)
  let tempSchemaFile: string | undefined;
  let schemaJson: string | undefined;
  if (request.responseSchema && !compatFallback) {
    schemaJson = JSON.stringify(request.responseSchema);
    if (request.cliId === "codex" || (request.cliId === "antigravity" && request.mode !== "worker")) {
      const tmpDir = path.join(os.tmpdir(), "ef-harness-cli-schemas");
      fs.mkdirSync(tmpDir, { recursive: true });
      tempSchemaFile = path.join(tmpDir, `${runId}.schema.json`);
      fs.writeFileSync(tempSchemaFile, schemaJson, "utf8");
    }
  }

  // Copilot prints no session id in this mode, so EF names a new session, and reads its counts from a file.
  const newConversationId = request.cliId === "copilot" && !resume && !compatFallback ? crypto.randomUUID() : undefined;
  const usageFilePath =
    request.cliId === "copilot" && !compatFallback ? path.join(os.tmpdir(), `${runId}.usage.json`) : undefined;

  // Embed schema & JSON discipline cleanly inside the prompt as defense-in-depth (especially on compatFallback).
  let finalPrompt = resume ? (request.messages ?? []).slice(resume.sentMessages).join("\n\n") : request.prompt;
  if (request.expectJson) {
    const schemaNote = request.responseSchema
      ? `\n\nReturn ONLY one valid JSON object conforming to this JSON Schema (no prose, no markdown fences):\n${JSON.stringify(request.responseSchema)}`
      : "\n\nReturn ONLY valid JSON (no prose, no markdown fences).";
    if (!finalPrompt.includes("Return ONLY")) finalPrompt += schemaNote;
  }
  if (request.mode === "worker" && spec.workerPromptNote) finalPrompt += `\n\n${spec.workerPromptNote}`;
  if (request.mode !== "worker" && spec.structuredPromptNote) finalPrompt += `\n\n${spec.structuredPromptNote}`;
  const stdinText = spec.encodeStdin ? spec.encodeStdin(finalPrompt) : finalPrompt;
  const sessionArgs = { resumeId: resume?.conversationId, newConversationId, usageFilePath };

  const cliArgs =
    request.mode === "worker"
      ? spec.buildWorkerArgs({ model, effort, cwd, compatFallback, ...sessionArgs })
      : spec.buildStructuredArgs({
          model,
          effort,
          schemaFilePath: tempSchemaFile,
          schemaJson,
          compatFallback,
          ...sessionArgs,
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
      let usage: CliTurnUsage = NO_USAGE;
      const stepUsage = new Map<string, CliTurnUsage>();
      let conversationUsage: CliTurnUsage | null = null;
      let conversationId: string | undefined;
      let reportedCostUsd: number | null = null;
      let emptyAnswer = false;
      let sawResult = false;
      // Antigravity keeps its stream flags on a retry, so its stream is read then too.
      const streams = spec.streamFormat === "stream_json" && (!compatFallback || request.cliId === "antigravity");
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
        error.conversationId = conversationId;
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
        if (parsed.conversationId !== undefined && parsed.conversationId !== conversationId) {
          conversationId = parsed.conversationId;
          request.onConversation?.(conversationId);
        }
        if (parsed.toolStep) request.onToolStep?.(parsed.toolStep);
        if (parsed.stepUsage) stepUsage.set(parsed.stepUsage.key, parsed.stepUsage.usage);
        if (parsed.conversationUsage) conversationUsage = parsed.conversationUsage;
        if (parsed.emptyAnswer) emptyAnswer = true;
        if (parsed.emptyAnswer || parsed.finalResult !== undefined || parsed.failure !== undefined) sawResult = true;
        if (parsed.costUsd !== undefined) {
          // A resumed Claude Code session reports the cost of the whole session.
          reportedCostUsd = parsed.costUsd;
          const before = resume?.totals?.costUsd ?? 0;
          listCostUsd = parsed.costUsd >= before ? parsed.costUsd - before : parsed.costUsd;
        }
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
        if (streams) {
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
        if (lineBuf.trim().length > 0 && streams) {
          processStdoutLine(lineBuf);
        }

        const exitCode = code ?? 1;
        const elapsedMs = Date.now() - startedAt;
        // Resolve final clean answer text
        const cleanStdout = stripAnsiAndRedact(rawStdout, request.extraSecrets).trim();
        let text = (finalEnvelopeText ?? collectedDeltas).trim();
        // A coding worker's answer is the files it left, which EF checks itself: a finished turn needs no words.
        const finishedWithoutWords = emptyAnswer && request.mode === "worker";
        if (text.length === 0 && failureText === null) {
          // Handle single JSON envelope (`--output-format json`) if present
          const single = parseStreamJsonLine(cleanStdout);
          failureText = single?.failure ?? null;
          conversationId = single?.conversationId ?? conversationId;
          listCostUsd = single?.costUsd ?? listCostUsd;
          const events = isEventStream(cleanStdout);
          text = (single?.finalResult ?? single?.textDelta ?? (events || failureText !== null ? "" : cleanStdout)).trim();
          if (text.length === 0 && failureText === null && events && !finishedWithoutWords) failureText = warningText ?? "it sent no answer";
        }
        const said = failureText ?? (exitCode !== 0 ? warningText : null);
        // Often follows a tool that was refused. Nothing the model said on the way is an answer.
        if (exitCode === 0 && failureText === null && ((emptyAnswer && !finishedWithoutWords) || (request.cliId === "antigravity" && !sawResult))) {
          failWith(
            new CliTurnError({
              message: `${spec.displayName} finished but sent no answer, which can happen after it was refused a tool. The turn counts as failed.`,
              failureClass: "empty_answer",
              hint: "Retry, or check the CLI Terminal Log for a refused command.",
              runId,
              exitCode,
            }),
          );
          return;
        }
        if (exitCode !== 0 || failureText !== null) {
          const classified = classifyCliFailure({
            exitCode,
            // The CLI's own words when it gave them: the transcript may quote "401" or "rate limit" from the work itself.
            // Antigravity's steps quote the work itself, so only what is not a step speaks for it.
            stdout: said ?? (request.cliId === "antigravity" ? rawStdout.split("\n").filter((line) => !line.includes('"step_update"')).join("\n") : rawStdout),
            stderr: rawStderr,
            timedOut,
            interactiveHang,
            cliDisplayName: spec.displayName,
            loginCmd: [spec.loginCommand.bin, ...spec.loginCommand.args].join(" "),
          });
          const words = said === null ? "" : ` It said: ${stripAnsiAndRedact(said, request.extraSecrets).slice(0, 200)}`;
          const failed = new CliTurnError({
            message: `${spec.displayName} failed${exitCode === 0 ? "" : ` (exit ${String(exitCode)})`}: ${classified.hint}${words}`,
            failureClass: classified.failureClass,
            hint: classified.hint,
            runId,
            exitCode,
            retryAfterMs: classified.retryAfterMs,
          });
          const report = stripAnsiAndRedact(`${said ?? ""}\n${rawStderr}`, request.extraSecrets);
          // `agy`'s own words for a lost conversation are not known, so one that stops before its first step counts too.
          const neverStarted = request.cliId === "antigravity" && classified.failureClass === "nonzero_exit_crash" && !rawStdout.includes('"step_update"');
          failed.conversationGone = resume !== undefined && (neverStarted || (CONVERSATION_GONE[request.cliId]?.test(report) ?? false));
          failWith(failed);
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

        if (usageFilePath) conversationUsage = readCopilotUsage(usageFilePath) ?? conversationUsage;
        const before = resume?.totals;
        const steps = [...stepUsage.values()].reduce(addUsage, NO_USAGE);
        const turnUsage =
          stepUsage.size > 0
            ? steps
            : conversationUsage
              ? // Without the earlier total, a resumed conversation's running total says nothing about this turn.
                resume && !before
                ? NO_USAGE
                : sinceTotals(conversationUsage, before)
              : usage;
        const totals: CliConversationTotals = {
          ...(conversationUsage ?? addUsage(before ?? NO_USAGE, turnUsage)),
          costUsd: reportedCostUsd ?? before?.costUsd ?? 0,
        };
        const id = conversationId ?? newConversationId ?? resume?.conversationId;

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
          usage: turnUsage,
          ...(listCostUsd > 0 ? { listCostUsd } : {}),
          ...(id ? { conversationId: id } : {}),
          ...(id && spec.supportsResume
            ? { resume: { conversationId: id, sentMessages: request.messages?.length ?? 1, model, effort, totals } }
            : {}),
          resumed: resume !== undefined,
        });
      });

      // Deliver prompt cleanly via stdin so Windows 8191-char command-line limits never apply (W1)
      // A write to a program that has just ended fails here too. Unheard, that error would end the whole backend; the "close" handler reports it.
      child.stdin?.on("error", () => undefined);
      try {
        child.stdin?.write(stdinText, "utf8");
        child.stdin?.end();
      } catch {
        // Ignore broken pipe if child exited immediately; close handler reports the real error.
      }
    });
  } finally {
    for (const file of [tempSchemaFile, usageFilePath]) {
      if (!file) continue;
      try {
        fs.unlinkSync(file);
      } catch {
        // Best-effort temp file cleanup.
      }
    }
  }
}

/** After a quota or refusal no further `agy` is started, whatever the job. */
function refusedAlready(cliId: SubscriptionCliId): void {
  const refused = cliId === "antigravity" ? antigravityRefusal() : null;
  if (refused === null) return;
  throw new CliTurnError({ message: refused.message, failureClass: refused.kind, hint: refused.message, runId: `cli-antigravity-stopped-${Date.now().toString(36)}` });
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

const MAX_REMEMBERED = 200;
const remembered = new Map<string, { readonly resume: CliResume; readonly sentHash: string; readonly cwd: string }>();
const sentHash = (messages: readonly string[]): string => crypto.createHash("sha256").update(JSON.stringify(messages)).digest("hex");

/** The conversation this request may continue, or none: then it starts in full. */
function resumeFor(request: CliTurnRequest, model: string, effort: ReasoningEffortLevel): CliResume | undefined {
  const messages = request.messages;
  if (!messages || !CLI_COMMAND_CATALOG[request.cliId].supportsResume) return undefined;
  let resume = request.resume;
  if (!resume && request.conversationKey) {
    const known = remembered.get(`${request.cliId}\n${request.conversationKey}`);
    // Only when everything already sent is still how this request begins.
    if (known && known.cwd === (request.cwd ?? "") && known.sentHash === sentHash(messages.slice(0, known.resume.sentMessages))) {
      // The CLI holds its own reply; do not send it back.
      const own = messages[known.resume.sentMessages]?.startsWith("[ASSISTANT]") ? 1 : 0;
      resume = { ...known.resume, sentMessages: known.resume.sentMessages + own };
    }
  }
  if (!resume?.conversationId || resume.sentMessages < 1 || resume.sentMessages >= messages.length) return undefined;
  if ((resume.model !== undefined && resume.model !== model) || (resume.effort !== undefined && resume.effort !== effort)) return undefined;
  return resume;
}

function remember(request: CliTurnRequest, result: CliTurnResult): void {
  if (!request.conversationKey || !request.messages) return;
  const key = `${request.cliId}\n${request.conversationKey}`;
  remembered.delete(key);
  if (!result.resume) return;
  remembered.set(key, { resume: result.resume, sentHash: sentHash(request.messages), cwd: request.cwd ?? "" });
  const oldest = remembered.keys().next().value;
  if (remembered.size > MAX_REMEMBERED && oldest !== undefined) remembered.delete(oldest);
}

/**
 * Executes a CLI turn with automatic concurrency control, `flag_incompatible` compatibility retry,
 * and exponential backoff on transient `rate_limited` errors.
 */
export async function runCliTurn(request: CliTurnRequest): Promise<CliTurnResult> {
  const spec = CLI_COMMAND_CATALOG[request.cliId];
  refusedAlready(request.cliId);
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

  const release = await acquireCliSlot(request.cliId, request.maxConcurrency ?? spec.defaultMaxConcurrency, request.signal);

  try {
    // It may have been refused while this one waited its turn.
    refusedAlready(request.cliId);
    let compatFallback = false;
    let resume = resumeFor(
      request,
      request.model && request.model.trim().length > 0 ? request.model.trim() : spec.defaultModel,
      request.effort ?? "high",
    );
    let rateRetries = 0;
    /** Billed by attempts that failed: a retry does not give that money back. */
    let lostUsd = 0;
    // A plan sign-in also gets a list-price figure, which is not a bill: ask how the CLI is signed in. OpenCode reports a
    // cost only for what its provider bills.
    const isBilled = async (): Promise<boolean> => request.cliId === "opencode" || (await billsPerToken(resolvedBinary, effectivePath, request.envOverrides));

    for (;;) {
      try {
        const result = await executeSingleAttempt(request, resolvedBinary, effectivePath, compatFallback, resume);
        // `agy` may open a new conversation instead of saying the old one is gone: that one was sent only what is new.
        // One it can continue keeps its id (seen with 1.6.7).
        if (request.cliId === "antigravity" && resume && result.conversationId && result.conversationId !== resume.conversationId) {
          resume = undefined;
          continue;
        }
        remember(request, result);
        const billed = (result.listCostUsd !== undefined && (await isBilled()) ? result.listCostUsd : 0) + lostUsd;
        return billed > 0 ? { ...result, billedCostUsd: billed } : result;
      } catch (error) {
        if (!(error instanceof CliTurnError)) throw error;
        if (error.listCostUsd > 0 && (await isBilled())) lostUsd += error.listCostUsd;
        error.billedCostUsd = lostUsd;

        // A quota or refusal is never retried around: Antigravity is done until the owner acts. A short rate limit waits
        // below like every connection's, and counts as a quota only when it does not pass.
        if (request.cliId === "antigravity") {
          const kind =
            error.failureClass === "account_refused"
              ? "account_refused"
              : error.failureClass === "quota_exhausted" || (error.failureClass === "rate_limited" && rateRetries >= 2)
                ? "quota_exhausted"
                : null;
          if (kind !== null) {
            const message = noteAntigravityRefusal(kind, error.message);
            throw new CliTurnError({ message, failureClass: kind, hint: message, runId: error.runId, exitCode: error.exitCode });
          }
        }

        // The conversation is gone: start once more, in full.
        if (error.conversationGone && resume) {
          resume = undefined;
          if (request.conversationKey) remembered.delete(`${request.cliId}\n${request.conversationKey}`);
          continue;
        }

        // Automatic fallback if a vendor CLI renamed/removed a flag (D6)
        if (error.failureClass === "flag_incompatible" && !compatFallback) {
          compatFallback = true;
          // An older CLI without the resume flag gets the whole prompt.
          resume = undefined;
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
