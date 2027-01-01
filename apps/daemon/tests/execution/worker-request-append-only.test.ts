// covers: AREA-EXEC — the worker's requests on the wire: each request repeats the one before it, and appends.
import { describe, expect, it } from "vitest";
import {
  KERNEL_RULES_TEXT,
  LocalSixZoneContextBuilder,
  normalizeModelProfile,
  type ExecutorModelTurnRequest,
  type ProtocolFamily,
  type ProviderItem,
} from "@ef-harness/worker-loop";
import { createProtocolModelStream } from "../../src/execution/native-worker-driver.js";

type BuiltContext = Extract<ReturnType<LocalSixZoneContextBuilder["buildRequest"]>, { status: "ok" }>;

interface HistoryView {
  readonly step: number;
  readonly toolCall: string | null;
  readonly resultSummary: string | null;
  readonly items: readonly ProviderItem[];
}

interface Case {
  readonly name: string;
  readonly provider: string;
  readonly protocol: ProtocolFamily;
  readonly baseUrl: string;
  readonly model: string;
}

const CASES: readonly Case[] = [
  { name: "deepseek", provider: "deepseek", protocol: "openai_compatible_chat", baseUrl: "https://api.deepseek.com", model: "deepseek-v4-flash" },
  { name: "openai chat", provider: "openai", protocol: "openai_compatible_chat", baseUrl: "https://api.openai.com/v1", model: "gpt-5.5" },
  { name: "openai responses", provider: "openai", protocol: "openai_responses", baseUrl: "https://api.openai.com/v1", model: "gpt-5.5" },
  { name: "anthropic", provider: "anthropic", protocol: "anthropic_messages", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-5" },
  { name: "gemini", provider: "gemini", protocol: "gemini_api", baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-3-pro" },
  { name: "openrouter", provider: "openrouter", protocol: "openai_compatible_chat", baseUrl: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-5.6" },
];

const TOOLS = ["read_file", "str_replace"];

function reasoning(text: string): ProviderItem {
  return { type: "reasoning", text: null, encryptedContent: text, name: null, arguments: null, callId: null };
}

function row(step: number, items: ProviderItem[] = []): HistoryView {
  return { step, toolCall: `read_file(src/f${String(step)}.ts)`, resultSummary: `contents of f${String(step)}`, items };
}

/** Three requests of one attempt, as the loop would send them; step 2 carries a note and step 1 a reasoning item. */
function threeRequests(): BuiltContext[] {
  const builder = new LocalSixZoneContextBuilder();
  const packet = {
    taskId: "T1",
    kernelRules: KERNEL_RULES_TEXT,
    goal: "Add the endpoint",
    must: ["Return 201"],
    should: [],
    checks: ["AC-1"],
    writeScope: ["src/api.ts"],
  };
  const base = { attemptId: "A1", packet, profile: { contextWindow: 200_000 }, briefVersion: 1, contradiction: false, restarted: false, wipDiff: null, wipRef: null, steer: null, budgetNudge: null, contextOverflow: false };
  const built: BuiltContext[] = [];
  const history: HistoryView[] = [];
  for (let step = 1; step <= 3; step += 1) {
    const result = builder.buildRequest({
      ...base,
      step,
      history: [...history],
      workingMemory: { planSteps: step > 1 ? ["read the router"] : [], doneByMustId: {}, openProblems: [], learnedFacts: [] },
    } as unknown as Parameters<LocalSixZoneContextBuilder["buildRequest"]>[0]);
    if (result.status !== "ok") throw new Error(result.status);
    built.push(result);
    history.push(row(step, [reasoning(`enc-${String(step)}`)]));
  }
  return built;
}

function workerRequest(built: BuiltContext, model: string): ExecutorModelTurnRequest {
  return {
    attemptId: "A1",
    step: 1,
    store: false,
    model,
    requestDigest: built.requestDigest,
    body: built.body,
    segments: built.segments,
    segmentItems: built.segmentItems,
    replayItems: [],
    tools: TOOLS,
    clientRequestId: `A1:${built.requestDigest}`,
    idempotencyKey: `A1:${built.requestDigest}`,
    briefVersion: 1,
    rebuiltFromContradiction: false,
    zones: built.zones,
  };
}

/** Sends one request through the worker's stream and records the JSON body the provider would receive. */
async function bodiesSent(test: Case, requests: readonly ExecutorModelTurnRequest[]): Promise<Record<string, unknown>[]> {
  const sent: Record<string, unknown>[] = [];
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(JSON.stringify({ error: { message: "test refusal" } }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  const profile = normalizeModelProfile({
    id: test.model,
    provider: test.provider,
    family: test.provider,
    contextWindow: 200_000,
    maxOutputTokens: 8_000,
    editFormat: "search_replace",
    supportsParallelToolCalls: false,
    supportsReasoningReplay: test.protocol === "openai_responses",
    supportsStreamingToolArgs: true,
    toolCallReliabilityTier: "medium",
    supportsPromptCaching: test.provider === "anthropic" || test.provider === "openai",
    supportsToolCalling: true,
    smallContext: false,
    routeConstraints: {
      protocol: test.protocol,
      allowedRoutes: [test.provider === "openrouter" ? "openrouter" : test.provider === "gemini" ? "ai_studio" : "api_key"],
      requiresStoreFalse: false,
      requiresStreamTrue: true,
      omitPreviousResponseId: false,
      omitMaxOutputTokens: false,
      omitTemperature: false,
      functionToolsOnly: true,
      hostedToolsForbidden: true,
    },
  });
  const model = createProtocolModelStream({
    provider: test.provider,
    model: test.model,
    baseUrl: test.baseUrl,
    apiKey: "test-key-0123456789",
    protocol: test.protocol,
    profile,
    fetchImpl,
    projectId: "P1",
    taskId: "T1",
  });
  for (const request of requests) {
    try {
      const events = model.stream(request, { signal: new AbortController().signal, stallTimeoutMs: 60_000 })[Symbol.asyncIterator]();
      // The refusal ends each call; only what was sent matters here, so the stream is read to its end.
      while (!(await events.next()).done) {
        // nothing to keep from the events
      }
    } catch {
      // Expected: the refusal is thrown after the body was sent.
    }
  }
  return sent;
}

function messagesOf(body: Record<string, unknown>, protocol: ProtocolFamily): unknown[] {
  if (protocol === "openai_responses") return body.input as unknown[];
  if (protocol === "gemini_api") return body.contents as unknown[];
  return body.messages as unknown[];
}

/**
 * The JSON as sent, minus cache markers. A marker moves to the newest message, which the adapter writes as a one-block
 * array; the same text was a plain string when it was not the newest. A provider reads both the same way, so a string
 * content is written here as one text block, and that is the only difference allowed between two requests.
 */
function withoutMarkers(value: unknown): unknown {
  const plain = JSON.parse(JSON.stringify(value, (key, inner: unknown) => (key === "cache_control" ? undefined : inner))) as unknown;
  return mapMessages(plain);
}

function mapMessages(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(mapMessages);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.content === "string" && typeof record.role === "string") {
      return { ...record, content: [{ type: "text", text: record.content }] };
    }
    return Object.fromEntries(Object.entries(record).map(([key, inner]) => [key, mapMessages(inner)]));
  }
  return value;
}

function extendsBy(earlier: readonly unknown[], later: readonly unknown[]): boolean {
  return earlier.every((item, index) => JSON.stringify(item) === JSON.stringify(later[index]));
}

describe("worker requests on the wire", () => {
  for (const test of CASES) {
    it(`${test.name}: each request repeats the one before it and appends`, async () => {
      const requests = threeRequests().map((built) => workerRequest(built, test.model));
      const sent = await bodiesSent(test, requests);
      expect(sent).toHaveLength(3);
      const lists = sent.map((body) => withoutMarkers(messagesOf(body, test.protocol)) as unknown[]);
      expect(extendsBy(lists[0] ?? [], lists[1] ?? [])).toBe(true);
      expect(extendsBy(lists[1] ?? [], lists[2] ?? [])).toBe(true);
      expect(lists[2]?.length ?? 0).toBeGreaterThan(lists[0]?.length ?? 0);
    });
  }

  it("a custom endpoint gets one joined user message, and the joined text is the body", async () => {
    const local: Case = { name: "ollama", provider: "ollama", protocol: "openai_compatible_chat", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3-coder" };
    const requests = threeRequests().map((built) => workerRequest(built, local.model));
    const sent = await bodiesSent(local, requests);
    const messages = messagesOf(sent[2] ?? {}, local.protocol) as Array<{ role: string; content: unknown }>;
    const users = messages.filter((message) => message.role === "user");
    expect(users).toHaveLength(1);
    const joined = String(users[0]?.content);
    expect(joined).toContain("step 1 tool=read_file(src/f1.ts)");
    expect(joined).toContain("step 2 tool=read_file(src/f2.ts)");
    expect(joined.indexOf("step 1 ")).toBeLessThan(joined.indexOf("step 2 "));
  });

  it("Responses: a step's reasoning item goes directly before that step's segment", async () => {
    const openai = CASES[2]!;
    const sent = await bodiesSent(openai, threeRequests().map((built) => workerRequest(built, openai.model)));
    const input = withoutMarkers(messagesOf(sent[2] ?? {}, openai.protocol)) as Array<Record<string, unknown>>;
    const itemAt = input.findIndex((item) => JSON.stringify(item).includes("enc-1"));
    const stepAt = input.findIndex((item) => JSON.stringify(item).includes("step 1 tool="));
    expect(itemAt).toBeGreaterThanOrEqual(0);
    expect(itemAt).toBeLessThan(stepAt);
    // Nothing between the item and its step but the adapter's own framing: no other step's text.
    expect(input.slice(itemAt, stepAt).some((item) => JSON.stringify(item).includes("step "))).toBe(false);
    const sentSecond = withoutMarkers(messagesOf(sent[1] ?? {}, openai.protocol)) as Array<Record<string, unknown>>;
    expect(sentSecond.some((item) => JSON.stringify(item).includes("enc-2"))).toBe(false);
  });
});
