import {
  EXPLICIT_BREAKPOINT,
  explicitBreakpointsOn,
  openAiCacheBodyFields,
  retryWithoutCacheBreakpoints,
} from "./cache-policy.js";
import { assertRoute } from "./profiles.js";
import { assertSiwcCompliantBody, classifyProviderFailure } from "./errors.js";
import { SiwcHostedToolError } from "./model-error.js";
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
  exemptReplayItems,
  isReplayOnlyMessage,
  localOutputBudget,
  malformedToolArgs,
  opaqueReplayItem,
  parseToolArguments,
  type AdapterCallOptions,
  type ConversationMessage,
  type EncryptedReasoningProbeResult,
  type ModelProtocolAdapter,
  type ModelTurnRequest,
  type StopReason,
  type StreamEvent,
  type ToolDefinition,
} from "./types.js";
import { emptyTokenUsage, readIntegerField, type TokenUsage } from "./usage.js";

export class OpenAIResponsesAdapter implements ModelProtocolAdapter {
  readonly protocol = "openai_responses" as const;
  readonly adapterName = "OpenAIResponsesAdapter";

  stream(request: ModelTurnRequest, options: AdapterCallOptions): AsyncIterable<StreamEvent> {
    assertModelTurnRequest(request);
    assertRoute(this.protocol, request.route, ["api_key", "siwc"]);
    // The first body is built here, so a request the route refuses throws at once, as it always has.
    let first: PreparedHttpRequest | null = prepareOpenAIResponses(request, options);
    const events = retryWithoutCacheBreakpoints(request.model, () => {
      const prepared = first ?? prepareOpenAIResponses(request, options);
      first = null;
      return postProviderStream(
        prepared,
        options,
        () =>
          new OpenAIResponsesTranslator(
            options.redactor,
            request.clientRequestId,
            request.idempotencyKey,
          ),
      );
    });
    return withOwnToolNames(events, request.tools);
  }

  async probeEncryptedReasoning(
    request: ModelTurnRequest,
    options: AdapterCallOptions,
  ): Promise<EncryptedReasoningProbeResult> {
    const items = [];
    for await (const event of this.stream(request, options)) {
      if (event.type === "reasoning_item") items.push(event.item);
    }
    const supported = items.some((item) => {
      const value = JSON.parse(item.canonicalJson) as { encrypted_content?: unknown };
      return typeof value.encrypted_content === "string" && value.encrypted_content.length > 0;
    });
    return supported ? { supported: true, items } : { supported: false, items: [] };
  }
}

export function prepareOpenAIResponses(
  request: ModelTurnRequest,
  options: AdapterCallOptions,
): PreparedHttpRequest {
  if (request.route === "siwc") {
    const hosted = request.tools.filter((tool) => tool.kind === "hosted");
    if (hosted.length > 0) {
      throw new SiwcHostedToolError(hosted.map((tool) => tool.hostedType ?? tool.name));
    }
  }
  const replay = exemptReplayItems(request.replayItems);
  const opaque = new Set<unknown>(replay.opaque);
  const systemText = [request.prefix.zone1, request.prefix.zone2].filter((text) => text.trim().length > 0).join("\n");
  const input: unknown[] = [{ role: "system", content: systemText }];
  const messages = [...request.messages];
  const explicit = explicitBreakpointsOn({
    provider: request.profile.provider,
    route: request.route,
    model: request.model,
    cache: request.cache,
    stableMessageCount: request.stableMessageCount,
    messageCount: messages.length,
  });
  // Where each message's items end in `input`, so the last stable message can be marked.
  const endOf: number[] = new Array<number>(messages.length).fill(0);
  let lastAssistantIdx = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "assistant") {
      lastAssistantIdx = i;
      break;
    }
  }
  const splitAt =
    lastAssistantIdx >= 0 ? lastAssistantIdx : messages.length > 0 ? messages.length - 1 : 0;
  const appendAt = (index: number): void => {
    appendResponsesMessage(input, messages[index]!, opaque);
    endOf[index] = input.length;
  };
  for (let index = 0; index < splitAt; index += 1) appendAt(index);
  for (const item of replay.values) input.push(item);
  for (let index = splitAt; index < messages.length; index += 1) appendAt(index);
  if (explicit) {
    const stable = request.stableMessageCount ?? 0;
    markExplicitBreakpoints(input, systemText, stable > 0 ? endOf[stable - 1]! : 0);
  }

  const body: Record<string, unknown> = {
    model: request.model,
    input,
    stream: true,
    store: false,
  };
  if (request.route !== "siwc") {
    if (request.maxOutputTokens !== undefined) body.max_output_tokens = request.maxOutputTokens;
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (request.previousResponseId !== undefined)
      body.previous_response_id = request.previousResponseId;
    if (request.store === true) body.store = true;
  }
  Object.assign(
    body,
    openAiCacheBodyFields(request.cache, request.profile.provider, request.route, request.model),
  );
  if (explicit) body.prompt_cache_options = { mode: "explicit" };
  const tools = request.tools
    .filter((tool) => tool.kind !== "hosted" || request.route !== "siwc")
    .map(toResponsesTool);
  const include: string[] = [];
  if (request.includeEncryptedReasoning !== false && request.profile.supportsReasoningReplay) {
    include.push("reasoning.encrypted_content");
  }
  // OpenAI's own web search (developers.openai.com/api/docs/guides/tools-web-search, read December 2026 through a
  // search tool's summary): "url_citation" annotations carry the URL and title, and "sources returns the complete
  // list of URLs the model consulted". max_tool_calls (API reference) bounds the built-in calls of one reply.
  // A ChatGPT sign-in takes no hosted tool, so it never gets one.
  if (request.webSearch && request.route !== "siwc") {
    // Left out, the place falls back to the United States (WebSearchTool in the openai npm package 7.82.1).
    tools.push({ type: "web_search", user_location: { type: "approximate" } });
    body.max_tool_calls = request.webSearch.maxUses;
    include.push("web_search_call.action.sources");
  }
  if (tools.length > 0) body.tools = tools;
  if (include.length > 0) body.include = include;
  if (request.route === "siwc") assertSiwcCompliantBody(body);
  return {
    url: joinUrl(options.baseUrl, "/responses"),
    headers: identityHeaders(
      { authorization: `Bearer ${options.apiKey}` },
      request.clientRequestId,
      request.idempotencyKey,
    ),
    body,
    opaque,
    outputBudget: localOutputBudget(request),
    clientRequestId: request.clientRequestId,
    idempotencyKey: request.idempotencyKey,
    protocol: "openai_responses",
    model: request.model,
    route: request.route,
  };
}

/**
 * Puts an explicit breakpoint on the system message and on the last stable message. A breakpoint needs a block array,
 * so a plain string is turned into one block. A stable message that has no text block (a tool result) is passed over
 * for the nearest one before it.
 */
function markExplicitBreakpoints(input: unknown[], systemText: string, lastStableEnd: number): void {
  if (systemText.length > 0) input[0] = { role: "system", content: [{ type: "input_text", text: systemText, prompt_cache_breakpoint: EXPLICIT_BREAKPOINT }] };
  for (let index = Math.min(lastStableEnd, input.length) - 1; index >= 1; index -= 1) {
    const item = input[index] as Record<string, unknown> | undefined;
    if (item === undefined || typeof item.role !== "string" || item.type === "function_call") continue;
    const role = item.role;
    const type = role === "assistant" ? "output_text" : "input_text";
    const blocks: Record<string, unknown>[] = typeof item.content === "string" ? [{ type, text: item.content }] : (item.content as Record<string, unknown>[]);
    if (!Array.isArray(blocks) || blocks.length === 0) continue;
    input[index] = { ...item, content: [...blocks.slice(0, -1), { ...blocks[blocks.length - 1], prompt_cache_breakpoint: EXPLICIT_BREAKPOINT }] };
    return;
  }
}

function appendResponsesMessage(
  target: unknown[],
  message: ConversationMessage,
  opaque: Set<unknown>,
): void {
  if (message.role === "assistant") {
    if (message.replayItems && message.replayItems.length > 0) {
      const perTurn = exemptReplayItems(message.replayItems);
      for (const item of perTurn.values) {
        opaque.add(item);
        target.push(item);
      }
    }
    // A replay-only message is just its reasoning items: no empty assistant message follows them.
    if (isReplayOnlyMessage(message)) return;
    if (message.toolCalls && message.toolCalls.length > 0) {
      if (message.text.length > 0) target.push({ role: "assistant", content: message.text });
      for (const call of message.toolCalls) {
        target.push({
          type: "function_call",
          call_id: call.callId,
          name: wireToolName(call.name),
          arguments: call.rawArguments,
        });
      }
      return;
    }
  }
  if (message.role === "tool") {
    target.push({
      type: "function_call_output",
      call_id: message.toolCallId ?? "",
      output: message.text,
    });
    return;
  }
  const role = message.role === "system" || message.role === "assistant" ? message.role : "user";
  if (role === "user" && message.images?.length) {
    const pictures = message.images.map((image) => ({ type: "input_image", image_url: `data:${image.mimeType};base64,${image.base64}` }));
    target.push({ role, content: [{ type: "input_text", text: message.text }, ...pictures] });
    return;
  }
  target.push({ role, content: message.text });
}

function toResponsesTool(tool: ToolDefinition): Record<string, unknown> {
  if (tool.kind === "custom") {
    return { type: "custom", name: wireToolName(tool.name), description: tool.description };
  }
  if (tool.kind === "hosted") {
    return { type: tool.hostedType ?? tool.name };
  }
  return {
    type: "function",
    name: wireToolName(tool.name),
    description: tool.description,
    parameters: tool.parameters,
  };
}

class OpenAIResponsesTranslator implements SseTranslator {
  private usageValue = emptyTokenUsage();
  private stop: StopReason = "end_turn";
  private sawTool = false;
  private readonly seenReasoning = new Set<string>();
  private readonly seenToolCalls = new Set<string>();
  private readonly args = new Map<string, { callId: string; name: string; raw: string }>();
  private readonly searches = new Set<string>();
  private readonly pages = new Set<string>();

  constructor(
    private readonly redactor: SecretRedactorPort | undefined,
    private readonly clientRequestId: string,
    private readonly idempotencyKey: string,
  ) {}

  push(frame: SseFrame): StreamEvent[] {
    if (frame.data === "[DONE]") return [];
    const record = parseJsonRecord(frame.data);
    if (!record) return [];
    const type = asString(record.type) ?? frame.event;
    // A reply that failed carries its error inside "response"; taken as empty, a failed search would look like one that found nothing.
    if (type === "error" || record.error || type === "response.failed") {
      throw classifyProviderFailure({
        status: 400,
        headers: new Headers(),
        bodyText: this.redactor ? this.redactor.redact(frame.data) : frame.data,
        clientRequestId: this.clientRequestId,
        idempotencyKey: this.idempotencyKey,
      });
    }
    if (type === "response.output_text.delta") {
      const delta = asString(record.delta) ?? "";
      return delta.length > 0 ? [{ type: "text_delta", text: delta }] : [];
    }
    if (type === "response.function_call_arguments.delta") {
      const delta = asString(record.delta) ?? "";
      const itemId = asString(record.item_id) ?? "call";
      const current = this.args.get(itemId) ?? { callId: itemId, name: "", raw: "" };
      current.raw += delta;
      this.args.set(itemId, current);
      return [
        { type: "tool_call_delta", callId: current.callId, name: current.name, argumentsDelta: delta },
      ];
    }
    if (type === "response.output_item.added") {
      this.seedAddedItem(record.item);
      return [];
    }
    if (type === "response.output_item.done") {
      return this.eventsFromItem(record.item);
    }
    if (type === "response.completed" || type === "response.incomplete") {
      const response = asRecord(record.response);
      this.usageValue = usageFromResponses(response?.usage);
      const reason = asString(asRecord(response?.incomplete_details)?.reason);
      if (reason === "max_output_tokens") this.stop = "max_tokens";
      else if (reason === "content_filter") this.stop = "refusal";
      const output = response?.output;
      const events: StreamEvent[] = [];
      if (Array.isArray(output)) {
        for (const item of output) events.push(...this.eventsFromItem(item));
      }
      if (this.sawTool && this.stop === "end_turn") this.stop = "tool_use";
      return events;
    }
    return [];
  }

  finish(): StreamEvent[] {
    if (this.sawTool && this.stop === "end_turn") this.stop = "tool_use";
    return [];
  }

  usage(): TokenUsage {
    return this.searches.size > 0 ? { ...this.usageValue, webSearchRequests: this.searches.size } : this.usageValue;
  }

  stopReason(): StopReason {
    return this.stop;
  }

  private seedAddedItem(value: unknown): void {
    const item = asRecord(value);
    if (!item || item.type !== "function_call") return;
    const itemId = asString(item.id) ?? asString(item.call_id) ?? "call";
    const callId = asString(item.call_id) ?? itemId;
    const name = asString(item.name) ?? "";
    const raw = asString(item.arguments) ?? "";
    const entry = { callId, name, raw };
    this.args.set(itemId, entry);
    if (callId !== itemId) this.args.set(callId, entry);
  }

  /** A page the search returned, said once. A citation marks words of the answer, not of the page: no quote. */
  private page(record: Record<string, unknown> | null): StreamEvent[] {
    const url = asString(record?.url);
    if (!url || this.pages.has(url)) return [];
    this.pages.add(url);
    return [{ type: "search_result", url, title: asString(record?.title) ?? "" }];
  }

  private eventsFromItem(value: unknown): StreamEvent[] {
    const item = asRecord(value);
    if (!item) return [];
    if (item.type === "web_search_call") {
      // Every call is counted for the fee, opened pages too: never less than the provider may bill.
      this.searches.add(asString(item.id) ?? String(this.searches.size));
      const sources = asRecord(item.action)?.sources;
      return Array.isArray(sources) ? sources.flatMap((source) => this.page(asRecord(source))) : [];
    }
    if (item.type === "message" && Array.isArray(item.content)) {
      return item.content.flatMap((part) => {
        const annotations = asRecord(part)?.annotations;
        return Array.isArray(annotations) ? annotations.flatMap((one) => (asRecord(one)?.type === "url_citation" ? this.page(asRecord(one)) : [])) : [];
      });
    }
    if (item.type === "reasoning") {
      const replay = opaqueReplayItem(item);
      if (this.seenReasoning.has(replay.canonicalJson)) return [];
      this.seenReasoning.add(replay.canonicalJson);
      return [{ type: "reasoning_item", item: replay }];
    }
    if (item.type === "function_call") {
      const itemId = asString(item.id) ?? asString(item.call_id) ?? "call";
      const rawCallId = asString(item.call_id);
      const tracked = this.args.get(itemId) ?? (rawCallId ? this.args.get(rawCallId) : undefined);
      const callId = rawCallId ?? tracked?.callId ?? itemId;
      if (this.seenToolCalls.has(callId)) return [];
      this.seenToolCalls.add(callId);
      this.sawTool = true;
      const name = asString(item.name) ?? tracked?.name ?? "";
      const itemArgs = asString(item.arguments);
      const raw =
        itemArgs !== null && itemArgs.length > 0 ? itemArgs : (tracked?.raw ?? itemArgs ?? "");
      const parsed = parseToolArguments(raw);
      if (!parsed.ok) {
        return [
          { type: "malformed_tool_args", item: malformedToolArgs(callId, name, raw, parsed.error) },
        ];
      }
      return [
        {
          type: "tool_call",
          call: { callId, name, arguments: parsed.value, rawArguments: raw },
        },
      ];
    }
    return [];
  }
}

function usageFromResponses(usage: unknown): TokenUsage {
  const record = asRecord(usage);
  if (!record) return emptyTokenUsage();
  const inputTokens = readIntegerField(record, "input_tokens") ?? 0;
  const outputTokens = readIntegerField(record, "output_tokens") ?? 0;
  const reasoningTokens =
    readIntegerField(asRecord(record.output_tokens_details), "reasoning_tokens") ?? 0;
  const cacheReadInputTokens =
    readIntegerField(asRecord(record.input_tokens_details), "cached_tokens") ?? 0;
  const totalTokens =
    readIntegerField(record, "total_tokens") ?? inputTokens + cacheReadInputTokens + outputTokens;
  return {
    inputTokens,
    outputTokens,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens,
    reasoningTokens,
    totalTokens,
    costMicroUsd: null,
  };
}
