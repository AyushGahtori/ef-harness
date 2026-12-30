// covers: AREA-EXEC — OpenAICompatibleChatAdapter: accumulates tool-call deltas, usage, and OpenRouter cost headers
import { describe, expect, it } from "vitest";
import { OpenAICompatibleChatAdapter } from "../../src/protocols/index.js";
import { callOptions, collect, profiles, request, sseData, withMock, writeSse } from "./support.js";

const roster = profiles();
const adapter = new OpenAICompatibleChatAdapter();

describe("OpenAICompatibleChatAdapter", () => {
  it("accumulates tool-call deltas, usage, and OpenRouter cost headers", async () => {
    await withMock(
      (res, captured) => {
        const body = JSON.parse(captured.body) as {
          stream_options?: { include_usage?: boolean };
          parallel_tool_calls?: boolean;
        };
        expect(body.stream_options).toEqual({ include_usage: true });
        expect(body.parallel_tool_calls).toBe(true);
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "x-openrouter-provider": "anthropic",
          "x-openrouter-cost": "0.000120",
        });
        res.end(
          sseData({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    { index: 0, id: "call_a", function: { name: "read_file", arguments: '{"pa' } },
                  ],
                },
              },
            ],
          }) +
            sseData({
              choices: [
                {
                  index: 0,
                  delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a.ts"}' } }] },
                  finish_reason: "tool_calls",
                },
              ],
            }) +
            sseData({
              choices: [],
              usage: {
                prompt_tokens: 11,
                completion_tokens: 6,
                total_tokens: 19,
                prompt_tokens_details: { cached_tokens: 4 },
                cost: 0.00012,
              },
            }) +
            "data: [DONE]\n\n",
        );
      },
      async (origin) => {
        const events = await collect(
          adapter.stream(
            request({
              model: "anthropic/claude",
              profile: roster["openrouter-chat"]!,
              route: "openrouter",
              tools: [
                {
                  name: "read_file",
                  description: "Read",
                  parameters: { type: "object" },
                  kind: "function",
                },
              ],
            }),
            callOptions(origin),
          ),
        );
        expect(events[0]).toMatchObject({
          type: "provider_meta",
          providerName: "anthropic",
          costMicroUsd: 120,
        });
        expect(events).toContainEqual({
          type: "tool_call",
          call: {
            callId: "call_a",
            name: "read_file",
            arguments: { path: "a.ts" },
            rawArguments: '{"path":"a.ts"}',
          },
        });
        expect(events).toContainEqual({
          type: "usage",
          usage: {
            inputTokens: 11,
            outputTokens: 6,
            cacheReadInputTokens: 4,
            totalTokens: 19,
            costMicroUsd: 120,
            cacheCreationInputTokens: 0,
            reasoningTokens: 0,
          },
        });
      },
    );
  });

  it("returns malformed streaming arguments and tolerates local models without usage", async () => {
    await withMock(
      (res, captured) => {
        const body = JSON.parse(captured.body) as Record<string, unknown>;
        expect(body.stream_options).toBeUndefined();
        expect(body.parallel_tool_calls).toBeUndefined();
        expect(body.tools).toBeUndefined();
        writeSse(
          res,
          sseData({
            choices: [{ index: 0, delta: { content: "hello" }, finish_reason: "stop" }],
          }) + "data: [DONE]\n\n",
        );
      },
      async (origin) => {
        const events = await collect(
          adapter.stream(
            request({
              model: "llama3",
              profile: roster["ollama-local-8k"]!,
              route: "ollama",
              tools: [
                {
                  name: "read_file",
                  description: "Read",
                  parameters: {},
                  kind: "function",
                },
              ],
            }),
            callOptions(origin),
          ),
        );
        expect(events.find((event) => event.type === "usage")).toMatchObject({
          type: "usage",
          usage: { outputTokens: 2, costMicroUsd: null },
        });
        expect(events.at(-1)).toMatchObject({ type: "stop", stopReason: "end_turn" });
      },
    );

    await withMock(
      (res) => {
        writeSse(
          res,
          sseData({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_bad",
                      function: { name: "read_file", arguments: '{"path":' },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          }) + "data: [DONE]\n\n",
        );
      },
      async (origin) => {
        const events = await collect(
          adapter.stream(
            request({
              model: "local",
              profile: roster["lm-studio-local"]!,
              route: "lm_studio",
            }),
            callOptions(origin),
          ),
        );
        expect(events.some((event) => event.type === "malformed_tool_args")).toBe(true);
      },
    );
  });

  it("ignores cost strings in assistant text and handles sub-micro usage.cost safely", async () => {
    await withMock(
      (res) => {
        writeSse(
          res,
          sseData({
            choices: [
              {
                index: 0,
                delta: { content: 'example {"cost": 999.5}' },
                finish_reason: "stop",
              },
            ],
          }) +
            sseData({
              choices: [],
              usage: {
                prompt_tokens: 4,
                completion_tokens: 2,
                total_tokens: 6,
                cost: 1.5e-7,
              },
            }) +
            "data: [DONE]\n\n",
        );
      },
      async (origin) => {
        const events = await collect(
          adapter.stream(
            request({
              model: "anthropic/claude",
              profile: roster["openrouter-chat"]!,
              route: "openrouter",
            }),
            callOptions(origin),
          ),
        );
        const usage = events.find((event) => event.type === "usage");
        expect(usage).toMatchObject({
          type: "usage",
          usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6, costMicroUsd: 0 },
        });
      },
    );
  });

  it("sets response_format json_object when expectJson is enabled on chat models", async () => {
    await withMock(
      (res, captured) => {
        const body = JSON.parse(captured.body) as { response_format?: { type?: string } };
        expect(body.response_format).toEqual({ type: "json_object" });
        writeSse(
          res,
          sseData({
            choices: [{ index: 0, delta: { content: '{"ok":true}' }, finish_reason: "stop" }],
          }) + "data: [DONE]\n\n",
        );
      },
      async (origin) => {
        const deepseekProfile = {
          ...roster["openrouter-chat"]!,
          id: "deepseek-flash",
          provider: "deepseek" as const,
          routeConstraints: {
            ...roster["openrouter-chat"]!.routeConstraints,
            allowedRoutes: ["api_key" as const],
          },
        };
        const events = await collect(
          adapter.stream(
            {
              ...request({
                model: "deepseek-flash",
                profile: deepseekProfile,
                route: "api_key",
              }),
              expectJson: true,
            },
            callOptions(origin),
          ),
        );
        expect(events.some((event) => event.type === "text_delta")).toBe(true);
      },
    );
  });

  it("emits thinking disabled + reasoning_effort none for off and omits temperature for low/high/max", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    await withMock(
      (res, captured) => {
        capturedBodies.push(JSON.parse(captured.body) as Record<string, unknown>);
        writeSse(
          res,
          sseData({
            choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }],
          }) + "data: [DONE]\n\n",
        );
      },
      async (origin) => {
        const deepseekProfile = {
          ...roster["openrouter-chat"]!,
          id: "deepseek-flash",
          provider: "deepseek" as const,
          routeConstraints: {
            ...roster["openrouter-chat"]!.routeConstraints,
            allowedRoutes: ["api_key" as const],
          },
        };
        await collect(
          adapter.stream(
            {
              ...request({
                model: "deepseek-flash",
                profile: deepseekProfile,
                route: "api_key",
                temperature: 0.2,
              }),
              reasoningEffort: "off",
            },
            callOptions(origin),
          ),
        );
        for (const effort of ["low", "high", "max"] as const) {
          await collect(
            adapter.stream(
              {
                ...request({
                  model: "deepseek-flash",
                  profile: deepseekProfile,
                  route: "api_key",
                  temperature: 0.2,
                }),
                reasoningEffort: effort,
              },
              callOptions(origin),
            ),
          );
        }
      },
    );

    expect(capturedBodies).toHaveLength(4);
    expect(capturedBodies[0]).toMatchObject({
      model: "deepseek-flash",
      thinking: { type: "disabled" },
      temperature: 0.2,
    });
    expect(capturedBodies[0]).not.toHaveProperty("reasoning_effort");
    for (const [idx, effort] of (["low", "high", "max"] as const).entries()) {
      const body = capturedBodies[idx + 1]!;
      expect(body.thinking).toEqual({ type: "enabled" });
      expect(body.reasoning_effort).toBe(effort);
      expect(body.temperature).toBeUndefined();
    }
  });

  it("flags truncated tool calls on finish_reason=length as malformed_tool_args and preserves max_tokens stopReason", async () => {
    await withMock(
      (res) => {
        writeSse(
          res,
          ": keep-alive\n\n" +
            sseData({
              choices: [
                {
                  index: 0,
                  delta: {
                    reasoning_content: "checking file...",
                    tool_calls: [{ index: 0, id: "call_trunc", function: { name: "write_new_file", arguments: '{"path":"a.ts","content":"x"}' } }],
                  },
                  finish_reason: "length",
                },
              ],
            }) +
            "data: [DONE]\n\n",
        );
      },
      async (origin) => {
        const events = await collect(
          adapter.stream(
            request({
              model: "deepseek-flash",
              profile: roster["openrouter-chat"]!,
              route: "openrouter",
            }),
            callOptions(origin),
          ),
        );
        expect(events.some((event) => event.type === "heartbeat")).toBe(true);
        expect(events.some((event) => event.type === "reasoning_delta")).toBe(true);
        expect(events.some((event) => event.type === "tool_call")).toBe(false);
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "malformed_tool_args",
            item: expect.objectContaining({
              callId: "call_trunc",
              parseError: "tool arguments truncated at max_tokens limit",
            }),
          }),
        );
        expect(events.at(-1)).toMatchObject({ type: "stop", stopReason: "max_tokens" });
      },
    );
  });

  it("omits parallel_tool_calls and echoes reasoning_content on DeepSeek multi-turn tool calls", async () => {
    let capturedBody: Record<string, unknown> = {};
    await withMock(
      (res, captured) => {
        capturedBody = JSON.parse(captured.body) as Record<string, unknown>;
        writeSse(
          res,
          sseData({
            choices: [{ index: 0, delta: { content: "done" }, finish_reason: "stop" }],
          }) + "data: [DONE]\n\n",
        );
      },
      async (origin) => {
        const deepseekProfile = {
          ...roster["openrouter-chat"]!,
          id: "deepseek-flash",
          provider: "deepseek" as const,
          supportsParallelToolCalls: true,
          routeConstraints: {
            ...roster["openrouter-chat"]!.routeConstraints,
            allowedRoutes: ["api_key" as const],
          },
        };
        await collect(
          adapter.stream(
            {
              ...request({
                model: "deepseek-flash",
                profile: deepseekProfile,
                route: "api_key",
                tools: [
                  {
                    name: "read_file",
                    description: "Read",
                    parameters: { type: "object" },
                    kind: "function",
                  },
                ],
                messages: [
                  { role: "user", text: "inspect a.ts" },
                  {
                    role: "assistant",
                    text: "",
                    reasoningText: "I should read a.ts first.",
                    toolCalls: [
                      {
                        callId: "call_1",
                        name: "read_file",
                        arguments: { path: "a.ts" },
                        rawArguments: '{"path":"a.ts"}',
                      },
                    ],
                  },
                  { role: "tool", toolCallId: "call_1", text: "export const a = 1;" },
                ],
              }),
              reasoningEffort: "low",
            },
            callOptions(origin),
          ),
        );
      },
    );

    expect(capturedBody.parallel_tool_calls).toBeUndefined();
    const messages = capturedBody.messages as Array<Record<string, unknown>>;
    const assistantMsg = messages.find((m) => m.role === "assistant");
    expect(assistantMsg?.reasoning_content).toBe("I should read a.ts first.");
  });

  it("emits empty string reasoning_content (never undefined/null) on DeepSeek V4 assistant tool-call turns without reasoningText (V2 P2.1)", async () => {
    let capturedBody: Record<string, unknown> = {};
    await withMock(
      (res, captured) => {
        capturedBody = JSON.parse(captured.body) as Record<string, unknown>;
        writeSse(
          res,
          sseData({
            choices: [{ index: 0, delta: { content: "done" }, finish_reason: "stop" }],
          }) + "data: [DONE]\n\n",
        );
      },
      async (origin) => {
        const deepseekProfile = {
          ...roster["openrouter-chat"]!,
          id: "deepseek-flash",
          provider: "deepseek" as const,
          supportsParallelToolCalls: true,
          routeConstraints: {
            ...roster["openrouter-chat"]!.routeConstraints,
            allowedRoutes: ["api_key" as const],
          },
        };
        await collect(
          adapter.stream(
            {
              ...request({
                model: "deepseek-flash",
                profile: deepseekProfile,
                route: "api_key",
                tools: [
                  {
                    name: "read_file",
                    description: "Read",
                    kind: "function",
                    parameters: { type: "object", properties: { path: { type: "string" } } },
                  },
                ],
                messages: [
                  { role: "user", text: "Check a.ts" },
                  {
                    role: "assistant",
                    text: "",
                    toolCalls: [{ callId: "call_2", name: "read_file", rawArguments: '{"path":"a.ts"}' }],
                  },
                  { role: "tool", toolCallId: "call_2", text: "export const a = 1;" },
                ],
              }),
              reasoningEffort: "low",
            },
            callOptions(origin),
          ),
        );
      },
    );

    const messages = capturedBody.messages as Array<Record<string, unknown>>;
    const assistantMsg = messages.find((m) => m.role === "assistant");
    expect(assistantMsg?.reasoning_content).toBe("");
  });

  it("uses provider-specific reasoning dialects for OpenRouter, Gemini OpenAI-compat, xAI, and OpenAI GPT-6", async () => {
    const capturedCalls: Array<{ headers: Record<string, string | string[] | undefined>; body: Record<string, unknown> }> = [];
    await withMock(
      (res, captured) => {
        capturedCalls.push({
          headers: captured.headers,
          body: JSON.parse(captured.body) as Record<string, unknown>,
        });
        writeSse(
          res,
          sseData({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_gem",
                      function: { name: "read_file", arguments: '{"path":"b.ts"}' },
                      extra_content: { google: { thought_signature: "sig_123" } },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          }) + "data: [DONE]\n\n",
        );
      },
      async (origin) => {
        const readTool = {
          name: "read_file",
          description: "Read",
          parameters: { type: "object" },
          kind: "function" as const,
        };

        // 1. OpenRouter: body.reasoning + session_id + reasoning_details
        await collect(
          adapter.stream(
            {
              ...request({
                model: "deepseek/deepseek-v4.1-flash-1214",
                profile: roster["openrouter-chat"]!,
                route: "openrouter",
                messages: [
                  { role: "user", text: "hi" },
                  {
                    role: "assistant",
                    text: "hello",
                    reasoningDetails: [{ type: "reasoning.text", text: "thought" }],
                  },
                ],
                cache: { enabled: true, mode: "automatic", lineageKey: "lin-or-1" },
              }),
              reasoningEffort: "low",
            },
            callOptions(origin),
          ),
        );

        // 2. Gemini OpenAI-compat: reasoning_effort xhigh, temperature 1.0, NO body.thinking, extra_content round-trip
        const geminiProfile = {
          ...roster["openrouter-chat"]!,
          id: "gemini-3-flash",
          provider: "gemini" as const,
          routeConstraints: {
            ...roster["openrouter-chat"]!.routeConstraints,
            allowedRoutes: ["api_key" as const],
          },
        };
        const gemEvents = await collect(
          adapter.stream(
            {
              ...request({
                model: "gemini-3-flash",
                profile: geminiProfile,
                route: "api_key",
                tools: [readTool],
                messages: [
                  { role: "user", text: "check b.ts" },
                  {
                    role: "assistant",
                    text: "",
                    toolCalls: [
                      {
                        callId: "call_prev",
                        name: "read_file",
                        arguments: { path: "a.ts" },
                        rawArguments: '{"path":"a.ts"}',
                        providerMeta: { extra_content: { google: { thought_signature: "prev_sig" } } },
                      },
                    ],
                  },
                  { role: "tool", toolCallId: "call_prev", text: "ok" },
                ],
              }),
              reasoningEffort: "max",
            },
            callOptions(origin),
          ),
        );
        expect(gemEvents).toContainEqual(
          expect.objectContaining({
            type: "tool_call",
            call: expect.objectContaining({
              callId: "call_gem",
              providerMeta: { extra_content: { google: { thought_signature: "sig_123" } } },
            }),
          }),
        );

        // 3. xAI: x-grok-conv-id header, reasoning_effort xhigh, NO body.thinking
        const xaiProfile = {
          ...roster["openrouter-chat"]!,
          id: "grok-4.5",
          provider: "xai" as const,
          routeConstraints: {
            ...roster["openrouter-chat"]!.routeConstraints,
            allowedRoutes: ["api_key" as const],
          },
        };
        await collect(
          adapter.stream(
            {
              ...request({
                model: "grok-4.5",
                profile: xaiProfile,
                route: "api_key",
                cache: { enabled: true, mode: "automatic", lineageKey: "grok-conv-42" },
              }),
              reasoningEffort: "max",
            },
            callOptions(origin),
          ),
        );

        // 4. OpenAI GPT-6: omits reasoning_effort when off (never sends forbidden "none")
        const openaiProfile = {
          ...roster["openrouter-chat"]!,
          id: "gpt-6-astra",
          provider: "openai" as const,
          routeConstraints: {
            ...roster["openrouter-chat"]!.routeConstraints,
            allowedRoutes: ["api_key" as const],
          },
        };
        await collect(
          adapter.stream(
            {
              ...request({
                model: "gpt-6-astra",
                profile: openaiProfile,
                route: "api_key",
                tools: [readTool],
              }),
              reasoningEffort: "off",
            },
            callOptions(origin),
          ),
        );
      },
    );

    expect(capturedCalls).toHaveLength(4);

    // OpenRouter
    const orBody = capturedCalls[0]!.body;
    expect(orBody.reasoning).toEqual({ effort: "low" });
    expect(orBody.thinking).toBeUndefined();
    expect(orBody.session_id).toBe("lin-or-1");
    const orAssistant = (orBody.messages as Array<Record<string, unknown>>).find((m) => m.role === "assistant");
    expect(orAssistant?.reasoning_details).toEqual([{ type: "reasoning.text", text: "thought" }]);

    // Gemini OpenAI-compat
    const gemBody = capturedCalls[1]!.body;
    expect(gemBody.reasoning_effort).toBe("xhigh");
    expect(gemBody.temperature).toBe(1.0);
    expect(gemBody.thinking).toBeUndefined();
    const gemAssistant = (gemBody.messages as Array<Record<string, unknown>>).find((m) => m.role === "assistant");
    const gemToolCalls = gemAssistant?.tool_calls as Array<Record<string, unknown>>;
    expect(gemToolCalls[0]?.extra_content).toEqual({ google: { thought_signature: "prev_sig" } });

    // xAI
    expect(capturedCalls[2]!.headers["x-grok-conv-id"]).toBe("grok-conv-42");
    expect(capturedCalls[2]!.body.reasoning_effort).toBe("xhigh");
    expect(capturedCalls[2]!.body.thinking).toBeUndefined();

    // OpenAI GPT-6
    expect(capturedCalls[3]!.body.reasoning_effort).toBeUndefined();
    expect(capturedCalls[3]!.body.thinking).toBeUndefined();
  });
});
