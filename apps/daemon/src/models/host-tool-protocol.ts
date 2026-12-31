/**
 * The app's `session.generate` returns text only. A worker needs tool calls, so the relay tells the model which tools
 * exist, asks for them as JSON, and turns that reply back into the provider's own tool-call stream.
 */

export interface HostTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: unknown;
}

export interface HostToolCall {
  readonly id: string;
  readonly name: string;
  /** JSON text. Invalid JSON is passed on as it is, so the worker loop reports it to the model. */
  readonly arguments: string;
}

export interface HostReply {
  readonly text: string;
  readonly calls: readonly HostToolCall[];
}

export interface HostReplyUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Part of `inputTokens` that was read from the cache. */
  readonly cachedInputTokens?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Tool definitions from an OpenAI chat body (`tools[].function`) or an Anthropic messages body (`tools[]`). */
export function extractTools(rawBody: Buffer): HostTool[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.tools)) return [];
  return parsed.tools.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const spec = isRecord(entry.function) ? entry.function : entry;
    if (typeof spec.name !== "string") return [];
    return [{
      name: spec.name,
      description: typeof spec.description === "string" ? spec.description : "",
      parameters: spec.parameters ?? spec.input_schema ?? { type: "object", properties: {} },
    }];
  });
}

export function toolInstructions(tools: readonly HostTool[]): string {
  return [
    "## Tools",
    "You act only through the tools below. Reply with ONE JSON object and nothing else:",
    '{"say": "one short sentence", "tool_calls": [{"name": "tool name", "arguments": {}}]}',
    "Put every tool you need now in tool_calls; their results arrive in the next message.",
    "Escape newlines and quotes inside argument strings so the object is valid JSON.",
    "",
    ...tools.map((tool) => `- ${tool.name}: ${tool.description}\n  arguments schema: ${JSON.stringify(tool.parameters)}`),
  ].join("\n");
}

/** Every complete top-level `{…}` in the text, skipping braces inside strings. */
function jsonObjects(text: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (char === "\\") index += 1;
      else if (char === '"') inString = false;
    } else if (char === '"' && depth > 0) inString = true;
    else if (char === "{") {
      if (depth === 0) start = index;
      depth += 1;
    } else if (char === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0) found.push(text.slice(start, index + 1));
    }
  }
  return found;
}

export function parseToolReply(reply: string, nextId: () => string): HostReply {
  for (const candidate of jsonObjects(reply)) {
    let value: unknown;
    try {
      value = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (!isRecord(value) || !Array.isArray(value.tool_calls)) continue;
    const calls = value.tool_calls.flatMap((call) => {
      if (!isRecord(call) || typeof call.name !== "string") return [];
      const args = typeof call.arguments === "string" ? call.arguments : JSON.stringify(call.arguments ?? {});
      return [{ id: nextId(), name: call.name, arguments: args }];
    });
    return { text: typeof value.say === "string" ? value.say : "", calls };
  }
  // Meant as a tool request but not valid JSON: hand it on as a broken call, which the loop sends back to the model.
  if (/"tool_calls"\s*:\s*\[\s*\{/.test(reply)) {
    const name = /"name"\s*:\s*"([^"]+)"/.exec(reply)?.[1] ?? "unreadable_reply";
    return { text: "", calls: [{ id: nextId(), name, arguments: reply.slice(0, 4_000) }] };
  }
  return { text: reply, calls: [] };
}

const data = (value: unknown, event?: string): string =>
  `${event === undefined ? "" : `event: ${event}\n`}data: ${JSON.stringify(value)}\n\n`;

export function chatEventStream(model: string, reply: HostReply, usage: HostReplyUsage): string {
  const chunk = (delta: Record<string, unknown>, finish: string | null = null): string =>
    data({ object: "chat.completion.chunk", model, choices: [{ index: 0, delta, finish_reason: finish }] });
  return [
    reply.text.length > 0 ? chunk({ role: "assistant", content: reply.text }) : "",
    ...reply.calls.map((call, index) =>
      chunk({ tool_calls: [{ index, id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } }] }),
    ),
    chunk({}, reply.calls.length > 0 ? "tool_calls" : "stop"),
    data({
      object: "chat.completion.chunk",
      model,
      choices: [],
      usage: {
        prompt_tokens: usage.inputTokens,
        completion_tokens: usage.outputTokens,
        total_tokens: usage.inputTokens + usage.outputTokens,
        ...(usage.cachedInputTokens ? { prompt_tokens_details: { cached_tokens: usage.cachedInputTokens } } : {}),
      },
    }),
    "data: [DONE]\n\n",
  ].join("");
}

export function messagesEventStream(model: string, reply: HostReply, usage: HostReplyUsage): string {
  const blocks = [
    ...(reply.text.length > 0
      ? [{ start: { type: "text", text: "" }, delta: { type: "text_delta", text: reply.text } }]
      : []),
    ...reply.calls.map((call) => ({
      start: { type: "tool_use", id: call.id, name: call.name, input: {} },
      delta: { type: "input_json_delta", partial_json: call.arguments },
    })),
  ];
  return [
    data(
      { type: "message_start", message: { role: "assistant", model, usage: { input_tokens: usage.inputTokens, output_tokens: 0 } } },
      "message_start",
    ),
    ...blocks.flatMap((block, index) => [
      data({ type: "content_block_start", index, content_block: block.start }, "content_block_start"),
      data({ type: "content_block_delta", index, delta: block.delta }, "content_block_delta"),
      data({ type: "content_block_stop", index }, "content_block_stop"),
    ]),
    data(
      {
        type: "message_delta",
        delta: { stop_reason: reply.calls.length > 0 ? "tool_use" : "end_turn" },
        usage: { output_tokens: usage.outputTokens },
      },
      "message_delta",
    ),
    data({ type: "message_stop" }, "message_stop"),
  ].join("");
}
