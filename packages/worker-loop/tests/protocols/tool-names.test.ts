// covers: AREA-EXEC — EF's dotted tool names go out in the form Anthropic and OpenAI accept, and come back as they were.
import { describe, expect, it } from "vitest";
import {
  AnthropicMessagesAdapter,
  OpenAICompatibleChatAdapter,
  prepareAnthropicMessages,
  prepareGemini,
  prepareOpenAIResponses,
  wireRequestText,
  type ModelProtocolAdapter,
  type StreamEvent,
} from "../../src/protocols/index.js";
import { callOptions, profiles, request, sse, sseData } from "./support.js";

const roster = profiles();
const ACCEPTED = /^[A-Za-z0-9_-]{1,64}$/;
const tools = ["harness.run", "kb.search", "read_file"].map((name) => ({
  name,
  description: name,
  kind: "function" as const,
  parameters: { type: "object", properties: {} },
}));
const replayed = { role: "assistant" as const, text: "", toolCalls: [{ callId: "c1", name: "notes.update", rawArguments: "{}" }] };

async function called(adapter: ModelProtocolAdapter, payload: string, model: "claude-sonnet" | "gpt-5"): Promise<{ sent: string[]; got: string[] }> {
  let sent: string[] = [];
  const fetchImpl: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { tools: Array<{ name?: string; function?: { name: string } }> };
    sent = body.tools.map((tool) => tool.function?.name ?? tool.name ?? "");
    return new Response(payload, { headers: { "content-type": "text/event-stream" } });
  };
  const got: string[] = [];
  const events: AsyncIterable<StreamEvent> = adapter.stream(
    request({ model, profile: roster[model]!, route: "api_key", tools }),
    callOptions("https://example.test", { fetchImpl }),
  );
  for await (const event of events) if (event.type === "tool_call") got.push(event.call.name);
  return { sent, got };
}

describe("tool names on the wire", () => {
  it("Claude", async () => {
    const payload = [
      sse("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "harness_run", input: {} } }),
      sse("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{}" } }),
      sse("content_block_stop", { type: "content_block_stop", index: 0 }),
      sse("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 1 } }),
      sse("message_stop", { type: "message_stop" }),
    ].join("");
    const { sent, got } = await called(new AnthropicMessagesAdapter(), payload, "claude-sonnet");
    expect(sent.every((name) => ACCEPTED.test(name))).toBe(true);
    expect(got).toEqual(["harness.run"]);
  });

  it("Chat Completions", async () => {
    const payload = [
      sseData({ choices: [{ delta: { tool_calls: [{ index: 0, id: "t1", function: { name: "kb_search", arguments: "{}" } }] } }] }),
      sseData({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
      "data: [DONE]\n\n",
    ].join("");
    const { sent, got } = await called(new OpenAICompatibleChatAdapter(), payload, "gpt-5");
    expect(sent.every((name) => ACCEPTED.test(name))).toBe(true);
    expect(got).toEqual(["kb.search"]);
  });

  it("an earlier call sent back keeps the accepted form", () => {
    const options = { baseUrl: "https://example.test", apiKey: "local-test-key-0123456789" };
    const claude = prepareAnthropicMessages(request({ model: "claude-sonnet", profile: roster["claude-sonnet"]!, route: "api_key", messages: [replayed] }), options);
    const responses = prepareOpenAIResponses(request({ model: "gpt-5", profile: roster["gpt-5"]!, route: "api_key", messages: [replayed] }), options);
    expect(JSON.stringify(claude.body)).toContain("notes_update");
    expect(JSON.stringify(responses.body)).not.toContain("notes.update");
  });
});

describe("how much a step thinks", () => {
  const options = { baseUrl: "https://example.test", apiKey: "local-test-key-0123456789" };
  const claude = (model: string, reasoningEffort: "off" | "high") =>
    prepareAnthropicMessages({ ...request({ model: "claude-sonnet", profile: roster["claude-sonnet"]!, route: "api_key" }), model, reasoningEffort }, options)
      .body as { output_config?: unknown };

  it("is turned down for a step that asked for little, on models that accept it", () => {
    expect(claude("claude-sonnet-5-6", "off").output_config).toEqual({ effort: "low" });
    expect(claude("claude-sonnet-5-6", "high").output_config).toBeUndefined();
    expect(claude("claude-haiku-4-5", "off").output_config).toBeUndefined();
  });

  it("does the same for Gemini, and sends no empty parameter list", () => {
    const gemini = prepareGemini(
      { ...request({ model: "gemini-flash", profile: roster["gemini-flash"]!, route: "ai_studio" as never, tools }), model: "gemini-3.8-flash", reasoningEffort: "low" },
      options,
    ).body as { generationConfig: unknown; tools: Array<{ functionDeclarations: Array<Record<string, unknown>> }> };
    expect(gemini.generationConfig).toMatchObject({ thinkingConfig: { thinkingLevel: "low" } });
    expect(gemini.tools[0]!.functionDeclarations[0]).not.toHaveProperty("parameters");
  });
});

describe("the pinned part of a worker request", () => {
  const rules = "Use kb.search to look things up.\nStay in scope.";
  const body = `[zone:kernel]\n${rules}\n[zone:task]\nTools:\n- kb.search\n- kb.read_note\nthen harness.run\n[zone:history]\nfile says kb.search and Stay in scope.`;

  it("says the kernel rules once, names tools as they are sent, and lists none that was not offered", () => {
    const sent = wireRequestText(body, rules, ["kb.search", "harness.run"]);
    const [pinned, history] = sent.split("\n[zone:history]");
    expect(pinned).toBe("[zone:kernel]\n[zone:task]\nTools:\n- kb_search\nthen harness_run");
    expect(history).toBe("\nfile says kb.search and Stay in scope.");
  });
});
