// covers: AREA-EXEC — AnthropicMessagesAdapter: pins ephemeral cache breakpoints and replays thinking blocks verbatim
import { describe, expect, it } from "vitest";
import { AnthropicMessagesAdapter } from "../../src/protocols/index.js";
import { callOptions, collect, profiles, request, sse, withMock, writeSse } from "./support.js";

const roster = profiles();
const adapter = new AnthropicMessagesAdapter();

describe("AnthropicMessagesAdapter", () => {
  it("pins ephemeral cache breakpoints and replays thinking blocks verbatim", async () => {
    await withMock(
      (res, captured) => {
        const body = JSON.parse(captured.body) as {
          system: Array<{ text: string; cache_control: { type: string } }>;
          messages: Array<{ role: string; content: unknown }>;
        };
        expect(body.system[0]).toEqual({
          type: "text",
          text: "Kernel rules stay pinned.",
          cache_control: { type: "ephemeral" },
        });
        expect(body.system[1]).toEqual({
          type: "text",
          text: "MUST keep the write scope.",
          cache_control: { type: "ephemeral" },
        });
        expect(JSON.stringify(body.messages)).toContain('"thinking":"plan the edit"');
        expect(JSON.stringify(body.messages)).toContain('"signature":"sig-keep"');
        expect(captured.headers["x-api-key"]).toBe("local-test-key-0123456789");
        writeSse(
          res,
          sse("message_start", {
            type: "message_start",
            message: {
              usage: {
                input_tokens: 20,
                cache_creation_input_tokens: 80,
                cache_read_input_tokens: 15,
                output_tokens: 1,
              },
            },
          }) +
            sse("content_block_start", {
              type: "content_block_start",
              index: 0,
              content_block: { type: "thinking", thinking: "", signature: "" },
            }) +
            sse("content_block_delta", {
              type: "content_block_delta",
              index: 0,
              delta: { type: "thinking_delta", thinking: "look again" },
            }) +
            sse("content_block_delta", {
              type: "content_block_delta",
              index: 0,
              delta: { type: "signature_delta", signature: "sig-out" },
            }) +
            sse("content_block_stop", { type: "content_block_stop", index: 0 }) +
            sse("content_block_start", {
              type: "content_block_start",
              index: 1,
              content_block: { type: "tool_use", id: "toolu_1", name: "read_file", input: {} },
            }) +
            sse("content_block_delta", {
              type: "content_block_delta",
              index: 1,
              delta: { type: "input_json_delta", partial_json: '{"path":' },
            }) +
            sse("content_block_stop", { type: "content_block_stop", index: 1 }) +
            sse("message_delta", {
              type: "message_delta",
              delta: { stop_reason: "tool_use" },
              usage: { output_tokens: 12 },
            }) +
            sse("message_stop", { type: "message_stop" }),
        );
      },
      async (origin) => {
        const events = await collect(
          adapter.stream(
            request({
              model: "claude-sonnet",
              profile: roster["claude-sonnet"]!,
              route: "api_key",
              messages: [
                {
                  role: "assistant",
                  text: "prior",
                  thinkingBlocks: [{ thinking: "plan the edit", signature: "sig-keep" }],
                },
                { role: "user", text: "continue" },
              ],
            }),
            callOptions(origin),
          ),
        );
        expect(events).toContainEqual({
          type: "thinking_block",
          thinking: "look again",
          signature: "sig-out",
        });
        expect(events).toContainEqual({
          type: "malformed_tool_args",
          item: {
            type: "malformed_tool_args",
            callId: "toolu_1",
            name: "read_file",
            rawArguments: '{"path":',
            parseError: expect.any(String) as string,
          },
        });
        expect(events).toContainEqual({
          type: "usage",
          usage: {
            inputTokens: 20,
            cacheCreationInputTokens: 80,
            cacheReadInputTokens: 15,
            outputTokens: 12,
            totalTokens: 127,
            reasoningTokens: 0,
            costMicroUsd: null,
          },
        });
        expect(events.at(-1)).toMatchObject({ type: "stop", stopReason: "tool_use" });
      },
    );
  });

  it("asks for the provider's own web search and reads the pages it returned", async () => {
    await withMock(
      (res, captured) => {
        const body = JSON.parse(captured.body) as { tools: unknown[] };
        expect(body.tools).toEqual([{ type: "web_search_20250305", name: "web_search", max_uses: 3 }]);
        const block = (index: number, content_block: unknown) =>
          sse("content_block_start", { type: "content_block_start", index, content_block }) + sse("content_block_stop", { type: "content_block_stop", index });
        writeSse(
          res,
          sse("message_start", { type: "message_start", message: { usage: { input_tokens: 5, output_tokens: 1 } } }) +
            block(0, { type: "server_tool_use", id: "s1", name: "web_search", input: {} }) +
            block(1, { type: "web_search_tool_result", tool_use_id: "s1", content: [{ type: "web_search_result", url: "https://example.org/a", title: "A" }] }) +
            block(2, { type: "web_search_tool_result", tool_use_id: "s2", content: { type: "web_search_tool_result_error", error_code: "max_uses_exceeded" } }) +
            block(3, { type: "text", text: "" }).replace(/event: content_block_stop[^]*$/, "") +
            sse("content_block_delta", { type: "content_block_delta", index: 3, delta: { type: "citations_delta", citation: { url: "https://example.org/a", title: "A", cited_text: "Slots help." } } }) +
            sse("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3, server_tool_use: { web_search_requests: 1 } } }) +
            sse("message_stop", { type: "message_stop" }),
        );
      },
      async (origin) => {
        const events = await collect(
          adapter.stream({ ...request({ model: "claude-sonnet", profile: roster["claude-sonnet"]!, route: "api_key" }), tools: [], webSearch: { maxUses: 3 } }, callOptions(origin)),
        );
        expect(events.filter((event) => event.type === "search_result")).toEqual([
          { type: "search_result", url: "https://example.org/a", title: "A" },
          { type: "search_result", url: "https://example.org/a", title: "A", citedText: "Slots help." },
        ]);
        expect(events.filter((event) => event.type === "usage").at(-1)).toMatchObject({ usage: { webSearchRequests: 1 } });
        expect(events.some((event) => event.type === "tool_call" || event.type === "tool_call_delta")).toBe(false);
      },
    );
  });
});
