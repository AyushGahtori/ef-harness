// covers: AREA-EXEC — Anthropic cache breakpoints: puts a breakpoint on the conversation tail, turning a string message into a cached text bl
import { describe, expect, it } from "vitest";
import {
  AnthropicBreakpointBudget,
  openAiCacheBodyFields,
  prepareAnthropicMessages,
  prepareOpenAICompatibleChat,
  prepareOpenAIResponses,
  promptCacheKeyOf,
  supportsPromptCacheRetention,
  type ModelProfile,
} from "../../src/protocols/index.js";
import { profiles, request } from "./support.js";

const roster = profiles();
const options = { baseUrl: "https://example.test", apiKey: "local-test-key-0123456789" };

interface AnthropicBody {
  system: Array<{ cache_control?: Record<string, unknown> }>;
  tools?: Array<{ name: string; cache_control?: Record<string, unknown> }>;
  messages: Array<{ role: string; content: unknown }>;
}

function anthropicBody(overrides: Partial<Parameters<typeof request>[0]> = {}): AnthropicBody {
  const prepared = prepareAnthropicMessages(
    request({ model: "claude-sonnet", profile: roster["claude-sonnet"]!, route: "api_key", ...overrides }),
    options,
  );
  return prepared.body as unknown as AnthropicBody;
}

function countBreakpoints(body: AnthropicBody): number {
  return (JSON.stringify(body).match(/"cache_control"/g) ?? []).length;
}

const toolDefinitions = [
  { name: "read_file", description: "Read a file", parameters: { type: "object" }, kind: "function" as const },
  { name: "edit_file", description: "Edit a file", parameters: { type: "object" }, kind: "function" as const },
];

function openAiProfile(provider: string): ModelProfile {
  const base = roster["openrouter-chat"]!;
  return {
    ...base,
    provider,
    routeConstraints: { ...base.routeConstraints, allowedRoutes: ["api_key", "openrouter"] },
  };
}

describe("Anthropic cache breakpoints", () => {
  it("puts a breakpoint on the conversation tail, turning a string message into a cached text block", () => {
    const body = anthropicBody({ messages: [{ role: "user", text: "first" }, { role: "assistant", text: "ok" }, { role: "user", text: "second" }] });
    expect(body.messages[0]!.content).toBe("first");
    expect(body.messages[2]!.content).toEqual([{ type: "text", text: "second", cache_control: { type: "ephemeral" } }]);
  });

  it("marks the last block of a tool-result tail so the next tool-loop step reads the history from cache", () => {
    const body = anthropicBody({
      messages: [
        { role: "user", text: "do it" },
        { role: "assistant", text: "", toolCalls: [{ callId: "t1", name: "read_file", rawArguments: "{}" }] },
        { role: "tool", text: "file body", toolCallId: "t1" },
      ],
    });
    const tail = body.messages.at(-1)!.content as Array<Record<string, unknown>>;
    expect(tail.at(-1)).toMatchObject({ type: "tool_result", tool_use_id: "t1", cache_control: { type: "ephemeral" } });
  });

  it("marks only the last tool and stays within the four-breakpoint budget", () => {
    const body = anthropicBody({ tools: toolDefinitions });
    expect(body.tools![0]!.cache_control).toBeUndefined();
    expect(body.tools![1]!.cache_control).toEqual({ type: "ephemeral" });
    // two system blocks + last tool + conversation tail
    expect(countBreakpoints(body)).toBe(4);
  });

  it("asks for the 1-hour lifetime on every breakpoint, and for nothing extra by default", () => {
    const hour = anthropicBody({ tools: toolDefinitions, cache: { mode: "auto", ttl: "1h" } });
    const found = JSON.stringify(hour).match(/"cache_control":\{[^}]*\}/g) ?? [];
    expect(found).toHaveLength(4);
    expect(new Set(found)).toEqual(new Set(['"cache_control":{"type":"ephemeral","ttl":"1h"}']));
    expect(JSON.stringify(anthropicBody())).not.toContain('"ttl"');
  });

  it("sends no breakpoints when the policy is off", () => {
    expect(countBreakpoints(anthropicBody({ tools: toolDefinitions, cache: { mode: "off" } }))).toBe(0);
  });

  it("never marks a thinking block and leaves it byte-identical", () => {
    const body = anthropicBody({
      messages: [
        { role: "user", text: "q" },
        { role: "assistant", text: "", thinkingBlocks: [{ thinking: "plan", signature: "sig" }] },
      ],
    });
    const tail = body.messages.at(-1)!.content as Array<Record<string, unknown>>;
    expect(tail).toEqual([{ type: "thinking", thinking: "plan", signature: "sig" }]);
  });
});

describe("OpenAI prompt cache fields", () => {
  const policy = { mode: "auto" as const, lineageKey: "proj-1:session-1", ttl: "24h" as const };

  it("sends prompt_cache_key and 24h retention to first-party OpenAI chat on a supported model", () => {
    const prepared = prepareOpenAICompatibleChat(
      request({ model: "gpt-5", profile: openAiProfile("openai"), route: "api_key", cache: policy }),
      options,
    );
    expect(prepared.body).toMatchObject({ prompt_cache_key: "proj-1:session-1", prompt_cache_retention: "24h" });
  });

  it("sends the same fields on the Responses API", () => {
    const prepared = prepareOpenAIResponses(
      request({ model: "gpt-5", profile: roster["gpt-5"]!, route: "api_key", cache: policy }),
      options,
    );
    expect(prepared.body).toMatchObject({ prompt_cache_key: "proj-1:session-1", prompt_cache_retention: "24h" });
  });

  it("leaves the body untouched for providers that may reject unknown fields", () => {
    for (const provider of ["deepseek", "openrouter", "custom", "ollama"]) {
      const prepared = prepareOpenAICompatibleChat(
        request({ model: "some-model", profile: openAiProfile(provider), route: "api_key", cache: policy }),
        options,
      );
      expect(prepared.body).not.toHaveProperty("prompt_cache_key");
      expect(prepared.body).not.toHaveProperty("prompt_cache_retention");
    }
  });

  it("keeps the ChatGPT subscription body compliant", () => {
    const prepared = prepareOpenAIResponses(
      request({ model: "gpt-5", profile: roster["gpt-5-siwc"]!, route: "siwc", cache: policy }),
      options,
    );
    expect(prepared.body).not.toHaveProperty("prompt_cache_key");
    expect(prepared.body).not.toHaveProperty("prompt_cache_retention");
  });

  it("omits retention on a model that does not take it, and everything when the policy is off", () => {
    expect(openAiCacheBodyFields(policy, "openai", "api_key", "gpt-4o")).toEqual({ prompt_cache_key: "proj-1:session-1" });
    expect(openAiCacheBodyFields({ ...policy, mode: "off" }, "openai", "api_key", "gpt-5")).toEqual({});
    expect(supportsPromptCacheRetention("openai", "api_key", "gpt-5.5-pro")).toBe(true);
    expect(supportsPromptCacheRetention("openai", "api_key", "gpt-5.6")).toBe(false);
    expect(supportsPromptCacheRetention("openai", "api_key", "gpt-4.1-mini")).toBe(true);
  });

  it("hashes keys that are too long or contain odd characters, and is stable", () => {
    const long = `project-${"x".repeat(80)}:session`;
    const key = promptCacheKeyOf(long);
    expect(key.length).toBeLessThanOrEqual(64);
    expect(promptCacheKeyOf(long)).toBe(key);
    expect(promptCacheKeyOf("a b/c")).toMatch(/^ef-[0-9a-f]{32}$/);
    expect(promptCacheKeyOf("proj:abc")).toBe("proj:abc");
  });
});

describe("blank prefix zones", () => {
  it("leaves a blank zone out of the Anthropic system blocks so no empty block or wasted breakpoint is sent", () => {
    const body = anthropicBody({ prefix: { zone1: "Kernel rules.", zone2: "   " }, cache: { mode: "auto" } });
    expect(body.system).toHaveLength(1);
    expect(body.system[0]?.cache_control).toEqual({ type: "ephemeral" });
  });

  it("sends the chat system prompt without a dangling separator when zone 2 is blank", () => {
    const prepared = prepareOpenAICompatibleChat(
      request({ model: "deepseek-chat", profile: openAiProfile("deepseek"), route: "api_key", prefix: { zone1: "Kernel rules.", zone2: "" } }),
      options,
    );
    const messages = (prepared.body as unknown as { messages: Array<{ role: string; content: string }> }).messages;
    expect(messages[0]).toEqual({ role: "system", content: "Kernel rules." });
  });
});

describe("Caching K2 parity with @opencode/ai", () => {
  it("enforces the 4-breakpoint budget via AnthropicBreakpointBudget", () => {
    const budget = new AnthropicBreakpointBudget();
    expect([budget.take(), budget.take(), budget.take(), budget.take(), budget.take()]).toEqual([
      true,
      true,
      true,
      true,
      false,
    ]);
    expect(budget.left).toBe(0);
  });

  it("includes anthropic-beta interleaved-thinking header and keeps breakpoints <= 4", () => {
    const prepared = prepareAnthropicMessages(
      request({ model: "claude-sonnet", profile: roster["claude-sonnet"]!, route: "api_key", tools: toolDefinitions }),
      options,
    );
    expect(prepared.headers["anthropic-version"]).toBe("2023-06-01");
    expect(prepared.headers["anthropic-beta"]).toContain("interleaved-thinking-2025-05-14");
    expect(countBreakpoints(prepared.body as unknown as AnthropicBody)).toBeLessThanOrEqual(4);
  });
});
