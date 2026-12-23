// covers: AREA-EXEC — a coding attempt's next step reads the last step's request from the provider cache.
import { describe, expect, it } from "vitest";
import { LocalSixZoneContextBuilder } from "../../src/executor/context-builder.js";
import { prepareAnthropicMessages, prepareOpenAICompatibleChat } from "../../src/protocols/index.js";
import { profiles, request } from "./support.js";

const roster = profiles();
const options = { baseUrl: "https://example.test", apiKey: "local-test-key-0123456789" };

interface Block {
  readonly type: string;
  readonly text: string;
  readonly cache_control?: unknown;
}

function body(steps: number): string {
  const built = new LocalSixZoneContextBuilder().buildRequest({
    packet: { kernelRules: "rules", goal: "goal", must: ["must"], should: ["should"], checks: ["c1"], writeScope: ["src"] },
    profile: { contextWindow: 200_000 },
    workingMemory: { planSteps: [`note ${String(steps)}`] },
    history: Array.from({ length: steps }, (_, index) => ({ step: index + 1, toolCall: "read_file", resultSummary: `file ${String(index + 1)}`, items: [] })),
    step: steps + 1,
    briefVersion: 1,
    contradiction: false,
    wipDiff: null,
    wipRef: "ref",
    steerNotice: null,
    contextOverflow: false,
  } as unknown as Parameters<LocalSixZoneContextBuilder["buildRequest"]>[0]);
  if (built.status !== "ok") throw new Error(built.status);
  return built.body;
}

/** The blocks up to and including the marked one: what the provider stores. */
function cached(blocks: readonly Block[]): string[] {
  const end = blocks.findIndex((block) => block.cache_control !== undefined);
  expect(end).toBeGreaterThanOrEqual(0);
  return blocks.slice(0, end + 1).map((block) => block.text);
}

describe("coding requests and the prompt cache", () => {
  const claude = (steps: number): Block[] => {
    const prepared = prepareAnthropicMessages(
      request({ model: "claude-sonnet", profile: roster["claude-sonnet"]!, route: "api_key", messages: [{ role: "user", text: body(steps) }] }),
      options,
    );
    return (prepared.body as unknown as { messages: Array<{ content: Block[] }> }).messages[0]!.content;
  };

  it("marks the end of the steps, not the part that changes, and sends the same text", () => {
    const blocks = claude(2);
    expect(blocks.map((block) => block.text).join("")).toBe(body(2));
    const stored = cached(blocks).join("");
    expect(stored).toContain("file 2");
    expect(stored).not.toContain("[zone:working_memory]");
  });

  it("keeps each step's stored blocks as the start of the next step's", () => {
    const before = cached(claude(3));
    expect(cached(claude(4)).slice(0, before.length)).toEqual(before);
  });

  it("marks Claude through OpenRouter the same way, and leaves other models alone", () => {
    const send = (model: string) =>
      prepareOpenAICompatibleChat(
        request({ model, profile: roster["claude-sonnet"]!, route: "openrouter", messages: [{ role: "user", text: body(2) }] }),
        options,
      ).body as unknown as { messages: Array<{ content: Block[] | string }> };
    const marked = send("anthropic/claude-sonnet-5.6").messages[1]!.content as Block[];
    expect(cached(marked).join("")).not.toContain("[zone:working_memory]");
    expect(typeof send("deepseek/deepseek-v4.1-flash").messages[1]!.content).toBe("string");
  });
});
