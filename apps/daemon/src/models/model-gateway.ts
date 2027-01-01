import { RUNTIME_LIMITS } from "../config/runtime-limits.js";
import { sweepAnswerFoldersOnce } from "../connections/cli-answer-folders.js";
import { ANTIGRAVITY_OFF, isAntigravityAccepted } from "../connections/cli-antigravity-policy.js";
import { runStopSignal } from "../pipeline/run-stop.js";
import crypto from "node:crypto";
import type { TelemetryDb } from "@ef-harness/db";
import type {
  DiscoveryPromptModels,
  ModelCompletionRequest,
  ModelProtocolAdapter as DiscoveryModelProtocolAdapter,
} from "@ef-harness/discovery";
import { promptVersionId } from "@ef-harness/shared-contracts";
import { describeError } from "../diagnostics/describe-error.js";
import { ROLE_PROMPT_ENTRIES } from "../prompts/role-prompts.js";
import {
  ApiKeyGlobalDbConnections,
  apiKeys,
  type ApiKeyProviderId,
} from "@ef-harness/providers";
import {
  GATEWAY_ROLES,
  USAGE_RECEIPT_SCHEMA,
  UsageReceiptLedger,
  extractFencedJson,
  type GatewayRole,
  type UsageReceiptInput,
} from "@ef-harness/shared-contracts";
import {
  AnthropicMessagesAdapter,
  OpenAIResponsesAdapter,
  GeminiApiAdapter,
  OpenAICompatibleChatAdapter,
  createLocalSecretRedactor,
  emptyTokenUsage,
  estimateOutputTokens,
  mergeTokenUsage,
  normalizeModelProfile,
  type AdapterCallOptions,
  type ConversationMessage,
  type ModelProfile,
  type ModelProtocolAdapter as WorkerModelProtocolAdapter,
  type ModelRoute,
  type ModelTurnRequest,
  type ProtocolFamily,
  type ReasoningEffort,
  type SecretRedactorPort,
  type StreamEvent,
  type TokenUsage,
  type ToolDefinition,
} from "@ef-harness/worker-loop";
import { buildCacheDiagnostics, type CacheDiagnostics } from "./cache-diagnostics.js";
import { cacheLifetimeMs, cachePolicyFor, defaultLineageKey } from "./cache-policy.js";
import {
  layerHashes,
  layoutFromLegacy,
  layoutToTurn,
  prefixHash,
  stableMessageCount,
  type PromptLayout,
} from "./prompt-layout.js";
import { ProjectSnapshotEpochs, snapshotRevisionOf, type SnapshotInput } from "./snapshot-epoch.js";
import { ModelSessions } from "./model-session.js";
import { TokenLedger, promptTokensOf, type TokenRow } from "./token-ledger.js";
import type { ModelSessionStore } from "./model-session-store.js";
import { FlightRecorder } from "../diagnostics/flight-recorder.js";
import {
  DEEPSEEK_FLASH_MODEL,
  DEEPSEEK_MAX_OUTPUT_TOKENS,
  isDeepSeekOffPeakUtc,
  OUTPUT_CEILINGS,
  outputCeilingForProvider,
  parseOpenCodeHostModel,
  resolveDeepSeekTaskPolicy,
  taskProfileForDiscoveryPrompt,
  type ParsedHostModelRef,
  type PolicyPressureLevel,
  type TaskProfile,
} from "./task-model-policy.js";
import {
  currentModel,
  isModelNotFound,
  listProviderModels,
  modelOutputLimit,
  priceCall,
  PROVIDER_DEFAULTS,
  substituteModel,
  WEB_SEARCH_MICRO_USD,
} from "./model-catalog.js";
import { WEB_LOOKUP_TOLD_SETTING } from "./web-lookup-settings.js";
import { readWikipedia, type WikipediaReader } from "../pipeline/wikipedia.js";
import { redactChatText, resolveSafeChatUrl, type ChatTransport } from "../chat/send-chat.js";
import {
  THINKING_DELTA_CHAR_FLUSH,
  THINKING_DELTA_INTERVAL_MS,
  inferLiveThinkingStage,
  type LiveActivityEvent,
  type LiveThinkingStage,
} from "../diagnostics/live-activity.js";
import { planningStageOfRole, type PlanningEffortStage } from "./planning-effort-settings.js";
import {
  insertUsageReceipts,
  UsageReceiptTail,
  readUsageReceiptRows,
  readNewestEnabledProviderKey,
  type ConnectionKeyContext,
} from "../connections/usage-and-keys.js";
import { antigravityModelForEffort, CLI_COMMAND_CATALOG, RETIRED_CHATGPT_MODELS, RETIRED_SUBSCRIPTION_MODELS, SUBSCRIPTION_DEFAULT_MODELS, type ReasoningEffortLevel, type SubscriptionCliId } from "../connections/cli-command-catalog.js";
import { runCliTurn, CliTurnError } from "../connections/cli-structured-turn.js";
import {
  NativeOAuthTurnError,
  runGitHubCopilotTurn,
  runLocalRuntimeTurn,
  runOpenAiSiwcTurn,
  type NativeTurnMessage,
} from "../connections/native-oauth-turn.js";
import {
  isSubscriptionCliId,
  readConnectionRouting,
  resolveEffectiveRouteForRole,
  type RouteTarget,
} from "../connections/routing-settings.js";

export const DEFAULT_PROJECT_BUDGET_CAP_MICRO_USD = 10_000_000;
export const DEFAULT_CALL_RESERVATION_MICRO_USD = 1_000;

/**
 * Planning calls whose requests are sent again with the same leading messages: their siblings share the role,
 * the wave pack and the history, so the request says where the volatile tail starts.
 */
export const PLANNING_CACHE_ROLES: ReadonlySet<GatewayRole> = new Set<GatewayRole>([
  "architect",
  "taskAuthor",
  "featurePlanner",
  "discoveryStrongerReviewer",
]);

/** Roles that plan and write the architecture and plan pack. They default to the strong model. */
export const PLANNING_GATEWAY_ROLES: ReadonlySet<GatewayRole> = new Set<GatewayRole>([
  "architect",
  "featurePlanner",
  "taskAuthor",
  "narrativeWriter",
]);

export { GATEWAY_ROLES, type GatewayRole };

const SWITCH_ON_REPEAT_SETTING = "switch_model_on_repeat";

export type ModelGatewayErrorCode =
  | "no_provider_key"
  | "unsupported_provider"
  | "insecure_endpoint"
  | "budget_exhausted"
  | "provider_error"
  | "invalid_json";

/** How long a status call may reuse the provider read from the connections table. */
const PROVIDER_STATUS_TTL_MS = 3_000;

export class ModelGatewayError extends Error {
  readonly code: ModelGatewayErrorCode;

  constructor(message: string, code: ModelGatewayErrorCode) {
    super(message);
    this.name = "ModelGatewayError";
    this.code = code;
  }
}

/** Double the limit a cut-off reply had, within what the provider allows; undefined when there is no more room. */
function roomier(limit: number | undefined, ceiling: number): number | undefined {
  return limit !== undefined && limit < ceiling ? Math.min(ceiling, limit * 2) : undefined;
}

/** The model ended its turn with no answer text. `truncated`: its output limit ran out first. */
export class EmptyReplyError extends ModelGatewayError {
  /** `roomierLimit`: a larger output limit the provider allows, when the reply was cut off and one exists (P6). */
  constructor(
    readonly truncated: boolean,
    message = "The provider returned an empty reply.",
    readonly roomierLimit?: number,
  ) {
    super(message, "provider_error");
  }
}

/** The provider refused the model id itself. `substitute` is a model it does list, when one was found. */
export class ModelUnavailableError extends ModelGatewayError {
  constructor(
    readonly model: string,
    provider: string,
    readonly substitute: string | null,
  ) {
    super(`The model "${model}" is not available on your ${provider} account. Choose another model under System, Connections.`, "provider_error");
    this.name = "ModelUnavailableError";
  }
}

export class BudgetExceededError extends ModelGatewayError {
  readonly spentMicroUsd: number;
  readonly reservedMicroUsd: number;
  readonly capMicroUsd: number;

  constructor(spentMicroUsd: number, reservedMicroUsd: number, capMicroUsd: number) {
    super(
      `Spending cap reached: $${(spentMicroUsd / 1_000_000).toFixed(2)} of $${(capMicroUsd / 1_000_000).toFixed(2)} used on this project. Raise the cap to continue.`,
      "budget_exhausted",
    );
    this.name = "BudgetExceededError";
    this.spentMicroUsd = spentMicroUsd;
    this.reservedMicroUsd = reservedMicroUsd;
    this.capMicroUsd = capMicroUsd;
  }
}

export interface ProviderCredentialsOverride {
  readonly provider: ApiKeyProviderId;
  readonly apiKey: string;
  readonly customBaseUrl?: string | null;
}

export interface ModelRoutingSummary {
  readonly activeProvider: ApiKeyProviderId | null;
  readonly configured: boolean;
  readonly roles: Readonly<Record<GatewayRole, string>>;
  readonly spentMicroUsd: number;
  readonly reservedMicroUsd: number;
  readonly capMicroUsd: number;
  readonly routes: Readonly<Record<string, { readonly kind: string; readonly id: string; readonly model: string }>>;
}

function partFields(input: Pick<GatewayTurnInput, "part" | "attempt">): Record<string, number> {
  return {
    ...(input.part ? { partIndex: input.part.index, partTotal: input.part.total } : {}),
    ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
  };
}

export interface GatewayTurnInput {
  /**
   * A prompt layout built by the caller (model sessions do this). When set, `systemPrompt`,
   * `stageGuide`, `zone2` and `messages` are ignored and derived from the layout.
   *
   * Every other call is laid out by the gateway into the same four tiers (see prompt-layout.ts):
   * the EF preamble, then the project snapshot if asked for, then `systemPrompt` and `stageGuide`
   * as the first message, then `messages` (everything before the last one is history, the last
   * one is the volatile part). Every call records its prefix and tier hashes on the receipt.
   */
  readonly layout?: PromptLayout;
  /** The role text. Defaults to the role's own prompt. Sent in the role message, not as a system block. */
  readonly systemPrompt?: string;
  /** The stage guide: output format and any instruction that is the same on every call of this stage. */
  readonly stageGuide?: string;
  /** Old name of `stageGuide`. It used to be system block 2; the project snapshot owns that block now. */
  readonly zone2?: string;
  /** Text identical for every project and role (a shared pack). Part of the global tier. */
  readonly globalPack?: string;
  /**
   * Settled project facts to put in the project tier. "project" asks the gateway's own source
   * (`resolveProjectSnapshot`). Later changes are appended as deltas, not rewritten into the snapshot.
   * Leave it out for independent checks (entailment, critic, final audit) that must not see it.
   */
  readonly snapshot?: "project" | { readonly revision?: string; readonly body: unknown };
  /** The conversation this call belongs to (its snapshot deltas are tracked per conversation). Defaults to the role. */
  readonly conversation?: string;
  readonly messages: readonly ConversationMessage[];
  readonly tools?: readonly ToolDefinition[];
  /** Searches the provider may run itself, at most this many. Only where `webSearchAvailable` says so. */
  readonly webSearch?: number;
  readonly responseSchema?: Readonly<Record<string, unknown>>;
  readonly expectJson?: boolean;
  readonly allowUnparsedJson?: boolean;
  readonly maxOutputTokens?: number;
  /**
   * A primer call (see ModelSession.primeCache): it stores the shared prefix and sends no message. It is recorded
   * under the ledger stage `cachePrimer`, is not retried for an empty reply, and is never sent on a non-API route.
   */
  readonly cachePrimer?: boolean;
  readonly temperature?: number;
  readonly taskId?: string;
  readonly feature?: string;
  readonly reserveMicroUsd?: number;
  readonly taskProfile?: TaskProfile;
  readonly reasoningEffort?: ReasoningEffort;
  readonly signal?: AbortSignal;
  /** Present when a caller already classified the turn. Otherwise inferred from `taskProfile.kind`. */
  readonly stage?: LiveThinkingStage;
  readonly activityLabel?: string;
  /** "Part 2 of 5", when the work is split and the caller knows how many parts there are. Shown, never sent to the model. */
  readonly part?: { readonly index: number; readonly total: number };
  /** Which try at this answer this is, from 1. Shown, never sent to the model. */
  readonly attempt?: number;
  /** `id@version` of the prompt this call sends. Defaults to the role's own prompt entry. */
  readonly promptVersion?: string;
  /**
   * Groups related calls (a session, its forks, one wave of workers) so a provider that routes by
   * cache key sends them to the same cache. Defaults to `<projectId>:<role>`.
   */
  readonly lineageKey?: string;
}

export interface GatewayTurnResult {
  readonly role: GatewayRole;
  readonly provider: ApiKeyProviderId;
  readonly model: string;
  readonly text: string;
  readonly parsed?: Record<string, unknown>;
  /** The pages the provider's own search returned, when the call searched. */
  readonly searchResults?: readonly { readonly url: string; readonly title: string; readonly citedText?: string }[];
  readonly usage: TokenUsage;
  readonly costMicroUsd: number;
  readonly finishReason?: string;
  readonly elapsedMs?: number;
  /** Hash of the cache-stable prefix when the call used a {@link PromptLayout}. */
  readonly prefixHash?: string;
  /** The prompt version this call was made with, so an output can be traced to a prompt text. */
  readonly promptVersion?: string;
}

export interface GatewayRoleAdapter extends DiscoveryModelProtocolAdapter, WorkerModelProtocolAdapter {
  readonly role: GatewayRole;
  completeTurn(input: GatewayTurnInput): Promise<GatewayTurnResult>;
  completeJson(input: Omit<GatewayTurnInput, "expectJson">): Promise<GatewayTurnResult & { readonly parsed: Record<string, unknown> }>;
}

export interface HostModelRequest {
  readonly role: GatewayRole;
  readonly providerID: string;
  readonly modelID: string;
  readonly layout: PromptLayout;
  readonly lineageKey?: string;
  readonly maxOutputTokens?: number;
  readonly temperature?: number;
  readonly expectJson?: boolean;
  readonly responseSchema?: Record<string, unknown>;
  readonly reasoningEffort?: ReasoningEffort;
}

export interface HostModelResponse {
  readonly text: string;
  readonly reasoning?: string;
  readonly finishReason?: string;
  readonly sessionId?: string;
  readonly tokens?: {
    readonly input?: number;
    readonly output?: number;
    readonly reasoning?: number;
    readonly cacheRead?: number;
    readonly cacheWrite?: number;
  };
  readonly costMicroUsd?: number;
  readonly costUsd?: number;
}

export interface HostModelBridge {
  hasHost?(capability?: string): boolean;
  requestModel(
    payload: HostModelRequest,
    options?: { readonly signal?: AbortSignal; readonly timeoutMs?: number },
  ): Promise<HostModelResponse>;
}

/**
 * Adapter that routes `opencode:<providerID>/<modelID>` calls through a connected host
 * (OpenCode plugin hidden-session gateway) over the reverse channel (Fusion H5).
 */
export interface TurnPicture {
  readonly mimeType: string;
  readonly base64: string;
}

/** The input with the pictures on its newest user message, or the same input when there is nothing to add. */
function withPictures(input: GatewayTurnInput, pictures: readonly TurnPicture[]): GatewayTurnInput {
  const at = input.messages.map((message) => message.role).lastIndexOf("user");
  if (pictures.length === 0 || at < 0) return input;
  return { ...input, messages: input.messages.map((message, index) => (index === at ? { ...message, images: pictures } : message)) };
}

function withNote(input: GatewayTurnInput, note: string): GatewayTurnInput {
  return { ...input, messages: [...input.messages, { role: "user", text: note }] };
}

export class HostModelAdapter {
  constructor(private readonly bridge: HostModelBridge) {}

  isAvailable(): boolean {
    return this.bridge.hasHost ? this.bridge.hasHost("models") : true;
  }

  complete(
    payload: HostModelRequest,
    options?: { readonly signal?: AbortSignal; readonly timeoutMs?: number },
  ): Promise<HostModelResponse> {
    if (!this.isAvailable()) {
      throw new ModelGatewayError(
        `No connected model engine available for ${payload.providerID}/${payload.modelID}.`,
        "provider_error",
      );
    }
    return this.bridge.requestModel(payload, options);
  }
}

export interface ModelGatewayOptions {
  readonly connectionsCtx?: ConnectionKeyContext;
  readonly telemetry?: TelemetryDb;
  readonly resolveTelemetry?: () => TelemetryDb | undefined;
  readonly projectId?: string;
  readonly resolveProjectId?: () => string | undefined;
  /**
   * The project's settled facts as plain data (for example `{ decisions: { criterion: value } }`),
   * or undefined when there are none yet. Read on each call that asks for `snapshot: "project"`.
   */
  readonly resolveProjectSnapshot?: () => unknown;
  readonly feature?: string;
  readonly taskId?: string;
  readonly budgetCapMicroUsd?: number;
  readonly baseUrl?: string;
  readonly transport?: ChatTransport;
  readonly fetchImpl?: typeof fetch;
  readonly providerOverride?: ProviderCredentialsOverride;
  readonly overrideAdapters?: Partial<Record<GatewayRole, DiscoveryModelProtocolAdapter>>;
  readonly roleModels?: Partial<Record<GatewayRole, string>>;
  /** Per-role model overrides read from the connection settings store at call time. Absent: ignored. */
  readonly roleModelSettings?: () => Partial<Record<GatewayRole, string>> | undefined;
  /** The thinking level chosen per planning stage on the EF composer (read on every call). */
  readonly planningEffortSettings?: () => Partial<Record<PlanningEffortStage, ReasoningEffort>> | undefined;
  /** The person's web look-up switch, read on every call. Left out means on. */
  readonly webLookUpSetting?: () => boolean;
  readonly now?: () => number;
  readonly onActivity?: (event: LiveActivityEvent, opts?: { readonly ephemeral?: boolean }) => void;
  readonly onUsageRecorded?: (projectId: string) => void;
  readonly onLog?: (level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void;
  readonly flightRecorder?: FlightRecorder;
  readonly hostBridge?: HostModelBridge;
}

interface ProviderResolved {
  readonly provider: ApiKeyProviderId;
  readonly apiKey: string;
  readonly customBaseUrl: string | null;
}

/** Light calls take the provider's cheap model, planning and review its strong one. */
function rolesFor({ strong, cheap }: { readonly strong: string; readonly cheap: string }): Readonly<Record<GatewayRole, string>> {
  return {
    discoveryPrimary: cheap,
    discoveryStrongerReviewer: strong,
    planner: strong,
    worker: cheap,
    architect: strong,
    featurePlanner: strong,
    taskAuthor: strong,
    narrativeWriter: strong,
  };
}

const DEFAULT_ROLE_MODELS: Readonly<Record<ApiKeyProviderId, Readonly<Record<GatewayRole, string>>>> = {
  deepseek: {
    discoveryPrimary: DEEPSEEK_FLASH_MODEL,
    discoveryStrongerReviewer: DEEPSEEK_FLASH_MODEL,
    planner: DEEPSEEK_FLASH_MODEL,
    worker: DEEPSEEK_FLASH_MODEL,
    architect: DEEPSEEK_FLASH_MODEL,
    featurePlanner: DEEPSEEK_FLASH_MODEL,
    taskAuthor: DEEPSEEK_FLASH_MODEL,
    narrativeWriter: DEEPSEEK_FLASH_MODEL,
  },
  openai: rolesFor(PROVIDER_DEFAULTS.openai),
  openrouter: rolesFor(PROVIDER_DEFAULTS.openrouter),
  anthropic: rolesFor(PROVIDER_DEFAULTS.anthropic),
  gemini: rolesFor(PROVIDER_DEFAULTS.gemini),
  custom: {
    discoveryPrimary: "custom-model",
    discoveryStrongerReviewer: "custom-model",
    planner: "custom-model",
    worker: "custom-model",
    architect: "custom-model",
    featurePlanner: "custom-model",
    taskAuthor: "custom-model",
    narrativeWriter: "custom-model",
  },
};

const DEFAULT_PROVIDER_BASE_URLS: Readonly<Record<Exclude<ApiKeyProviderId, "custom">, string>> = {
  deepseek: "https://api.deepseek.com/chat/completions",
  openai: "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  anthropic: "https://api.anthropic.com",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
};

export const GATEWAY_PRICE_TABLE_VERSION = "2026.12-model-catalog";

/**
 * Rates above are DeepSeek's PEAK prices. Off-peak is exactly half of each component
 * (published: flash 0.003/0.15/0.60, v4-pro 0.022/0.66/1.98 USD per 1M tokens).
 */
export const DEEPSEEK_OFF_PEAK_FACTOR_DEN = 2n;

/** True during DeepSeek's peak windows (Mon-Fri 01:00-04:00 and 06:00-10:00 UTC). Holidays are ignored. */
export function isDeepSeekPeak(date: Date): boolean {
  return !isDeepSeekOffPeakUtc(date.getTime());
}

const ROLE_SYSTEM_PROMPTS: Readonly<Record<GatewayRole, string>> = {
  discoveryPrimary: ROLE_PROMPT_ENTRIES.discoveryPrimary.text,
  discoveryStrongerReviewer: ROLE_PROMPT_ENTRIES.discoveryStrongerReviewer.text,
  planner: ROLE_PROMPT_ENTRIES.planner.text,
  worker: ROLE_PROMPT_ENTRIES.worker.text,
  architect: ROLE_PROMPT_ENTRIES.architect.text,
  featurePlanner: ROLE_PROMPT_ENTRIES.featurePlanner.text,
  taskAuthor: ROLE_PROMPT_ENTRIES.taskAuthor.text,
  narrativeWriter: ROLE_PROMPT_ENTRIES.narrativeWriter.text,
};

const BODY_CAP = 500_000;

export function defaultRoleModelsForProvider(
  provider: ApiKeyProviderId,
): Readonly<Record<GatewayRole, string>> {
  return { ...DEFAULT_ROLE_MODELS[provider] };
}

/**
 * Strips `<think>...</think>` reasoning blocks and unwraps a single markdown JSON code fence
 * without ever exposing raw reasoning content as JSON.
 */
export function stripReasoningAndFences(rawText: string): string {
  let cleaned = rawText.replace(/<think>[\s\S]*?<\/think>/gi, "");
  const unclosedThink = cleaned.search(/<think>/i);
  if (unclosedThink >= 0) {
    cleaned = cleaned.slice(0, unclosedThink);
  }
  cleaned = cleaned.trim();
  const fences = [...cleaned.matchAll(/```([^\r\n]*)\r?\n([\s\S]*?)```/g)];
  if (fences.length === 1) {
    const match = fences[0];
    const lang = (match?.[1] ?? "").trim().toLowerCase();
    if (lang === "" || lang === "json") {
      return (match?.[2] ?? "").trim();
    }
  }
  return cleaned;
}

/**
 * Strips reasoning markers/fences and parses a single closed JSON object.
 */
export function extractClosedJsonOutput(rawText: string): Record<string, unknown> {
  const cleaned = stripReasoningAndFences(rawText);
  if (cleaned.length === 0) {
    throw new ModelGatewayError("The provider returned an empty JSON payload.", "invalid_json");
  }
  try {
    return extractFencedJson(cleaned);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "invalid JSON object";
    throw new ModelGatewayError(`Model output was not a single valid JSON object: ${detail}`, "invalid_json");
  }
}

/**
 * Anthropic charges 1.25x the input price to write a 5-minute cache entry and 2x for the 1-hour
 * one. The price table holds the 5-minute rate, so 1-hour writes are scaled by 2 / 1.25 = 1.6.
 */
function billableCacheWriteTokens(provider: string, written: number, ttl: string | undefined): number {
  return provider === "anthropic" && ttl === "1h" ? Math.ceil(written * 1.6) : written;
}

export function estimateRecordedCostMicroUsd(
  estimator: apiKeys.VersionedPriceTableEstimator,
  provider: string,
  model: string,
  usage: Pick<TokenUsage, "inputTokens" | "outputTokens" | "cacheReadInputTokens" | "cacheCreationInputTokens" | "reasoningTokens" | "webSearchRequests">,
  timestampMs: number,
  options?: { readonly cacheTtl?: string },
): number {
  const cacheWrites = billableCacheWriteTokens(provider, usage.cacheCreationInputTokens, options?.cacheTtl);
  const priced = priceCall(provider, model, { ...usage, cacheCreationInputTokens: cacheWrites }, timestampMs);
  let cost = priced.costMicroUsd;
  if (priced.unknownModel) {
    // A model the catalog does not list may still have a price from the signed provider policy.
    const anthropic = provider === "anthropic";
    const listed = estimator.estimate({
      modelId: model,
      inputTokens: BigInt(anthropic ? usage.inputTokens : Math.max(0, usage.inputTokens - usage.cacheReadInputTokens)),
      outputTokens: BigInt(anthropic ? usage.outputTokens : Math.max(0, usage.outputTokens - usage.reasoningTokens)),
      cachedReadTokens: BigInt(usage.cacheReadInputTokens),
      cacheWriteTokens: BigInt(cacheWrites),
      reasoningTokens: BigInt(usage.reasoningTokens),
    });
    if (listed.pricingStatus !== "unpriced_unknown_model" && listed.costMicroUsd > 0n) cost = Number(listed.costMicroUsd);
  }
  // The catalog holds peak rates; every DeepSeek model is half price off-peak.
  if (provider === "deepseek" && !isDeepSeekPeak(new Date(timestampMs))) {
    return Math.round(cost / Number(DEEPSEEK_OFF_PEAK_FACTOR_DEN));
  }
  return cost + (usage.webSearchRequests ?? 0) * WEB_SEARCH_MICRO_USD;
}

/**
 * Rewrites estimated DeepSeek receipts that were stored with an older price table.
 * Raw token columns stay as the provider reported them. Only cost and the price-table
 * version change. Already-repriced rows are left alone.
 */
export function repriceStaleDeepSeekReceipts(telemetry: TelemetryDb): number {
  const estimator = new apiKeys.VersionedPriceTableEstimator();
  estimator.applyPolicyUpdate({
    priceTableVersion: GATEWAY_PRICE_TABLE_VERSION,
    models: [],
    mode: "upsert",
  });
  const update = telemetry.writer.prepare("UPDATE telemetry SET data = ? WHERE id = ?");
  let updated = 0;
  let afterId = 0;
  for (;;) {
    const page = telemetry.readPage({ limit: 500, afterId });
    if (page.length === 0) break;
    for (const record of page) {
      const next = repriceDeepSeekReceiptJson(record.data, estimator);
      if (next === null) continue;
      update.run([next, record.id]);
      updated += 1;
    }
    const last = page[page.length - 1];
    if (!last || page.length < 500) break;
    afterId = last.id;
  }
  return updated;
}

function repriceDeepSeekReceiptJson(data: unknown, estimator: apiKeys.VersionedPriceTableEstimator): string | null {
  if (!data || typeof data !== "object") return null;
  const envelope = data as { schema?: unknown; receipt?: Record<string, unknown> };
  if (envelope.schema !== USAGE_RECEIPT_SCHEMA || !envelope.receipt || typeof envelope.receipt !== "object") return null;
  const receipt = envelope.receipt;
  const provider = typeof receipt.provider === "string" ? receipt.provider : "";
  const connection = typeof receipt.connection === "string" ? receipt.connection : "";
  if (provider !== "deepseek" && connection !== "deepseek") return null;
  if (receipt.pricingSource !== "estimated") return null;
  if (receipt.priceTableVersion === GATEWAY_PRICE_TABLE_VERSION) return null;
  const model = typeof receipt.model === "string" ? receipt.model : "";
  const timestamp = typeof receipt.timestamp === "number" ? receipt.timestamp : 0;
  const numberField = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
  let costMicroUsd: number;
  try {
    costMicroUsd = estimateRecordedCostMicroUsd(
      estimator,
      "deepseek",
      model,
      {
        inputTokens: numberField(receipt.inputTokens),
        outputTokens: numberField(receipt.outputTokens),
        cacheReadInputTokens: numberField(receipt.cachedTokens),
        cacheCreationInputTokens: 0,
        reasoningTokens: numberField(receipt.reasoningTokens),
      },
      timestamp,
    );
  } catch {
    // A receipt the estimator cannot price keeps its recorded cost: the caller treats null as "unchanged".
    return null;
  }
  return JSON.stringify({
    ...envelope,
    receipt: { ...receipt, costMicroUsd, priceTableVersion: GATEWAY_PRICE_TABLE_VERSION },
  });
}

export class ModelGateway {
  /** Set by the daemon: true once today's spending limit is used up, so planning and chat stop paying too. */
  dailyLimitReached: (() => boolean) | null = null;
  private readonly callProgressListeners = new Set<() => void>();

  /**
   * Calls `listener` on every model activity event and every finished call, whichever stage or role made it. A stage
   * watchdog subscribes for the length of its stage, so a stage that is making model calls is never judged stalled just
   * because its own hooks stayed quiet. Returns the unsubscribe function.
   */
  onCallProgress(listener: () => void): () => void {
    this.callProgressListeners.add(listener);
    return () => {
      this.callProgressListeners.delete(listener);
    };
  }

  private notifyCallProgress(): void {
    for (const listener of this.callProgressListeners) {
      try {
        listener();
      } catch {
        // A watchdog listener must never break a model call.
      }
    }
  }

  private readonly connectionsCtx: ConnectionKeyContext | undefined;
  private readonly telemetry: TelemetryDb | undefined;
  private readonly resolveTelemetry: (() => TelemetryDb | undefined) | undefined;
  private readonly projectId: string;
  private readonly resolveProjectId: (() => string | undefined) | undefined;
  private readonly defaultFeature: string;
  private readonly defaultTaskId: string;
  private capMicroUsd: number;
  private readonly explicitBaseUrl: string | undefined;
  private readonly transport: ChatTransport | undefined;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly providerOverride: ProviderCredentialsOverride | undefined;
  private readonly overrideAdapters: Partial<Record<GatewayRole, DiscoveryModelProtocolAdapter>>;
  private readonly roleModelsOverride: Partial<Record<GatewayRole, string>>;
  private readonly roleModelSettings: (() => Partial<Record<GatewayRole, string>> | undefined) | undefined;
  private readonly planningEffortSettings: (() => Partial<Record<PlanningEffortStage, ReasoningEffort>> | undefined) | undefined;
  private readonly webLookUpSetting: (() => boolean) | undefined;
  private readonly webLookUpTold = new Set<string>();
  private readonly now: () => number;
  private readonly resolveProjectSnapshot: (() => unknown) | undefined;
  private turnPictures: readonly TurnPicture[] = [];

  /** The pictures of the message being answered. An empty list ends it. */
  setTurnPictures(pictures: readonly TurnPicture[]): void {
    this.turnPictures = pictures;
  }
  private readonly snapshotEpochs = new ProjectSnapshotEpochs();
  private readonly onActivity: ModelGatewayOptions["onActivity"];
  private readonly onUsageRecorded: ((projectId: string) => void) | undefined;
  private readonly onLog: ((level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void) | undefined;
  private readonly flightRecorder: FlightRecorder | undefined;
  private readonly hostAdapter: HostModelAdapter | undefined;
  private readonly estimator: apiKeys.VersionedPriceTableEstimator;
  private readonly memoryLedger = new UsageReceiptLedger();
  /** The persisted ledger, kept in memory and topped up with new rows only (see ledgerNow). */
  private spendTail: { readonly tail: UsageReceiptTail; readonly ledger: UsageReceiptLedger } | undefined;
  private providerSeen: { readonly at: number; readonly provider: ApiKeyProviderId | null } | undefined;
  /** Per-stage and per-feature token and cache numbers for this process. */
  readonly tokenLedger = new TokenLedger();
  private readonly activeAbortControllers = new Set<AbortController>();
  private pressureLevel: PolicyPressureLevel = "GREEN";
  /** Models a provider refused in this process, and what to use instead. */
  private readonly substitutes = new Map<string, string>();

  /** The id to send: a retired or refused one is swapped for its replacement. */
  private usableModel(provider: string, model: string): string {
    return this.substitutes.get(`${provider}:${model}`) ?? currentModel(provider, model);
  }
  private reservedMicroUsd = 0;

  constructor(options: ModelGatewayOptions = {}) {
    this.connectionsCtx = options.connectionsCtx;
    this.telemetry = options.telemetry;
    this.resolveTelemetry = options.resolveTelemetry;
    this.projectId = options.projectId ?? "m1";
    this.resolveProjectId = options.resolveProjectId;
    this.defaultFeature = options.feature ?? "model-gateway";
    this.defaultTaskId = options.taskId ?? "task-gateway";
    this.capMicroUsd = options.budgetCapMicroUsd ?? DEFAULT_PROJECT_BUDGET_CAP_MICRO_USD;
    this.explicitBaseUrl = options.baseUrl;
    this.transport = options.transport;
    this.fetchImpl = options.fetchImpl;
    this.providerOverride = options.providerOverride;
    this.overrideAdapters = options.overrideAdapters ?? {};
    this.roleModelsOverride = options.roleModels ?? {};
    this.roleModelSettings = options.roleModelSettings;
    this.planningEffortSettings = options.planningEffortSettings;
    this.webLookUpSetting = options.webLookUpSetting;
    this.now = options.now ?? Date.now;
    this.resolveProjectSnapshot = options.resolveProjectSnapshot;
    this.onActivity = options.onActivity;
    this.onUsageRecorded = options.onUsageRecorded;
    this.onLog = options.onLog;
    this.flightRecorder = options.flightRecorder;
    this.hostAdapter = options.hostBridge ? new HostModelAdapter(options.hostBridge) : undefined;
    this.estimator = new apiKeys.VersionedPriceTableEstimator();
    this.estimator.applyPolicyUpdate({
      priceTableVersion: GATEWAY_PRICE_TABLE_VERSION,
      models: [],
      mode: "upsert",
    });
  }

  setPressureLevel(level: PolicyPressureLevel): void {
    this.pressureLevel = level;
  }

  abortAllInFlight(reason = "Session reset"): void {
    for (const controller of this.activeAbortControllers) {
      try {
        controller.abort(new Error(reason));
      } catch {
        // Ignore already-aborted controllers.
      }
    }
    this.activeAbortControllers.clear();
  }

  async discoveryModels(): Promise<DiscoveryPromptModels> {
    if (!this.overrideAdapters.discoveryPrimary || !this.overrideAdapters.discoveryStrongerReviewer) {
      const configured = this.resolveConfiguredRouteForRole("discoveryPrimary");
      // Refused here, before a message is read: otherwise the chat says the model gave no usable answer.
      if (configured?.kind === "cli" && configured.id === "antigravity" && !isAntigravityAccepted(this.connectionsCtx?.broker)) {
        throw new ModelGatewayError(ANTIGRAVITY_OFF, "unsupported_provider");
      }
      // A model of the app chosen for this role needs no provider key: the app answers, as in every other stage.
      const override = this.roleModelsOverride.discoveryPrimary ?? this.settingsRoleModel("discoveryPrimary");
      const byApp = !configured && (this.hostAdapter?.isAvailable() ?? false) && parseOpenCodeHostModel(override) !== null;
      if (!byApp && (!configured || configured.kind === "api")) {
        await this.resolveCredentials(
          configured?.kind === "api" ? (configured.id as ApiKeyProviderId) : undefined,
        );
      }
    }
    return {
      primary: this.adapterForRole("discoveryPrimary"),
      strongerReviewer: this.adapterForRole("discoveryStrongerReviewer"),
      onValidationFailure: (event) => {
        this.onLog?.("warn", "discovery prompt schema validation failed", {
          projectId: this.activeProjectId(),
          promptId: event.promptId,
          role: event.role,
          attempt: event.attempt,
          issueCount: event.issues.length,
          samplePaths: event.issues.slice(0, 6).map((i) => `${i.path}: ${i.message}`),
        });
      },
    };
  }

  /**
   * Whether a call for this role can use the provider's own web search: with an Anthropic or OpenAI API key, the
   * two paths here that send the search and read the pages it returned. Gemini is left out: its terms allow no
   * stored links (docs/plans/PRODUCT-PLAN-STAGE.md section 7).
   */
  async webSearchAvailable(role: GatewayRole): Promise<boolean> {
    if (this.overrideAdapters[role] || this.webLookUpSwitchedOff()) return false;
    const route = this.resolveConfiguredRouteForRole(role);
    if (route ? route.kind !== "api" : parseOpenCodeHostModel(this.roleModelsOverride[role] ?? this.settingsRoleModel(role)) !== null) return false;
    try {
      const { provider } = await this.resolveCredentials(route ? (route.id as ApiKeyProviderId) : undefined);
      return provider === "anthropic" || provider === "openai";
    } catch {
      return false;
    }
  }

  webLookUpSwitchedOff(): boolean {
    return this.webLookUpSetting?.() === false;
  }

  /** EF's own reading of Wikipedia, for a provider without web search. Tests never reach outside. */
  wikipediaReader(role: GatewayRole): WikipediaReader | null {
    return this.overrideAdapters[role] || process.env.NODE_ENV === "test" ? null : readWikipedia;
  }

  /** True only the first time for each place looked in, so the activity feed can say once that it happens. */
  takeFirstWebLookUp(place: "provider" | "wikipedia" = "provider"): boolean {
    const broker = this.connectionsCtx?.broker;
    const key = place === "provider" ? WEB_LOOKUP_TOLD_SETTING : `${WEB_LOOKUP_TOLD_SETTING}_wikipedia`;
    if (this.webLookUpTold.has(key) || broker?.getSetting(key) === "true") return false;
    this.webLookUpTold.add(key);
    broker?.setSetting(key, "true");
    return true;
  }

  adapterForRole(role: GatewayRole): GatewayRoleAdapter {
    const activeProvider = this.detectActiveProvider();
    const protocol = protocolForProvider(activeProvider ?? "openai");

    return {
      role,
      protocol,
      adapterName: `ModelGatewayAdapter(${role})`,
      complete: (request: ModelCompletionRequest) => this.completeDiscoveryRole(role, request),
      stream: (request: ModelTurnRequest, options?: AdapterCallOptions) =>
        this.streamRoleTurn(role, request, options),
      completeTurn: (input: GatewayTurnInput) => this.completeRoleTurn(role, input),
      completeJson: async (input: Omit<GatewayTurnInput, "expectJson">) => {
        const result = await this.completeRoleTurn(role, { ...input, expectJson: true });
        if (!result.parsed) {
          throw new ModelGatewayError("Model output was not a valid JSON object.", "invalid_json");
        }
        return { ...result, parsed: result.parsed };
      },
    };
  }

  private async completeDiscoveryRole(
    role: GatewayRole,
    request: ModelCompletionRequest,
  ): Promise<{ readonly text: string }> {
    const override = this.overrideAdapters[role];
    if (override) {
      const reservation = this.reserveBudget();
      try {
        const response = await override.complete(request);
        const cleaned = stripReasoningAndFences(response.text);
        const provider = this.detectActiveProvider() ?? "custom";
        const model = this.modelForRole(provider, role);
        const inputTokens = estimateOutputTokens(request.prompt);
        const outputTokens = estimateOutputTokens(cleaned);
        const costMicroUsd = this.estimateCostMicroUsd(provider, model, {
          ...emptyTokenUsage(),
          inputTokens,
          outputTokens,
          totalTokens: inputTokens + outputTokens,
        });
        this.recordReceipt({
          role,
          provider,
          model,
          inputTokens,
          outputTokens,
          cachedTokens: 0,
          reasoningTokens: 0,
          costMicroUsd,
          pricingSource: "estimated",
        });
        return { text: cleaned };
      } finally {
        this.releaseReservation(reservation);
      }
    }

    const parts = request.promptParts;
    const result = await this.completeRoleTurn(role, {
      systemPrompt: ROLE_SYSTEM_PROMPTS[role],
      // The prompt's own instruction is the same on every call of that prompt, so it goes ahead of the
      // transcript with the format guide (cached across turns). Without a split, it stays in `prompt`.
      stageGuide: [
        "Return exactly one valid JSON object matching the closed schema in <instruction>. Do not include reasoning, prose, or markdown fences.",
        // The envelope already places <instruction> at the start of the stable bytes. Do not send it twice.
        ...(parts?.instruction && !parts.stable.startsWith("<instruction>") ? [parts.instruction] : []),
      ].join("\n\n"),
      snapshot: "project",
      conversation: "discovery",
      // Stable transcript first, volatile data and repair notes last. Empty parts are left out.
      messages: parts
        ? [parts.stable, parts.volatile].filter((text) => text.length > 0).map((text) => ({ role: "user" as const, text }))
        : [{ role: "user", text: request.prompt }],
      expectJson: true,
      allowUnparsedJson: true,
      feature: `discovery:${request.promptId}`,
      stage: "discovery",
      activityLabel: request.promptId,
      taskProfile: taskProfileForDiscoveryPrompt(request.promptId, role === "discoveryStrongerReviewer" ? 1 : 0),
    });
    const cleaned = stripReasoningAndFences(result.text);
    if (cleaned.length === 0) {
      throw new ModelGatewayError("The provider returned an empty structured response.", "provider_error");
    }
    return { text: cleaned };
  }

  private async *streamRoleTurn(
    role: GatewayRole,
    request: ModelTurnRequest,
    options?: AdapterCallOptions,
  ): AsyncIterable<StreamEvent> {
    const reservation = this.reserveBudget();
    let usedProvider: string | undefined;
    let redactor = options?.redactor ?? createLocalSecretRedactor();
    try {
      const roleOverride = this.roleModelsOverride[role] ?? this.settingsRoleModel(role);
      const hostModel = parseOpenCodeHostModel(request.model) ?? parseOpenCodeHostModel(roleOverride);
      if (hostModel) {
        if (!this.hostAdapter) {
          throw new ModelGatewayError(
            `No engine bridge configured for ${hostModel.raw}.`,
            "unsupported_provider",
          );
        }
        const layout = layoutFromLegacy({
          role: request.prefix.zone1,
          stageGuide: request.prefix.zone2,
          messages: request.messages,
        });
        const response = await this.hostAdapter.complete(
          {
            role,
            providerID: hostModel.providerID,
            modelID: hostModel.modelID,
            layout,
            ...(request.cache?.lineageKey !== undefined ? { lineageKey: request.cache.lineageKey } : {}),
            ...(request.maxOutputTokens !== undefined ? { maxOutputTokens: request.maxOutputTokens } : {}),
            ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
            ...(request.expectJson ? { expectJson: true } : {}),
            ...(request.responseSchema ? { responseSchema: request.responseSchema } : {}),
            ...(request.reasoningEffort !== undefined ? { reasoningEffort: request.reasoningEffort } : {}),
          },
          { ...(options?.signal ? { signal: options.signal } : {}) },
        );
        if (response.reasoning && response.reasoning.length > 0) {
          yield { type: "reasoning_delta", text: response.reasoning };
        }
        if (response.text.length > 0) {
          yield { type: "text_delta", text: response.text };
        }
        const usage = normalizeHostUsage(response, request.messages.map((m) => m.text).join("\n"));
        const costMicroUsd = resolveHostCostMicroUsd(
          response,
          () => this.estimateCostMicroUsd(hostModel.providerID, hostModel.modelID, usage, request.cache?.ttl),
        );
        yield { type: "usage", usage: { ...usage, costMicroUsd } };
        yield { type: "stop", stopReason: normalizeHostStopReason(response.finishReason) };
        this.recordReceipt({
          role,
          provider: toGatewayProvider(hostModel.providerID),
          model: hostModel.raw,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cachedTokens: usage.cacheReadInputTokens,
          cacheWriteTokens: usage.cacheCreationInputTokens,
          promptTokens: promptTokensOf(hostModel.providerID, usage),
          ...(request.cache?.ttl !== undefined ? { cacheTtl: request.cache.ttl } : {}),
          ...(request.cache?.lineageKey !== undefined ? { lineageKey: request.cache.lineageKey } : {}),
          reasoningTokens: usage.reasoningTokens,
          costMicroUsd,
          pricingSource: hasReportedHostCost(response) ? "provider_reported" : "estimated",
        });
        return;
      }
      const configuredRoute = this.resolveConfiguredRouteForRole(role);
      if (configuredRoute && (configuredRoute.kind === "cli" || configuredRoute.kind === "oauth" || configuredRoute.kind === "local")) {
        const promptVersion = promptVersionId(ROLE_PROMPT_ENTRIES[role]);
        const syntheticInput: GatewayTurnInput = {
          systemPrompt: [request.prefix.zone1, request.prefix.zone2].filter((s) => s.trim().length > 0).join("\n\n"),
          messages: request.messages,
          expectJson: request.expectJson === true,
          ...(request.responseSchema !== undefined ? { responseSchema: request.responseSchema } : {}),
          ...(request.reasoningEffort !== undefined ? { reasoningEffort: request.reasoningEffort } : {}),
          ...(options?.signal ? { signal: options.signal } : {}),
        };
        const result =
          configuredRoute.kind === "cli"
            ? await this.completeRoleTurnViaCli(role, syntheticInput, syntheticInput, configuredRoute, promptVersion, options?.signal ?? new AbortController().signal)
            : await this.completeRoleTurnViaNativeBackend(role, syntheticInput, syntheticInput, configuredRoute, promptVersion, options?.signal ?? new AbortController().signal);
        if (result.text.length > 0) {
          yield { type: "text_delta", text: result.text };
        }
        yield { type: "usage", usage: result.usage };
        yield { type: "stop", stopReason: "end_turn" };
        return;
      }
      const creds = await this.resolveCredentials(
        configuredRoute?.kind === "api" ? (configuredRoute.id as ApiKeyProviderId) : undefined,
      );
      redactor = options?.redactor ?? createLocalSecretRedactor();
      redactor.registerVaultSecret(creds.apiKey, "provider_api_key");
      usedProvider = creds.provider;

      const protocolFamily = protocolForProvider(creds.provider);
      const route = routeForProvider(creds.provider);
      const model = this.usableModel(
        creds.provider,
        configuredRoute?.kind === "api" && configuredRoute.model.trim().length > 0 && configuredRoute.model !== "default"
          ? configuredRoute.model.trim()
          : request.model.trim().length > 0
            ? request.model
            : this.modelForRole(creds.provider, role),
      );
      const baseUrl = this.resolveEndpointBaseUrl(creds, options?.baseUrl);
      const adapter = createWorkerAdapter(protocolFamily);

      const safeProfile = normalizeModelProfile({
        ...request.profile,
        id: model,
        provider: creds.provider,
        routeConstraints: {
          ...request.profile.routeConstraints,
          protocol: protocolFamily,
          allowedRoutes: [route],
        },
      });
      const safeRequest: ModelTurnRequest = {
        ...request,
        model,
        profile: safeProfile,
        route,
        ...(request.reasoningEffort === undefined && creds.provider === "deepseek"
          ? { reasoningEffort: this.chosenEffort(role) ?? defaultEffortForRole(role) }
          : {}),
      };
      const callOptions: AdapterCallOptions = {
        ...options,
        baseUrl,
        apiKey: creds.apiKey,
        redactor,
        fetchImpl: this.buildBridgeFetch(protocolFamily, redactor, options?.fetchImpl),
      };

      let collectedText = "";
      let finalUsage: TokenUsage | null = null;
      for await (const event of adapter.stream(safeRequest, callOptions)) {
        if (event.type === "text_delta") collectedText += event.text;
        else if (event.type === "usage") finalUsage = event.usage;
        yield event;
      }
      const resolvedUsage = finalizeTurnUsage(finalUsage, safeRequest, collectedText);
      const costMicroUsd = this.estimateCostMicroUsd(creds.provider, model, resolvedUsage, safeRequest.cache?.ttl);
      this.recordReceipt({
        role,
        provider: creds.provider,
        model,
        inputTokens: resolvedUsage.inputTokens,
        outputTokens: resolvedUsage.outputTokens,
        cachedTokens: resolvedUsage.cacheReadInputTokens,
        cacheWriteTokens: resolvedUsage.cacheCreationInputTokens,
        promptTokens: promptTokensOf(creds.provider, resolvedUsage),
        ...(safeRequest.cache?.ttl !== undefined ? { cacheTtl: safeRequest.cache.ttl } : {}),
        ...(safeRequest.cache?.lineageKey !== undefined ? { lineageKey: safeRequest.cache.lineageKey } : {}),
        reasoningTokens: resolvedUsage.reasoningTokens,
        costMicroUsd,
        pricingSource: resolvedUsage.costMicroUsd !== null ? "provider_reported" : "estimated",
      });
    } catch (error) {
      throw this.sanitizeError(error, redactor, usedProvider);
    } finally {
      this.releaseReservation(reservation);
    }
  }

  /**
   * Offline suites install `overrideAdapters` for a role. Honor that script before resolving a
   * provider key so Layer C and other completeTurn callers stay deterministic without a live model.
   * Production calls with no override still resolve credentials and the task-model policy.
   */
  private async completeRoleTurnFromOverride(
    role: GatewayRole,
    input: GatewayTurnInput,
    scripted: DiscoveryModelProtocolAdapter,
  ): Promise<GatewayTurnResult> {
    const started = this.now();
    const prompt = input.messages.map((message) => message.text).join("\n");
    const response = await scripted.complete({
      role: role === "discoveryPrimary" ? "primary" : "stronger_reviewer",
      promptId: "opening-review@1",
      prompt,
    } as ModelCompletionRequest);
    const cleaned = stripReasoningAndFences(response.text);
    let parsed: Record<string, unknown> | undefined;
    let jsonError = false;
    if ((input.expectJson || input.responseSchema) && cleaned.length > 0) {
      try {
        parsed = extractClosedJsonOutput(cleaned);
      } catch (error) {
        jsonError = true;
        if (!input.allowUnparsedJson) {
          throw new ModelGatewayError(
            error instanceof Error ? error.message : "Model output was not a valid JSON object.",
            "invalid_json",
          );
        }
      }
    }
    const provider = this.detectActiveProvider() ?? "openai";
    const model = this.modelForRole(provider, role);
    const inputTokens = estimateOutputTokens(prompt);
    const outputTokens = estimateOutputTokens(cleaned);
    const usage = {
      ...emptyTokenUsage(),
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
    };
    const costMicroUsd = this.estimateCostMicroUsd(provider, model, usage);
    const empty = cleaned.length === 0;
    this.recordReceipt({
      role,
      provider,
      model,
      inputTokens,
      outputTokens,
      cachedTokens: 0,
      reasoningTokens: 0,
      costMicroUsd,
      pricingSource: "estimated",
      ...(input.taskProfile?.kind ? { taskKind: input.taskProfile.kind } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.feature ? { feature: input.feature } : {}),
      finishReason: "stop",
      contentTokens: outputTokens,
      elapsedMs: Math.max(0, this.now() - started),
      outcome: empty ? "empty_content" : jsonError ? "invalid_json" : "ok",
    });
    if ((empty || jsonError) && (input.expectJson || input.responseSchema) && !input.allowUnparsedJson && !parsed) {
      throw empty ? new EmptyReplyError(false) : new ModelGatewayError("Model output was not a valid JSON object.", "invalid_json");
    }
    return {
      role,
      provider,
      model,
      text: cleaned,
      ...(parsed ? { parsed } : {}),
      usage,
      costMicroUsd,
      finishReason: "stop",
      elapsedMs: Math.max(0, this.now() - started),
    };
  }

  /** Logs `model.stage_tokens` once for a finished stage and returns its row. */
  endStage(stage: string): TokenRow | undefined {
    const row = this.tokenLedger.stage(stage);
    if (row !== undefined) {
      this.onLog?.("info", "model.stage_tokens", {
        projectId: this.activeProjectId(),
        stage,
        calls: row.calls,
        inputTokens: row.inputTokens,
        cacheHitTokens: row.cacheHitTokens,
        cacheMissTokens: row.cacheMissTokens,
        outputTokens: row.outputTokens,
        reasoningTokens: row.reasoningTokens,
        cacheHitRatio: Number(row.cacheHitRatio.toFixed(4)),
        costMicroUsd: row.costMicroUsd,
      });
    }
    return row;
  }

  /** Session factory bound to this gateway: stages open sessions here instead of building them by hand. */
  sessions(store: ModelSessionStore): ModelSessions {
    return new ModelSessions(this, store);
  }

  /** The project's current settled facts as a snapshot, or undefined when there is nothing to send. */
  private currentProjectSnapshot(): SnapshotInput | undefined {
    let body: unknown;
    try {
      body = this.resolveProjectSnapshot?.();
    } catch (error) {
      // A snapshot that cannot be read must not fail the call: it only costs context.
      this.onLog?.("warn", "model.project_snapshot_unavailable", {
        projectId: this.activeProjectId(),
        cause: error instanceof Error ? error.name : "unknown",
      });
      return undefined;
    }
    return body === undefined || body === null ? undefined : { revision: snapshotRevisionOf(body), body };
  }

  /**
   * Lays one call out in the four tiers. A caller's own layout is kept as it is. Otherwise the
   * loose parts become the role message and history, and the project snapshot (when asked for) is
   * resolved through the epochs: the same baseline for every conversation of the project, with each
   * conversation's later changes appended as deltas.
   */
  private layoutForCall(role: GatewayRole, input: GatewayTurnInput, cacheLifetime: number): PromptLayout {
    if (input.layout) return input.layout;
    const stageGuide =
      (input.stageGuide ?? input.zone2)?.trim() ||
      (input.expectJson || input.responseSchema
        ? "Return exactly one valid JSON object matching the schema. Do not include reasoning or markdown fences."
        : "Respond concisely and accurately.");
    const layout = layoutFromLegacy({
      role: input.systemPrompt?.trim() || ROLE_SYSTEM_PROMPTS[role],
      stageGuide,
      messages: input.messages,
      ...(input.globalPack !== undefined ? { globalPack: input.globalPack } : {}),
    });
    if (input.snapshot === undefined) return layout;
    const current: SnapshotInput | undefined =
      input.snapshot === "project"
        ? this.currentProjectSnapshot()
        : { revision: input.snapshot.revision ?? snapshotRevisionOf(input.snapshot.body), body: input.snapshot.body };
    if (current === undefined) return layout;
    const resolution = this.snapshotEpochs.resolve({
      projectId: this.activeProjectId(),
      stream: input.conversation ?? role,
      current,
      historyLength: layout.history.length,
      now: this.now(),
      ttlMs: cacheLifetime,
    });
    if (resolution.rebaselined && resolution.reason !== "first") {
      this.onLog?.("info", "model.snapshot_rebaselined", {
        projectId: this.activeProjectId(),
        role,
        reason: resolution.reason ?? "unknown",
      });
    }
    return { ...layout, snapshot: resolution.snapshot, deltas: resolution.deltas };
  }

  /**
   * One role turn. A model that finishes normally with no answer text is asked once more: DeepSeek sometimes spends the
   * whole reply on reasoning and sends nothing. A reply cut off by the output limit is not repeated. Each try is
   * reserved, metered and logged as its own call.
   */
  /** The verdict on the last answer: no problems means it was accepted. */
  noteAnswerChecked(input: { readonly projectId: string; readonly stage: string; readonly label: string; readonly problems: readonly string[] }): void {
    this.onActivity?.({
      type: "model.answer.checked",
      payload: {
        projectId: input.projectId,
        stage: input.stage,
        label: input.label,
        accepted: input.problems.length === 0,
        problemCount: input.problems.length,
        firstProblems: input.problems.slice(0, 3),
      },
    });
  }

  async completeRoleTurn(role: GatewayRole, rawInput: GatewayTurnInput): Promise<GatewayTurnResult> {
    // Calls about the project (chat, discovery) are shown the pictures of the message being answered.
    const pictured = rawInput.snapshot === "project" ? withPictures(rawInput, this.turnPictures) : rawInput;
    // The CLI, signed-in and local backends send text only: say so rather than drop the picture in silence.
    const textOnly = pictured !== rawInput && ["cli", "oauth", "local"].includes(this.resolveConfiguredRouteForRole(role)?.kind ?? "");
    if (textOnly) {
      rawInput = withNote(rawInput, "[This connection cannot look at pictures, so the attached picture was not shown to you. Tell the person.]");
    } else if (pictured !== rawInput) {
      try {
        return await this.completeRoleTurnOnce(role, pictured);
      } catch (error) {
        // A model that cannot take pictures says so in its own words: answer without them, and say that.
        if (rawInput.signal?.aborted || !(error instanceof Error) || !/image|vision|multimodal|media|inline_?data|unsupported content/i.test(error.message)) throw error;
        this.onLog?.("warn", "model.pictures_refused", { projectId: this.activeProjectId(), role, cause: error.message.slice(0, 200) });
        rawInput = withNote(rawInput, "[This model cannot look at pictures, so the attached picture was not shown to you. Tell the person.]");
      }
    }
    try {
      return await this.completeRoleTurnOnce(role, rawInput);
    } catch (error) {
      if (error instanceof ModelUnavailableError && error.substitute && !rawInput.signal?.aborted) {
        this.onLog?.("warn", "model.substituted", { projectId: this.activeProjectId(), role, from: error.model, to: error.substitute });
        return this.completeRoleTurnOnce(role, rawInput);
      }
      if (!(error instanceof EmptyReplyError) || rawInput.signal?.aborted || rawInput.cachePrimer === true) throw error;
      // A reply that ran out of room would do so again with the same limit: retry only with more.
      if (error.truncated && error.roomierLimit === undefined) throw error;
      this.onLog?.("warn", "model.empty_reply.retry", { projectId: this.activeProjectId(), role, feature: rawInput.feature ?? null, truncated: error.truncated });
      return this.completeRoleTurnOnce(role, error.truncated ? { ...rawInput, maxOutputTokens: error.roomierLimit! } : rawInput);
    }
  }

  private async completeRoleTurnOnce(role: GatewayRole, rawInput: GatewayTurnInput): Promise<GatewayTurnResult> {
    // S3: a stopped planning run makes no further call, and the one in flight is cancelled.
    const stop = runStopSignal();
    stop?.throwIfAborted();
    if (stop) rawInput = { ...rawInput, signal: rawInput.signal ? AbortSignal.any([rawInput.signal, stop]) : stop };
    const promptVersion = rawInput.promptVersion ?? promptVersionId(ROLE_PROMPT_ENTRIES[role]);
    // `input` is what scripted adapters and bookkeeping see: a caller layout is flattened to messages,
    // anything else is passed through unchanged. The tiered layout of those calls is built below,
    // once the provider (and so the cache lifetime) is known.
    const input: GatewayTurnInput = rawInput.layout
      ? { ...rawInput, ...layoutToTurn(rawInput.layout) }
      : rawInput;
    const reservation = this.reserveBudget(input.reserveMicroUsd, (input.webSearch ?? 0) * WEB_SEARCH_MICRO_USD);
    const turnAbort = new AbortController();
    const onCallerAbort = (): void => {
      turnAbort.abort(input.signal?.reason ?? new Error("Aborted"));
    };
    if (input.signal) {
      if (input.signal.aborted) {
        onCallerAbort();
      } else {
        input.signal.addEventListener("abort", onCallerAbort, { once: true });
      }
    }
    this.activeAbortControllers.add(turnAbort);
    let activityUsage = { reasoningTokens: 0, outputTokens: 0 };
    let settleActivity: (
      status: "completed" | "failed",
      usage: { readonly reasoningTokens: number; readonly outputTokens: number },
      error?: unknown,
    ) => void = () => {};
    try {
      const scripted = this.overrideAdapters[role];
      if (scripted) {
        return await this.completeRoleTurnFromOverride(role, input, scripted);
      }
      // Exclusive subscription / CLI / local / API routing from EF Center -> Connections:
      // Only the selected backend for this role (or activeBackend) is used — never silently falls back to
      // another provider or API key unless the user explicitly enabled `allowPaidFallback`.
      const configuredRoute = this.resolveConfiguredRouteForRole(role);
      const allowPaidFallback = readConnectionRouting(this.connectionsCtx?.broker).allowPaidFallback === true;

      // Antigravity answers only once its warning was accepted, and no paid key stands in for that.
      if (configuredRoute?.kind === "cli" && configuredRoute.id === "antigravity" && !isAntigravityAccepted(this.connectionsCtx?.broker)) {
        throw new ModelGatewayError(ANTIGRAVITY_OFF, "unsupported_provider");
      }
      if (configuredRoute && configuredRoute.kind === "cli" && isSubscriptionCliId(configuredRoute.id)) {
        try {
          return await this.completeRoleTurnViaCli(role, rawInput, input, configuredRoute, promptVersion, turnAbort.signal);
        } catch (cliErr) {
          if (!allowPaidFallback) throw cliErr;
          this.onLog?.("warn", "model.paid_fallback.triggered", {
            projectId: this.activeProjectId(),
            role,
            from: `cli:${configuredRoute.id}`,
            error: cliErr instanceof Error ? cliErr.message : String(cliErr),
          });
        }
      } else if (configuredRoute && (configuredRoute.kind === "oauth" || configuredRoute.kind === "local")) {
        try {
          return await this.completeRoleTurnViaNativeBackend(
            role,
            rawInput,
            input,
            configuredRoute,
            promptVersion,
            turnAbort.signal,
          );
        } catch (nativeErr) {
          if (!allowPaidFallback) throw nativeErr;
          this.onLog?.("warn", "model.paid_fallback.triggered", {
            projectId: this.activeProjectId(),
            role,
            from: `${configuredRoute.kind}:${configuredRoute.id}`,
            error: nativeErr instanceof Error ? nativeErr.message : String(nativeErr),
          });
        }
      } else if (!configuredRoute) {
        const roleOverride = this.roleModelsOverride[role] ?? this.settingsRoleModel(role);
        const hostModel = parseOpenCodeHostModel(roleOverride);
        if (hostModel) {
          return await this.completeRoleTurnViaHost(role, rawInput, input, hostModel, promptVersion, turnAbort.signal);
        }
      }

      const roleOverride = this.roleModelsOverride[role] ?? this.settingsRoleModel(role);
      const preferredApiProvider =
        configuredRoute?.kind === "api" ? (configuredRoute.id as ApiKeyProviderId) : undefined;
      const creds = await this.resolveCredentials(preferredApiProvider);
      const redactor = createLocalSecretRedactor();
      redactor.registerVaultSecret(creds.apiKey, "provider_api_key");

      // The look-up is the one call that needs OpenAI's Responses API: Chat Completions takes no search tool.
      const protocolFamily: ProtocolFamily = input.webSearch && creds.provider === "openai" ? "openai_responses" : protocolForProvider(creds.provider);
      const route = routeForProvider(creds.provider);
      const resolvedPolicy =
        input.taskProfile && creds.provider === "deepseek"
          ? resolveDeepSeekTaskPolicy({
              ...input.taskProfile,
              pressureLevel: input.taskProfile.pressureLevel ?? this.pressureLevel,
            })
          : null;
      // Planning roles name their model by role (a session must stay on one model to keep its cache);
      // other roles let the task policy pick between flash and pro.
      const planningRole = PLANNING_GATEWAY_ROLES.has(role);
      const configuredApiModel =
        configuredRoute?.kind === "api" && configuredRoute.model.trim().length > 0 && configuredRoute.model !== "default"
          ? configuredRoute.model.trim()
          : undefined;
      const model = this.usableModel(
        creds.provider,
        configuredApiModel ??
          (roleOverride && roleOverride.trim().length > 0
            ? roleOverride.trim()
            : resolvedPolicy && !planningRole
              ? resolvedPolicy.model
              : this.modelForRole(creds.provider, role)),
      );
      // Planning roles carry their own effort; only a patch repair drops to the policy's low effort.
      const policyEffort =
        planningRole && input.taskProfile?.kind !== "patch_repair" ? undefined : resolvedPolicy?.reasoningEffort;
      const configuredApiEffort =
        configuredRoute?.kind === "api" && configuredRoute.effort
          ? (configuredRoute.effort === "medium" ? "high" : configuredRoute.effort)
          : undefined;
      const baseEffort =
        input.reasoningEffort ??
        (creds.provider === "deepseek" ? this.chosenEffort(role, input.taskProfile?.kind) : undefined) ??
        configuredApiEffort ??
        policyEffort ??
        (creds.provider === "deepseek" ? defaultEffortForRole(role, input.taskProfile?.kind) : undefined);
      const outputCeiling = modelOutputLimit(creds.provider, model, outputCeilingForProvider(creds.provider));
      const kindCeiling = input.taskProfile ? Math.min(OUTPUT_CEILINGS[input.taskProfile.kind], outputCeiling) : undefined;
      const effectiveMaxOutputTokens =
        input.maxOutputTokens ?? kindCeiling ?? (creds.provider === "deepseek" ? DEEPSEEK_MAX_OUTPUT_TOKENS : undefined);
      const baseUrl = this.resolveEndpointBaseUrl(creds);
      const adapter = createWorkerAdapter(protocolFamily);

      const tools = input.tools ?? [];
      const profile = buildProfileForCall({
        model,
        provider: creds.provider,
        protocol: protocolFamily,
        route,
        hasTools: tools.length > 0,
        maxOutputTokens: outputCeiling,
      });

      const cachePolicy = cachePolicyFor({
        provider: creds.provider,
        role,
        projectId: this.activeProjectId(),
        ...(input.lineageKey !== undefined ? { lineageKey: input.lineageKey } : {}),
      });
      const layout = this.layoutForCall(role, rawInput, cacheLifetimeMs(creds.provider, cachePolicy));
      // A caller's own layout is checked for volatile text. A layout the gateway builds from loose
      // parts is not: its parts are caller text and project data, which this guard was never run on.
      const turn = layoutToTurn(layout, { check: rawInput.layout !== undefined });
      const layoutPrefixHash = prefixHash(layout);
      const layoutLayers = layerHashes(layout);
      const stableCount = stableMessageCount(layout);

      const retryDelaysMs = [...RUNTIME_LIMITS.gatewayRetryDelaysMs];
      let reasoningEffort = baseEffort;
      const callStartedAt = this.now();
      let collectedText = "";
      let structuredText = "";
      let finalUsage: TokenUsage | null = null;
      let stopReason: string | undefined;
      let executedRequest: ModelTurnRequest | null = null;
      const callId = crypto.randomUUID();
      const stage = inferLiveThinkingStage(input);
      const projectId = this.activeProjectId();
      let pendingReasoning = "";
      let lastFlushAt = callStartedAt;
      let lastOutputEmitAt = 0;
      let lastOutputChars = 0;
      // The retry attempt the deltas belong to: the plugin keys its verdicts by callId and attempt (a retry reuses the callId).
      let currentAttempt = 0;
      // Carried by every model.thinking.delta of this call (contract 2d): the attempt, and whether the answer is structured JSON
      // (the plugin hides its raw text; outputDelta itself is still sent for resume).
      const structuredCall = input.expectJson === true || input.responseSchema !== undefined;
      const deltaMeta = (): { readonly attempt: number; readonly structured: boolean } => ({ attempt: currentAttempt, structured: structuredCall });
      // Streamed answer text (not reasoning). `outputDelta` carries the redacted chunk produced since the
      // last emit, so a provider without reasoning tokens still shows its draft. `force` skips the throttle
      // so the tail of the answer is never dropped at settle time.
      const noteOutput = (at: number, force = false): void => {
        if (collectedText.length === 0) return;
        if (collectedText.length === lastOutputChars) return;
        if (!force && lastOutputChars > 0 && at - lastOutputEmitAt < 250) return;
        lastOutputEmitAt = at;
        const outputDelta = redactChatText(redactor.redact(collectedText.slice(lastOutputChars)));
        lastOutputChars = collectedText.length;
        emitActivity(
          {
            type: "model.thinking.delta",
            payload: {
              callId,
              ...deltaMeta(),
              projectId,
              stage,
              textDelta: "",
              outputDelta,
              outputChars: collectedText.length,
              elapsedMs: Math.max(0, at - callStartedAt),
            },
          },
          { ephemeral: true },
        );
      };
      let activitySettled = false;
      const emitActivity = (event: LiveActivityEvent, opts?: { readonly ephemeral?: boolean }): void => {
        this.notifyCallProgress();
        try {
          this.onActivity?.(event, opts);
        } catch {
          // A UI listener must never stall or crash a model call.
        }
      };
      const flushReasoning = (at?: number): void => {
        if (pendingReasoning.length === 0) return;
        const stamped = at ?? this.now();
        const textDelta = redactChatText(redactor.redact(pendingReasoning));
        pendingReasoning = "";
        lastFlushAt = stamped;
        if (textDelta.length === 0) return;
        emitActivity(
          {
            type: "model.thinking.delta",
            payload: {
              callId,
              ...deltaMeta(),
              projectId,
              stage,
              textDelta,
              elapsedMs: Math.max(0, stamped - callStartedAt),
            },
          },
          { ephemeral: true },
        );
      };
      const noteReasoning = (text: string): void => {
        if (text.length === 0) return;
        pendingReasoning += text;
        const at = this.now();
        if (pendingReasoning.length >= THINKING_DELTA_CHAR_FLUSH || at - lastFlushAt >= THINKING_DELTA_INTERVAL_MS) {
          flushReasoning(at);
        }
      };
      settleActivity = (status, usage, error) => {
        if (activitySettled) return;
        activitySettled = true;
        flushReasoning();
        noteOutput(this.now(), true);
        const rawMessage = error instanceof Error ? error.message : status === "failed" ? "The model call failed." : "";
        const errorMessage = rawMessage.length > 0 ? redactChatText(redactor.redact(rawMessage)) : "";
        emitActivity({
          type: "model.thinking.completed",
          payload: {
            callId,
            label: input.activityLabel?.trim() || input.feature || role,
            projectId,
            stage,
            role,
            feature: input.feature ?? null,
            model,
            reasoningEffort: reasoningEffort ?? "off",
            elapsedMs: Math.max(0, this.now() - callStartedAt),
            reasoningTokens: Math.max(0, usage.reasoningTokens),
            outputTokens: Math.max(0, usage.outputTokens),
            status,
            ...(errorMessage.length > 0 ? { errorMessage } : {}),
          },
        });
      };
      emitActivity({
        type: "model.thinking.started",
        payload: {
          ...partFields(input),
          callId,
          projectId,
          stage,
          role,
          feature: input.feature ?? null,
          label: input.activityLabel?.trim() || input.feature || role,
          model,
          reasoningEffort: reasoningEffort ?? "off",
          startedAt: callStartedAt,
        },
      });

      const searched: { url: string; title: string; citedText?: string }[] = [];
      for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
        currentAttempt = attempt;
        const requestId = `gw-${role}-${crypto.randomUUID()}`;
        const turnRequest: ModelTurnRequest = {
          model,
          profile,
          route,
          prefix: { zone1: turn.systemPrompt, zone2: turn.zone2 },
          messages: turn.messages,
          tools,
          replayItems: [],
          cache: cachePolicy,
          ...(PLANNING_CACHE_ROLES.has(role) && stableCount < turn.messages.length ? { stableMessageCount: stableCount } : {}),
          reservedOutputTokens: effectiveMaxOutputTokens ?? profile.maxOutputTokens,
          clientRequestId: requestId,
          idempotencyKey: requestId,
          ...(effectiveMaxOutputTokens !== undefined ? { maxOutputTokens: effectiveMaxOutputTokens } : {}),
          ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
          ...(input.responseSchema ? { responseSchema: input.responseSchema } : {}),
          ...(input.expectJson ? { expectJson: true } : {}),
          ...(input.webSearch ? { webSearch: { maxUses: input.webSearch } } : {}),
          ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
        };
        executedRequest = turnRequest;

        const callOptions: AdapterCallOptions = {
          baseUrl,
          apiKey: creds.apiKey,
          redactor,
          idleTimeoutMs: protectedMaxIdle(input.taskProfile, reasoningEffort),
          signal: turnAbort.signal,
          fetchImpl: this.buildBridgeFetch(
            protocolFamily,
            redactor,
            this.fetchImpl,
            protectedMaxIdle(input.taskProfile, reasoningEffort),
          ),
        };

        searched.length = 0;
        collectedText = "";
        lastOutputChars = 0;
        structuredText = "";
        finalUsage = null;
        try {
          for await (const event of adapter.stream(turnRequest, callOptions)) {
            if (event.type === "text_delta") {
              collectedText += event.text;
              noteOutput(this.now());
            } else if (event.type === "reasoning_delta") {
              noteReasoning(event.text);
            } else if (event.type === "search_result") {
              searched.push({ url: event.url, title: event.title, ...(event.citedText ? { citedText: event.citedText } : {}) });
            } else if (event.type === "structured_output") {
              structuredText = event.jsonText;
            } else if (event.type === "usage") {
              finalUsage = event.usage;
              activityUsage = {
                reasoningTokens: event.usage.reasoningTokens,
                outputTokens: event.usage.outputTokens,
              };
            } else if (event.type === "stop") {
              stopReason = event.stopReason;
            } else if (event.type === "error") {
              throw event.error;
            }
          }
          break;
        } catch (error) {
          const canRetry =
            attempt < retryDelaysMs.length &&
            !turnAbort.signal.aborted &&
            isRetryableGatewayStreamError(error);
          if (!canRetry) {
            if (isModelNotFound(error)) throw await this.modelUnavailable(creds, model);
            throw this.sanitizeError(error, redactor, creds.provider);
          }
          const isTimeoutDrop = isStreamDropOrTimeoutError(error);
          const protectMaxReasoning =
            input.taskProfile?.kind === "architecture" ||
            input.taskProfile?.kind === "planning" ||
            input.taskProfile?.kind === "final_audit" ||
            input.taskProfile?.criticality === "critical";
          const nextEffort =
            isTimeoutDrop && reasoningEffort === "max" && !protectMaxReasoning
              ? ("high" as const)
              : reasoningEffort;
          this.onLog?.("warn", "model gateway retrying transient failure", {
            projectId: this.activeProjectId(),
            role,
            model,
            attempt: attempt + 1,
            previousEffort: reasoningEffort ?? "none",
            nextEffort: nextEffort ?? "none",
            cause: error instanceof Error ? error.message : "unknown",
          });
          reasoningEffort = nextEffort;
          const waitMs = Math.min(5_000, retryDelaysMs[attempt] ?? 2_000);
          await delayWithAbort(waitMs, turnAbort.signal);
        }
      }

      flushReasoning();
      const activeRequest = executedRequest!;
      const rawText = collectedText.length > 0 ? collectedText : structuredText;
      const rawOutput = rawText.trim();
      const whitespaceOnly = rawText.length > 0 && rawOutput.length === 0;
      this.flightRecorder?.noteModelReply(this.activeProjectId(), model, rawOutput);
      const cleanedText =
        input.expectJson || input.responseSchema ? stripReasoningAndFences(rawOutput) : rawOutput;
      const resolvedUsage = finalizeTurnUsage(finalUsage, activeRequest, rawOutput);
      const costMicroUsd = this.estimateCostMicroUsd(creds.provider, model, resolvedUsage, cachePolicy.ttl);
      const contentTokens = Math.max(0, resolvedUsage.outputTokens - resolvedUsage.reasoningTokens);
      const elapsedMs = Math.max(0, this.now() - callStartedAt);
      const truncated =
        !whitespaceOnly &&
        (stopReason === "max_tokens" ||
          (effectiveMaxOutputTokens !== undefined && resolvedUsage.outputTokens >= effectiveMaxOutputTokens));
      activityUsage = {
        reasoningTokens: resolvedUsage.reasoningTokens,
        outputTokens: resolvedUsage.outputTokens,
      };

      let parsed: Record<string, unknown> | undefined;
      let jsonError: string | undefined;
      if (cleanedText.length > 0 && (input.expectJson || input.responseSchema)) {
        try {
          parsed = extractClosedJsonOutput(cleanedText);
        } catch (error) {
          jsonError = error instanceof Error ? error.message : String(error);
          parsed = undefined;
        }
      }

      const empty = cleanedText.length === 0;
      const outcome = empty ? "empty_content" : truncated ? "truncated" : jsonError ? "invalid_json" : "ok";
      this.recordReceipt({
        role,
        provider: creds.provider,
        model,
        inputTokens: resolvedUsage.inputTokens,
        outputTokens: resolvedUsage.outputTokens,
        cachedTokens: resolvedUsage.cacheReadInputTokens,
        cacheWriteTokens: resolvedUsage.cacheCreationInputTokens,
        promptTokens: promptTokensOf(creds.provider, resolvedUsage),
        cacheTtl: cachePolicy.ttl ?? "default",
        lineageKey: cachePolicy.lineageKey ?? "",
        ...(layoutLayers ?? {}),
        reasoningTokens: resolvedUsage.reasoningTokens,
        costMicroUsd,
        pricingSource: resolvedUsage.costMicroUsd !== null ? "provider_reported" : "estimated",
        ...(input.taskProfile?.kind ? { taskKind: input.taskProfile.kind } : {}),
        ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ...(input.feature ? { feature: input.feature } : {}),
        finishReason: stopReason ?? "unknown",
        contentTokens,
        maxOutputTokens: effectiveMaxOutputTokens ?? null,
        elapsedMs,
        outcome,
        ...(input.cachePrimer === true ? { stage: "cachePrimer" } : input.stage !== undefined ? { stage: input.stage } : {}),
        ...(layoutPrefixHash ? { prefixHash: layoutPrefixHash } : {}),
        promptVersion,
      });

      if (stopReason === "max_tokens" && input.maxOutputTokens === undefined && input.taskProfile) {
        this.onLog?.("warn", "model.output_ceiling_hit", {
          projectId,
          role,
          feature: input.feature ?? null,
          kind: input.taskProfile.kind,
          ceiling: effectiveMaxOutputTokens ?? null,
        });
      }
      if (truncated) {
        this.onLog?.("warn", "model.output_truncated", {
          projectId,
          role,
          feature: input.feature ?? null,
          model,
          reasoningEffort: reasoningEffort ?? null,
          maxOutputTokens: effectiveMaxOutputTokens ?? null,
          outputTokens: resolvedUsage.outputTokens,
          reasoningTokens: resolvedUsage.reasoningTokens,
          contentTokens,
        });
      }

      if (empty || jsonError) {
        const message = empty ? "The provider returned an empty reply." : (jsonError ?? "invalid JSON");
        const failurePacketPath = this.flightRecorder?.writeFailurePacket({
          projectId,
          stage: input.taskProfile?.kind ?? role,
          role,
          ...(input.feature ? { featureId: input.feature } : {}),
          model,
          ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
          maxOutputTokens: effectiveMaxOutputTokens ?? null,
          ...(stopReason ? { finishReason: stopReason } : {}),
          elapsedMs,
          usage: {
            inputTokens: resolvedUsage.inputTokens,
            outputTokens: resolvedUsage.outputTokens,
            reasoningTokens: resolvedUsage.reasoningTokens,
            contentTokens,
          },
          inputStats: {
            promptChars: turn.messages.reduce((sum, message) => sum + message.text.length, 0),
            systemChars: turn.systemPrompt.length + turn.zone2.length,
          },
          errorCode: empty ? "empty_content" : "invalid_json",
          errorMessage: message,
          ...(parsed ? { parsedTopLevelKeys: Object.keys(parsed) } : {}),
          rawOutput,
        }) ?? null;
        this.onLog?.("error", "model.structured_output_failed", {
          projectId,
          role,
          feature: input.feature ?? null,
          model,
          finishReason: stopReason ?? "unknown",
          outputTokens: resolvedUsage.outputTokens,
          reasoningTokens: resolvedUsage.reasoningTokens,
          contentTokens,
          failurePacketPath,
          message,
        });
        if (empty || !input.allowUnparsedJson) {
          throw empty
            ? new EmptyReplyError(
                truncated,
                whitespaceOnly ? "The provider returned only whitespace." : undefined,
                truncated ? roomier(effectiveMaxOutputTokens, outputCeiling) : undefined,
              )
            : new ModelGatewayError(message, "invalid_json");
        }
      }

      settleActivity("completed", activityUsage);
      return {
        role,
        provider: creds.provider,
        model,
        text: cleanedText,
        ...(parsed ? { parsed } : {}),
        ...(searched.length > 0 ? { searchResults: searched } : {}),
        usage: resolvedUsage,
        costMicroUsd,
        finishReason: stopReason ?? "unknown",
        elapsedMs,
        ...(layoutPrefixHash ? { prefixHash: layoutPrefixHash } : {}),
        promptVersion,
      };
    } catch (error) {
      settleActivity("failed", activityUsage, error);
      throw error;
    } finally {
      this.activeAbortControllers.delete(turnAbort);
      input.signal?.removeEventListener("abort", onCallerAbort);
      this.releaseReservation(reservation);
    }
  }
  private async completeRoleTurnViaHost(
    role: GatewayRole,
    rawInput: GatewayTurnInput,
    input: GatewayTurnInput,
    hostModel: ParsedHostModelRef,
    promptVersion: string,
    signal: AbortSignal,
  ): Promise<GatewayTurnResult> {
    if (!this.hostAdapter) {
      throw new ModelGatewayError(
        `No engine bridge configured for ${hostModel.raw}.`,
        "unsupported_provider",
      );
    }
    const cachePolicy = cachePolicyFor({
      provider: hostModel.providerID,
      role,
      projectId: this.activeProjectId(),
      ...(input.lineageKey !== undefined ? { lineageKey: input.lineageKey } : {}),
    });
    const layout = this.layoutForCall(role, rawInput, cacheLifetimeMs(hostModel.providerID, cachePolicy));
    const turn = layoutToTurn(layout, { check: rawInput.layout !== undefined });
    const layoutPrefixHash = prefixHash(layout);
    const layoutLayers = layerHashes(layout);
    const outputCeiling = outputCeilingForProvider(hostModel.providerID);
    const kindCeiling = input.taskProfile ? Math.min(OUTPUT_CEILINGS[input.taskProfile.kind], outputCeiling) : undefined;
    const effectiveMaxOutputTokens = input.maxOutputTokens ?? kindCeiling;
    const callStartedAt = this.now();
    const callId = crypto.randomUUID();
    const stage = inferLiveThinkingStage(input);
    const projectId = this.activeProjectId();

    try {
      this.onActivity?.({
        type: "model.thinking.started",
        payload: {
          ...partFields(input),
          callId,
          projectId,
          stage,
          role,
          feature: input.feature ?? null,
          label: input.activityLabel?.trim() || input.feature || role,
          model: hostModel.raw,
          reasoningEffort: input.reasoningEffort ?? "off",
          startedAt: callStartedAt,
        },
      });
    } catch {
      // Ignore activity listener errors.
    }

    let response: HostModelResponse;
    try {
      response = await this.hostAdapter.complete(
        {
          role,
          providerID: hostModel.providerID,
          modelID: hostModel.modelID,
          layout,
          ...(cachePolicy.lineageKey !== undefined ? { lineageKey: cachePolicy.lineageKey } : {}),
          ...(effectiveMaxOutputTokens !== undefined ? { maxOutputTokens: effectiveMaxOutputTokens } : {}),
          ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
          ...(input.expectJson ? { expectJson: true } : {}),
          ...(input.responseSchema ? { responseSchema: input.responseSchema } : {}),
          ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
        },
        { signal },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      try {
        this.onActivity?.({
          type: "model.thinking.completed",
          payload: {
            callId,
            label: input.activityLabel?.trim() || input.feature || role,
            projectId,
            stage,
            role,
            feature: input.feature ?? null,
            model: hostModel.raw,
            reasoningEffort: input.reasoningEffort ?? "off",
            elapsedMs: Math.max(0, this.now() - callStartedAt),
            reasoningTokens: 0,
            outputTokens: 0,
            status: "failed",
            errorMessage: message,
          },
        });
      } catch {
        // Ignore activity listener errors.
      }
      if (error instanceof ModelGatewayError) throw error;
      throw new ModelGatewayError(message, "provider_error");
    }

    const rawOutput = response.text.trim();
    this.flightRecorder?.noteModelReply(this.activeProjectId(), `${hostModel.providerID}/${hostModel.modelID}`, rawOutput);
    const cleanedText =
      input.expectJson || input.responseSchema ? stripReasoningAndFences(rawOutput) : rawOutput;
    const resolvedUsage = normalizeHostUsage(
      response,
      turn.messages.map((m) => m.text).join("\n"),
    );
    const costMicroUsd = resolveHostCostMicroUsd(
      response,
      () => this.estimateCostMicroUsd(hostModel.providerID, hostModel.modelID, resolvedUsage, cachePolicy.ttl),
    );
    const contentTokens = Math.max(0, resolvedUsage.outputTokens - resolvedUsage.reasoningTokens);
    const elapsedMs = Math.max(0, this.now() - callStartedAt);
    const stopReason = response.finishReason ?? "end_turn";

    let parsed: Record<string, unknown> | undefined;
    let jsonError: string | undefined;
    if (cleanedText.length > 0 && (input.expectJson || input.responseSchema)) {
      try {
        parsed = extractClosedJsonOutput(cleanedText);
      } catch (error) {
        jsonError = error instanceof Error ? error.message : String(error);
        parsed = undefined;
      }
    }

    const empty = cleanedText.length === 0;
    const outcome = empty ? "empty_content" : jsonError ? "invalid_json" : "ok";
    this.recordReceipt({
      role,
      provider: toGatewayProvider(hostModel.providerID),
      model: hostModel.raw,
      inputTokens: resolvedUsage.inputTokens,
      outputTokens: resolvedUsage.outputTokens,
      cachedTokens: resolvedUsage.cacheReadInputTokens,
      cacheWriteTokens: resolvedUsage.cacheCreationInputTokens,
      promptTokens: promptTokensOf(hostModel.providerID, resolvedUsage),
      cacheTtl: cachePolicy.ttl ?? "default",
      lineageKey: cachePolicy.lineageKey ?? "",
      ...(layoutLayers ?? {}),
      reasoningTokens: resolvedUsage.reasoningTokens,
      costMicroUsd,
      pricingSource: hasReportedHostCost(response) ? "provider_reported" : "estimated",
      ...(input.taskProfile?.kind ? { taskKind: input.taskProfile.kind } : {}),
      ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.feature ? { feature: input.feature } : {}),
      finishReason: stopReason,
      contentTokens,
      maxOutputTokens: effectiveMaxOutputTokens ?? null,
      elapsedMs,
      outcome,
      ...(input.stage !== undefined ? { stage: input.stage } : {}),
      ...(layoutPrefixHash ? { prefixHash: layoutPrefixHash } : {}),
      promptVersion,
    });

    if (empty || jsonError) {
      const message = empty ? "The host model returned an empty reply." : (jsonError ?? "invalid JSON");
      if (empty) {
        const cut = stopReason === "max_tokens" || (effectiveMaxOutputTokens !== undefined && resolvedUsage.outputTokens >= effectiveMaxOutputTokens);
        throw new EmptyReplyError(cut, message, roomier(effectiveMaxOutputTokens, outputCeiling));
      }
      if (!input.allowUnparsedJson) throw new ModelGatewayError(message, "invalid_json");
    }

    try {
      this.onActivity?.({
        type: "model.thinking.completed",
        payload: {
          callId,
          label: input.activityLabel?.trim() || input.feature || role,
          projectId,
          stage,
          role,
          feature: input.feature ?? null,
          model: hostModel.raw,
          reasoningEffort: input.reasoningEffort ?? "off",
          elapsedMs,
          reasoningTokens: resolvedUsage.reasoningTokens,
          outputTokens: resolvedUsage.outputTokens,
          status: "completed",
        },
      });
    } catch {
      // Ignore activity listener errors.
    }

    return {
      role,
      provider: toGatewayProvider(hostModel.providerID),
      model: hostModel.raw,
      text: cleanedText,
      ...(parsed ? { parsed } : {}),
      usage: { ...resolvedUsage, costMicroUsd },
      costMicroUsd,
      finishReason: stopReason,
      elapsedMs,
      ...(layoutPrefixHash ? { prefixHash: layoutPrefixHash } : {}),
      promptVersion,
    };
  }

  /**
   * Per-role cache report for the active project, built from the persisted receipts so it is the same
   * after a restart. Returns undefined when no telemetry database is attached (in-memory runs).
   */
  cacheDiagnostics(): CacheDiagnostics | undefined {
    const telemetry = this.activeTelemetry();
    if (!telemetry) return undefined;
    const projectId = this.activeProjectId();
    return buildCacheDiagnostics(
      readUsageReceiptRows(telemetry, { project: projectId }),
      (provider, model, usage, timestampMs, cacheTtl) =>
        estimateRecordedCostMicroUsd(this.estimator, provider, model, usage, timestampMs, {
          ...(cacheTtl !== undefined ? { cacheTtl } : {}),
        }),
      projectId,
    );
  }

  spentMicroUsd(): number {
    const projectId = this.activeProjectId();
    const ledger = this.ledgerNow();
    let total = 0;
    for (const aggregate of ledger.apiAggregates()) {
      if (aggregate.axis === "project" && aggregate.key === projectId) {
        total += aggregate.microUsd;
      }
    }
    return total;
  }

  /** The usage ledger, read once and then topped up with only the rows written since. A new telemetry database starts a new ledger. */
  private ledgerNow(): UsageReceiptLedger {
    const telemetry = this.activeTelemetry();
    if (!telemetry) return this.memoryLedger;
    if (this.spendTail?.tail.telemetry !== telemetry) {
      this.spendTail = { tail: new UsageReceiptTail(telemetry), ledger: new UsageReceiptLedger() };
    }
    const fresh = this.spendTail.tail.readNew();
    if (fresh.length > 0) this.spendTail.ledger.insert(fresh);
    return this.spendTail.ledger;
  }

  /** Sets the project budget cap (`budget.setCap`); the caller has already refused values at or below zero. */
  setBudgetCapMicroUsd(next: number): void {
    this.capMicroUsd = next;
  }

  remainingBudgetMicroUsd(): number {
    return Math.max(0, this.capMicroUsd - this.spentMicroUsd() - this.reservedMicroUsd);
  }

  /** A connection used for the planning roles for the current run only (P3, "change model"). */
  private runRoute: RouteTarget | null = null;

  useRunRoute(route: RouteTarget | null): void {
    this.runRoute = route;
  }

  /** Another connection the user has set up, different from the one this role uses now; null when there is none. */
  otherConfiguredRoute(role: GatewayRole): RouteTarget | null {
    const broker = this.connectionsCtx?.broker;
    if (!broker) return null;
    const routing = readConnectionRouting(broker);
    const active = this.detectActiveProvider();
    const current = this.resolveConfiguredRouteForRole(role) ?? (active ? { kind: "api" as const, id: active, model: "default" } : null);
    let keys: RouteTarget[] = [];
    try {
      keys = new ApiKeyGlobalDbConnections(this.connectionsCtx!.profileDir, broker)
        .list()
        .filter((row) => row.enabled)
        .map((row) => ({ kind: "api" as const, id: row.provider, model: "default", effort: "high" as const }));
    } catch (error) {
      this.onLog?.("warn", "model-gateway.other_route.failed", describeError(error));
    }
    const candidates = [routing.activeBackend, ...Object.values(routing.roleRoutes), ...keys];
    return (
      candidates.find(
        (route): route is RouteTarget =>
          !!route &&
          !(current && route.kind === current.kind && route.id === current.id && (route.model === current.model || route.model === "default")),
      ) ?? null
    );
  }

  /** The person's answer to "may EF switch to another model after the same failure twice?" (decision 2), remembered. */
  switchOnRepeatAllowed(): boolean {
    return this.connectionsCtx?.broker.getSetting(SWITCH_ON_REPEAT_SETTING) === "true";
  }

  allowSwitchOnRepeat(allowed: boolean): void {
    this.connectionsCtx?.broker.setSetting(SWITCH_ON_REPEAT_SETTING, allowed ? "true" : "false");
  }

  /** Whether a primer may be sent for `role`: only on a per-token API route, never a subscription, CLI or local server. */
  canPrimeCache(role: GatewayRole): boolean {
    return this.resolveConfiguredRouteForRole(role)?.kind === "api";
  }

  private resolveConfiguredRouteForRole(role: GatewayRole): RouteTarget | null {
    if (this.runRoute && PLANNING_GATEWAY_ROLES.has(role)) return this.runRoute;
    const broker = this.connectionsCtx?.broker;
    if (!broker) return null;
    return resolveEffectiveRouteForRole(broker, role);
  }

  private async completeRoleTurnViaNativeBackend(
    role: GatewayRole,
    rawInput: GatewayTurnInput,
    input: GatewayTurnInput,
    route: RouteTarget,
    promptVersion: string,
    signal: AbortSignal,
  ): Promise<GatewayTurnResult> {
    if (!this.connectionsCtx) {
      throw new ModelGatewayError("No connections context is configured.", "no_provider_key");
    }
    const routing = readConnectionRouting(this.connectionsCtx.broker);
    const connKey = `${route.kind}:${route.id}`;
    const connDef = routing.connectionDefaults[connKey];
    const model = subscriptionModel(route.id, route.model && route.model !== "default" ? route.model : connDef?.model);
    const effort: ReasoningEffortLevel =
      (input.reasoningEffort as ReasoningEffortLevel | undefined) ??
      route.effort ??
      connDef?.effort ??
      "high";

    const layout = this.layoutForCall(role, rawInput, 60_000);
    const turn = layoutToTurn(layout, { check: rawInput.layout !== undefined });
    const layoutPrefixHash = prefixHash(layout);
    const callStartedAt = this.now();
    const callId = crypto.randomUUID();
    const stage = inferLiveThinkingStage(input);
    const projectId = this.activeProjectId();
    const lineageKey =
      input.lineageKey !== undefined && input.lineageKey.length > 0 ? input.lineageKey : defaultLineageKey(projectId, role);

    // The native message list drops the empty system text and empty messages, so the stable count is
    // re-counted over what is actually sent.
    const messages: NativeTurnMessage[] = [];
    const systemText = [turn.systemPrompt.trim(), turn.zone2.trim()].filter((s) => s.length > 0).join("\n\n");
    if (systemText.length > 0) messages.push({ role: "system", content: systemText });
    const stableTurnMessages = stableMessageCount(layout);
    let stableNativeCount = messages.length;
    turn.messages.forEach((msg, index) => {
      const content = typeof msg.text === "string" ? msg.text.trim() : "";
      if (content.length > 0) {
        messages.push({
          role: msg.role === "assistant" ? "assistant" : "user",
          content,
        });
        if (index < stableTurnMessages) stableNativeCount = messages.length;
      }
    });

    const displayLabel =
      route.kind === "oauth"
        ? route.id === "copilot"
          ? "GitHub Copilot"
          : "ChatGPT Plus / Pro"
        : route.id === "ollama"
          ? "Ollama (Local)"
          : "LM Studio (Local)";

    try {
      this.onActivity?.({
        type: "model.thinking.started",
        payload: {
          ...partFields(input),
          callId,
          projectId,
          stage,
          role,
          feature: input.feature ?? null,
          label: `${displayLabel} · ${input.activityLabel?.trim() || input.feature || role}`,
          model: `${route.id}/${model}`,
          reasoningEffort: effort,
          startedAt: callStartedAt,
        },
      });
    } catch {
      // Ignore activity listener errors.
    }

    try {
      const nativeInput = {
        model,
        effort,
        messages,
        cacheKey: lineageKey,
        stableMessageCount: stableNativeCount,
        expectJson: input.expectJson === true || input.responseSchema !== undefined,
        signal,
        onDelta: (delta: string) => {
          this.notifyCallProgress();
          try {
            this.onActivity?.(
              {
                type: "model.thinking.delta",
                payload: {
                  callId,
                  projectId,
                  stage,
                  textDelta: delta,
                  outputDelta: delta,
                  outputChars: delta.length,
                  elapsedMs: Math.max(0, this.now() - callStartedAt),
                  structured: input.expectJson === true || input.responseSchema !== undefined,
                },
              },
              { ephemeral: true },
            );
          } catch {
            // Ignore activity listener errors.
          }
        },
      };

      const res =
        route.kind === "local"
          ? await runLocalRuntimeTurn(route.id === "lmstudio" ? "lmstudio" : "ollama", nativeInput)
          : route.id === "copilot"
            ? await runGitHubCopilotTurn(this.connectionsCtx, nativeInput)
            : await runOpenAiSiwcTurn(this.connectionsCtx, nativeInput);

      const resolvedUsage: TokenUsage = {
        inputTokens: res.usage.inputTokens,
        outputTokens: res.usage.outputTokens,
        totalTokens: res.usage.inputTokens + res.usage.outputTokens,
        cacheReadInputTokens: res.usage.cachedInputTokens,
        cacheCreationInputTokens: 0,
        reasoningTokens: res.usage.reasoningTokens,
        costMicroUsd: 0,
      };
      const elapsedMs = Math.max(0, this.now() - callStartedAt);
      const parsed =
        res.parsedJson && typeof res.parsedJson === "object" && !Array.isArray(res.parsedJson)
          ? (res.parsedJson as Record<string, unknown>)
          : undefined;
      const gatewayProvider = toGatewayProvider(route.id === "copilot" || route.id === "openai" ? "openai" : "custom");

      this.recordReceipt({
        role,
        provider: gatewayProvider,
        model: `${route.id}/${res.model}`,
        inputTokens: resolvedUsage.inputTokens,
        outputTokens: resolvedUsage.outputTokens,
        cachedTokens: resolvedUsage.cacheReadInputTokens,
        reasoningTokens: resolvedUsage.reasoningTokens,
        costMicroUsd: 0,
        pricingSource: "estimated",
        ...(input.feature ? { feature: input.feature } : {}),
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ...(input.stage !== undefined ? { stage: input.stage } : {}),
        elapsedMs,
        outcome: "ok",
        promptVersion,
      });

      try {
        this.onActivity?.({
          type: "model.thinking.completed",
          payload: {
            callId,
            label: input.activityLabel?.trim() || input.feature || role,
            projectId,
            stage,
            role,
            feature: input.feature ?? null,
            model: `${route.id}/${res.model}`,
            reasoningEffort: effort,
            elapsedMs,
            reasoningTokens: resolvedUsage.reasoningTokens,
            outputTokens: resolvedUsage.outputTokens,
            status: "completed",
          },
        });
      } catch {
        // Ignore activity listener errors.
      }

      return {
        role,
        provider: gatewayProvider,
        model: `${route.id}/${res.model}`,
        text: res.text,
        ...(parsed ? { parsed } : {}),
        usage: resolvedUsage,
        costMicroUsd: 0,
        finishReason: res.finishReason ?? "stop",
        elapsedMs,
        ...(layoutPrefixHash ? { prefixHash: layoutPrefixHash } : {}),
        promptVersion,
      };
    } catch (error) {
      const elapsedMs = Math.max(0, this.now() - callStartedAt);
      const message =
        error instanceof NativeOAuthTurnError
          ? `${error.message} (${error.hint})`
          : error instanceof Error
            ? error.message
            : String(error);
      try {
        this.onActivity?.({
          type: "model.thinking.completed",
          payload: {
            callId,
            label: input.activityLabel?.trim() || input.feature || role,
            projectId,
            stage,
            role,
            feature: input.feature ?? null,
            model: `${route.id}/${model}`,
            reasoningEffort: effort,
            elapsedMs,
            reasoningTokens: 0,
            outputTokens: 0,
            status: "failed",
            errorMessage: message,
          },
        });
      } catch {
        // Ignore activity listener errors.
      }
      throw new ModelGatewayError(message, "provider_error");
    }
  }

  private async completeRoleTurnViaCli(
    role: GatewayRole,
    rawInput: GatewayTurnInput,
    input: GatewayTurnInput,
    route: RouteTarget,
    promptVersion: string,
    signal: AbortSignal,
  ): Promise<GatewayTurnResult> {
    const cliId = route.id as SubscriptionCliId;
    const spec = CLI_COMMAND_CATALOG[cliId];
    const broker = this.connectionsCtx?.broker;
    const routing = readConnectionRouting(broker);
    const connDef = routing.connectionDefaults[`cli:${cliId}`];
    const saved = subscriptionModel(cliId, route.model && route.model !== "default" ? route.model : connDef?.model);
    const chosen: ReasoningEffortLevel | undefined =
      (input.reasoningEffort as ReasoningEffortLevel | undefined) ??
      (this.chosenEffort(role, input.taskProfile?.kind) as ReasoningEffortLevel | undefined) ??
      route.effort ??
      connDef?.effort;
    const effort: ReasoningEffortLevel = chosen ?? "high";
    const model = cliId === "antigravity" && chosen ? antigravityModelForEffort(saved, chosen) : saved;

    const layout = this.layoutForCall(role, rawInput, 60_000);
    const turn = layoutToTurn(layout, { check: rawInput.layout !== undefined });
    const layoutPrefixHash = prefixHash(layout);
    const callStartedAt = this.now();
    const callId = crypto.randomUUID();
    const stage = inferLiveThinkingStage(input);
    const projectId = this.activeProjectId();

    const promptParts: string[] = [];
    if (turn.systemPrompt.trim().length > 0) promptParts.push(turn.systemPrompt.trim());
    if (turn.zone2.trim().length > 0) promptParts.push(turn.zone2.trim());
    for (const msg of turn.messages) {
      const content = typeof msg.text === "string" ? msg.text.trim() : "";
      if (content.length > 0) promptParts.push(`[${msg.role.toUpperCase()}]\n${content}`);
    }
    const promptText = promptParts.join("\n\n");

    try {
      this.onActivity?.({
        type: "model.thinking.started",
        payload: {
          ...partFields(input),
          callId,
          projectId,
          stage,
          role,
          feature: input.feature ?? null,
          label: `${spec.displayName} · ${input.activityLabel?.trim() || input.feature || role}`,
          model: `${cliId}/${model}`,
          reasoningEffort: effort,
          startedAt: callStartedAt,
        },
      });
    } catch {
      // Ignore activity listener errors.
    }

    try {
      const cliResult = await runCliTurn({
        cliId,
        mode: "structured",
        stage,
        role,
        prompt: promptText,
        // Lets a CLI continue its own conversation and be sent only what is new.
        ...(input.taskId ? { messages: promptParts, conversationKey: `${projectId}\n${input.lineageKey ?? input.taskId}\n${role}` } : {}),
        model,
        effort,
        expectJson: input.expectJson === true || input.responseSchema !== undefined,
        ...(input.responseSchema !== undefined ? { responseSchema: input.responseSchema } : {}),
        ...(connDef?.maxConcurrency !== undefined ? { maxConcurrency: connDef.maxConcurrency } : {}),
        signal,
        onProgressDelta: (delta) => {
          this.notifyCallProgress();
          try {
            this.onActivity?.(
              {
                type: "model.thinking.delta",
                payload: {
                  callId,
                  projectId,
                  stage,
                  textDelta: delta.textDelta,
                  ...(delta.outputDelta !== undefined ? { outputDelta: delta.outputDelta } : {}),
                  outputChars: delta.outputChars,
                  elapsedMs: delta.elapsedMs,
                  structured: input.expectJson === true || input.responseSchema !== undefined,
                },
              },
              { ephemeral: true },
            );
          } catch {
            // Ignore activity listener errors.
          }
        },
      });

      const resolvedUsage: TokenUsage = {
        inputTokens: cliResult.usage.inputTokens,
        outputTokens: cliResult.usage.outputTokens,
        totalTokens: cliResult.usage.inputTokens + cliResult.usage.outputTokens,
        cacheReadInputTokens: cliResult.usage.cachedInputTokens,
        cacheCreationInputTokens: 0,
        reasoningTokens: cliResult.usage.reasoningTokens,
        costMicroUsd: 0,
      };
      // Claude Code on a per-token key spends real money, so it counts against the cap.
      const costMicroUsd = Math.round((cliResult.billedCostUsd ?? 0) * 1_000_000);
      const elapsedMs = Math.max(0, this.now() - callStartedAt);
      const parsed =
        cliResult.parsedJson && typeof cliResult.parsedJson === "object" && !Array.isArray(cliResult.parsedJson)
          ? (cliResult.parsedJson as Record<string, unknown>)
          : undefined;

      this.recordReceipt({
        role,
        provider: toGatewayProvider(spec.provider),
        model: `${cliId}/${model}`,
        inputTokens: resolvedUsage.inputTokens,
        outputTokens: resolvedUsage.outputTokens,
        cachedTokens: resolvedUsage.cacheReadInputTokens,
        reasoningTokens: resolvedUsage.reasoningTokens,
        costMicroUsd,
        pricingSource: cliResult.billedCostUsd === undefined ? "estimated" : "provider_reported",
        ...(input.feature ? { feature: input.feature } : {}),
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ...(input.stage !== undefined ? { stage: input.stage } : {}),
        elapsedMs,
        outcome: "ok",
        promptVersion,
      });

      try {
        this.onActivity?.({
          type: "model.thinking.completed",
          payload: {
            callId,
            label: input.activityLabel?.trim() || input.feature || role,
            projectId,
            stage,
            role,
            feature: input.feature ?? null,
            model: `${cliId}/${model}`,
            reasoningEffort: effort,
            elapsedMs,
            reasoningTokens: resolvedUsage.reasoningTokens,
            outputTokens: resolvedUsage.outputTokens,
            status: "completed",
          },
        });
      } catch {
        // Ignore activity listener errors.
      }

      return {
        role,
        provider: toGatewayProvider(spec.provider),
        model: `${cliId}/${model}`,
        text: cliResult.text,
        ...(parsed ? { parsed } : {}),
        usage: { ...resolvedUsage, costMicroUsd },
        costMicroUsd,
        finishReason: "stop",
        elapsedMs,
        ...(layoutPrefixHash ? { prefixHash: layoutPrefixHash } : {}),
        promptVersion,
      };
    } catch (error) {
      const elapsedMs = Math.max(0, this.now() - callStartedAt);
      // A turn that failed after it was billed still spent the person's money.
      if (error instanceof CliTurnError && error.billedCostUsd > 0) {
        this.recordReceipt({
          role,
          provider: toGatewayProvider(spec.provider),
          model: `${cliId}/${model}`,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          reasoningTokens: 0,
          costMicroUsd: Math.round(error.billedCostUsd * 1_000_000),
          pricingSource: "provider_reported",
          ...(input.feature ? { feature: input.feature } : {}),
          ...(input.taskId ? { taskId: input.taskId } : {}),
          ...(input.stage !== undefined ? { stage: input.stage } : {}),
          elapsedMs,
          promptVersion: input.feature ?? "cli-turn",
        });
      }
      const message = error instanceof CliTurnError ? `${error.message} (${error.hint})` : error instanceof Error ? error.message : String(error);
      try {
        this.onActivity?.({
          type: "model.thinking.completed",
          payload: {
            callId,
            label: input.activityLabel?.trim() || input.feature || role,
            projectId,
            stage,
            role,
            feature: input.feature ?? null,
            model: `${cliId}/${model}`,
            reasoningEffort: effort,
            elapsedMs,
            reasoningTokens: 0,
            outputTokens: 0,
            status: "failed",
            errorMessage: message,
          },
        });
      } catch {
        // Ignore activity listener errors.
      }
      throw new ModelGatewayError(message, error instanceof CliTurnError && error.failureClass === "malformed_json" ? "invalid_json" : "provider_error");
    }
  }

  routingSummary(): ModelRoutingSummary {
    // Polled by the status calls: a provider read a moment ago is reused. Model calls always read it fresh.
    const activeProvider = this.recentActiveProvider();
    const roles = this.rolesMap(activeProvider ?? "openai");
    const routing = readConnectionRouting(this.connectionsCtx?.broker);
    const hasConfiguredRoute =
      routing.activeBackend !== null ||
      Object.values(routing.roleRoutes).some((r) => r !== null && r !== undefined);
    return {
      activeProvider,
      configured:
        activeProvider !== null ||
        hasConfiguredRoute ||
        ((this.hostAdapter?.isAvailable() ?? false) &&
          Object.values(roles).some((model) => parseOpenCodeHostModel(model) !== null)),
      roles,
      spentMicroUsd: this.spentMicroUsd(),
      reservedMicroUsd: this.reservedMicroUsd,
      capMicroUsd: this.capMicroUsd,
      routes: this.configuredRoutes(),
    };
  }

  /** The backend each role will really use, for roles the person routed in Connections. */
  private configuredRoutes(): Record<string, { kind: string; id: string; model: string }> {
    const routes: Record<string, { kind: string; id: string; model: string }> = {};
    for (const role of GATEWAY_ROLES) {
      const route = this.resolveConfiguredRouteForRole(role);
      if (route) routes[role] = { kind: route.kind, id: route.id, model: route.model };
    }
    return routes;
  }

  private rolesMap(provider: ApiKeyProviderId): Readonly<Record<GatewayRole, string>> {
    return {
      discoveryPrimary: this.modelForRole(provider, "discoveryPrimary"),
      discoveryStrongerReviewer: this.modelForRole(provider, "discoveryStrongerReviewer"),
      planner: this.modelForRole(provider, "planner"),
      worker: this.modelForRole(provider, "worker"),
      architect: this.modelForRole(provider, "architect"),
      featurePlanner: this.modelForRole(provider, "featurePlanner"),
      taskAuthor: this.modelForRole(provider, "taskAuthor"),
      narrativeWriter: this.modelForRole(provider, "narrativeWriter"),
    };
  }

  /** A fixed override wins, then one read from the connection settings, then the provider default. */
  private modelForRole(provider: ApiKeyProviderId, role: GatewayRole): string {
    const override = this.roleModelsOverride[role] ?? this.settingsRoleModel(role);
    if (override && override.trim().length > 0) return this.usableModel(provider, override.trim());
    return this.usableModel(provider, DEFAULT_ROLE_MODELS[provider][role]);
  }

  /** The level the person chose for this role's stage on the EF composer. A repair keeps its own low effort. */
  private chosenEffort(role: GatewayRole, taskKind?: string): ReasoningEffort | undefined {
    if (taskKind === "patch_repair") return undefined;
    const stage = planningStageOfRole(role);
    return stage === undefined ? undefined : this.planningEffortSettings?.()?.[stage];
  }

  /** Reads the per-role model from the settings store when one is wired; a missing or failing store is ignored. */
  private settingsRoleModel(role: GatewayRole): string | undefined {
    try {
      return this.roleModelSettings?.()?.[role];
    } catch (error) {
      // A broken settings read must never block a model call: fall back to the default.
      this.onLog?.("warn", "model-gateway.settings_role_model.failed", { role, ...describeError(error) });
      return undefined;
    }
  }

  private recentActiveProvider(): ApiKeyProviderId | null {
    const now = this.now();
    if (this.providerSeen && now - this.providerSeen.at < PROVIDER_STATUS_TTL_MS) return this.providerSeen.provider;
    const provider = this.detectActiveProvider();
    this.providerSeen = { at: now, provider };
    return provider;
  }

  private detectActiveProvider(): ApiKeyProviderId | null {
    if (this.providerOverride) return this.providerOverride.provider;
    if (!this.connectionsCtx) return null;
    try {
      const connections = new ApiKeyGlobalDbConnections(
        this.connectionsCtx.profileDir,
        this.connectionsCtx.broker,
      );
      const enabled = connections.list().filter((row) => row.enabled);
      const latest = enabled.sort((left, right) => right.createdAt - left.createdAt)[0];
      return latest?.provider ?? null;
    } catch (error) {
      this.onLog?.("warn", "model-gateway.detect_active_provider.failed", describeError(error));
      return null;
    }
  }

  /**
   * Reads the saved provider key once. The key is not logged or stored. Callers retry a failure themselves.
   */
  probeSavedProviderKey(): Promise<void> {
    // Asked the way a task-writer call is routed: a subscription, a local model and one of OpenCode's own models need
    // no saved key. A key (with its own address or not) is read.
    const route = this.resolveConfiguredRouteForRole("taskAuthor");
    if (route && route.kind !== "api") return Promise.resolve();
    if (!route && parseOpenCodeHostModel(this.roleModelsOverride.taskAuthor ?? this.settingsRoleModel("taskAuthor"))) {
      return Promise.resolve();
    }
    return this.resolveCredentials(route ? (route.id as ApiKeyProviderId) : undefined).then(() => undefined);
  }

  private async resolveCredentials(preferredProvider?: ApiKeyProviderId): Promise<ProviderResolved> {
    if (this.providerOverride) {
      if (this.providerOverride.apiKey.trim().length === 0) {
        throw new ModelGatewayError("No enabled provider key is configured.", "no_provider_key");
      }
      return {
        provider: this.providerOverride.provider,
        apiKey: this.providerOverride.apiKey,
        customBaseUrl: this.providerOverride.customBaseUrl ?? null,
      };
    }
    if (!this.connectionsCtx) {
      throw new ModelGatewayError("No connections context is configured.", "no_provider_key");
    }
    const saved = await readNewestEnabledProviderKey(this.connectionsCtx, preferredProvider);
    if (!saved) {
      throw new ModelGatewayError(
        preferredProvider
          ? `Selected API backend "${preferredProvider}" has no enabled API key in EF Center → Connections.`
          : "No enabled provider key is configured under System, Connections.",
        "no_provider_key",
      );
    }
    let customBaseUrl: string | null = null;
    if (saved.provider === "custom") {
      const connections = new ApiKeyGlobalDbConnections(
        this.connectionsCtx.profileDir,
        this.connectionsCtx.broker,
      );
      const latestCustom = connections
        .list()
        .filter((row) => row.enabled && row.provider === "custom")
        .sort((left, right) => right.createdAt - left.createdAt)[0];
      customBaseUrl = latestCustom?.customBaseUrl ?? null;
    }
    return {
      provider: saved.provider,
      apiKey: saved.apiKey,
      customBaseUrl,
    };
  }

  private resolveEndpointBaseUrl(creds: ProviderResolved, explicitCallBaseUrl?: string): string {
    const envOverride = process.env.EF_HARNESS_CHAT_BASE_URL;
    const override =
      firstNonEmpty(explicitCallBaseUrl, this.explicitBaseUrl, envOverride, creds.customBaseUrl ?? undefined) ??
      undefined;
    if (creds.provider === "custom") {
      if (!override) {
        throw new ModelGatewayError("A custom provider requires a valid base URL.", "insecure_endpoint");
      }
      return validateEndpoint(override, override);
    }
    const fallback = DEFAULT_PROVIDER_BASE_URLS[creds.provider];
    return validateEndpoint(fallback, override);
  }

  /** `fees` is what the call may cost beside tokens: it starts only when that still fits under the cap. */
  private reserveBudget(explicitReserve?: number, fees = 0): number {
    const spent = this.spentMicroUsd();
    if (this.dailyLimitReached?.()) {
      const error = new BudgetExceededError(spent, this.reservedMicroUsd, this.capMicroUsd);
      error.message = "Today's spending limit is used up. Raise the daily limit, or carry on tomorrow.";
      throw error;
    }
    if (this.capMicroUsd <= 0 || spent + this.reservedMicroUsd >= this.capMicroUsd) {
      throw new BudgetExceededError(spent, this.reservedMicroUsd, this.capMicroUsd);
    }
    const remaining = this.capMicroUsd - spent - this.reservedMicroUsd;
    const reserve = Math.max(
      fees,
      explicitReserve !== undefined ? Math.max(0, explicitReserve) : Math.min(DEFAULT_CALL_RESERVATION_MICRO_USD, remaining),
    );
    if (spent + this.reservedMicroUsd + reserve > this.capMicroUsd) {
      throw new BudgetExceededError(spent, this.reservedMicroUsd, this.capMicroUsd);
    }
    this.reservedMicroUsd += reserve;
    return reserve;
  }

  private releaseReservation(amount: number): void {
    this.reservedMicroUsd = Math.max(0, this.reservedMicroUsd - amount);
  }

  private estimateCostMicroUsd(provider: string, model: string, usage: TokenUsage, cacheTtl?: string): number {
    if (usage.costMicroUsd !== null) return usage.costMicroUsd;
    return estimateRecordedCostMicroUsd(this.estimator, provider, model, usage, this.now(), {
      ...(cacheTtl !== undefined ? { cacheTtl } : {}),
    });
  }

  private recordReceipt(input: {
    readonly role: GatewayRole;
    readonly provider: ApiKeyProviderId;
    readonly model: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedTokens: number;
    /** Prompt tokens the provider wrote into its cache (Anthropic and Bedrock). */
    readonly cacheWriteTokens?: number;
    /** Whole prompt size for the ledger. Differs from `inputTokens` on Anthropic, which reports only the new part. */
    readonly promptTokens?: number;
    readonly cacheTtl?: string;
    readonly lineageKey?: string;
    readonly t0Hash?: string;
    readonly t1Hash?: string;
    readonly t2Hash?: string;
    readonly reasoningTokens: number;
    readonly costMicroUsd: number;
    readonly pricingSource: "estimated" | "provider_reported";
    readonly taskKind?: string;
    readonly reasoningEffort?: ReasoningEffort;
    readonly taskId?: string;
    readonly feature?: string;
    readonly finishReason?: string;
    readonly contentTokens?: number;
    readonly maxOutputTokens?: number | null;
    readonly elapsedMs?: number;
    readonly outcome?: "ok" | "empty_content" | "truncated" | "invalid_json";
    /** Receipt field: hash of the cache-stable prefix (see prompt-layout.ts). */
    readonly prefixHash?: string;
    /** Pipeline stage for the token ledger; defaults to the task kind, then the role. */
    readonly stage?: string;
    /** `id@version` of the prompt the call was made with; printed in the usage log. */
    readonly promptVersion?: string;
  }): void {
    const ledgerStage = input.stage ?? input.taskKind ?? input.role;
    this.tokenLedger.record({
      stage: ledgerStage,
      feature: input.feature ?? null,
      role: input.role,
      inputTokens: input.promptTokens ?? input.inputTokens,
      cacheHitTokens: input.cachedTokens,
      cacheWriteTokens: input.cacheWriteTokens ?? 0,
      outputTokens: input.outputTokens,
      reasoningTokens: input.reasoningTokens,
      costMicroUsd: input.costMicroUsd,
    });
    const projectId = this.activeProjectId();
    const telemetry = this.activeTelemetry();
    const receipt: UsageReceiptInput = {
      timestamp: this.now(),
      project: projectId,
      feature: input.feature ?? this.defaultFeature,
      taskId: input.taskId ?? this.defaultTaskId,
      role: input.role,
      connection: input.provider,
      model: input.model,
      phase: input.role === "worker" ? "coding" : "paperwork",
      currency: "micro_usd",
      inputTokens: input.inputTokens,
      cachedTokens: input.cachedTokens,
      outputTokens: input.outputTokens,
      reasoningTokens: input.reasoningTokens,
      costMicroUsd: input.costMicroUsd,
      windowDeltaPpm: 0,
      premiumRequests: 0,
      tokPerSec: 0,
      gpuMs: 0,
      pricingSource: input.pricingSource,
      priceTableVersion: this.estimator.priceTableVersion(),
      provider: input.provider,
      kModel: input.reasoningEffort ? `${input.model}@${input.reasoningEffort}` : "",
      windowKind: "5h",
      allowanceUsedPpm: 0,
      resetAt: 0,
      stage: ledgerStage,
      ...(input.cacheWriteTokens !== undefined ? { cacheWriteTokens: input.cacheWriteTokens } : {}),
      ...(input.cacheTtl !== undefined ? { cacheTtl: input.cacheTtl } : {}),
      ...(input.lineageKey !== undefined && input.lineageKey.length > 0 ? { lineageKey: input.lineageKey } : {}),
      ...(input.prefixHash !== undefined ? { prefixHash: input.prefixHash } : {}),
      ...(input.t0Hash !== undefined ? { t0Hash: input.t0Hash } : {}),
      ...(input.t1Hash !== undefined ? { t1Hash: input.t1Hash } : {}),
      ...(input.t2Hash !== undefined ? { t2Hash: input.t2Hash } : {}),
    };
    if (telemetry) {
      insertUsageReceipts(telemetry, [receipt]);
    } else {
      this.memoryLedger.insert([receipt]);
    }
    this.onUsageRecorded?.(projectId);
    this.notifyCallProgress();
    this.onLog?.("info", "model call usage recorded", {
      projectId,
      role: input.role,
      provider: input.provider,
      model: input.model,
      ...(input.promptVersion !== undefined ? { promptVersion: input.promptVersion } : {}),
      ...(input.taskKind ? { taskKind: input.taskKind } : {}),
      ...(input.reasoningEffort !== undefined
        ? {
            reasoningEffort: input.reasoningEffort,
            thinkingEnabled: input.reasoningEffort !== "off",
          }
        : {}),
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      cachedTokens: input.cachedTokens,
      ...(input.cacheWriteTokens !== undefined ? { cacheWriteTokens: input.cacheWriteTokens } : {}),
      reasoningTokens: input.reasoningTokens,
      ...(input.contentTokens !== undefined ? { contentTokens: input.contentTokens } : {}),
      ...(input.finishReason !== undefined ? { finishReason: input.finishReason } : {}),
      ...(input.maxOutputTokens !== undefined ? { maxOutputTokens: input.maxOutputTokens } : {}),
      ...(input.elapsedMs !== undefined ? { elapsedMs: input.elapsedMs } : {}),
      ...(input.prefixHash !== undefined ? { prefixHash: input.prefixHash } : {}),
      ...(input.outcome !== undefined ? { outcome: input.outcome } : {}),
      costMicroUsd: input.costMicroUsd,
    });
  }

  private activeProjectId(): string {
    const resolved = this.resolveProjectId?.();
    return resolved && resolved.trim().length > 0 ? resolved.trim() : this.projectId;
  }

  private activeTelemetry(): TelemetryDb | undefined {
    return this.resolveTelemetry?.() ?? this.telemetry;
  }

  private buildBridgeFetch(
    protocol: ProtocolFamily,
    redactor: SecretRedactorPort,
    fallbackFetch?: typeof fetch,
    headerTimeoutMs: number = HEADER_TIMEOUT_MS,
  ): typeof fetch {
    const transport = this.transport;
    const baseFetch = fallbackFetch ?? this.fetchImpl ?? fetch;

    return async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      let status: number;
      let headers: Headers;
      let rawBody: string;
      let truncated = false;

      if (transport) {
        const headerRecord = headersToRecord(init?.headers);
        const bodyText = typeof init?.body === "string" ? init.body : "";
        const reply = await transport.post({ url, headers: headerRecord, body: bodyText });
        status = reply.status;
        rawBody = reply.body.length > BODY_CAP ? reply.body.slice(0, BODY_CAP) : reply.body;
        truncated = reply.truncated === true || reply.body.length > BODY_CAP;
        headers = new Headers({ "content-type": looksLikeSse(rawBody) ? "text/event-stream" : "application/json" });
      } else {
        const response = await fetchWithHeaderDeadline(baseFetch, input, init, headerTimeoutMs);
        const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
        if (!response.ok || contentType.includes("text/event-stream")) {
          return response;
        }
        status = response.status;
        headers = response.headers;
        const text = await response.text();
        truncated = text.length > BODY_CAP;
        rawBody = truncated ? text.slice(0, BODY_CAP) : text;
      }

      if (status < 200 || status >= 300) {
        return new Response(redactor.redact(redactChatText(rawBody)), {
          status,
          headers: { "content-type": "application/json" },
        });
      }

      if (truncated) {
        throw new ModelGatewayError("The provider reply was too large to read.", "provider_error");
      }

      if (looksLikeSse(rawBody) || headers.get("content-type")?.toLowerCase().includes("text/event-stream")) {
        return new Response(rawBody, {
          status,
          headers: copyProviderMetaHeaders(headers, "text/event-stream"),
        });
      }

      const sseBody = jsonReplyToSse(protocol, rawBody);
      return new Response(sseBody, {
        status,
        headers: copyProviderMetaHeaders(headers, "text/event-stream"),
      });
    };
  }

  private async modelUnavailable(creds: ProviderResolved, model: string): Promise<ModelUnavailableError> {
    const listed = await listProviderModels(creds.provider, creds.apiKey, this.fetchImpl ?? fetch);
    const substitute = substituteModel(creds.provider, model, listed);
    if (substitute) this.substitutes.set(`${creds.provider}:${model}`, substitute);
    this.onLog?.("error", "model.not_available", { provider: creds.provider, model, substitute });
    return new ModelUnavailableError(model, creds.provider, substitute);
  }

  private sanitizeError(error: unknown, redactor: SecretRedactorPort, provider?: string): ModelGatewayError {
    if (error instanceof ModelGatewayError) return error;
    const rawMessage = error instanceof Error ? error.message : "The provider did not answer.";
    const safeMessage = providerFailureLead(error, provider) + redactor.redact(redactChatText(rawMessage));
    this.onLog?.("error", "model gateway call failed", { message: safeMessage });
    return new ModelGatewayError(safeMessage, "provider_error");
  }
}

export function createModelGateway(options: ModelGatewayOptions = {}): ModelGateway {
  sweepAnswerFoldersOnce();
  return new ModelGateway(options);
}

function validateEndpoint(fallback: string, override: string | undefined): string {
  try {
    return resolveSafeChatUrl(fallback, override);
  } catch (error) {
    const message = error instanceof Error ? error.message : "The chat endpoint was refused.";
    throw new ModelGatewayError(message, "insecure_endpoint");
  }
}

function firstNonEmpty(...values: readonly (string | undefined)[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

/** The model for a signed-in or local backend: a saved id that is retired gives way to the backend's default. */
function subscriptionModel(backend: string, saved: string | undefined): string {
  const fallback = SUBSCRIPTION_DEFAULT_MODELS[backend] ?? "default";
  const retired =
    saved !== undefined &&
    (RETIRED_SUBSCRIPTION_MODELS.has(saved) ||
      ((backend === "codex" || backend === "openai") && RETIRED_CHATGPT_MODELS.has(saved)));
  return saved && !retired ? saved : fallback;
}

function protocolForProvider(provider: ApiKeyProviderId): ProtocolFamily {
  if (provider === "anthropic") return "anthropic_messages";
  if (provider === "gemini") return "gemini_api";
  return "openai_compatible_chat";
}

function routeForProvider(provider: ApiKeyProviderId): ModelRoute {
  if (provider === "openrouter") return "openrouter";
  if (provider === "gemini") return "ai_studio";
  return "api_key";
}

function createWorkerAdapter(protocol: ProtocolFamily): WorkerModelProtocolAdapter {
  if (protocol === "anthropic_messages") return new AnthropicMessagesAdapter();
  if (protocol === "gemini_api") return new GeminiApiAdapter();
  if (protocol === "openai_responses") return new OpenAIResponsesAdapter();
  return new OpenAICompatibleChatAdapter();
}

function buildProfileForCall(input: {
  readonly model: string;
  readonly provider: ApiKeyProviderId;
  readonly protocol: ProtocolFamily;
  readonly route: ModelRoute;
  readonly hasTools: boolean;
  readonly maxOutputTokens: number;
}): ModelProfile {
  return normalizeModelProfile({
    id: input.model,
    provider: input.provider,
    family: input.provider,
    contextWindow: input.provider === "deepseek" ? 1_048_576 : 128_000,
    maxOutputTokens: input.maxOutputTokens,
    editFormat: input.provider === "anthropic" ? "str_replace" : "search_replace",
    supportsParallelToolCalls: input.hasTools,
    supportsReasoningReplay: false,
    supportsStreamingToolArgs: true,
    toolCallReliabilityTier: "medium",
    supportsPromptCaching: input.provider === "anthropic" || input.provider === "openai",
    supportsToolCalling: true,
    smallContext: false,
    routeConstraints: {
      protocol: input.protocol,
      allowedRoutes: [input.route],
      requiresStoreFalse: false,
      requiresStreamTrue: true,
      omitPreviousResponseId: false,
      omitMaxOutputTokens: false,
      omitTemperature: false,
      functionToolsOnly: false,
      hostedToolsForbidden: false,
    },
  });
}

function finalizeTurnUsage(
  reported: TokenUsage | null,
  request: ModelTurnRequest,
  outputText: string,
): TokenUsage {
  const base = reported ?? emptyTokenUsage();
  const promptChars =
    request.prefix.zone1.length +
    request.prefix.zone2.length +
    request.messages.reduce((sum, message) => sum + message.text.length, 0);
  // A reply served entirely from the cache can report zero new input tokens. Estimating the prompt
  // from its characters then would invent input tokens the provider never counted.
  const reportedCache = base.cacheReadInputTokens + base.cacheCreationInputTokens;
  const inputTokens =
    base.inputTokens > 0 || reportedCache > 0 ? base.inputTokens : estimateOutputTokens("x".repeat(promptChars));
  const outputTokens = base.outputTokens > 0 ? base.outputTokens : estimateOutputTokens(outputText);
  const totalTokens =
    base.totalTokens > 0
      ? base.totalTokens
      : inputTokens + base.cacheCreationInputTokens + base.cacheReadInputTokens + outputTokens + base.reasoningTokens;
  return mergeTokenUsage(base, { inputTokens, outputTokens, totalTokens });
}

function headersToRecord(headers: RequestInit["headers"] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  new Headers(headers).forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function copyProviderMetaHeaders(source: Headers, contentType: string): Headers {
  const next = new Headers({ "content-type": contentType });
  const provider = source.get("x-openrouter-provider");
  const cost = source.get("x-openrouter-cost");
  if (provider !== null) next.set("x-openrouter-provider", provider);
  if (cost !== null) next.set("x-openrouter-cost", cost);
  return next;
}

function looksLikeSse(body: string): boolean {
  const trimmed = body.trimStart();
  return trimmed.startsWith("data:") || trimmed.startsWith("event:") || trimmed.startsWith(": ");
}

function jsonReplyToSse(protocol: ProtocolFamily, rawBody: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    // Rethrown below as a typed gateway error, so the failure is not swallowed.
    throw new ModelGatewayError("The provider returned a reply that was not JSON.", "provider_error");
  }
  const root = asRecord(parsed);
  if (!root) {
    throw new ModelGatewayError("The provider returned a reply that was not JSON.", "provider_error");
  }
  if (protocol === "anthropic_messages") {
    return anthropicJsonToSse(root);
  }
  if (protocol === "gemini_api") {
    return `data: ${JSON.stringify(root)}\n\n`;
  }
  return openAiChatJsonToSse(root);
}

function openAiChatJsonToSse(root: Record<string, unknown>): string {
  const choices = Array.isArray(root.choices) ? root.choices : [];
  const firstChoice = asRecord(choices[0]);
  const message = asRecord(firstChoice?.message);
  const finishReason = typeof firstChoice?.finish_reason === "string" ? firstChoice.finish_reason : "stop";
  const content = readTextContent(message?.content);
  const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];

  const delta: Record<string, unknown> = {};
  if (content.length > 0) delta.content = content;
  if (toolCalls.length > 0) {
    delta.tool_calls = toolCalls.map((call, index) => {
      const record = asRecord(call);
      return {
        index,
        id: typeof record?.id === "string" ? record.id : `call_${String(index)}`,
        type: "function",
        function: asRecord(record?.function) ?? {},
      };
    });
  }

  const chunk: Record<string, unknown> = {
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
  if (root.usage !== undefined) chunk.usage = root.usage;
  return `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
}

function anthropicJsonToSse(root: Record<string, unknown>): string {
  const frames: string[] = [];
  const usage = asRecord(root.usage);
  frames.push(`event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { usage: usage ?? {} } })}`);

  const blocks = Array.isArray(root.content) ? root.content : [];
  blocks.forEach((entry, index) => {
    const block = asRecord(entry);
    if (!block) return;
    const blockType = typeof block.type === "string" ? block.type : "text";
    if (blockType === "thinking") {
      const thinking = typeof block.thinking === "string" ? block.thinking : "";
      const signature = typeof block.signature === "string" ? block.signature : "";
      frames.push(
        `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index, content_block: { type: "thinking", thinking: "", signature } })}`,
      );
      frames.push(
        `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking } })}`,
      );
      frames.push(`event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index })}`);
      return;
    }
    if (blockType === "tool_use") {
      const id = typeof block.id === "string" ? block.id : `tool_${String(index)}`;
      const name = typeof block.name === "string" ? block.name : "";
      const partialJson = JSON.stringify(block.input ?? {});
      frames.push(
        `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index, content_block: { type: "tool_use", id, name } })}`,
      );
      frames.push(
        `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: partialJson } })}`,
      );
      frames.push(`event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index })}`);
      return;
    }
    const text = typeof block.text === "string" ? block.text : "";
    frames.push(
      `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index, content_block: { type: "text", text: "" } })}`,
    );
    frames.push(
      `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index, delta: { type: "text_delta", text } })}`,
    );
    frames.push(`event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index })}`);
  });

  const stopReason = typeof root.stop_reason === "string" ? root.stop_reason : "end_turn";
  frames.push(
    `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: stopReason }, usage: usage ?? {} })}`,
  );
  frames.push(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}`);
  return `${frames.join("\n\n")}\n\n`;
}

function readTextContent(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (!Array.isArray(value)) return "";
  return value
    .map((part) => {
      if (typeof part === "string") return part;
      const record = asRecord(part);
      return typeof record?.text === "string" ? record.text : "";
    })
    .join("")
    .trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * Task-author effort for a planning write (`taskKind: "planning"`).
 * The owner runs the A/B (5 real tasks at each setting) and only then may set this to "off".
 */
export const TASK_AUTHOR_PLANNING_EFFORT: ReasoningEffort = "high";

export function defaultEffortForRole(role: GatewayRole, taskKind?: string): ReasoningEffort {
  if (role === "taskAuthor") {
    if (taskKind === "patch_repair") return "low";
    return TASK_AUTHOR_PLANNING_EFFORT;
  }
  if (role === "planner" || role === "discoveryStrongerReviewer" || role === "architect" || role === "featurePlanner") return "max";
  if (role === "worker" || role === "narrativeWriter") return "high";
  return "low";
}

function protectedMaxIdle(profile: TaskProfile | undefined, effort: ReasoningEffort | undefined): number {
  // Tests shrink the stall window so a hung stream is covered without waiting minutes.
  const testCap = process.env.EF_HARNESS_TEST_MAX_IDLE_MS;
  if (testCap !== undefined && testCap !== "") {
    const ms = Number(testCap);
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  const protect =
    profile?.kind === "architecture" ||
    profile?.kind === "planning" ||
    profile?.kind === "final_audit" ||
    profile?.criticality === "critical";
  if (protect && effort === "max") return 300_000;
  if (effort && effort !== "off") return 120_000;
  return 60_000;
}

function isStreamDropOrTimeoutError(error: unknown): boolean {
  if (error && typeof error === "object" && "kind" in error) {
    const kind = (error as { kind?: unknown }).kind;
    if (kind === "stream_terminated" || kind === "stream_stall" || kind === "unknown_timeout") {
      return true;
    }
  }
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return /\b(?:terminated|ECONNRESET|ETIMEDOUT|stream_stall|No tokens for|Timeout)\b/i.test(msg);
}

/** What went wrong and what to do, in front of the provider's own words. The HTTP status stays in the text. */
export function providerFailureLead(error: unknown, provider?: string): string {
  const { kind, httpStatus } = (error ?? {}) as { kind?: unknown; httpStatus?: unknown };
  const who = provider ? (PROVIDER_NAMES[provider] ?? provider) : "The provider";
  const what =
    kind === "auth"
      ? `${who} refused the key. Check or replace it under System, Connections.`
      : kind === "billing"
        ? `${who} says the account has no credit left. Add credit there, then retry.`
        : kind === "usage_limit"
          ? `${who} says the plan's usage limit is reached. Wait for it to reset or switch connection.`
          : kind === "rate_limit"
            ? `${who} is limiting how fast requests can be sent. Wait a minute, then retry.`
            : kind === "overloaded"
              ? `${who} is overloaded. Retry in a little while.`
              : kind === "context_overflow"
                ? `The request is too long for this model.`
                : null;
  if (what === null) return "";
  return `${what}${typeof httpStatus === "number" ? ` (HTTP ${String(httpStatus)})` : ""} It said: `;
}

const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  gemini: "Google Gemini",
  deepseek: "DeepSeek",
  custom: "Your custom provider",
};

function isRetryableGatewayStreamError(error: unknown): boolean {
  if (isStreamDropOrTimeoutError(error)) return true;
  if (error && typeof error === "object" && "kind" in error) {
    const kind = (error as { kind?: unknown }).kind;
    if (kind === "rate_limit" || kind === "overloaded") return true;
  }
  if (error && typeof error === "object" && "httpStatus" in error) {
    const status = (error as { httpStatus?: unknown }).httpStatus;
    if (status === 429 || status === 502 || status === 503 || status === 504) return true;
  }
  return false;
}

/** Longest a provider may take to send response headers when no idle budget applies. The stream's idle timer starts only after them. */
const HEADER_TIMEOUT_MS = 120_000;

/**
 * Waits for a provider's response headers for at most `timeoutMs`. The stream's own idle timer only starts once headers
 * arrive, so a provider that accepts the connection and never answers would otherwise hold the call (and its stage)
 * forever with no error. The timeout error names "Timeout", so the gateway's retry path treats it like a stream drop.
 */
async function fetchWithHeaderDeadline(
  baseFetch: typeof fetch,
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const callerSignal = init?.signal ?? undefined;
  const onCallerAbort = (): void => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort(callerSignal.reason);
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new ModelGatewayError(
          `Timeout: the provider sent no response within ${String(timeoutMs)} ms.`,
          "provider_error",
        ),
      );
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([baseFetch(input, { ...init, signal: controller.signal }), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onCallerAbort);
  }
}

function delayWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function normalizeHostUsage(response: HostModelResponse, fallbackPromptText: string): TokenUsage {
  const inputTokens =
    typeof response.tokens?.input === "number" && Number.isFinite(response.tokens.input)
      ? Math.max(0, Math.round(response.tokens.input))
      : estimateOutputTokens(fallbackPromptText);
  const outputTokens =
    typeof response.tokens?.output === "number" && Number.isFinite(response.tokens.output)
      ? Math.max(0, Math.round(response.tokens.output))
      : estimateOutputTokens(response.text);
  const reasoningTokens =
    typeof response.tokens?.reasoning === "number" && Number.isFinite(response.tokens.reasoning)
      ? Math.max(0, Math.round(response.tokens.reasoning))
      : 0;
  const cacheReadInputTokens =
    typeof response.tokens?.cacheRead === "number" && Number.isFinite(response.tokens.cacheRead)
      ? Math.max(0, Math.round(response.tokens.cacheRead))
      : 0;
  const cacheCreationInputTokens =
    typeof response.tokens?.cacheWrite === "number" && Number.isFinite(response.tokens.cacheWrite)
      ? Math.max(0, Math.round(response.tokens.cacheWrite))
      : 0;
  return {
    ...emptyTokenUsage(),
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadInputTokens,
    cacheCreationInputTokens,
    totalTokens: inputTokens + outputTokens,
  };
}

function hasReportedHostCost(response: HostModelResponse): boolean {
  return (
    (typeof response.costMicroUsd === "number" && Number.isFinite(response.costMicroUsd)) ||
    (typeof response.costUsd === "number" && Number.isFinite(response.costUsd))
  );
}

function resolveHostCostMicroUsd(response: HostModelResponse, estimateFallback: () => number): number {
  if (typeof response.costMicroUsd === "number" && Number.isFinite(response.costMicroUsd)) {
    return Math.max(0, Math.round(response.costMicroUsd));
  }
  if (typeof response.costUsd === "number" && Number.isFinite(response.costUsd)) {
    return Math.max(0, Math.round(response.costUsd * 1_000_000));
  }
  return estimateFallback();
}

function normalizeHostStopReason(reason: string | undefined): "end_turn" | "tool_use" | "max_tokens" | "output_budget_cutoff" | "stop" {
  if (
    reason === "end_turn" ||
    reason === "tool_use" ||
    reason === "max_tokens" ||
    reason === "output_budget_cutoff" ||
    reason === "stop"
  ) {
    return reason;
  }
  return "end_turn";
}

function toGatewayProvider(providerID: string): ApiKeyProviderId {
  if (
    providerID === "deepseek" ||
    providerID === "openai" ||
    providerID === "openrouter" ||
    providerID === "anthropic" ||
    providerID === "gemini" ||
    providerID === "custom"
  ) {
    return providerID;
  }
  return "custom";
}
