// covers: AREA-CONN — a worker on an app subscription model gets real tool calls through the relay
import {
  AnthropicMessagesAdapter,
  normalizeModelProfile,
  OpenAICompatibleChatAdapter,
  type ModelProtocolAdapter,
  type StreamEvent,
} from "@ef-harness/worker-loop";
import { describe, expect, it } from "vitest";
import { cachePolicyFor } from "../../src/models/cache-policy.js";
import { parseToolReply } from "../../src/models/host-tool-protocol.js";
import { startProviderRelay } from "../../src/models/provider-relay.js";

const WRITE_TOOL = {
  kind: "function" as const,
  name: "write_new_file",
  description: "Create a file.",
  parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } } },
};

async function ask(adapter: ModelProtocolAdapter, provider: "openai" | "anthropic", reply: string) {
  let seen = { system: "", expectJson: false as boolean | undefined };
  const relay = await startProviderRelay({
    provider,
    apiKey: "unused",
    upstreamBaseUrl: "http://127.0.0.1:9/v1",
    basePath: "/v1",
    attemptTokens: () => ["attempt-tok-1"],
    attemptPolicy: () => ({ model: "opencode:anthropic/claude-test" }),
    hostBridge: {
      hasHost: () => true,
      requestModel: async (request) => {
        seen = { system: request.layout.stageGuide, expectJson: request.expectJson };
        return { text: reply, tokens: { input: 40, output: 9 } };
      },
    },
  });
  const profile = normalizeModelProfile({
    id: "opencode:anthropic/claude-test",
    provider,
    family: provider,
    contextWindow: 128_000,
    maxOutputTokens: 4_000,
    editFormat: "str_replace",
    supportsParallelToolCalls: false,
    supportsReasoningReplay: false,
    supportsStreamingToolArgs: true,
    toolCallReliabilityTier: "medium",
    supportsPromptCaching: false,
    supportsToolCalling: true,
    smallContext: false,
    routeConstraints: {
      protocol: adapter.protocol,
      allowedRoutes: ["api_key"],
      requiresStoreFalse: false,
      requiresStreamTrue: true,
      omitPreviousResponseId: false,
      omitMaxOutputTokens: false,
      omitTemperature: false,
      functionToolsOnly: true,
      hostedToolsForbidden: true,
    },
  });
  const events: StreamEvent[] = [];
  try {
    const stream = adapter.stream(
      {
        model: profile.id,
        profile,
        route: "api_key",
        prefix: { zone1: "You are a worker.", zone2: "" },
        messages: [{ role: "user", text: "Add a file." }],
        tools: [WRITE_TOOL],
        replayItems: [],
        reservedOutputTokens: 4_000,
        clientRequestId: "req-1",
        idempotencyKey: "idem-1",
        store: false,
        cache: cachePolicyFor({ provider, role: "worker", projectId: "p", lineageKey: "p:task:t" }),
      },
      { baseUrl: relay.baseUrl, apiKey: "attempt-tok-1" },
    );
    for await (const event of stream) events.push(event);
  } finally {
    await relay.close();
  }
  return { events, seen };
}

const reply = JSON.stringify({
  say: "Writing it.",
  tool_calls: [{ name: "write_new_file", arguments: { path: "src/a.ts", content: "export const a = 1;\n" } }],
});

describe("app subscription models through the relay", () => {
  it.each([
    ["openai", new OpenAICompatibleChatAdapter()],
    ["anthropic", new AnthropicMessagesAdapter()],
  ] as const)("hands the %s-shaped worker a tool call it can run", async (provider, adapter) => {
    const { events, seen } = await ask(adapter, provider, reply);

    expect(seen.system).toContain("write_new_file: Create a file.");
    expect(seen.expectJson).toBe(true);
    const call = events.find((event) => event.type === "tool_call");
    expect(call?.type === "tool_call" && call.call.arguments).toEqual({ path: "src/a.ts", content: "export const a = 1;\n" });
    expect(events.find((event) => event.type === "stop")).toMatchObject({ stopReason: "tool_use" });
    expect(events.find((event) => event.type === "usage")).toMatchObject({ usage: { inputTokens: 40, outputTokens: 9 } });
  });

  it("passes a plain answer through as text", async () => {
    const { events } = await ask(new OpenAICompatibleChatAdapter(), "openai", "I cannot do that.");
    expect(events.filter((event) => event.type === "text_delta")).toEqual([{ type: "text_delta", text: "I cannot do that." }]);
    expect(events.some((event) => event.type === "tool_call")).toBe(false);
  });

  it("reads a request wrapped in prose and a code fence, with braces inside the file text", () => {
    const wrapped = 'Sure.\n```json\n{"tool_calls":[{"name":"write_new_file","arguments":{"content":"function f() { return \\"}\\"; }"}}]}\n```';
    const parsed = parseToolReply(wrapped, () => "id-1");
    expect(parsed.calls).toHaveLength(1);
    expect(JSON.parse(parsed.calls[0]!.arguments)).toEqual({ content: 'function f() { return "}"; }' });
  });

  it("turns an unreadable tool request into a broken call, so the model is told instead of ignored", async () => {
    const broken = '{"tool_calls":[{"name":"write_new_file","arguments":{"content":"line one\nline two"}}]}';
    const { events } = await ask(new OpenAICompatibleChatAdapter(), "openai", broken);
    expect(events.find((event) => event.type === "malformed_tool_args")).toBeDefined();
  });
});
