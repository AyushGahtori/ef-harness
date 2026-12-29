// covers: AREA-CONN — model gateway routes a role to its provider and budget
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GlobalBrokerDb, TelemetryDb, openProjectStateDb } from "@ef-harness/db";
import { DiscoveryPromptOrchestrator } from "@ef-harness/discovery";
import { normalizeModelProfile } from "@ef-harness/worker-loop";
import type { ChatTransportRequest } from "../../src/chat/send-chat.js";
import { loadUsageLedger } from "../../src/connections/usage-and-keys.js";
import { prefixHash } from "../../src/models/prompt-layout.js";
import { OUTPUT_CEILINGS } from "../../src/models/task-model-policy.js";
import {
  BudgetExceededError,
  DEFAULT_PROJECT_BUDGET_CAP_MICRO_USD,
  ModelGateway,
  ModelGatewayError,
  createModelGateway,
  extractClosedJsonOutput,
  stripReasoningAndFences,
} from "../../src/models/model-gateway.js";
import { tempDir } from "@ef-harness/test-kit";

const dirs: string[] = [];
const closers: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    await close();
  }
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function openTempTelemetry(): TelemetryDb {
  const dir = tempDir("ef-model-gw");
  dirs.push(dir);
  const telemetry = TelemetryDb.open({ filePath: path.join(dir, "telemetry.db") });
  closers.push(() => telemetry.close());
  return telemetry;
}

function testApiKey(provider: string): string {
  return ["gateway", "test", provider, "key", "9901"].join("-");
}

describe("ModelGateway", () => {
  it("strips DeepSeek reasoning_content, think tags, and markdown fences when extracting JSON", async () => {
    const telemetry = openTempTelemetry();
    const seen: ChatTransportRequest[] = [];
    const apiKey = testApiKey("deepseek");

    const gateway = createModelGateway({
      telemetry,
      projectId: "proj-ds",
      providerOverride: { provider: "deepseek", apiKey },
      transport: {
        async post(request) {
          seen.push(request);
          return {
            status: 200,
            body: JSON.stringify({
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    reasoning_content: "Internal chain of thought that is NOT valid JSON: {broken",
                    content: [
                      "<think>hidden step-by-step analysis</think>",
                      "```json",
                      JSON.stringify({
                        rubrics: [
                          {
                            rubric: "opening.1",
                            covered: ["product.purpose"],
                            claims: [
                              {
                                criterion: "product.purpose",
                                kind: "value",
                                value: "Horse matching app",
                                evidence: [
                                  { turn: "t1", start: 0, end: 18, quote: "Build Horse Tinder" },
                                ],
                              },
                            ],
                            smallest_gap: null,
                          },
                        ],
                        follow_up: null,
                        domains: [],
                      }),
                      "```",
                    ].join("\n"),
                  },
                },
              ],
              usage: { prompt_tokens: 120, completion_tokens: 60, total_tokens: 180 },
            }),
          };
        },
      },
    });

    const models = await gateway.discoveryModels();
    const orchestrator = new DiscoveryPromptOrchestrator(models);
    const opening = await orchestrator.runOpeningReview({
      transcript: "Build Horse Tinder for horse owners",
      turns: [{ id: "t1", author: "developer", text: "Build Horse Tinder for horse owners" }],
    });

    expect(opening.ok).toBe(true);
    expect(opening.credits).toHaveLength(1);
    expect(opening.credits[0]?.value).toBe("Horse matching app");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("https://api.deepseek.com/chat/completions");
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${apiKey}`);

    const parsedBody = JSON.parse(seen[0]?.body ?? "{}") as {
      model?: string;
      messages?: Array<{ role?: string; content?: string }>;
    };
    expect(parsedBody.model).toBe("deepseek-flash");
    expect((parsedBody as { max_tokens?: number }).max_tokens).toBe(OUTPUT_CEILINGS.discovery_review);
    expect(parsedBody.messages?.[0]?.role).toBe("system");
    expect(parsedBody.messages?.[1]?.role).toBe("user");
    // Tiers: the EF preamble (system), the role message with the prompt's own instruction, the
    // transcript, then only the per-call data last.
    expect(parsedBody.messages?.[0]?.content).toContain("EF Harness");
    expect(parsedBody.messages?.[1]?.content).toContain("<role_and_stage_instructions>");
    expect(parsedBody.messages?.[1]?.content).toContain("<instruction>");
    expect(parsedBody.messages?.[2]?.content).toContain("Build Horse Tinder for horse owners");
    expect(parsedBody.messages?.at(-1)?.content).toContain('<data source="interaction-mode">');
    expect(parsedBody.messages?.at(-1)?.content).not.toContain("<instruction>");

    const ledger = loadUsageLedger(telemetry);
    expect(ledger.count({ currency: "micro_usd", search: "" })).toBe(1);
    expect(ledger.persistedDataIncludes(apiKey)).toBe(false);
    const rows = ledger.page({ currency: "micro_usd", search: "", limit: 10, offset: 0 });
    expect(rows[0]).toMatchObject({
      project: "proj-ds",
      provider: "deepseek",
      model: "deepseek-flash",
      role: "discoveryPrimary",
      inputTokens: 120,
      outputTokens: 60,
    });
    expect(rows[0]?.costMicroUsd).toBeGreaterThan(0);
  });

  it("ignores DeepSeek SSE delta.reasoning_content and never leaks raw reasoning on empty content", async () => {
    const sseGateway = createModelGateway({
      providerOverride: { provider: "deepseek", apiKey: testApiKey("deepseek-sse") },
      transport: {
        async post() {
          const sse = [
            `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "secret reasoning {bad" } }] })}`,
            `data: ${JSON.stringify({ choices: [{ delta: { content: "```json\n{\"ok\":true,\"plan\":\"v1\"}\n```" }, finish_reason: "stop" }], usage: { prompt_tokens: 40, completion_tokens: 12 } })}`,
            "data: [DONE]",
          ].join("\n\n");
          return { status: 200, body: sse };
        },
      },
    });

    const jsonResult = await sseGateway.adapterForRole("discoveryStrongerReviewer").completeJson({
      messages: [{ role: "user", text: "Review" }],
    });
    expect(jsonResult.model).toBe("deepseek-flash");
    expect(jsonResult.parsed).toEqual({ ok: true, plan: "v1" });

    const reasoningOnlyGateway = createModelGateway({
      providerOverride: { provider: "deepseek", apiKey: testApiKey("deepseek-empty") },
      transport: {
        async post() {
          return {
            status: 200,
            body: JSON.stringify({
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    content: "",
                    reasoning_content: "RAW_REASONING_MUST_NOT_LEAK",
                  },
                },
              ],
            }),
          };
        },
      },
    });

    await expect(
      reasoningOnlyGateway.adapterForRole("discoveryStrongerReviewer").completeJson({
        messages: [{ role: "user", text: "Review" }],
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(ModelGatewayError);
      expect((error as Error).message).not.toContain("RAW_REASONING_MUST_NOT_LEAK");
      return true;
    });

    expect(stripReasoningAndFences("<think>abc</think>\n```json\n{\"a\":1}\n```")).toBe('{"a":1}');
    expect(extractClosedJsonOutput("<think>thought</think>\n{\"x\":2}")).toEqual({ x: 2 });
  });

  it("supports OpenAI, Anthropic, and Gemini transports with protocol-specific headers and payloads", async () => {
    const telemetry = openTempTelemetry();

    // OpenAI planner call
    const openAiRequests: ChatTransportRequest[] = [];
    const openAiGateway = createModelGateway({
      telemetry,
      projectId: "proj-multi",
      providerOverride: { provider: "openai", apiKey: testApiKey("openai") },
      transport: {
        async post(request) {
          openAiRequests.push(request);
          return {
            status: 200,
            body: JSON.stringify({
              choices: [{ finish_reason: "stop", message: { content: '{"steps":["init"]}' } }],
              usage: { prompt_tokens: 100, completion_tokens: 20 },
            }),
          };
        },
      },
    });
    const plannerRes = await openAiGateway.adapterForRole("planner").completeJson({
      systemPrompt: "Plan cleanly",
      messages: [{ role: "user", text: "Create plan" }],
    });
    expect(plannerRes.model).toBe("gpt-6-sol");
    expect(plannerRes.parsed).toEqual({ steps: ["init"] });
    expect(openAiRequests[0]?.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(JSON.parse(openAiRequests[0]?.body ?? "{}") as { max_tokens?: number }).not.toHaveProperty("max_tokens");

    // Anthropic worker call
    const anthropicRequests: ChatTransportRequest[] = [];
    const anthropicKey = testApiKey("anthropic");
    const anthropicGateway = createModelGateway({
      telemetry,
      projectId: "proj-multi",
      providerOverride: { provider: "anthropic", apiKey: anthropicKey },
      transport: {
        async post(request) {
          anthropicRequests.push(request);
          return {
            status: 200,
            body: JSON.stringify({
              content: [
                { type: "thinking", thinking: "hidden", signature: "sig-1" },
                { type: "text", text: '{"status":"ready"}' },
              ],
              stop_reason: "end_turn",
              usage: { input_tokens: 90, output_tokens: 15 },
            }),
          };
        },
      },
    });
    const workerRes = await anthropicGateway.adapterForRole("worker").completeJson({
      systemPrompt: "Implement safely",
      messages: [{ role: "user", text: "Execute task" }],
    });
    expect(workerRes.model).toBe("claude-haiku-5-5");
    expect(workerRes.parsed).toEqual({ status: "ready" });
    expect(anthropicRequests[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(anthropicRequests[0]?.headers["x-api-key"]).toBe(anthropicKey);
    expect(anthropicRequests[0]?.headers["anthropic-version"]).toBe("2023-06-01");
    expect(anthropicRequests[0]?.body).toContain("Implement safely");

    // Gemini discoveryPrimary call with responseSchema
    const geminiRequests: ChatTransportRequest[] = [];
    const geminiKey = testApiKey("gemini");
    const geminiGateway = createModelGateway({
      telemetry,
      projectId: "proj-multi",
      providerOverride: { provider: "gemini", apiKey: geminiKey },
      transport: {
        async post(request) {
          geminiRequests.push(request);
          return {
            status: 200,
            body: JSON.stringify({
              candidates: [
                {
                  finishReason: "STOP",
                  content: {
                    parts: [
                      { text: "internal thought", thought: true },
                      { text: '{"answer":"yes"}' },
                    ],
                  },
                },
              ],
              usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 10, totalTokenCount: 90 },
            }),
          };
        },
      },
    });
    const geminiRes = await geminiGateway.adapterForRole("discoveryPrimary").completeJson({
      systemPrompt: "Gemini system",
      messages: [{ role: "user", text: "Check schema" }],
      responseSchema: {
        type: "object",
        properties: { answer: { type: "string" } },
        required: ["answer"],
      },
    });
    expect(geminiRes.model).toBe("gemini-3.5-flash-lite");
    expect(geminiRes.parsed).toEqual({ answer: "yes" });
    expect(geminiRequests[0]?.url).toContain("gemini-3.5-flash-lite:streamGenerateContent?alt=sse");
    expect(geminiRequests[0]?.url.includes(geminiKey)).toBe(false);
    expect(geminiRequests[0]?.headers["x-goog-api-key"]).toBe(geminiKey);
    expect(geminiRequests[0]?.body).toContain('"responseMimeType":"application/json"');

    const ledger = loadUsageLedger(telemetry);
    expect(ledger.count({ currency: "micro_usd", search: "" })).toBe(3);
  });

  it("runs the Anthropic web search, counts its fee and hands back its pages; other providers have none here", async () => {
    const event = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
    const bodies: string[] = [];
    const gateway = createModelGateway({
      providerOverride: { provider: "anthropic", apiKey: testApiKey("anthropic-search") },
      transport: {
        async post(request) {
          bodies.push(request.body);
          return {
            status: 200,
            body:
              event("message_start", { type: "message_start", message: { usage: { input_tokens: 5, output_tokens: 1 } } }) +
              event("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "web_search_tool_result", content: [{ type: "web_search_result", url: "https://example.org/a", title: "A" }] } }) +
              event("content_block_start", { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }) +
              event("content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: '{"facts":[]}' } }) +
              event("content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "citations_delta", citation: { url: "https://example.org/a", title: "A", cited_text: "Slots help." } } }) +
              event("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3, server_tool_use: { web_search_requests: 2 } } }) +
              event("message_stop", { type: "message_stop" }),
          };
        },
      },
    });
    expect(await gateway.webSearchAvailable("architect")).toBe(true);
    const reply = await gateway.adapterForRole("architect").completeJson({ messages: [{ role: "user", text: "look" }], webSearch: 3 });
    expect(bodies[0]).toContain("web_search_20250305");
    expect(reply.searchResults).toEqual([{ url: "https://example.org/a", title: "A" }, { url: "https://example.org/a", title: "A", citedText: "Slots help." }]);
    // Two searches at 10 USD per 1,000, plus a few tokens.
    expect(reply.costMicroUsd).toBeGreaterThan(20_000);
    expect(reply.costMicroUsd).toBeLessThan(21_000);
    expect(gateway.routingSummary().spentMicroUsd).toBe(reply.costMicroUsd);
    // Under a cap that the searches would not fit, the look-up does not start.
    const capped = createModelGateway({
      projectId: "proj-search-cap",
      budgetCapMicroUsd: 25_000,
      providerOverride: { provider: "anthropic", apiKey: testApiKey("anthropic-search") },
      transport: { post: async (request) => (bodies.push(request.body), { status: 200, body: "" }) },
    });
    await expect(capped.adapterForRole("architect").completeJson({ messages: [{ role: "user", text: "look" }], webSearch: 3 })).rejects.toThrow("Spending cap reached");
    expect(bodies).toHaveLength(1);
    // Switched off: no search is offered, so no look-up call is made.
    const off = createModelGateway({ providerOverride: { provider: "anthropic", apiKey: testApiKey("anthropic-search") }, webLookUpSetting: () => false });
    expect(await off.webSearchAvailable("architect")).toBe(false);
    expect([gateway.takeFirstWebLookUp(), gateway.takeFirstWebLookUp()]).toEqual([true, false]);
    expect(await createModelGateway({ providerOverride: { provider: "gemini", apiKey: testApiKey("no-search") } }).webSearchAvailable("architect")).toBe(false);
  });

  it("uses OpenAI's search through the Responses API for the look-up only, and counts its fee", async () => {
    const urls: string[] = [];
    const event = (type: string, data: unknown): string => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    const gateway = createModelGateway({
      projectId: "proj-search-openai",
      providerOverride: { provider: "openai", apiKey: testApiKey("openai-search") },
      transport: {
        post: async (request) => {
          urls.push(request.url);
          return {
            status: 200,
            body: request.url.endsWith("/responses")
              ? event("response.completed", {
                  type: "response.completed",
                  response: {
                    output: [
                      { id: "ws_1", type: "web_search_call", action: { type: "search", sources: [{ type: "url", url: "https://example.org/a" }] } },
                      { id: "msg_1", type: "message", content: [{ type: "output_text", text: '{"facts":[]}', annotations: [] }] },
                    ],
                    usage: { input_tokens: 5, output_tokens: 3 },
                  },
                }) + event("response.output_text.delta", { type: "response.output_text.delta", delta: '{"facts":[]}' })
              : JSON.stringify({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3 } }),
          };
        },
      },
    });
    expect(await gateway.webSearchAvailable("architect")).toBe(true);
    const reply = await gateway.adapterForRole("architect").completeJson({ messages: [{ role: "user", text: "look" }], webSearch: 3 });
    expect(reply.searchResults).toEqual([{ url: "https://example.org/a", title: "" }]);
    expect(reply.costMicroUsd).toBeGreaterThan(10_000);
    expect(reply.costMicroUsd).toBeLessThan(11_000);
    await gateway.adapterForRole("architect").completeJson({ messages: [{ role: "user", text: "plan" }] });
    expect(urls[0]).toMatch(/\/responses$/);
    expect(urls[1]).toMatch(/\/chat\/completions$/);
  });

  it("enforces $10 default cap and custom project budget caps before transport dispatch", async () => {
    const telemetry = openTempTelemetry();
    const defaultGateway = new ModelGateway({
      telemetry,
      projectId: "proj-budget",
      providerOverride: { provider: "openai", apiKey: testApiKey("budget") },
    });
    expect(defaultGateway.routingSummary()).toMatchObject({
      activeProvider: "openai",
      configured: true,
      capMicroUsd: DEFAULT_PROJECT_BUDGET_CAP_MICRO_USD,
      spentMicroUsd: 0,
      reservedMicroUsd: 0,
      roles: {
        discoveryPrimary: "gpt-6-luna",
        discoveryStrongerReviewer: "gpt-6-sol",
        planner: "gpt-6-sol",
        worker: "gpt-6-luna",
      },
    });

    let transportCalls = 0;
    const cappedGateway = createModelGateway({
      telemetry,
      projectId: "proj-small-cap",
      budgetCapMicroUsd: 350,
      providerOverride: { provider: "openai", apiKey: testApiKey("small-cap") },
      transport: {
        async post() {
          transportCalls += 1;
          return {
            status: 200,
            body: JSON.stringify({
              choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }],
              // For gpt-6-luna: 1000 input * $0.10 = 100, 500 output * $0.50 = 250 -> 350 micro_usd
              usage: { prompt_tokens: 1_000, completion_tokens: 500 },
            }),
          };
        },
      },
    });

    const first = await cappedGateway.adapterForRole("discoveryPrimary").completeJson({
      messages: [{ role: "user", text: "first" }],
    });
    expect(first.costMicroUsd).toBe(350);
    expect(transportCalls).toBe(1);
    expect(cappedGateway.routingSummary().spentMicroUsd).toBe(350);

    // Second call must be rejected BEFORE transport is called
    await expect(
      cappedGateway.adapterForRole("discoveryPrimary").completeJson({
        messages: [{ role: "user", text: "second" }],
      }),
    ).rejects.toBeInstanceOf(BudgetExceededError);
    expect(transportCalls).toBe(1);

    // A fresh gateway instance sharing the same TelemetryDb must read persisted spend via loadUsageLedger
    const restartedGateway = createModelGateway({
      telemetry,
      projectId: "proj-small-cap",
      budgetCapMicroUsd: 350,
      providerOverride: { provider: "openai", apiKey: testApiKey("small-cap") },
      transport: {
        async post() {
          transportCalls += 1;
          return { status: 200, body: "{}" };
        },
      },
    });
    expect(restartedGateway.routingSummary().spentMicroUsd).toBe(350);
    await expect(
      restartedGateway.adapterForRole("worker").completeTurn({
        messages: [{ role: "user", text: "should block" }],
      }),
    ).rejects.toBeInstanceOf(BudgetExceededError);
    expect(transportCalls).toBe(1);

    // Concurrent reservation check prevents two in-flight calls from overshooting cap
    let releaseFirst: (() => void) | null = null;
    const firstEntered = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let unblockTransport: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      unblockTransport = resolve;
    });
    const concurrentGateway = createModelGateway({
      projectId: "proj-concurrent",
      budgetCapMicroUsd: 1_200,
      providerOverride: { provider: "openai", apiKey: testApiKey("concurrent") },
      transport: {
        async post() {
          releaseFirst?.();
          await gate;
          return {
            status: 200,
            body: JSON.stringify({ choices: [{ message: { content: "ok" } }] }),
          };
        },
      },
    });

    const inflight = concurrentGateway.adapterForRole("worker").completeTurn({
      messages: [{ role: "user", text: "call 1" }],
      reserveMicroUsd: 800,
    });
    await firstEntered;
    expect(concurrentGateway.routingSummary().reservedMicroUsd).toBe(800);
    await expect(
      concurrentGateway.adapterForRole("worker").completeTurn({
        messages: [{ role: "user", text: "call 2" }],
        reserveMicroUsd: 800,
      }),
    ).rejects.toBeInstanceOf(BudgetExceededError);
    unblockTransport?.();
    await inflight;
    expect(concurrentGateway.routingSummary().reservedMicroUsd).toBe(0);
  });

  it("honors EF_HARNESS_CHAT_BASE_URL loopback override and refuses non-loopback http endpoints", async () => {
    const telemetry = openTempTelemetry();
    const apiKey = testApiKey("loopback");
    let seenAuth = "";

    const server = http.createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        seenAuth = request.headers.authorization ?? "";
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content: '{"via":"loopback"}' } }],
            usage: { prompt_tokens: 20, completion_tokens: 10 },
          }),
        );
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    closers.push(
      () =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    );

    const addr = server.address();
    const port = addr && typeof addr === "object" ? addr.port : 0;
    const prevEnv = process.env.EF_HARNESS_CHAT_BASE_URL;
    process.env.EF_HARNESS_CHAT_BASE_URL = `http://127.0.0.1:${String(port)}/v1/chat/completions`;
    closers.push(() => {
      if (prevEnv === undefined) delete process.env.EF_HARNESS_CHAT_BASE_URL;
      else process.env.EF_HARNESS_CHAT_BASE_URL = prevEnv;
    });

    const gateway = createModelGateway({
      telemetry,
      projectId: "proj-loopback",
      providerOverride: { provider: "openai", apiKey },
    });
    const res = await gateway.adapterForRole("discoveryPrimary").completeJson({
      messages: [{ role: "user", text: "hello" }],
    });
    expect(res.parsed).toEqual({ via: "loopback" });
    expect(seenAuth).toBe(`Bearer ${apiKey}`);

    // Public http:// URL must be refused before transport runs
    let called = false;
    const insecureGateway = createModelGateway({
      baseUrl: "http://example.com/v1/chat/completions",
      providerOverride: { provider: "openai", apiKey },
      transport: {
        async post() {
          called = true;
          return { status: 200, body: "{}" };
        },
      },
    });
    await expect(
      insecureGateway.adapterForRole("worker").completeTurn({
        messages: [{ role: "user", text: "blocked" }],
      }),
    ).rejects.toThrow(/refused/);
    expect(called).toBe(false);
  });

  it("supports worker-loop stream() interface, overrideAdapters, and unconfigured connectionsCtx", async () => {
    const dir = tempDir("ef-model-gw-ctx");
    dirs.push(dir);
    const broker = GlobalBrokerDb.open({ root: path.join(dir, "global") });
    const project = openProjectStateDb({
      projectId: "m1",
      rootDir: path.join(dir, "state"),
      appVersion: "0.0.0",
    });
    const telemetry = TelemetryDb.open({ filePath: path.join(dir, "telemetry.db") });
    closers.push(() => {
      project.close();
      broker.close();
      telemetry.close();
    });

    const unconfigured = createModelGateway({
      connectionsCtx: { broker, project, profileDir: dir },
      telemetry,
      projectId: "proj-unconfigured",
    });
    expect(unconfigured.routingSummary()).toMatchObject({
      activeProvider: null,
      configured: false,
      spentMicroUsd: 0,
      capMicroUsd: DEFAULT_PROJECT_BUDGET_CAP_MICRO_USD,
    });
    await expect(unconfigured.discoveryModels()).rejects.toMatchObject({
      code: "no_provider_key",
    });

    const overrideGateway = createModelGateway({
      telemetry,
      projectId: "proj-override",
      overrideAdapters: {
        discoveryPrimary: {
          async complete() {
            return { text: "```json\n{\"ok\":true}\n```" };
          },
        },
        discoveryStrongerReviewer: {
          async complete() {
            return { text: '{"ok":true}' };
          },
        },
      },
    });
    const models = await overrideGateway.discoveryModels();
    const overrideReply = await models.primary.complete({
      role: "primary",
      promptId: "opening-review@1",
      prompt: "Analyze horse app",
    });
    expect(overrideReply.text).toBe('{"ok":true}');

    const streamGateway = createModelGateway({
      telemetry,
      projectId: "proj-stream",
      providerOverride: { provider: "openai", apiKey: testApiKey("stream") },
      transport: {
        async post() {
          return {
            status: 200,
            body: JSON.stringify({
              choices: [{ finish_reason: "stop", message: { content: "Streamed plan" } }],
              usage: { prompt_tokens: 50, completion_tokens: 25 },
            }),
          };
        },
      },
    });
    const planner = streamGateway.adapterForRole("planner");
    const profile = normalizeModelProfile({
      id: "gpt-4o",
      provider: "openai",
      family: "openai",
      contextWindow: 128_000,
      maxOutputTokens: 128_000,
      editFormat: "search_replace",
      supportsParallelToolCalls: false,
      supportsReasoningReplay: false,
      supportsStreamingToolArgs: true,
      toolCallReliabilityTier: "medium",
      supportsPromptCaching: true,
      supportsToolCalling: true,
      smallContext: false,
      routeConstraints: {
        protocol: "openai_compatible_chat",
        allowedRoutes: ["api_key"],
        requiresStoreFalse: false,
        requiresStreamTrue: true,
        omitPreviousResponseId: false,
        omitMaxOutputTokens: false,
        omitTemperature: false,
        functionToolsOnly: false,
        hostedToolsForbidden: false,
      },
    });

    let text = "";
    for await (const event of planner.stream({
      model: "gpt-4o",
      profile,
      route: "api_key",
      prefix: { zone1: "Planner", zone2: "Be concise" },
      messages: [{ role: "user", text: "Plan" }],
      tools: [],
      replayItems: [],
      reservedOutputTokens: 512,
      clientRequestId: "req-1",
      idempotencyKey: "idem-1",
    })) {
      if (event.type === "text_delta") text += event.text;
    }
    expect(text).toBe("Streamed plan");

    const ledger = loadUsageLedger(telemetry);
    expect(ledger.count({ currency: "micro_usd", search: "proj-stream" })).toBe(1);
    expect(ledger.count({ currency: "micro_usd", search: "proj-override" })).toBe(1);
  });

  it("records usage and a redacted failure packet before an empty or truncated DeepSeek reply throws", async () => {
    const telemetry = openTempTelemetry();
    const profileDir = tempDir("ef-flight");
    dirs.push(profileDir);
    const logs: string[] = [];
    const bodies: Array<Record<string, unknown>> = [];
    const apiKey = testApiKey("ceiling");
    const leaked = "sk-fixture-redaction-token";
    const { FlightRecorder } = await import("../../src/diagnostics/flight-recorder.js");
    const gateway = createModelGateway({
      telemetry,
      projectId: "proj-ceiling",
      providerOverride: { provider: "deepseek", apiKey },
      flightRecorder: new FlightRecorder(profileDir),
      onLog: (_level, msg) => logs.push(msg),
      transport: {
        async post(request) {
          bodies.push(JSON.parse(request.body) as Record<string, unknown>);
          return {
            status: 200,
            body: JSON.stringify({
              choices: [{ finish_reason: "length", message: { content: leaked } }],
              usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
            }),
          };
        },
      },
    });

    await expect(
      gateway.completeRoleTurn("planner", {
        messages: [{ role: "user", text: "Architect the product" }],
        expectJson: true,
        taskProfile: { kind: "architecture", criticality: "critical" },
      }),
    ).rejects.toBeInstanceOf(ModelGatewayError);

    expect(bodies[0]?.max_tokens).toBe(OUTPUT_CEILINGS.architecture);
    expect(bodies[0]?.reasoning_effort).toBe("max");
    expect(logs).toContain("model.output_ceiling_hit");
    expect(logs).toContain("model call usage recorded");
    expect(logs).toContain("model.output_truncated");
    expect(logs).toContain("model.structured_output_failed");
    expect(loadUsageLedger(telemetry).count({ currency: "micro_usd", search: "proj-ceiling" })).toBe(1);
    const failureDir = path.join(profileDir, "logs", "failures");
    const files = fs.readdirSync(failureDir);
    expect(files).toHaveLength(1);
    const packet = fs.readFileSync(path.join(failureDir, files[0] ?? ""), "utf8");
    expect(packet).not.toContain(leaked);
    expect(packet).not.toContain(apiKey);
    expect(packet).toContain("[redacted-key]");
  });

  it("asks once more when a reply has no answer text, with more room when the output limit cut it off", async () => {
    const run = async (replies: ReadonlyArray<{ finish: string; content: string }>) => {
      const telemetry = openTempTelemetry();
      const logs: string[] = [];
      let calls = 0;
      const gateway = createModelGateway({
        telemetry,
        projectId: "proj-empty",
        providerOverride: { provider: "deepseek", apiKey: testApiKey("empty-retry") },
        onLog: (_level, msg) => logs.push(msg),
        transport: {
          async post() {
            const reply = replies[Math.min(calls, replies.length - 1)]!;
            calls += 1;
            return {
              status: 200,
              body: JSON.stringify({
                choices: [{ finish_reason: reply.finish, message: { content: reply.content, reasoning_content: "thinking" } }],
                usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
              }),
            };
          },
        },
      });
      const outcome = await gateway
        .completeRoleTurn("planner", { messages: [{ role: "user", text: "x" }], expectJson: true, taskProfile: { kind: "planning" } })
        .then(
          (result) => result.parsed,
          (error: unknown) => (error as Error).message,
        );
      return { outcome, calls, retried: logs.includes("model.empty_reply.retry"), billed: loadUsageLedger(telemetry).count({ currency: "micro_usd", search: "proj-empty" }) };
    };

    expect(await run([{ finish: "stop", content: "" }, { finish: "stop", content: "{\"ok\":true}" }])).toEqual({ outcome: { ok: true }, calls: 2, retried: true, billed: 2 });
    expect(await run([{ finish: "stop", content: "" }])).toEqual({ outcome: "The provider returned an empty reply.", calls: 2, retried: true, billed: 2 });
    expect(await run([{ finish: "length", content: "" }, { finish: "stop", content: "{\"ok\":true}" }])).toEqual({ outcome: { ok: true }, calls: 2, retried: true, billed: 2 });
    expect(await run([{ finish: "length", content: "                " }, { finish: "stop", content: "{\"ok\":true}" }])).toEqual({ outcome: { ok: true }, calls: 2, retried: true, billed: 2 });
  });

  it("lets an explicit maxOutputTokens win over the per-kind ceiling", async () => {
    const telemetry = openTempTelemetry();
    const bodies: Array<Record<string, unknown>> = [];
    const gateway = createModelGateway({
      telemetry,
      projectId: "proj-explicit",
      providerOverride: { provider: "deepseek", apiKey: testApiKey("explicit") },
      transport: {
        async post(request) {
          bodies.push(JSON.parse(request.body) as Record<string, unknown>);
          return {
            status: 200,
            body: JSON.stringify({
              choices: [{ finish_reason: "stop", message: { content: "{}" } }],
              usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
            }),
          };
        },
      },
    });
    await gateway.completeRoleTurn("planner", {
      messages: [{ role: "user", text: "x" }],
      expectJson: true,
      maxOutputTokens: 1234,
      taskProfile: { kind: "planning" },
    });
    await gateway.completeRoleTurn("planner", {
      messages: [{ role: "user", text: "x" }],
      expectJson: true,
      taskProfile: { kind: "planning" },
    });
    expect(bodies[0]?.max_tokens).toBe(1234);
    expect(bodies[1]?.max_tokens).toBe(OUTPUT_CEILINGS.planning);
  });

  it("uses a prompt layout when given and records its prefix hash on the receipt", async () => {
    const telemetry = openTempTelemetry();
    const bodies: Array<{ messages: Array<{ role: string; content: string }> }> = [];
    const logs: Array<{ msg: string; fields: Record<string, unknown> }> = [];
    const gateway = createModelGateway({
      telemetry,
      projectId: "proj-layout",
      providerOverride: { provider: "deepseek", apiKey: testApiKey("layout") },
      onLog: (_level, msg, fields) => logs.push({ msg, fields }),
      transport: {
        async post(request) {
          bodies.push(JSON.parse(request.body));
          return {
            status: 200,
            body: JSON.stringify({
              choices: [{ finish_reason: "stop", message: { content: "{}" } }],
              usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
            }),
          };
        },
      },
    });
    const layout = {
      role: "You are the planner.",
      stageGuide: "Return one JSON object.",
      snapshot: { revision: "r1", body: { z: 1, a: 2 } },
      history: [],
      volatile: [{ role: "user" as const, text: "plan F-Deck" }],
    };
    const result = await gateway.completeRoleTurn("planner", {
      layout,
      systemPrompt: "IGNORED",
      messages: [{ role: "user", text: "IGNORED" }],
      expectJson: true,
      taskProfile: { kind: "planning" },
    });
    const messages = bodies[0]!.messages;
    // System: the EF preamble, then the snapshot. The role text follows as the first message.
    expect(messages[0]).toMatchObject({ role: "system" });
    expect(messages[0]!.content).toContain("EF Harness");
    expect(messages[0]!.content).toContain('<project_snapshot revision="r1">\n{"a":2,"z":1}');
    expect(messages[1]!.content).toContain("You are the planner.");
    expect(messages.map((m) => m.content).join("\n")).not.toContain("IGNORED");
    expect(messages.at(-1)!.content).toBe("plan F-Deck");
    const hash = prefixHash(layout);
    expect(result.prefixHash).toBe(hash);
    expect(logs.find((entry) => entry.msg === "model call usage recorded")?.fields.prefixHash).toBe(hash);
  });

  it("lets per-stage planningEffortSettings override a generic connection effort on DeepSeek", async () => {
    const telemetry = openTempTelemetry();
    const bodies: Array<Record<string, unknown>> = [];
    const gateway = createModelGateway({
      telemetry,
      projectId: "proj-stage-effort",
      providerOverride: { provider: "deepseek", apiKey: testApiKey("effort") },
      planningEffortSettings: () => ({ planning: "low" }),
      transport: {
        async post(request) {
          bodies.push(JSON.parse(request.body) as Record<string, unknown>);
          return {
            status: 200,
            body: JSON.stringify({
              choices: [{ finish_reason: "stop", message: { content: "{}" } }],
              usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
            }),
          };
        },
      },
    });
    await gateway.completeRoleTurn("featurePlanner", {
      messages: [{ role: "user", text: "plan tasks" }],
      expectJson: true,
      taskProfile: { kind: "planning", criticality: "critical" },
    });
    expect(bodies[0]?.reasoning_effort).toBe("low");
  });
});
