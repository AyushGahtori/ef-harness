// covers: AREA-EXEC — GPT-5.6 and later get explicit cache breakpoints on the system and the last stable message.
import { describe, expect, it } from "vitest";
import {
  OpenAICompatibleChatAdapter,
  OpenAIResponsesAdapter,
  cacheBreakpointsRefused,
  prepareAnthropicMessages,
  prepareOpenAICompatibleChat,
  prepareOpenAIResponses,
  supportsCacheBreakpoints,
  type ConversationMessage,
  type ModelTurnRequest,
} from "../../src/protocols/index.js";
import { callOptions, collect, profiles, request, withMock } from "./support.js";

const roster = profiles();

const messages: ConversationMessage[] = [
  { role: "user", text: "stable one" },
  { role: "user", text: "stable two" },
  { role: "user", text: "volatile three" },
];

function openAi(model: string, overrides: Partial<ModelTurnRequest> = {}): ModelTurnRequest {
  return {
    ...request({ model, profile: roster["gpt-5"]!, route: "api_key", messages }),
    ...overrides,
  };
}

function options(baseUrl = "https://api.openai.test"): ReturnType<typeof callOptions> {
  return callOptions(baseUrl);
}

describe("supportsCacheBreakpoints", () => {
  it("is an allow list: GPT-5.6 to GPT-5.9 and GPT-6, on an API key only", () => {
    expect(supportsCacheBreakpoints("openai", "api_key", "gpt-5.6")).toBe(true);
    expect(supportsCacheBreakpoints("openai", "api_key", "gpt-5.7-mini")).toBe(true);
    expect(supportsCacheBreakpoints("openai", "api_key", "gpt-5.9")).toBe(true);
    expect(supportsCacheBreakpoints("openai", "api_key", "gpt-6")).toBe(true);
    expect(supportsCacheBreakpoints("openai", "api_key", "gpt-5.5")).toBe(false);
    expect(supportsCacheBreakpoints("openai", "api_key", "gpt-5")).toBe(false);
    expect(supportsCacheBreakpoints("openai", "api_key", "gpt-5.60")).toBe(false);
    expect(supportsCacheBreakpoints("openai", "siwc", "gpt-5.6")).toBe(false);
    expect(supportsCacheBreakpoints("openrouter", "openrouter", "gpt-5.6")).toBe(false);
    expect(supportsCacheBreakpoints("deepseek", "api_key", "gpt-5.6")).toBe(false);
  });
});

describe("explicit breakpoints on the Responses adapter", () => {
  it("marks the system message and the last stable message, and sends the mode", () => {
    const prepared = prepareOpenAIResponses(openAi("gpt-5.6", { stableMessageCount: 2 }), options());
    const body = prepared.body as { input: Array<Record<string, unknown>>; prompt_cache_options?: unknown };
    expect(body.prompt_cache_options).toEqual({ mode: "explicit" });
    const system = body.input[0]!;
    expect(system.content).toEqual([
      expect.objectContaining({ type: "input_text", prompt_cache_breakpoint: { mode: "explicit" } }),
    ]);
    const stableTwo = body.input.find((item) => item.content !== undefined && JSON.stringify(item.content).includes("stable two"))!;
    expect(stableTwo.content).toEqual([
      { type: "input_text", text: "stable two", prompt_cache_breakpoint: { mode: "explicit" } },
    ]);
    const volatile = body.input.find((item) => JSON.stringify(item).includes("volatile three"))!;
    expect(JSON.stringify(volatile)).not.toContain("prompt_cache_breakpoint");
  });

  it("sends nothing new without a stable count, or when every message is stable", () => {
    for (const overrides of [{}, { stableMessageCount: 3 }]) {
      const body = prepareOpenAIResponses(openAi("gpt-5.6", overrides), options()).body as Record<string, unknown>;
      expect(body.prompt_cache_options).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain("prompt_cache_breakpoint");
    }
  });

  it("sends nothing on a model outside the allow list, even with a stable count", () => {
    const body = prepareOpenAIResponses(openAi("gpt-5.5", { stableMessageCount: 2 }), options()).body as Record<string, unknown>;
    expect(body.prompt_cache_options).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("prompt_cache_breakpoint");
  });

  it("emits a replay-only message as its items, with no empty assistant message after them", () => {
    const item = { type: "reasoning", id: "rs_1", encrypted_content: "enc-A" };
    const body = prepareOpenAIResponses(
      openAi("gpt-5", {
        messages: [
          { role: "user", text: "first" },
          { role: "assistant", text: "", replayItems: [{ canonicalJson: JSON.stringify(item) }] },
          { role: "user", text: "second" },
        ],
      }),
      options(),
    ).body as { input: Array<Record<string, unknown>> };
    const types = body.input.map((entry) => (entry.type ?? entry.role) as string);
    expect(types).toEqual(["system", "user", "reasoning", "user"]);
  });
});

describe("explicit breakpoints on the Chat Completions adapter", () => {
  it("marks the system message and the last stable message as text blocks", () => {
    const prepared = prepareOpenAICompatibleChat(openAi("gpt-5.6", { stableMessageCount: 2 }), options());
    const body = prepared.body as { messages: Array<Record<string, unknown>>; prompt_cache_options?: unknown };
    expect(body.prompt_cache_options).toEqual({ mode: "explicit" });
    expect(body.messages[0]!.content).toEqual([
      { type: "text", text: expect.any(String), prompt_cache_breakpoint: { mode: "explicit" } },
    ]);
    expect(body.messages[2]!.content).toEqual([{ type: "text", text: "stable two", prompt_cache_breakpoint: { mode: "explicit" } }]);
    expect(body.messages[3]!.content).toBe("volatile three");
  });

  it("sends the body unchanged when no stable count is given", () => {
    const body = prepareOpenAICompatibleChat(openAi("gpt-5.6"), options()).body as Record<string, unknown>;
    expect(body.prompt_cache_options).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("prompt_cache_breakpoint");
  });

  it("skips a replay-only message on the chat path", () => {
    const body = prepareOpenAICompatibleChat(
      openAi("gpt-5", {
        messages: [
          { role: "user", text: "first" },
          { role: "assistant", text: "", replayItems: [{ canonicalJson: "{\"type\":\"reasoning\"}" }] },
          { role: "user", text: "second" },
        ],
      }),
      options(),
    ).body as { messages: Array<{ role: string }> };
    expect(body.messages.map((message) => message.role)).toEqual(["system", "user", "user"]);
  });
});

describe("a model that refuses the breakpoint fields", () => {
  it("retries once without them and does not send them to that model again", async () => {
    const model = "gpt-5.8-refusal-test";
    const sent: string[] = [];
    const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
    await withMock(
      (res, captured) => {
        sent.push(captured.body);
        if (captured.body.includes("prompt_cache_options")) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "Unknown parameter: 'prompt_cache_options'.", type: "invalid_request_error", code: "unknown_parameter" } }));
          return;
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(sse);
      },
      async (origin) => {
        const adapter = new OpenAICompatibleChatAdapter();
        const first = await collect(adapter.stream(openAi(model, { stableMessageCount: 2 }), callOptions(origin)));
        expect(first.some((event) => event.type === "text_delta" && event.text === "ok")).toBe(true);
        expect(sent).toHaveLength(2);
        expect(sent[0]).toContain("prompt_cache_options");
        expect(sent[1]).not.toContain("prompt_cache_options");
        expect(cacheBreakpointsRefused(model)).toBe(true);

        const second = await collect(adapter.stream(openAi(model, { stableMessageCount: 2 }), callOptions(origin)));
        expect(second.some((event) => event.type === "text_delta" && event.text === "ok")).toBe(true);
        expect(sent).toHaveLength(3);
        expect(sent[2]).not.toContain("prompt_cache_options");
      },
    );
  });

  it("passes any other 400 on without a retry", async () => {
    let calls = 0;
    await withMock(
      (res) => {
        calls += 1;
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "messages must not be empty", type: "invalid_request_error" } }));
      },
      async (origin) => {
        const adapter = new OpenAIResponsesAdapter();
        await expect(
          collect(adapter.stream(openAi("gpt-5.9-other-400-test", { stableMessageCount: 2 }), callOptions(origin))),
        ).rejects.toThrow(/messages must not be empty/);
        expect(calls).toBe(1);
      },
    );
  });
});

describe("the conversation marker on Anthropic and Claude through OpenRouter", () => {
  type Marked = { readonly type: string; readonly text: string; readonly cache_control?: unknown };
  const claudeMessages: ConversationMessage[] = [
    { role: "user", text: "stable one" },
    { role: "assistant", text: "stable reply" },
    { role: "user", text: "stable two" },
    { role: "user", text: "volatile three" },
  ];

  it("marks the last stable message on Anthropic, not the volatile one after it", () => {
    const prepared = prepareAnthropicMessages(
      request({ model: "claude-sonnet", profile: roster["claude-sonnet"]!, route: "api_key", messages: claudeMessages, cache: { mode: "auto" } }),
      options("https://api.anthropic.test"),
    );
    const body = prepared.body as unknown as { messages: Array<{ content: Marked[] | string }> };
    const marked = body.messages.map((message) => (Array.isArray(message.content) ? message.content.some((block) => block.cache_control !== undefined) : false));
    expect(marked).toEqual([false, false, false, true]);
    const withStable = prepareAnthropicMessages(
      { ...request({ model: "claude-sonnet", profile: roster["claude-sonnet"]!, route: "api_key", messages: claudeMessages, cache: { mode: "auto" } }), stableMessageCount: 3 },
      options("https://api.anthropic.test"),
    );
    const stableBody = withStable.body as unknown as { messages: Array<{ content: Marked[] | string }> };
    expect(stableBody.messages[2]!.content).toEqual([{ type: "text", text: "stable two", cache_control: { type: "ephemeral" } }]);
    expect(JSON.stringify(stableBody.messages[3])).not.toContain("cache_control");
    expect(JSON.stringify(stableBody.messages[0])).not.toContain("cache_control");
  });

  it("keeps the default (the last message) when no stable count is given", () => {
    const body = prepareAnthropicMessages(
      request({ model: "claude-sonnet", profile: roster["claude-sonnet"]!, route: "api_key", messages: claudeMessages, cache: { mode: "auto" } }),
      options("https://api.anthropic.test"),
    ).body as unknown as { messages: Array<{ content: Marked[] | string }> };
    expect(JSON.stringify(body.messages[3])).toContain("cache_control");
    expect(JSON.stringify(body.messages[2])).not.toContain("cache_control");
  });

  it("stays within four breakpoints with two system zones, the last tool and the conversation", () => {
    const tools = [{ name: "read_file", description: "read", parameters: { type: "object" }, kind: "function" as const }];
    const body = prepareAnthropicMessages(
      {
        ...request({ model: "claude-sonnet", profile: roster["claude-sonnet"]!, route: "api_key", messages: claudeMessages, tools, cache: { mode: "auto" } }),
        prefix: { zone1: "kernel", zone2: "snapshot" },
        stableMessageCount: 3,
      },
      options("https://api.anthropic.test"),
    ).body as unknown as Record<string, unknown>;
    expect(JSON.stringify(body).match(/cache_control/g)?.length).toBeLessThanOrEqual(4);
  });

  it("marks the last stable message of Claude through OpenRouter, after the system message", () => {
    const body = prepareOpenAICompatibleChat(
      {
        ...request({ model: "anthropic/claude-sonnet-5.6", profile: roster["claude-sonnet"]!, route: "openrouter", messages: claudeMessages, cache: { mode: "auto" } }),
        stableMessageCount: 3,
      },
      options("https://openrouter.test"),
    ).body as unknown as { messages: Array<{ content: Marked[] | string }> };
    expect(body.messages[0]!.content).toEqual([expect.objectContaining({ cache_control: { type: "ephemeral" } })]);
    expect(body.messages[3]!.content).toEqual([{ type: "text", text: "stable two", cache_control: { type: "ephemeral" } }]);
    expect(JSON.stringify(body.messages[4])).not.toContain("cache_control");
  });
});
