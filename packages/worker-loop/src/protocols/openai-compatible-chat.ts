import {
  EXPLICIT_BREAKPOINT,
  anthropicCacheControl,
  cachingEnabled,
  explicitBreakpointsOn,
  openAiCacheBodyFields,
  retryWithoutCacheBreakpoints,
} from "./cache-policy.js";
import { usdToMicroUnits } from "./currency-port.js";
import { assertRoute } from "./profiles.js";
import { asRecord, asString, parseJsonRecord, type SseFrame } from "./sse.js";
import {
  identityHeaders,
  postProviderStream,
  type PreparedHttpRequest,
  type SseTranslator,
} from "./transport.js";
import { wireToolName, withOwnToolNames } from "./tool-names.js";
import {
  assertModelTurnRequest,
  isReplayOnlyMessage,
  localOutputBudget,
  malformedToolArgs,
  parseToolArguments,
  type AdapterCallOptions,
  type ConversationMessage,
  type ModelProtocolAdapter,
  type ModelTurnRequest,
  type StopReason,
  type StreamEvent,
} from "./types.js";
import { emptyTokenUsage, readIntegerField, type TokenUsage } from "./usage.js";

export class OpenAICompatibleChatAdapter implements ModelProtocolAdapter {
  readonly protocol = "openai_compatible_chat" as const;
  readonly adapterName = "OpenAICompatibleChatAdapter";

  stream(request: ModelTurnRequest, options: AdapterCallOptions): AsyncIterable<StreamEvent> {
    assertModelTurnRequest(request);
    assertRoute(this.protocol, request.route, ["api_key", "openrouter", "ollama", "lm_studio"]);
    let first: PreparedHttpRequest | null = prepareOpenAICompatibleChat(request, options);
    const events = retryWithoutCacheBreakpoints(request.model, () => {
      const prepared = first ?? prepareOpenAICompatibleChat(request, options);
      first = null;
      return postProviderStream(prepared, options, () => new ChatTranslator());
    });
    return withOwnToolNames(events, request.tools);
  }
}

export type ChatDialect =
  | "deepseek"
  | "openai_chat"
  | "gemini_openai"
  | "xai"
  | "kimi"
  | "qwen"
  | "glm"
  | "minimax"
  | "openrouter"
  | "local";

export function detectChatDialect(request: ModelTurnRequest): ChatDialect {
  if (request.route === "openrouter") return "openrouter";
  if (request.route === "ollama" || request.route === "lm_studio") return "local";
  const provider = request.profile.provider.toLowerCase();
  const model = request.model.toLowerCase();
  if (provider === "deepseek" || model.startsWith("deepseek")) return "deepseek";
  if (provider === "gemini" || provider === "google" || model.startsWith("gemini")) return "gemini_openai";
  if (provider === "xai" || model.startsWith("grok")) return "xai";
  if (provider === "kimi" || provider === "moonshot" || model.includes("kimi")) return "kimi";
  if (provider === "qwen" || provider === "dashscope" || model.includes("qwen")) return "qwen";
  if (provider === "glm" || provider === "zhipu" || model.startsWith("glm")) return "glm";
  if (provider === "minimax" || model.includes("minimax")) return "minimax";
  if (provider === "openai") return "openai_chat";
  return "local";
}

function applyReasoningDialect(
  body: Record<string, unknown>,
  dialect: ChatDialect,
  request: ModelTurnRequest,
): void {
  const effort = request.reasoningEffort;
  if (dialect === "deepseek") {
    if (effort === "off") {
      body.thinking = { type: "disabled" };
      if (request.temperature !== undefined) body.temperature = request.temperature;
    } else if (effort !== undefined) {
      body.thinking = { type: "enabled" };
      body.reasoning_effort = effort;
    } else if (request.temperature !== undefined) {
      body.temperature = request.temperature;
    }
    return;
  }

  if (dialect === "openrouter") {
    if (effort === "off") {
      body.reasoning = { enabled: false };
      if (request.temperature !== undefined) body.temperature = request.temperature;
    } else if (effort !== undefined) {
      body.reasoning = { effort };
    } else if (request.temperature !== undefined) {
      body.temperature = request.temperature;
    }
    if (request.cache?.lineageKey) body.session_id = request.cache.lineageKey;
    return;
  }

  if (dialect === "gemini_openai") {
    const allowsMinimal = /(gemini-helium|gemini-3-flash|gemini-3\.1-flash-lite)/i.test(request.model);
    if (effort && effort !== "off") {
      body.reasoning_effort = effort === "max" ? "xhigh" : effort;
    } else if (effort === "off" && allowsMinimal) {
      body.reasoning_effort = "minimal";
    }
    body.temperature = 1.0;
    return;
  }

  if (dialect === "xai") {
    if (/^grok-4\.[3567]/i.test(request.model) && effort && effort !== "off") {
      body.reasoning_effort = effort === "max" ? "xhigh" : effort;
    } else if (request.temperature !== undefined) {
      body.temperature = request.temperature;
    }
    return;
  }

  if (dialect === "kimi") {
    if (/k3/i.test(request.model)) {
      if (effort && effort !== "off") body.reasoning_effort = effort;
    } else if (effort !== undefined) {
      body.thinking = { type: effort === "off" ? "disabled" : "enabled" };
    }
    if (effort === "off" && request.temperature !== undefined) body.temperature = request.temperature;
    return;
  }

  if (dialect === "qwen") {
    if (effort !== undefined) body.enable_thinking = effort !== "off";
    if (effort === "off" && request.temperature !== undefined) body.temperature = request.temperature;
    return;
  }

  if (dialect === "glm") {
    if (effort !== undefined) body.thinking = { type: effort === "off" ? "disabled" : "enabled" };
    if (effort && effort !== "off") body.reasoning_effort = effort;
    if (request.tools.length > 0 && /glm-5\.2/i.test(request.model)) body.tool_stream = true;
    return;
  }

  if (dialect === "minimax") {
    if (effort && effort !== "off") body.reasoning_effort = effort === "max" ? "high" : effort;
    body.temperature = request.temperature ?? 1.0;
    return;
  }

  if (dialect === "openai_chat") {
    const openAiReasoning = /^(gpt-[5-9]|o\d)/.test(request.model);
    if (openAiReasoning) {
      // GPT-6 Astra/Sol forbid reasoning_effort="none"; only send valid reasoning effort when thinking is requested.
      if (effort && effort !== "off") {
        body.reasoning_effort = effort === "max" ? "high" : effort;
      }
    } else if (request.temperature !== undefined) {
      body.temperature = request.temperature;
    }
    return;
  }

  // Local OpenAI-compatible servers (Ollama / LM Studio / custom)
  if (effort === "off") {
    body.thinking = { type: "disabled" };
    if (request.temperature !== undefined) body.temperature = request.temperature;
  } else if (effort !== undefined) {
    body.thinking = { type: "enabled" };
    body.reasoning_effort = effort;
  } else if (request.temperature !== undefined) {
    body.temperature = request.temperature;
  }
}

export function prepareOpenAICompatibleChat(
  request: ModelTurnRequest,
  options: AdapterCallOptions,
): PreparedHttpRequest {
  const dialect = detectChatDialect(request);
  const hasTools = request.profile.supportsToolCalling && request.tools.length > 0;
  const systemText = [request.prefix.zone1, request.prefix.zone2].filter((text) => text.trim().length > 0).join("\n\n");
  const messages: unknown[] = [{ role: "system", content: systemText }];
  const explicit = explicitBreakpointsOn({
    provider: request.profile.provider,
    route: request.route,
    model: request.model,
    cache: request.cache,
    stableMessageCount: request.stableMessageCount,
    messageCount: request.messages.length,
  });
  // The index in `messages` where each conversation message ends (replay-only messages send nothing).
  const endOf: number[] = [];
  for (const message of request.messages) {
    if (!isReplayOnlyMessage(message)) messages.push(toChatMessage(message, dialect, hasTools));
    endOf.push(messages.length);
  }
  if (explicit) {
    const stable = request.stableMessageCount ?? 0;
    markExplicitChatBreakpoints(messages as Record<string, unknown>[], systemText, stable > 0 ? endOf[stable - 1]! : 0);
  }
  // Claude behind OpenRouter caches only what is marked; DeepSeek, OpenAI and Gemini cache on their own.
  if (request.route === "openrouter" && request.model.startsWith("anthropic/") && cachingEnabled(request.cache)) {
    const stable = request.stableMessageCount ?? request.messages.length;
    markForClaude(
      messages as Record<string, unknown>[],
      anthropicCacheControl(request.cache),
      stable > 0 ? endOf[Math.min(stable, endOf.length) - 1]! - 1 : -1,
    );
  }
  const body: Record<string, unknown> = {
    model: request.model,
    stream: true,
    messages,
  };
  Object.assign(
    body,
    openAiCacheBodyFields(request.cache, request.profile.provider, request.route, request.model),
  );
  if (explicit) body.prompt_cache_options = { mode: "explicit" };
  const localRoute = request.route === "ollama" || request.route === "lm_studio";
  if (!localRoute) body.stream_options = { include_usage: true };
  if (
    ((request.expectJson === true && request.tools.length === 0) || request.responseSchema !== undefined) &&
    supportsOpenAiJsonMode(request.route, request.model)
  ) {
    body.response_format = { type: "json_object" };
  }
  // DeepSeek Chat Completions omits parallel_tool_calls from its request reference.
  if (request.profile.supportsParallelToolCalls && dialect !== "deepseek") body.parallel_tool_calls = true;
  const openAiReasoning = dialect === "openai_chat" && /^(gpt-[5-9]|o\d)/.test(request.model);
  if (request.maxOutputTokens !== undefined) body[openAiReasoning ? "max_completion_tokens" : "max_tokens"] = request.maxOutputTokens;
  applyReasoningDialect(body, dialect, request);
  if (hasTools) {
    body.tools = request.tools
      .filter((tool) => tool.kind === "function")
      .map((tool) => ({
        type: "function",
        function: {
          name: wireToolName(tool.name),
          description: tool.description,
          parameters: tool.parameters,
        },
      }));
  }
  const extraHeaders: Record<string, string> = { authorization: `Bearer ${options.apiKey}` };
  if (dialect === "xai" && request.cache?.lineageKey) {
    extraHeaders["x-grok-conv-id"] = request.cache.lineageKey;
  }
  return {
    url: chatCompletionsUrl(options.baseUrl),
    headers: identityHeaders(
      extraHeaders,
      request.clientRequestId,
      request.idempotencyKey,
    ),
    body,
    opaque: new Set<unknown>(),
    outputBudget: localOutputBudget(request),
    clientRequestId: request.clientRequestId,
    idempotencyKey: request.idempotencyKey,
    protocol: "openai_compatible_chat",
    model: request.model,
    route: request.route,
  };
}

/**
 * Explicit breakpoints (GPT-5.6 and later): on the system message and on the last stable message. Content becomes a
 * block array, and a message with no text (a tool call) is passed over for the nearest one before it.
 */
function markExplicitChatBreakpoints(messages: Record<string, unknown>[], systemText: string, lastStableEnd: number): void {
  if (systemText.length > 0) messages[0] = { role: "system", content: [{ type: "text", text: systemText, prompt_cache_breakpoint: EXPLICIT_BREAKPOINT }] };
  for (let index = Math.min(lastStableEnd, messages.length) - 1; index >= 1; index -= 1) {
    const message = messages[index];
    if (message === undefined) continue;
    const blocks: Record<string, unknown>[] | null = typeof message.content === "string"
      ? (message.content.length > 0 ? [{ type: "text", text: message.content }] : null)
      : Array.isArray(message.content) && message.content.length > 0 ? (message.content as Record<string, unknown>[]) : null;
    if (blocks === null) continue;
    messages[index] = { ...message, content: [...blocks.slice(0, -1), { ...blocks[blocks.length - 1], prompt_cache_breakpoint: EXPLICIT_BREAKPOINT }] };
    return;
  }
}

/**
 * Two breakpoints: the end of the system prompt, and the end of the last stable message (what will be sent again
 * next turn). `lastStable` is the index in `messages`; a negative index means there is no stable message to mark.
 */
function markForClaude(messages: Record<string, unknown>[], control: Record<string, unknown>, lastStable: number): void {
  for (const index of new Set([0, lastStable])) {
    const message = messages[index];
    if (!message || index < 0 || typeof message.content !== "string" || message.content.length === 0) continue;
    messages[index] = { ...message, content: [{ type: "text", text: message.content, cache_control: control }] };
  }
}

function chatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  if (trimmed.endsWith("/v1")) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

function supportsOpenAiJsonMode(route: ModelTurnRequest["route"], model: string): boolean {
  if (route === "api_key") return true;
  if (route === "openrouter") {
    return !model.toLowerCase().startsWith("anthropic/");
  }
  return false;
}

function toChatMessage(
  message: ConversationMessage,
  dialect: ChatDialect,
  hasTools: boolean,
): Record<string, unknown> {
  if (message.role === "tool") {
    return { role: "tool", tool_call_id: message.toolCallId ?? "", content: message.text };
  }
  if (message.role === "assistant") {
    const hasToolCalls = Boolean(message.toolCalls && message.toolCalls.length > 0);
    const out: Record<string, unknown> = {
      role: "assistant",
      content: message.text.length > 0 ? message.text : (hasToolCalls ? null : ""),
    };
    if (dialect === "deepseek" && hasTools) {
      // V2 P2.1: DeepSeek V4 thinking+tools returns HTTP 400 if reasoning_content is omitted or null on any prior assistant turn.
      out.reasoning_content = message.reasoningText ?? "";
    } else if (
      message.reasoningText !== undefined &&
      (dialect === "kimi" || dialect === "minimax" || dialect === "glm" || dialect === "local") &&
      (hasTools || dialect === "kimi")
    ) {
      out.reasoning_content = message.reasoningText;
    }
    if (dialect === "openrouter" && message.reasoningDetails !== undefined) {
      out.reasoning_details = message.reasoningDetails;
    }
    if (hasToolCalls && message.toolCalls) {
      out.tool_calls = message.toolCalls.map((call) => {
        const wire: Record<string, unknown> = {
          id: call.callId,
          type: "function",
          function: { name: wireToolName(call.name), arguments: call.rawArguments },
        };
        if (dialect === "gemini_openai" && call.providerMeta?.extra_content !== undefined) {
          wire.extra_content = call.providerMeta.extra_content;
        }
        return wire;
      });
    }
    return out;
  }
  if (message.role === "user" && message.images?.length) {
    const pictures = message.images.map((image) => ({ type: "image_url", image_url: { url: `data:${image.mimeType};base64,${image.base64}` } }));
    return { role: "user", content: [{ type: "text", text: message.text }, ...pictures] };
  }
  return { role: message.role, content: message.text };
}

interface ToolAccumulator {
  id: string;
  name: string;
  raw: string;
  extraContent?: unknown;
}

class ChatTranslator implements SseTranslator {
  private usageValue = emptyTokenUsage();
  private stop: StopReason = "end_turn";
  private readonly tools = new Map<number, ToolAccumulator>();
  private flushed = false;

  push(frame: SseFrame): StreamEvent[] {
    if (frame.data === "[DONE]") return this.flushTools();
    const record = parseJsonRecord(frame.data);
    if (!record) return [];
    const usage = asRecord(record.usage);
    if (usage) this.usageValue = usageFromChat(usage, this.usageValue.costMicroUsd);
    const choice = Array.isArray(record.choices) ? asRecord(record.choices[0]) : null;
    if (!choice) return [];
    const events: StreamEvent[] = [];
    const delta = asRecord(choice.delta);
    const reasoning = asString(delta?.reasoning_content) ?? asString(delta?.reasoning);
    if (reasoning) events.push({ type: "reasoning_delta", text: reasoning });
    const content = asString(delta?.content);
    if (content) events.push({ type: "text_delta", text: content });
    const toolCalls = delta?.tool_calls;
    if (Array.isArray(toolCalls)) {
      for (const entry of toolCalls) {
        const tool = asRecord(entry);
        if (!tool) continue;
        const index = readIntegerField(tool, "index") ?? 0;
        const current = this.tools.get(index) ?? { id: "", name: "", raw: "" };
        const id = asString(tool.id);
        const name = asString(asRecord(tool.function)?.name);
        const args = asString(asRecord(tool.function)?.arguments) ?? "";
        if (id) current.id = id;
        if (name) current.name = name;
        if (tool.extra_content !== undefined) current.extraContent = tool.extra_content;
        current.raw += args;
        this.tools.set(index, current);
        if (args.length > 0) {
          events.push({
            type: "tool_call_delta",
            callId: current.id || `call_${index}`,
            name: current.name,
            argumentsDelta: args,
          });
        }
      }
    }
    const finish = asString(choice.finish_reason);
    if (finish === "tool_calls") {
      this.stop = "tool_use";
      events.push(...this.flushTools());
    } else if (finish === "length" || finish === "max_tokens") {
      this.stop = "max_tokens";
      events.push(...this.flushTruncatedTools());
    } else if (finish === "stop") {
      this.stop = "end_turn";
    } else if (finish === "content_filter") {
      this.stop = "refusal";
    }
    return events;
  }

  finish(): StreamEvent[] {
    return this.flushTools();
  }

  usage(): TokenUsage {
    return this.usageValue;
  }

  stopReason(): StopReason {
    return this.stop;
  }

  private flushTruncatedTools(): StreamEvent[] {
    if (this.flushed || this.tools.size === 0) return [];
    this.flushed = true;
    const events: StreamEvent[] = [];
    for (const [index, tool] of this.tools) {
      const callId = tool.id || `call_${index}`;
      events.push({
        type: "malformed_tool_args",
        item: malformedToolArgs(callId, tool.name, tool.raw, "tool arguments truncated at max_tokens limit"),
      });
    }
    return events;
  }

  private flushTools(): StreamEvent[] {
    if (this.flushed || this.tools.size === 0) return [];
    if (this.stop === "max_tokens") return this.flushTruncatedTools();
    this.flushed = true;
    const events: StreamEvent[] = [];
    for (const [index, tool] of this.tools) {
      const callId = tool.id || `call_${index}`;
      const parsed = parseToolArguments(tool.raw);
      if (!parsed.ok) {
        events.push({
          type: "malformed_tool_args",
          item: malformedToolArgs(callId, tool.name, tool.raw, parsed.error),
        });
        continue;
      }
      events.push({
        type: "tool_call",
        call: {
          callId,
          name: tool.name,
          arguments: parsed.value,
          rawArguments: tool.raw,
          ...(tool.extraContent !== undefined ? { providerMeta: { extra_content: tool.extraContent } } : {}),
        },
      });
    }
    if (events.length > 0 && this.stop === "end_turn") this.stop = "tool_use";
    return events;
  }
}

export function usageFromChat(usage: Record<string, unknown>, fallbackCostMicroUsd: number | null): TokenUsage {
  const inputTokens = readIntegerField(usage, "prompt_tokens") ?? 0;
  const outputTokens = readIntegerField(usage, "completion_tokens") ?? 0;
  const cacheReadInputTokens =
    readIntegerField(asRecord(usage.prompt_tokens_details), "cached_tokens") ??
    readIntegerField(usage, "prompt_cache_hit_tokens") ??
    0;
  const totalTokens = readIntegerField(usage, "total_tokens") ?? inputTokens + outputTokens;
  const costMicroUsd = parseUsageCostMicroUsd(usage.cost) ?? fallbackCostMicroUsd;
  const reasoningTokens =
    readIntegerField(asRecord(usage.completion_tokens_details), "reasoning_tokens") ??
    readIntegerField(usage, "reasoning_tokens") ??
    0;
  return {
    inputTokens,
    outputTokens,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens,
    reasoningTokens,
    totalTokens,
    costMicroUsd,
  };
}

function parseUsageCostMicroUsd(raw: unknown): number | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0 || raw > 9_000_000_000) return null;
    return usdToMicroUnits(raw.toFixed(6));
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    try {
      return usdToMicroUnits(trimmed);
    } catch {
      const numeric = Number(trimmed.replace(/^\$/, ""));
      if (!Number.isFinite(numeric) || numeric < 0 || numeric > 9_000_000_000) return null;
      return usdToMicroUnits(numeric.toFixed(6));
    }
  }
  return null;
}
