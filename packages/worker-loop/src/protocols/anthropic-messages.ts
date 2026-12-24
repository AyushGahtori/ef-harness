import { cacheSegments } from "../executor/context-builder.js";
import { AnthropicBreakpointBudget, anthropicCacheControl, cachingEnabled } from "./cache-policy.js";
import { assertRoute } from "./profiles.js";
import { classifyProviderFailure } from "./errors.js";
import { asRecord, asString, parseJsonRecord, type SseFrame } from "./sse.js";
import type { SecretRedactorPort } from "./telemetry-port.js";
import {
  identityHeaders,
  joinUrl,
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
  type ThinkingBlock,
} from "./types.js";
import { emptyTokenUsage, mergeTokenUsage, readIntegerField, type TokenUsage } from "./usage.js";

export class AnthropicMessagesAdapter implements ModelProtocolAdapter {
  readonly protocol = "anthropic_messages" as const;
  readonly adapterName = "AnthropicMessagesAdapter";

  stream(request: ModelTurnRequest, options: AdapterCallOptions): AsyncIterable<StreamEvent> {
    assertModelTurnRequest(request);
    assertRoute(this.protocol, request.route, ["api_key"]);
    const prepared = prepareAnthropicMessages(request, options);
    const events = postProviderStream(
      prepared,
      options,
      () =>
        new AnthropicTranslator(options.redactor, request.clientRequestId, request.idempotencyKey),
    );
    return withOwnToolNames(events, request.tools);
  }
}

export function prepareAnthropicMessages(
  request: ModelTurnRequest,
  options: AdapterCallOptions,
): PreparedHttpRequest {
  const opaque = new Set<unknown>();
  const caching = cachingEnabled(request.cache);
  const control = anthropicCacheControl(request.cache);
  const breakpoints = new AnthropicBreakpointBudget();
  const body: Record<string, unknown> = {
    model: request.model,
    max_tokens: request.maxOutputTokens ?? request.profile.maxOutputTokens,
    stream: true,
    // Anthropic rejects an empty text block, and a breakpoint on one would waste a slot, so a blank
    // zone is left out. The other zone keeps its breakpoint.
    system: [request.prefix.zone1, request.prefix.zone2]
      .filter((text) => text.trim().length > 0)
      .map((text) => ({
        type: "text",
        text,
        ...(caching && breakpoints.take() ? { cache_control: control } : {}),
      })),
    messages: request.messages
      .filter((message) => message.role !== "system")
      .map((message) => toAnthropicMessage(message, opaque)),
  };
  const tools: Record<string, unknown>[] = request.tools
    .filter((tool) => tool.kind === "function")
    .map((tool) => ({
      name: wireToolName(tool.name),
      description: tool.description,
      input_schema: tool.parameters,
    }));
  // Added after the function tools so their cache marker stays where it was.
  const search = request.webSearch ? [{ type: "web_search_20250305", name: "web_search", max_uses: request.webSearch.maxUses }] : [];
  if (tools.length > 0 || search.length > 0) {
    // Breakpoint budget (max four): system zone 1, system zone 2, last tool, conversation tail.
    // Tools come first in the cached prefix, so one marker on the last tool covers all of them.
    const last = tools[tools.length - 1];
    if (caching && last !== undefined && breakpoints.take()) {
      tools[tools.length - 1] = { ...last, cache_control: control };
    }
    body.tools = [...tools, ...search];
  }
  if (caching && breakpoints.take()) markConversationTail(body.messages as Record<string, unknown>[], control);
  if (request.temperature !== undefined && acceptsSampling(request.model)) body.temperature = request.temperature;
  // Only ever downwards: a step asked to think little saves output tokens; other steps keep the model's default.
  if ((request.reasoningEffort === "off" || request.reasoningEffort === "low") && acceptsEffort(request.model)) {
    body.output_config = { effort: "low" };
  }
  return {
    url: messagesUrl(options.baseUrl),
    headers: identityHeaders(
      {
        "x-api-key": options.apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "interleaved-thinking-2025-05-14",
      },
      request.clientRequestId,
      request.idempotencyKey,
    ),
    body,
    opaque,
    outputBudget: localOutputBudget(request),
    clientRequestId: request.clientRequestId,
    idempotencyKey: request.idempotencyKey,
    protocol: "anthropic_messages",
    model: request.model,
    route: request.route,
  };
}

/** Claude 4.7 and later (and the 5 family) answer 400 to a sampling setting. */
function acceptsSampling(model: string): boolean {
  return !/claude-(fable|mythos)|claude-(opus|sonnet|haiku)-(4-[7-9]|[5-9])/.test(model);
}

/** `output_config.effort` exists from the 4.6 Sonnet and Opus models on, and on Haiku from 5. */
function acceptsEffort(model: string): boolean {
  return /claude-(fable|mythos)|claude-(opus|sonnet)-(4-[6-9]|[5-9])|claude-haiku-[5-9]/.test(model);
}

/** A base that already ends in `/v1` (the provider relay's does) must not get a second one. */
function messagesUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return trimmed.endsWith("/v1") ? `${trimmed}/messages` : joinUrl(trimmed, "/v1/messages");
}

/**
 * Puts the last breakpoint on the end of the conversation, so the next call of a growing history or
 * tool loop reads everything before its new messages from the cache instead of paying for it again.
 */
function markConversationTail(
  messages: Record<string, unknown>[],
  control: Record<string, unknown>,
): void {
  const index = messages.length - 1;
  const last = messages[index];
  if (last === undefined) return;
  const content = last.content;
  if (typeof content === "string") {
    if (content.length === 0) return;
    // A worker body ends in a part that changes each step: a marker there would be written and never read.
    const zoned = cacheSegments(content);
    if (zoned) {
      const blocks: Record<string, unknown>[] = zoned.stable.map((text) => ({ type: "text", text }));
      blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control: control };
      messages[index] = { ...last, content: [...blocks, { type: "text", text: zoned.volatile }] };
      return;
    }
    messages[index] = { ...last, content: [{ type: "text", text: content, cache_control: control }] };
    return;
  }
  if (!Array.isArray(content) || content.length === 0) return;
  const blocks = [...(content as Record<string, unknown>[])];
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i];
    // Thinking blocks cannot carry a breakpoint; mark the nearest block before them instead.
    if (block === undefined || block.type === "thinking" || block.type === "redacted_thinking") continue;
    blocks[i] = { ...block, cache_control: control };
    messages[index] = { ...last, content: blocks };
    return;
  }
}

function toAnthropicMessage(
  message: ConversationMessage,
  opaque: Set<unknown>,
): Record<string, unknown> {
  if (message.role === "tool") {
    return {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: message.toolCallId ?? "",
          content: message.text,
        },
      ],
    };
  }
  if (message.role === "assistant") {
    const content: unknown[] = [];
    for (const block of message.thinkingBlocks ?? []) {
      content.push(opaqueThinking(block, opaque));
    }
    if (message.text.length > 0) content.push({ type: "text", text: message.text });
    for (const call of message.toolCalls ?? []) {
      const parsed = parseToolArguments(call.rawArguments);
      content.push({
        type: "tool_use",
        id: call.callId,
        name: wireToolName(call.name),
        input: parsed.ok ? parsed.value : { raw: call.rawArguments },
      });
    }
    return { role: "assistant", content };
  }
  if (message.images?.length) {
    const pictures = message.images.map((image) => ({ type: "image", source: { type: "base64", media_type: image.mimeType, data: image.base64 } }));
    return { role: "user", content: [...pictures, { type: "text", text: message.text }] };
  }
  return { role: "user", content: message.text };
}

function opaqueThinking(block: ThinkingBlock, opaque: Set<unknown>): Record<string, unknown> {
  const thinking = { type: "thinking", thinking: block.thinking, signature: block.signature };
  opaque.add(thinking);
  return thinking;
}

interface AnthropicBlock {
  type: "text" | "thinking" | "tool_use";
  text: string;
  thinking: string;
  signature: string;
  id: string;
  name: string;
  raw: string;
}

class AnthropicTranslator implements SseTranslator {
  private usageValue = emptyTokenUsage();
  private stop: StopReason = "end_turn";
  private readonly blocks = new Map<number, AnthropicBlock>();

  constructor(
    private readonly redactor: SecretRedactorPort | undefined,
    private readonly clientRequestId: string,
    private readonly idempotencyKey: string,
  ) {}

  push(frame: SseFrame): StreamEvent[] {
    const record = parseJsonRecord(frame.data);
    if (!record) return [];
    const type = asString(record.type) ?? frame.event;
    if (type === "error") {
      throw classifyProviderFailure({
        status: 400,
        headers: new Headers(),
        bodyText: this.redactor ? this.redactor.redact(frame.data) : frame.data,
        clientRequestId: this.clientRequestId,
        idempotencyKey: this.idempotencyKey,
      });
    }
    if (type === "message_start") {
      this.usageValue = usageFromAnthropic(
        asRecord(asRecord(record.message)?.usage),
        this.usageValue,
      );
      return [];
    }
    if (type === "content_block_start") {
      const index = readIntegerField(record, "index") ?? this.blocks.size;
      const block = asRecord(record.content_block);
      const blockType = asString(block?.type);
      if (blockType === "web_search_tool_result") return searchResults(block?.content);
      // The search request itself: its input is the provider's business, not a tool call to run.
      if (blockType === "server_tool_use") return [];
      this.blocks.set(index, {
        type: blockType === "thinking" || blockType === "tool_use" ? blockType : "text",
        text: asString(block?.text) ?? "",
        thinking: asString(block?.thinking) ?? "",
        signature: asString(block?.signature) ?? "",
        id: asString(block?.id) ?? `tool_${index}`,
        name: asString(block?.name) ?? "",
        raw: "",
      });
      return [];
    }
    if (type === "content_block_delta") {
      return this.applyDelta(record);
    }
    if (type === "content_block_stop") {
      return this.finishBlock(readIntegerField(record, "index") ?? -1);
    }
    if (type === "message_delta") {
      this.usageValue = usageFromAnthropic(asRecord(record.usage), this.usageValue);
      const reason = asString(asRecord(record.delta)?.stop_reason);
      if (reason === "tool_use") this.stop = "tool_use";
      else if (reason === "max_tokens") this.stop = "max_tokens";
      else if (reason === "end_turn") this.stop = "end_turn";
      else if (reason === "stop_sequence") this.stop = "stop";
      else if (reason === "refusal") this.stop = "refusal";
      return [];
    }
    return [];
  }

  finish(): StreamEvent[] {
    return [];
  }

  usage(): TokenUsage {
    return this.usageValue;
  }

  stopReason(): StopReason {
    return this.stop;
  }

  private applyDelta(record: Record<string, unknown>): StreamEvent[] {
    const index = readIntegerField(record, "index") ?? 0;
    const block = this.blocks.get(index);
    const delta = asRecord(record.delta);
    if (!block || !delta) return [];
    const deltaType = asString(delta.type);
    if (deltaType === "text_delta") {
      const text = asString(delta.text) ?? "";
      block.text += text;
      return text.length > 0 ? [{ type: "text_delta", text }] : [];
    }
    if (deltaType === "citations_delta") {
      // What the answer took from a page: the only page text EF sees in the clear.
      const citation = asRecord(delta.citation);
      const url = asString(citation?.url);
      const citedText = asString(citation?.cited_text);
      return url && citedText ? [{ type: "search_result", url, title: asString(citation?.title) ?? "", citedText }] : [];
    }
    if (deltaType === "thinking_delta") {
      block.thinking += asString(delta.thinking) ?? "";
      return [];
    }
    if (deltaType === "signature_delta") {
      block.signature += asString(delta.signature) ?? "";
      return [];
    }
    if (deltaType === "input_json_delta") {
      const partial = asString(delta.partial_json) ?? "";
      block.raw += partial;
      return [
        {
          type: "tool_call_delta",
          callId: block.id,
          name: block.name,
          argumentsDelta: partial,
        },
      ];
    }
    return [];
  }

  private finishBlock(index: number): StreamEvent[] {
    const block = this.blocks.get(index);
    if (!block) return [];
    if (block.type === "thinking") {
      return [{ type: "thinking_block", thinking: block.thinking, signature: block.signature }];
    }
    if (block.type === "tool_use") {
      const parsed = parseToolArguments(block.raw);
      if (!parsed.ok) {
        return [
          {
            type: "malformed_tool_args",
            item: malformedToolArgs(block.id, block.name, block.raw, parsed.error),
          },
        ];
      }
      return [
        {
          type: "tool_call",
          call: {
            callId: block.id,
            name: block.name,
            arguments: parsed.value,
            rawArguments: block.raw,
          },
        },
      ];
    }
    return [];
  }
}

/** The pages of one search. An error result is an object, not a list, and gives none. */
function searchResults(content: unknown): StreamEvent[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((entry): StreamEvent[] => {
    const record = asRecord(entry);
    const url = asString(record?.url);
    return url ? [{ type: "search_result", url, title: asString(record?.title) ?? "" }] : [];
  });
}

function usageFromAnthropic(
  usage: Record<string, unknown> | null,
  previous: TokenUsage,
): TokenUsage {
  if (!usage) return previous;
  const inputTokens = readIntegerField(usage, "input_tokens");
  const outputTokens = readIntegerField(usage, "output_tokens");
  const cacheCreationInputTokens = readIntegerField(usage, "cache_creation_input_tokens");
  const cacheReadInputTokens = readIntegerField(usage, "cache_read_input_tokens");
  const serverTools = asRecord(usage.server_tool_use);
  const webSearchRequests = serverTools ? readIntegerField(serverTools, "web_search_requests") : null;
  const merged = mergeTokenUsage(previous, {
    ...(webSearchRequests === null ? {} : { webSearchRequests }),
    ...(inputTokens === null ? {} : { inputTokens }),
    ...(outputTokens === null ? {} : { outputTokens }),
    ...(cacheCreationInputTokens === null ? {} : { cacheCreationInputTokens }),
    ...(cacheReadInputTokens === null ? {} : { cacheReadInputTokens }),
  });
  return mergeTokenUsage(merged, {
    totalTokens:
      merged.inputTokens +
      merged.cacheCreationInputTokens +
      merged.cacheReadInputTokens +
      merged.outputTokens,
  });
}
