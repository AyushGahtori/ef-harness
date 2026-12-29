import { cacheSegments } from "../executor/context-builder.js";
import { openAiCacheBodyFields, anthropicCacheControl, cachingEnabled } from "./cache-policy.js";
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
    return withOwnToolNames(postProviderStream(
      prepareOpenAICompatibleChat(request, options),
      options,
      () => new ChatTranslator(),
    ), request.tools);
  }
}

export function prepareOpenAICompatibleChat(
  request: ModelTurnRequest,
  options: AdapterCallOptions,
): PreparedHttpRequest {
  const messages: unknown[] = [
    {
      role: "system",
      content: [request.prefix.zone1, request.prefix.zone2].filter((text) => text.trim().length > 0).join("\n\n"),
    },
  ];
  for (const message of request.messages) messages.push(toChatMessage(message));
  // Claude behind OpenRouter caches only what is marked; DeepSeek, OpenAI and Gemini cache on their own.
  if (request.route === "openrouter" && request.model.startsWith("anthropic/") && cachingEnabled(request.cache)) {
    markForClaude(messages as Record<string, unknown>[], anthropicCacheControl(request.cache));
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
  const localRoute = request.route === "ollama" || request.route === "lm_studio";
  if (!localRoute) body.stream_options = { include_usage: true };
  if (
    ((request.expectJson === true && request.tools.length === 0) || request.responseSchema !== undefined) &&
    supportsOpenAiJsonMode(request.route, request.model)
  ) {
    body.response_format = { type: "json_object" };
  }
  if (request.profile.supportsParallelToolCalls) body.parallel_tool_calls = true;
  // OpenAI's reasoning models refuse `max_tokens`, the `thinking` field, a temperature, and (with function
  // tools on this endpoint) any reasoning effort but "none".
  const openAiReasoning = request.route === "api_key" && request.profile.provider === "openai" && /^(gpt-[5-9]|o\d)/.test(request.model);
  if (request.maxOutputTokens !== undefined) body[openAiReasoning ? "max_completion_tokens" : "max_tokens"] = request.maxOutputTokens;
  if (openAiReasoning) {
    if (request.profile.supportsToolCalling && request.tools.length > 0) body.reasoning_effort = "none";
    else if (request.reasoningEffort !== undefined && request.reasoningEffort !== "off") {
      body.reasoning_effort = request.reasoningEffort === "max" ? "high" : request.reasoningEffort;
    }
  } else if (request.reasoningEffort === "off") {
    body.thinking = { type: "disabled" };
    if (request.temperature !== undefined) body.temperature = request.temperature;
  } else if (request.reasoningEffort !== undefined) {
    body.thinking = { type: "enabled" };
    body.reasoning_effort = request.reasoningEffort;
  } else if (request.temperature !== undefined) {
    body.temperature = request.temperature;
  }
  if (request.profile.supportsToolCalling && request.tools.length > 0) {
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
  return {
    url: chatCompletionsUrl(options.baseUrl),
    headers: identityHeaders(
      { authorization: `Bearer ${options.apiKey}` },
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

/** Two breakpoints: the end of the system prompt, and the end of what will be sent again next turn. */
function markForClaude(messages: Record<string, unknown>[], control: Record<string, unknown>): void {
  for (const index of new Set([0, messages.length - 1])) {
    const message = messages[index];
    if (!message || typeof message.content !== "string" || message.content.length === 0) continue;
    const zoned = cacheSegments(message.content);
    const parts: Record<string, unknown>[] = (zoned?.stable ?? [message.content]).map((text) => ({ type: "text", text }));
    parts[parts.length - 1] = { ...parts[parts.length - 1], cache_control: control };
    messages[index] = { ...message, content: zoned ? [...parts, { type: "text", text: zoned.volatile }] : parts };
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

function toChatMessage(message: ConversationMessage): Record<string, unknown> {
  if (message.role === "tool") {
    return { role: "tool", tool_call_id: message.toolCallId ?? "", content: message.text };
  }
  if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
    return {
      role: "assistant",
      content: message.text.length > 0 ? message.text : null,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.callId,
        type: "function",
        function: { name: wireToolName(call.name), arguments: call.rawArguments },
      })),
    };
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
        call: { callId, name: tool.name, arguments: parsed.value, rawArguments: tool.raw },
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
