// covers: AREA-EXEC — a coding attempt's next step reads the last step's request from the provider cache.
import { describe, expect, it } from "vitest";
import { LocalSixZoneContextBuilder } from "../../src/executor/context-builder.js";
import type { BuiltContext } from "../../src/executor/ports.js";
import { prepareAnthropicMessages, prepareOpenAICompatibleChat } from "../../src/protocols/index.js";
import { profiles, request } from "./support.js";

const roster = profiles();
const options = { baseUrl: "https://example.test", apiKey: "local-test-key-0123456789" };

interface Block {
  readonly type: string;
  readonly text: string;
  readonly cache_control?: unknown;
}

/** One attempt's requests for steps 1..count, built by one builder as the loop does: memory changes each step. */
function runSteps(count: number): BuiltContext[] {
  const builder = new LocalSixZoneContextBuilder();
  const built: BuiltContext[] = [];
  for (let step = 1; step <= count; step += 1) {
    const result = builder.buildRequest({
      attemptId: "A1",
      packet: { kernelRules: "rules", goal: "goal", must: ["must"], should: ["should"], checks: ["c1"], writeScope: ["src"] },
      profile: { contextWindow: 200_000 },
      workingMemory: { planSteps: step > 1 ? [`note ${String(step - 1)}`] : [] },
      history: Array.from({ length: step - 1 }, (_, index) => ({
        step: index + 1,
        toolCall: "read_file",
        resultSummary: `file ${String(index + 1)}`,
        items: [],
      })),
      step,
      briefVersion: 1,
      contradiction: false,
      restarted: false,
      wipDiff: null,
      wipRef: "ref",
      steer: null,
      budgetNudge: null,
      contextOverflow: false,
    } as unknown as Parameters<LocalSixZoneContextBuilder["buildRequest"]>[0]);
    if (result.status !== "ok") throw new Error(result.status);
    built.push(result);
  }
  return built;
}

function body(steps: number): string {
  return runSteps(steps + 1)[steps]!.body;
}

/** The blocks up to and including the marked one: what the provider stores. */
function stored(blocks: readonly Block[]): Block[] {
  const end = blocks.findIndex((block) => block.cache_control !== undefined);
  expect(end).toBeGreaterThanOrEqual(0);
  return blocks.slice(0, end + 1);
}

function cached(blocks: readonly Block[]): string[] {
  return stored(blocks).map((block) => block.text);
}

/** Every block of every message, in order; a plain string message is one block without a marker. */
function flatten(messages: ReadonlyArray<{ content: Block[] | string }>): Block[] {
  return messages.flatMap((message) =>
    typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content,
  );
}

function withoutMarks(blocks: readonly Block[]): Block[] {
  return blocks.map((block) => {
    const rest = { ...block };
    delete rest.cache_control;
    return rest;
  });
}

describe("coding requests and the prompt cache", () => {
  const claude = (steps: number): Block[] => {
    const prepared = prepareAnthropicMessages(
      request({ model: "claude-sonnet", profile: roster["claude-sonnet"]!, route: "api_key", messages: [{ role: "user", text: body(steps) }] }),
      options,
    );
    return (prepared.body as unknown as { messages: Array<{ content: Block[] }> }).messages[0]!.content;
  };

  it("marks the end of the request, so the whole stable text is stored and sent the same way", () => {
    const blocks = claude(2);
    expect(blocks.map((block) => block.text).join("")).toBe(body(2));
    expect(cached(blocks).join("")).toBe(body(2));
    expect(cached(blocks).join("")).toContain("[zone:working_memory]");
  });

  it("keeps each step's stored blocks as the start of the next step's, when each segment is its own message", () => {
    const send = (steps: number): Block[] => {
      const segments = runSteps(steps)[steps - 1]!.segments;
      const prepared = prepareAnthropicMessages(
        request({
          model: "claude-sonnet",
          profile: roster["claude-sonnet"]!,
          route: "api_key",
          messages: segments.map((text) => ({ role: "user" as const, text })),
        }),
        options,
      );
      return flatten((prepared.body as unknown as { messages: Array<{ content: Block[] | string }> }).messages);
    };
    const before = withoutMarks(stored(send(3)));
    const after = withoutMarks(send(4));
    expect(after.slice(0, before.length)).toEqual(before);
  });

  it("marks Claude through OpenRouter the same way, and leaves other models alone", () => {
    const send = (model: string) =>
      prepareOpenAICompatibleChat(
        request({ model, profile: roster["claude-sonnet"]!, route: "openrouter", messages: [{ role: "user", text: body(2) }] }),
        options,
      ).body as unknown as { messages: Array<{ content: Block[] | string }> };
    const marked = send("anthropic/claude-sonnet-5.6").messages[1]!.content as Block[];
    expect(cached(marked).join("")).toBe(body(2));
    expect(typeof send("deepseek/deepseek-v4.1-flash").messages[1]!.content).toBe("string");
  });
});
