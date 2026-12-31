import { execGit } from "./git-exec.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ProjectStateDb, SqlValue, TelemetryDb } from "@ef-harness/db";
import { TEST_RUNNER, type GitWorkspace } from "@ef-harness/planner";
import { observeKnowledgePort, type KnowledgeCallObserver } from "./knowledge-call-observer.js";
import {
  createWorkerKnowledge,
  fileWorkerNote,
  harnessToolSpec,
  recordDependencyRequest,
  recordWorkerAssumption,
  type RecordAssumptionResult,
} from "./worker-tools.js";
import type { HarnessRunEngine } from "@ef-harness/sandbox";
import { insertUsageReceipts } from "../connections/usage-and-keys.js";
import { readBaselineDebt } from "../brownfield/baseline-debt.js";
import { ownTestToRun, testReminder } from "./test-reminder.js";
import { cachePolicyFor } from "../models/cache-policy.js";
import { OUTPUT_CEILINGS, outputCeilingForProvider } from "../models/task-model-policy.js";
import { currentModel, findModel, isModelNotFound, modelOutputLimit } from "../models/model-catalog.js";
import { estimateRecordedCostMicroUsd, GATEWAY_PRICE_TABLE_VERSION } from "../models/model-gateway.js";
import { apiKeys } from "@ef-harness/providers";
import {
  AnthropicMessagesAdapter,
  EditToolDispatcher,
  GeminiApiAdapter,
  KERNEL_RULES_TEXT,
  wireRequestText,
  wireToolNamesIn,
  LocalSixZoneContextBuilder,
  MemoryReadObservationCache,
  NATIVE_TOOL_CATALOG,
  NativeWorkerLoop,
  OpenAICompatibleChatAdapter,
  OpenAIResponsesAdapter,
  WindowedFileReader,
  createLocalSecretRedactor,
  executorEmptyWorkingMemory,
  normalizeModelProfile,
  renderShiftLeftFeedback,
  runShiftLeftGate,
  type AdapterCallOptions,
  type AttemptExecutionResult,
  type CheckpointRow,
  type ConversationMessage,
  type EditFormat,
  type ExecutorTurnLogRow,
  type ModelProfile,
  type ModelProtocolAdapter,
  type ModelRoute,
  type ExecutorModelTurnRequest,
  type ModelTurnRequest,
  type NativeWorkerLoopDependencies,
  type OpaqueReplayItem,
  type ProtocolFamily,
  type ReasoningEffort,
  type ProviderItem,
  type ToolDefinition,
} from "@ef-harness/worker-loop";

type ToolBody = Awaited<ReturnType<NativeWorkerLoopDependencies["runner"]["run"]>>;
type AttemptCoordinator = NativeWorkerLoopDependencies["coordinator"];
type AttemptRecord = ReturnType<AttemptCoordinator["getAttempt"]>;
type ModelStreamPort = NativeWorkerLoopDependencies["model"];
type LoopStreamEvent =
  NativeWorkerLoopDependencies["model"] extends {
    stream(req: infer _R, opts: infer _O): AsyncIterable<infer E>;
  }
    ? E
    : never;

export interface NativeWorkerDriverInput {
  readonly stateDb: ProjectStateDb;
  /** Who the spend belongs to, when `stateDb` is a scratch database. */
  readonly projectId?: string;
  readonly telemetryDb?: TelemetryDb;
  readonly git: GitWorkspace;
  readonly sandboxEngine: HarnessRunEngine;
  /** Why the model's own `run` tool is refused, when it must be. Its edits still work. */
  readonly runRefused?: string;
  readonly sandboxArtifacts?: { readonly readRaw: (id: string) => Promise<Buffer> };
  readonly worktreePath: string;
  readonly taskId: string;
  readonly featureId: string;
  readonly attemptId: string;
  readonly attemptNumber: number;
  readonly epoch: number;
  readonly baseCommitSha: string;
  /** What a local server keeps of a prompt, when less than the model could. */
  readonly contextWindow?: number;
  readonly title: string;
  readonly brief: string;
  readonly writeScope: readonly string[];
  readonly requirements: readonly string[];
  readonly level: string;
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: ReasoningEffort;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly protocol?: ProtocolFamily;
  readonly fetchImpl?: typeof fetch;
  /** The model behind `fetchImpl` answers in text (app or subscription): each step stays a message of its own. */
  readonly textModel?: boolean;
  readonly now?: () => number;
  readonly maxSteps?: number;
  /** Asked before every model call; false once the spending cap is reached. */
  readonly spendAllowed?: () => boolean;
  /** The provider does not have this model: the one to use instead, or null. */
  readonly replaceModel?: (refused: string) => Promise<string | null>;
  /** Every error a model call ends with, so the caller can say what happened. */
  readonly onModelError?: (error: unknown) => void;
  /** A rate limit is being waited out. */
  readonly onRateLimitWait?: (waitMs: number) => void;
  /** True once the build is paused or stopped: a wait ends at once. */
  readonly shouldStop?: () => boolean;
  /** Aborted when the person stops the build: a call still waiting for its answer ends. */
  readonly abortSignal?: AbortSignal;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Observes each knowledge-base call (kb.*) the builder makes, with its request and delivery. Must not throw. */
  readonly onKnowledgeCall?: KnowledgeCallObserver;
  /** Observes each recorded or escalated worker assumption for live UI telemetry. Must not throw. */
  readonly onAssumptionRecorded?: (event: {
    readonly taskId: string;
    readonly featureId: string;
    readonly topic: string;
    readonly assumption: string;
    readonly impact: string;
    readonly result: RecordAssumptionResult;
  }) => void;
  /** Observes every tool call the builder makes, for the Reef swarm log. Must not throw. */
  readonly onToolCall?: (call: {
    readonly taskId: string;
    readonly model: string;
    readonly name: string;
    readonly args: Record<string, unknown>;
  }) => void;
}

function makeToolBody(
  partial: Partial<ToolBody> & Pick<ToolBody, "ok" | "summary" | "output">,
): ToolBody {
  return {
    ok: partial.ok,
    summary: partial.summary,
    output: partial.output,
    artifactId: partial.artifactId ?? null,
    changedFiles: partial.changedFiles ?? [],
    failingCheckFingerprint: partial.failingCheckFingerprint ?? null,
    checkResults: partial.checkResults ?? [],
    memory: partial.memory ?? null,
    terminal: partial.terminal ?? null,
  };
}

const MAX_RATE_LIMIT_WAIT_MS = 15 * 60_000;
const MAX_RATE_LIMIT_WAITS = 5;

function protocolForProvider(provider: string, override?: ProtocolFamily): ProtocolFamily {
  if (override) return override;
  if (provider === "anthropic") return "anthropic_messages";
  if (provider === "gemini") return "gemini_api";
  return "openai_compatible_chat";
}

function routeForProvider(provider: string): ModelRoute {
  if (provider === "openrouter") return "openrouter";
  if (provider === "gemini") return "ai_studio";
  return "api_key";
}

function createProtocolAdapter(protocol: ProtocolFamily): ModelProtocolAdapter {
  if (protocol === "anthropic_messages") return new AnthropicMessagesAdapter();
  if (protocol === "gemini_api") return new GeminiApiAdapter();
  if (protocol === "openai_responses") return new OpenAIResponsesAdapter();
  return new OpenAICompatibleChatAdapter();
}

function editFormatForProvider(provider: string): EditFormat {
  return provider === "anthropic" ? "str_replace" : "search_replace";
}

function buildToolDefinitions(allowedNames: readonly string[]): ToolDefinition[] {
  const defs: ToolDefinition[] = [];
  for (const name of allowedNames) {
    if (name === "read_file") {
      defs.push({
        name,
        description: "Read a file or line range in the worktree.",
        kind: "function",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string" },
            start: { type: "number" },
            end: { type: "number" },
          },
          required: ["path"],
        },
      });
    } else if (name === "list") {
      defs.push({
        name,
        description: "List files matching a glob pattern in the worktree.",
        kind: "function",
        parameters: {
          type: "object",
          properties: { glob: { type: "string" } },
        },
      });
    } else if (name === "grep") {
      defs.push({
        name,
        description: "Search files in the worktree for a pattern.",
        kind: "function",
        parameters: {
          type: "object",
          properties: {
            pattern: { type: "string" },
            glob: { type: "string" },
          },
          required: ["pattern"],
        },
      });
    } else if (name === "write_new_file") {
      defs.push({
        name,
        description: "Create a new file within the task write scope.",
        kind: "function",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string" },
            content: { type: "string" },
          },
          required: ["path", "content"],
        },
      });
    } else if (name === "str_replace") {
      defs.push({
        name,
        description: "Replace exact text in an existing file within the task write scope.",
        kind: "function",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string" },
            old_text: { type: "string" },
            new_text: { type: "string" },
          },
          required: ["path", "old_text", "new_text"],
        },
      });
    } else if (name === "search_replace") {
      defs.push({
        name,
        description:
          "Apply SEARCH/REPLACE blocks to files within the task write scope. Each block is: the file path on its own line, then '<<<<<<< SEARCH', the exact old lines, '=======', the new lines, '>>>>>>> REPLACE'.",
        kind: "function",
        parameters: {
          type: "object",
          properties: { blocks: { type: "string" } },
          required: ["blocks"],
        },
      });
    } else if (name === "apply_patch") {
      defs.push({
        name,
        description: "Apply a patch within the task write scope.",
        kind: "function",
        parameters: {
          type: "object",
          properties: { patch: { type: "string" } },
          required: ["patch"],
        },
      });
    } else if (name === "replace_lines") {
      defs.push({
        name,
        description: "Replace a numbered line range in a file within the task write scope.",
        kind: "function",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string" },
            start: { type: "number" },
            end: { type: "number" },
            content: { type: "string" },
            range_hash: { type: "string" },
          },
          required: ["path", "start", "end", "content", "range_hash"],
        },
      });
    } else if (name === "delete_file") {
      defs.push({
        name,
        description: "Delete a file within the task write scope.",
        kind: "function",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      });
    } else if (name === "rename_file") {
      defs.push({
        name,
        description: "Move or rename a file. Both paths must be within the task write scope.",
        kind: "function",
        parameters: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] },
      });
    } else if (name === "harness.run") {
      defs.push({
        name,
        description: "Run a command in the worktree.",
        kind: "function",
        parameters: {
          type: "object",
          properties: { command: { type: "string" } },
          required: ["command"],
        },
      });
    } else if (name === "harness.submit_candidate") {
      defs.push({
        name,
        description: "Submit the completed candidate for verification.",
        kind: "function",
        parameters: { type: "object", properties: {} },
      });
    } else if (name === "notes.update") {
      defs.push({
        name,
        description: "Update working memory notes.",
        kind: "function",
        parameters: {
          type: "object",
          properties: {
            planSteps: { type: "array", items: { type: "string" } },
            openProblems: { type: "array", items: { type: "string" } },
            learnedFacts: { type: "array", items: { type: "string" } },
          },
        },
      });
    } else {
      const spec = harnessToolSpec(name);
      if (spec) defs.push({ name, kind: "function", ...spec });
    }
  }
  return defs;
}

/**
 * `AttemptCoordinator` backed by `state.db` (`turn_log`, `attempt_checkpoints`, `attempts`).
 */
export class StateDbAttemptCoordinator implements AttemptCoordinator {
  private readonly attempts = new Map<string, AttemptRecord>();
  private readonly turnLists = new Map<string, ExecutorTurnLogRow[]>();
  private readonly checkpoints = new Map<string, CheckpointRow>();
  private readonly itemBlobs = new Map<string, ProviderItem[]>();

  constructor(private readonly stateDb: ProjectStateDb) {}

  registerAttempt(attempt: AttemptRecord): void {
    this.attempts.set(attempt.id, attempt);
    this.turnLists.set(attempt.id, []);
  }

  getAttempt(id: string): AttemptRecord {
    const attempt = this.attempts.get(id);
    if (!attempt) throw new Error(`Unknown attempt ${id}`);
    return attempt;
  }

  turns(id: string): readonly ExecutorTurnLogRow[] {
    return this.turnLists.get(id) ?? [];
  }

  checkpoint(id: string): CheckpointRow | null {
    return this.checkpoints.get(id) ?? null;
  }

  items(artifactId: string): readonly ProviderItem[] | null {
    return this.itemBlobs.get(artifactId) ?? null;
  }

  transaction<T>(fn: () => T): T {
    return fn();
  }

  updateAttempt(id: string, patch: Partial<AttemptRecord>): void {
    const current = this.getAttempt(id);
    Object.assign(current, patch);
    if (patch.state !== undefined || patch.outcome !== undefined || patch.endedAt !== undefined) {
      const dbState =
        current.state === "running" ||
        current.state === "submitted" ||
        current.state === "parked" ||
        current.state === "fenced" ||
        current.state === "crashed"
          ? current.state
          : "running";
      this.stateDb.writer
        .prepare("UPDATE attempts SET state = ?, outcome = ?, ended_at = ? WHERE id = ?")
        .run([dbState, current.outcome ?? null, current.endedAt ?? null, id]);
    }
  }

  appendTurn(row: ExecutorTurnLogRow): void {
    const list = this.turnLists.get(row.attempt) ?? [];
    const idx = list.findIndex((t) => t.step === row.step);
    if (idx >= 0) list[idx] = row;
    else list.push(row);
    this.turnLists.set(row.attempt, list);

    this.stateDb.writer
      .prepare(
        `INSERT OR REPLACE INTO turn_log(
           attempt, step, request_digest, items_artifact, tool_call,
           result_summary, result_artifact, checkpoint_commit, tokens_in, tokens_out
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run([
        row.attempt,
        row.step,
        row.requestDigest,
        row.itemsArtifact,
        row.toolCall,
        row.resultSummary,
        row.resultArtifact,
        row.checkpointCommit,
        row.tokensIn,
        row.tokensOut,
      ]);
  }

  saveCheckpoint(row: CheckpointRow): void {
    this.checkpoints.set(row.attempt, row);
    this.stateDb.writer
      .prepare(
        `INSERT OR REPLACE INTO attempt_checkpoints(
           attempt, step, wip_ref, session_ref, contract_versions, pending_effects, handoff_artifact, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run([
        row.attempt,
        row.step,
        row.wipRef,
        row.sessionRef,
        JSON.stringify(row.contractVersions),
        JSON.stringify(row.pendingEffects),
        row.handoffArtifact,
        row.updatedAt,
      ]);
  }

  putItems(artifactId: string, items: readonly ProviderItem[]): void {
    this.itemBlobs.set(artifactId, [...items]);
  }
}

const DEFAULT_ENDPOINT_HOSTS: Readonly<Record<string, string>> = {
  deepseek: "api.deepseek.com",
  openai: "api.openai.com",
  openrouter: "openrouter.ai",
  anthropic: "api.anthropic.com",
  gemini: "generativelanguage.googleapis.com",
};

/** True when the provider's own host is called. A local server, a relay or a custom endpoint is not. */
function servesFromDefaultHost(provider: string, baseUrl: string): boolean {
  const host = DEFAULT_ENDPOINT_HOSTS[provider];
  if (host === undefined) return false;
  try {
    return new URL(baseUrl).hostname === host;
  } catch {
    return false;
  }
}

function replayItemsOf(items: readonly ProviderItem[]): OpaqueReplayItem[] {
  const out: OpaqueReplayItem[] = [];
  for (const item of items) {
    if (item.type === "reasoning" && item.encryptedContent) {
      out.push({ canonicalJson: JSON.stringify({ encrypted_content: item.encryptedContent }) });
    }
  }
  return out;
}

/**
 * The messages of one request. Each segment is a user message of its own, so a later request repeats the earlier
 * messages unchanged and adds to the end. Local servers and custom endpoints get one joined user message, because some
 * chat templates refuse two in a row. On the Responses protocol a step's encrypted reasoning items go directly before
 * that step's segment, as an assistant message with no text; the adapter sends just the items.
 */
function workerConversation(
  request: ExecutorModelTurnRequest,
  protocol: ProtocolFamily,
  joined: boolean,
): ConversationMessage[] {
  const pieces = request.segments.length > 0 ? request.segments : [request.body];
  // One copy of the kernel rules, and tool names as the tool list spells them. Only the pinned part is rewritten.
  const texts = pieces.map((text, index) =>
    index === 0 ? wireRequestText(text, KERNEL_RULES_TEXT, request.tools) : text,
  );
  if (joined && protocol !== "openai_responses") return [{ role: "user", text: texts.join("\n") }];
  const messages: ConversationMessage[] = [];
  texts.forEach((text, index) => {
    const items = protocol === "openai_responses" ? replayItemsOf(request.segmentItems[index] ?? []) : [];
    if (items.length > 0) messages.push({ role: "assistant", text: "", replayItems: items });
    messages.push({ role: "user", text });
  });
  return messages;
}

/** The stream of one worker model call, over whichever protocol adapter the provider uses. Exported for tests. */
export function createProtocolModelStream(input: {
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: ReasoningEffort;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly protocol: ProtocolFamily;
  readonly profile: ModelProfile;
  readonly fetchImpl?: typeof fetch;
  readonly textModel?: boolean;
  readonly replaceModel?: (refused: string) => Promise<string | null>;
  readonly onModelError?: (error: unknown) => void;
  readonly abortSignal?: AbortSignal | undefined;
  readonly telemetryDb?: TelemetryDb;
  readonly projectId?: string;
  readonly featureId?: string;
  readonly taskId?: string;
  readonly now?: () => number;
  readonly onToolCall?: (call: {
    readonly taskId: string;
    readonly model: string;
    readonly name: string;
    readonly args: Record<string, unknown>;
  }) => void;
}): ModelStreamPort {
  const adapter = createProtocolAdapter(input.protocol);
  const route = routeForProvider(input.provider);
  const redactor = createLocalSecretRedactor();
  if (input.apiKey.length > 0) {
    redactor.registerVaultSecret(input.apiKey, "provider_api_key");
  }

  let model = input.model;
  let replaced = false;

  return {
    async *stream(request, options): AsyncIterable<LoopStreamEvent> {
      // Built once per request, so a retry sends the same messages.
      const messages = workerConversation(
        request,
        input.protocol,
        // A text model's conversation can only be continued when the earlier messages stay as they were.
        !input.textModel && !servesFromDefaultHost(input.provider, input.baseUrl),
      );
      const workerCachePolicy = cachePolicyFor({
        provider: input.provider,
        role: "worker",
        projectId: input.projectId ?? "worker",
        lineageKey: `${input.projectId ?? "worker"}:task:${input.taskId ?? "worker"}`,
      });
      let maxAttempts = 2;
      const effectiveMaxOutputTokens = Math.min(input.profile.maxOutputTokens, OUTPUT_CEILINGS.worker_code);
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const effort = input.reasoningEffort;
        const protocolRequest: ModelTurnRequest = {
          model,
          profile: input.profile,
          route,
          prefix: { zone1: wireToolNamesIn(KERNEL_RULES_TEXT, new Set(request.tools)), zone2: "" },
          messages,
          tools: buildToolDefinitions(request.tools),
          // Reasoning items travel with their segments in `messages`, not as one list.
          replayItems: [],
          reservedOutputTokens: effectiveMaxOutputTokens,
          ...(input.provider === "deepseek" ? { maxOutputTokens: effectiveMaxOutputTokens } : {}),
          clientRequestId: attempt === 0 ? request.clientRequestId : `${request.clientRequestId}-retry${String(attempt)}`,
          idempotencyKey: attempt === 0 ? request.idempotencyKey : `${request.idempotencyKey}-retry${String(attempt)}`,
          store: false,
          // One cache key per task, so every step of a tool loop routes to the cache the last step filled.
          cache: workerCachePolicy,
          ...(effort !== undefined ? { reasoningEffort: effort } : {}),
        };
        const callOptions: AdapterCallOptions = {
          baseUrl: input.baseUrl,
          apiKey: input.apiKey,
          signal: input.abortSignal && options.signal ? AbortSignal.any([options.signal, input.abortSignal]) : (input.abortSignal ?? options.signal),
          idleTimeoutMs: options.stallTimeoutMs,
          redactor,
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        };

        let emittedOutput = false;
        let transientFailure = false;
        let visibleTextBuffer = "";
        let sawAnyToolCall = false;
        try {
        for await (const event of adapter.stream(protocolRequest, callOptions)) {
          if (event.type === "reasoning_delta") {
            yield { type: "reasoning_delta", text: event.text };
          } else if (event.type === "heartbeat") {
            yield { type: "heartbeat" };
          } else if (event.type === "text_delta") {
            emittedOutput = true;
            visibleTextBuffer += event.text;
            yield { type: "text_delta", text: event.text };
          } else if (event.type === "reasoning_item") {
            const parsed = JSON.parse(event.item.canonicalJson) as Record<string, unknown>;
            yield {
              type: "reasoning_item",
              encryptedContent: typeof parsed.encrypted_content === "string" ? parsed.encrypted_content : "",
              canonicalJson: event.item.canonicalJson,
            };
          } else if (event.type === "tool_call") {
            emittedOutput = true;
            sawAnyToolCall = true;
            if (input.onToolCall && input.taskId !== undefined) {
              input.onToolCall({
                taskId: input.taskId,
                model,
                name: event.call.name,
                args: { ...event.call.arguments },
              });
            }
            yield {
              type: "tool_call",
              callId: event.call.callId,
              name: event.call.name,
              arguments: { ...event.call.arguments },
              rawArguments: event.call.rawArguments,
            };
          } else if (event.type === "malformed_tool_args") {
            emittedOutput = true;
            sawAnyToolCall = true;
            yield {
              type: "malformed_tool_args",
              callId: event.item.callId,
              name: event.item.name,
              rawArguments: event.item.rawArguments,
              error: event.item.parseError,
            };
          } else if (event.type === "usage") {
            if (input.telemetryDb && input.projectId) {
              const inTok = event.usage.inputTokens;
              const cachedTok = event.usage.cacheReadInputTokens;
              const outTok = event.usage.outputTokens;
              const reasonTok = event.usage.reasoningTokens;
              const at = input.now ? input.now() : Date.now();
              const costMicroUsd = estimateRecordedCostMicroUsd(
                new apiKeys.VersionedPriceTableEstimator(),
                input.provider,
                model,
                event.usage,
                at,
                workerCachePolicy.ttl !== undefined ? { cacheTtl: workerCachePolicy.ttl } : undefined,
              );
              try {
                insertUsageReceipts(input.telemetryDb, [
                  {
                    timestamp: at,
                    project: input.projectId,
                    feature: input.featureId ?? "worker",
                    taskId: input.taskId ?? "worker",
                    role: "worker",
                    connection: input.provider,
                    model,
                    phase: "coding",
                    currency: "micro_usd",
                    inputTokens: inTok,
                    cachedTokens: cachedTok,
                    outputTokens: outTok,
                    reasoningTokens: reasonTok,
                    costMicroUsd,
                    windowDeltaPpm: 0,
                    premiumRequests: 0,
                    tokPerSec: 0,
                    gpuMs: 0,
                    pricingSource: "estimated",
                    priceTableVersion: GATEWAY_PRICE_TABLE_VERSION,
                    provider: input.provider,
                    kModel: effort ? `${model}@${effort}` : model,
                    windowKind: "5h",
                    allowanceUsedPpm: 0,
                    resetAt: 0,
                    stage: "worker",
                    ...(event.usage.cacheCreationInputTokens > 0 ? { cacheWriteTokens: event.usage.cacheCreationInputTokens } : {}),
                    ...(workerCachePolicy.ttl !== undefined ? { cacheTtl: workerCachePolicy.ttl } : {}),
                    ...(workerCachePolicy.lineageKey !== undefined ? { lineageKey: workerCachePolicy.lineageKey } : {}),
                  },
                ]);
              } catch {
                // Non-fatal telemetry failure must not abort a running worker turn.
              }
            }
            yield {
              type: "usage",
              inputTokens: event.usage.inputTokens,
              outputTokens: event.usage.outputTokens,
            };
          } else if (event.type === "stop") {
            // Retry DeepSeek's reasoning-only / whitespace-only empty-stop defect (opencode#49673).
            const emptyStop =
              event.stopReason === "end_turn" &&
              !sawAnyToolCall &&
              visibleTextBuffer.trim().length === 0;
            if (emptyStop && attempt + 1 < maxAttempts) {
              transientFailure = true;
              await new Promise((r) => setTimeout(r, 1_500));
              break;
            }
            const mappedReason =
              event.stopReason === "tool_use"
                ? "tool_use"
                : event.stopReason === "max_tokens" || event.stopReason === "output_budget_cutoff"
                  ? "output_budget_cutoff"
                  : "end_turn";
            yield { type: "stop", stopReason: mappedReason };
          } else if (event.type === "error") {
            const errKind = event.error.kind;
            const retryable =
              !emittedOutput &&
              attempt + 1 < maxAttempts &&
              (errKind === "stream_terminated" ||
                errKind === "overloaded" ||
                errKind === "stream_stall" ||
                errKind === "unknown_timeout");
            if (retryable) {
              transientFailure = true;
              await new Promise((r) => setTimeout(r, 2_000));
              break;
            }
            input.onModelError?.(event.error);
            yield { type: "error", error: event.error };
          }
        }
        } catch (error) {
          if (!emittedOutput && !replaced && input.replaceModel && isModelNotFound(error)) {
            const substitute = await input.replaceModel(model);
            if (substitute) {
              model = substitute;
              replaced = true;
              maxAttempts += 1;
              continue;
            }
          }
          // Adapters throw a dropped connection rather than yield it: it gets the same one retry.
          const kind = (error as { kind?: unknown } | null)?.kind;
          if (!emittedOutput && attempt + 1 < maxAttempts && (kind === "stream_terminated" || kind === "overloaded" || kind === "stream_stall")) {
            await new Promise((r) => setTimeout(r, 2_000));
            continue;
          }
          input.onModelError?.(error);
          throw error;
        }
        if (!transientFailure) break;
      }
    },
  };
}

async function runGit(worktreePath: string, args: readonly string[]): Promise<string> {
  // EF's own checkpoint commits: a folder whose owner has set no Git name must not stop the worker.
  const env = {
    GIT_AUTHOR_NAME: "EF Harness",
    GIT_AUTHOR_EMAIL: "foundation@ef-harness.local",
    GIT_COMMITTER_NAME: "EF Harness",
    GIT_COMMITTER_EMAIL: "foundation@ef-harness.local",
    ...process.env,
  };
  const run = await execGit(args, { cwd: worktreePath, env });
  if (run.status !== 0) throw new Error(`Command failed: git ${args.join(" ")}\n${run.stderr}`);
  return run.stdout.trim();
}

/**
 * Runs a single task attempt through `@ef-harness/worker-loop` (`NativeWorkerLoop`)
 * with real `ModelProtocolAdapter`, scoped `WindowedFileReader` / `EditToolDispatcher`,
 * sandboxed `HarnessRunEngine`, and `state.db` persistence.
 */
export async function runNativeWorkerLoopAttempt(
  request: NativeWorkerDriverInput,
): Promise<AttemptExecutionResult> {
  // A saved setting may still name a model the provider has retired.
  const input: NativeWorkerDriverInput = { ...request, model: currentModel(request.provider, request.model) };
  const now = input.now ?? (() => Date.now());
  const protocol = protocolForProvider(input.provider, input.protocol);
  const route = routeForProvider(input.provider);
  const editFormat = editFormatForProvider(input.provider);
  const profile = normalizeModelProfile({
    id: input.model,
    provider: input.provider,
    family: input.provider,
    contextWindow: Math.min(
      findModel(input.provider, input.model)?.contextWindow ?? (input.provider === "deepseek" ? 1_048_576 : 128_000),
      input.contextWindow ?? Number.MAX_SAFE_INTEGER,
    ),
    maxOutputTokens: modelOutputLimit(input.provider, input.model, outputCeilingForProvider(input.provider)),
    editFormat,
    supportsParallelToolCalls: false,
    supportsReasoningReplay: false,
    supportsStreamingToolArgs: true,
    toolCallReliabilityTier: "medium",
    supportsPromptCaching: input.provider === "anthropic" || input.provider === "openai",
    supportsToolCalling: true,
    smallContext: false,
    routeConstraints: {
      protocol,
      allowedRoutes: [route],
      requiresStoreFalse: false,
      requiresStreamTrue: true,
      omitPreviousResponseId: false,
      omitMaxOutputTokens: false,
      omitTemperature: false,
      functionToolsOnly: true,
      hostedToolsForbidden: true,
    },
  });

  if (input.writeScope.length === 0) {
    throw new Error("missing_write_scope");
  }
  const coordinator = new StateDbAttemptCoordinator(input.stateDb);
  const writeScope = [...input.writeScope];
  const normalizedLevel = (input.level ?? "").trim().toLowerCase();
  const isSeniorLevel =
    input.taskId === "FI-APP" ||
    normalizedLevel === "l3" ||
    normalizedLevel === "senior" ||
    normalizedLevel === "principal";
  const attemptRecord: AttemptRecord = {
    id: input.attemptId,
    task: input.taskId,
    n: input.attemptNumber,
    epoch: input.epoch,
    liveEpoch: input.epoch,
    briefVersion: 1,
    briefChangedContradiction: false,
    contradictionApplied: false,
    historyFloorStep: 0,
    runtime: "native",
    model: input.model,
    connection: `conn-${input.provider}`,
    worktreeSlot: input.worktreePath,
    baseCommit: input.baseCommitSha,
    state: "running",
    startedAt: now(),
    endedAt: null,
    outcome: null,
    level: isSeniorLevel ? "senior" : "junior",
    maxSteps: input.maxSteps ?? null,
    packet: {
      taskId: input.taskId,
      goal: `${input.title}\n\n${input.brief}`,
      must: input.requirements.length > 0 ? [...input.requirements] : [input.title],
      should: [],
      writeScope,
      tools: [...NATIVE_TOOL_CATALOG],
      checks: [],
      contractVersions: {},
      kernelRules: KERNEL_RULES_TEXT,
    },
    profile: {
      family: profile.family,
      contextWindow: profile.contextWindow,
      maxOutputTokens: profile.maxOutputTokens,
      editFormat: profile.editFormat,
      supportsParallelToolCalls: profile.supportsParallelToolCalls,
      supportsReasoningReplay: profile.supportsReasoningReplay,
      supportsStreamingToolArgs: profile.supportsStreamingToolArgs,
      toolCallReliabilityTier: 2,
      supportsPromptCaching: profile.supportsPromptCaching,
      supportsToolCalling: profile.supportsToolCalling,
      smallContext: profile.smallContext,
    },
    workingMemory: executorEmptyWorkingMemory(),
    changedFiles: [],
    lastCheckResults: [],
    failureCalibrationIncrements: 0,
    routedTo: null,
    holds: [],
    hardSteer: null,
    additiveSteer: null,
    stallsByDigest: {},
    overflowRetried: false,
    progressStreak: 0,
    progressTree: null,
    progressFingerprint: null,
  };
  coordinator.registerAttempt(attemptRecord);

  const readCache = new MemoryReadObservationCache();
  const fileReader = new WindowedFileReader({
    worktreePath: input.worktreePath,
    modelProfile: { contextWindow: profile.contextWindow },
  });
  const editDispatcher = new EditToolDispatcher({
    worktreePath: input.worktreePath,
    writeScope,
    attemptId: input.attemptId,
    modelProfile: { editFormat: profile.editFormat, family: profile.family },
    fileReader: readCache,
  });

  let rateLimitWaits = 0;
  let remindedOfTest = false;
  let ownTestFailures = 0;
  const reservations = new Map<string, number>();
  let spentUnits = 0;

  const loop = new NativeWorkerLoop({
    coordinator,
    model: createProtocolModelStream({
      provider: input.provider,
      model: input.model,
      baseUrl: input.baseUrl,
      apiKey: input.apiKey,
      protocol,
      profile,
      ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
      ...(input.textModel ? { textModel: true } : {}),
      ...(input.telemetryDb ? { telemetryDb: input.telemetryDb } : {}),
      projectId: input.projectId ?? input.stateDb.projectId,
      featureId: input.featureId,
      taskId: input.taskId,
      now,
      ...(input.onToolCall ? { onToolCall: input.onToolCall } : {}),
      ...(input.replaceModel ? { replaceModel: input.replaceModel } : {}),
      ...(input.onModelError ? { onModelError: input.onModelError } : {}),
      abortSignal: input.abortSignal,
    }),
    context: new LocalSixZoneContextBuilder(),
    budget: {
      async reserveAcrossScopes(req) {
        if (input.spendAllowed && !input.spendAllowed()) return { ok: false, blockingScopes: ["project"] };
        const reservationId = `res-${crypto.randomUUID()}`;
        reservations.set(reservationId, req.amountUnits);
        return { ok: true, reservationId };
      },
      async settleReservation(reservationId, actualUnits) {
        const reserved = reservations.get(reservationId) ?? 0;
        reservations.delete(reservationId);
        spentUnits += actualUnits;
        rateLimitWaits = 0;
        return { spentUnits: actualUnits, overrunUnits: Math.max(0, actualUnits - reserved) };
      },
      async releaseReservation(reservationId) {
        reservations.delete(reservationId);
      },
      async markReservationUnknown() {
        // Tracked in attempt checkpoint pendingEffects.
      },
      async reconcileUnknownReservation(reservationId) {
        const reserved = reservations.get(reservationId) ?? 0;
        reservations.delete(reservationId);
        return { action: "release", actualUnits: reserved };
      },
      async listUnknownReservations() {
        return [];
      },
      async getSpentUnits() {
        return spentUnits;
      },
    },
    snapshots: {
      async createCheckpointWipCommit({ attemptId, step, taskId }) {
        const status = await runGit(input.worktreePath, ["status", "--porcelain"]);
        const treeSha = await runGit(input.worktreePath, ["rev-parse", "HEAD^{tree}"]);
        if (status.length === 0) {
          return {
            ref: null,
            wipRef: null,
            commitSha: null,
            treeSha,
            noChanges: true,
            reused: false,
            changedFiles: [],
          };
        }
        await runGit(input.worktreePath, ["add", "-A"]);
        const nextTreeSha = await runGit(input.worktreePath, ["write-tree"]);
        const parentSha = await runGit(input.worktreePath, ["rev-parse", "HEAD"]);
        const commitSha = await runGit(input.worktreePath, [
          "commit-tree",
          nextTreeSha,
          "-p",
          parentSha,
          "-m",
          `wip(${taskId}): step ${String(step)} (${attemptId})`,
        ]);
        const wipRef = `refs/harness/checkpoints/${attemptId}/${String(step)}`;
        await runGit(input.worktreePath, ["update-ref", wipRef, commitSha]);
        const changedFiles = await this.changedPathsSinceBase();
        return {
          ref: wipRef,
          wipRef,
          commitSha,
          treeSha: nextTreeSha,
          noChanges: false,
          reused: false,
          changedFiles,
        };
      },
      async resetWorktreeToRef(ref) {
        if (ref) {
          await runGit(input.worktreePath, ["reset", "--hard", ref]);
        }
        return { treeSha: await runGit(input.worktreePath, ["rev-parse", "HEAD^{tree}"]) };
      },
      async treeSha() {
        return await runGit(input.worktreePath, ["rev-parse", "HEAD^{tree}"]);
      },
      async diffFromRef(ref) {
        const target = ref ?? input.baseCommitSha;
        return await runGit(input.worktreePath, ["diff", target]);
      },
      async changedPathsSinceBase() {
        const out = await runGit(input.worktreePath, ["diff", "--name-only", input.baseCommitSha]);
        const untracked = await runGit(input.worktreePath, ["ls-files", "--others", "--exclude-standard"]);
        return [...new Set([...out.split(/\r?\n/), ...untracked.split(/\r?\n/)].filter(Boolean))];
      },
    },
    reader: {
      async readFile(requestedPath, range) {
        const result = fileReader.readFile(requestedPath, range ?? undefined);
        const abs = path.resolve(input.worktreePath, result.relativePath);
        if (fs.existsSync(abs)) {
          readCache.note(input.attemptId, result.relativePath, fs.readFileSync(abs, "utf8"));
        }
        const text = result.lines.map((l) => `${String(l.lineNumber).padStart(4, "0")}: ${l.text}`).join("\n");
        return makeToolBody({
          ok: true,
          summary: `read ${result.relativePath} (${String(result.lines.length)} lines)`,
          output: text,
        });
      },
      async listFiles(glob) {
        const result = fileReader.listFiles(glob);
        return makeToolBody({
          ok: true,
          summary: `list ${glob} (${String(result.files.length)} files)`,
          output: result.files.join("\n"),
        });
      },
      async grepFiles(pattern, glob) {
        const result = fileReader.grepFiles(pattern, glob ?? undefined);
        const lines = result.matches.map((m) => `${m.file}:${String(m.line)}: ${m.text}`);
        return makeToolBody({
          ok: true,
          summary: `grep ${pattern} (${String(result.matches.length)} matches)`,
          output: lines.join("\n"),
        });
      },
    },
    edits: {
      availableTools: (relPath) => editDispatcher.availableTools(relPath),
      applyPatch: async (patchText) => ({
        filesWritten: [...(await editDispatcher.applyPatch(patchText)).filesWritten],
      }),
      strReplace: async (relPath, oldText, newText) => ({
        filesWritten: [...(await editDispatcher.strReplace(relPath, oldText, newText)).filesWritten],
      }),
      searchReplace: async (blocks) => ({
        filesWritten: [...(await editDispatcher.searchReplace(blocks)).filesWritten],
      }),
      writeNewFile: async (relPath, content) => ({
        filesWritten: [...(await editDispatcher.writeNewFile(relPath, content)).filesWritten],
      }),
      replaceLines: async (relPath, start, end, text, rangeHash) => ({
        filesWritten: [...(await editDispatcher.replaceLines(relPath, start, end, text, rangeHash)).filesWritten],
      }),
      deleteFile: async (relPath) => ({ filesWritten: [...(await editDispatcher.deleteFile(relPath)).filesDeleted] }),
      renameFile: async (from, to) => {
        const moved = await editDispatcher.renameFile(from, to);
        return { filesWritten: [...moved.filesDeleted, ...moved.filesWritten] };
      },
    },
    runner: {
      async run(command) {
        if (input.runRefused !== undefined) {
          return makeToolBody({ ok: false, summary: "refused", output: input.runRefused });
        }
        const res = await input.sandboxEngine.executeSandboxedCommand({
          attemptId: input.attemptId,
          projectId: input.featureId,
          command,
          worktreePath: input.worktreePath,
          timeoutMs: 120_000,
          priority: "worker",
        });
        if (res.artifactId.length > 0 && input.sandboxArtifacts) {
          let output = "";
          try {
            output = (await input.sandboxArtifacts.readRaw(res.artifactId)).toString("utf8");
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return makeToolBody({
              ok: false,
              summary: "artifact_unreadable",
              output: message,
              artifactId: res.artifactId,
            });
          }
          return makeToolBody({
            ok: res.exitCode === 0 && !res.timedOut,
            summary:
              res.guardBlock === undefined
                ? `exit ${String(res.exitCode)}`
                : "not run: EF's sandbox blocked it. This is not a fault in the code; do not change code for it",
            output,
            artifactId: res.artifactId,
          });
        }
        return makeToolBody({
          ok: res.exitCode === 0 && !res.timedOut,
          summary: `exit ${String(res.exitCode)}`,
          output: "",
          artifactId: res.artifactId.length > 0 ? res.artifactId : null,
        });
      },
    },
    readLog: {
      async readLog(artifactId) {
        if (!input.sandboxArtifacts || !artifactId) {
          return makeToolBody({ ok: false, summary: "artifact_unavailable", output: "" });
        }
        try {
          const text = (await input.sandboxArtifacts.readRaw(artifactId)).toString("utf8");
          const bounded = text.length > 32_000 ? `${text.slice(0, 32_000)}\n... [truncated]` : text;
          return makeToolBody({ ok: true, summary: `read_log ${artifactId}`, output: bounded, artifactId });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          return makeToolBody({ ok: false, summary: "read_log_error", output: msg, artifactId });
        }
      },
    },
    kb: observeKnowledgePort(input.onKnowledgeCall, { taskId: input.taskId }, {
      async call(name, args) {
        const arg = (key: string) => (typeof args[key] === "string" ? (args[key] as string).trim() : "");
        const numArg = (key: string) => (typeof args[key] === "number" && Number.isFinite(args[key]) ? (args[key] as number) : undefined);
        const kindsArg = Array.isArray(args.kinds)
          ? args.kinds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          : undefined;
        const id = arg("id");
        const query = arg("query") || arg("name") || arg("topic");
        const feature = arg("feature") || undefined;
        const rows = createWorkerKnowledge(input.stateDb, {
          attemptId: input.attemptId,
          defaultFeature: input.featureId,
        }).lookup({
          id,
          query,
          kinds: kindsArg,
          feature,
          offset: numArg("offset"),
          maxChars: numArg("maxChars"),
          toolName: name,
        });
        return makeToolBody({
          ok: true,
          summary: `${name} (${String(rows.length)} records)`,
          output:
            rows.length > 0
              ? JSON.stringify({ tool: name, query: query || id, rows })
              : "No exact match in the knowledge base. Retry kb.search with broader keywords, single terms, or call kb.get_decisions / kb.get_contract / kb.get_schema. Only if no project decision covers a low/medium detail may you call harness.record_assumption.",
        });
      },
    }),
    notes: {
      apply(current, patch) {
        return {
          planSteps: Array.isArray(patch.planSteps)
            ? patch.planSteps.filter((x): x is string => typeof x === "string")
            : current.planSteps,
          doneByMustId: current.doneByMustId,
          openProblems: Array.isArray(patch.openProblems)
            ? patch.openProblems.filter((x): x is string => typeof x === "string")
            : current.openProblems,
          learnedFacts: Array.isArray(patch.learnedFacts)
            ? patch.learnedFacts.filter((x): x is string => typeof x === "string")
            : current.learnedFacts,
        };
      },
    },
    askOwner: {
      async ask(question) {
        fileWorkerNote(input.stateDb, { taskId: input.taskId, subject: question, detail: question, now: Date.now() });
        const related = createWorkerKnowledge(input.stateDb, {
          attemptId: input.attemptId,
          defaultFeature: input.featureId,
        })
          .lookup({ query: question })
          .slice(0, 3);
        return makeToolBody({
          ok: true,
          summary: "question saved for the owner",
          output: [
            "Question saved for the owner (they do not answer mid-attempt). Review any related authoritative records below first. For an unstated low/medium detail, call harness.record_assumption. For a high-impact unknown (auth, billing, security, data deletion), call harness.flag_blocked instead of guessing.",
            ...related.map((record) => `Related record ${record.id} (${record.kind}): ${record.title}. ${record.text}`),
          ].join("\n"),
        });
      },
    },
    recordAssumption: {
      async record(req) {
        const result = recordWorkerAssumption(input.stateDb, {
          taskId: input.taskId,
          attemptId: input.attemptId,
          feature: input.featureId,
          topic: req.topic,
          assumption: req.assumption,
          impact: req.impact,
          kbQuery: req.kbQuery,
          now: Date.now(),
        });
        try {
          input.onAssumptionRecorded?.({
            taskId: input.taskId,
            featureId: input.featureId,
            topic: req.topic,
            assumption: req.assumption,
            impact: req.impact,
            result,
          });
        } catch {
          // Observer must not break worker execution.
        }
        return makeToolBody({
          ok: result.ok,
          summary: result.code,
          output: JSON.stringify(result),
        });
      },
    },
    requestDependency: {
      async request(req) {
        const { grantDependency } = await import("./dependency-grant.js");
        const res = await grantDependency(input, req, recordDependencyRequest);
        return makeToolBody({ ok: res.ok, summary: res.summary, output: res.message });
      },
    },
    flagBlocked: {
      async flag(reason) {
        fileWorkerNote(input.stateDb, { taskId: input.taskId, subject: `Blocked: ${reason}`, detail: reason, now: Date.now() });
        return {
          ...makeToolBody({ ok: true, summary: "flagged blocked", output: "Recorded for the owner." }),
          terminal: { type: "blocked", candidateId: null, reason: reason.trim() || "blocked", question: null, checkId: null },
        };
      },
    },
    disputeTest: {
      async dispute(checkId, counterexample) {
        fileWorkerNote(input.stateDb, {
          taskId: input.taskId,
          subject: `Disputed check ${checkId}`,
          detail: counterexample,
          now: Date.now(),
        });
        return makeToolBody({ ok: true, summary: `disputed ${checkId}`, output: "Recorded. The check still applies to this attempt." });
      },
    },
    submit: {
      async submit(sub) {
        const baselineFingerprints = new Set(
          readBaselineDebt(input.stateDb).map((row) => row.fingerprint),
        );
        // The gate reads what is committed, and nothing commits during an attempt: commit for the check only, then
        // take the commit back so the work stays in the worktree for the coordinator to commit.
        const head = await runGit(input.worktreePath, ["rev-parse", "HEAD"]);
        await runGit(input.worktreePath, ["add", "-A"]);
        const tree = await runGit(input.worktreePath, ["write-tree"]);
        const candidate = await runGit(input.worktreePath, ["commit-tree", tree, "-p", head, "-m", "candidate under check"]);
        await runGit(input.worktreePath, ["reset", "--soft", candidate]);
        let gate: Awaited<ReturnType<typeof runShiftLeftGate>>;
        try {
          gate = await runShiftLeftGate({
            worktree: input.worktreePath,
            baseRef: input.baseCommitSha,
            baselineFingerprints,
            requireCleanWorktree: true,
          });
        } finally {
          await runGit(input.worktreePath, ["reset", "--soft", head]);
        }
        if (!gate.ok) {
          const message = renderShiftLeftFeedback(gate);
          return makeToolBody({
            ok: false,
            summary: message,
            output: message,
            changedFiles: [...sub.changedPaths],
          });
        }
        const missing = remindedOfTest ? null : testReminder(input.worktreePath, input.writeScope, sub.changedPaths);
        if (missing !== null) {
          remindedOfTest = true;
          return makeToolBody({ ok: false, summary: missing, output: missing, changedFiles: [...sub.changedPaths] });
        }
        const own = ownTestToRun(input.worktreePath, input.writeScope);
        if (own !== null) {
          const res = await input.sandboxEngine.executeSandboxedCommand({
            attemptId: input.attemptId,
            projectId: input.featureId,
            command: [process.execPath, TEST_RUNNER, own],
            worktreePath: input.worktreePath,
            timeoutMs: 120_000,
            priority: "worker",
          });
          // Sent back twice. After that the work goes to the plan's checks, and a test that still fails is dropped there.
          if ((res.exitCode !== 0 || res.timedOut) && ++ownTestFailures <= 2) {
            const message = `Your test file ${own} fails, and it would stop the merge. Fix it or the code, or delete the file if the test cannot run here.\n${res.stdoutSummary}\n${res.stderrSummary}`;
            return makeToolBody({ ok: false, summary: message, output: message, changedFiles: [...sub.changedPaths] });
          }
        }
        return makeToolBody({
          ok: true,
          summary: `submitted (${String(sub.changedPaths.length)} files)`,
          output: sub.changedPaths.join("\n"),
          changedFiles: [...sub.changedPaths],
          terminal: {
            type: "submitted",
            candidateId: input.attemptId,
            reason: null,
            question: null,
            checkId: null,
          },
        });
      },
    },
    formatter: {
      async format(paths) {
        return paths;
      },
    },
    pacing: {
      async waitForRateLimit(retryAfterMs) {
        // As long as the provider asked, growing each time it asks again; a longer wait parks the attempt instead.
        rateLimitWaits += 1;
        if (retryAfterMs > MAX_RATE_LIMIT_WAIT_MS || rateLimitWaits > MAX_RATE_LIMIT_WAITS) return false;
        const waitMs = Math.max(retryAfterMs, 1_000 * 2 ** rateLimitWaits);
        input.onRateLimitWait?.(waitMs);
        const sleep = input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
        for (let left = waitMs; left > 0 && !input.shouldStop?.(); left -= 1_000) await sleep(Math.min(left, 1_000));
        return true;
      },
    },
    clock: { now },
  });

  return loop.runAttempt(input.attemptId);
}
