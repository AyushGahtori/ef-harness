// covers: launch blockers B1, S2, B6 — no retired model is offered or sent, every call is priced by its model
import path from "node:path";
import { TelemetryDb } from "@ef-harness/db";
import { tempDir } from "@ef-harness/test-kit";
import { prepareAnthropicMessages, prepareOpenAICompatibleChat } from "../../../../packages/worker-loop/src/protocols/index.js";
import { describe, expect, it } from "vitest";
import { CLI_COMMAND_CATALOG, RETIRED_SUBSCRIPTION_MODELS, SUBSCRIPTION_DEFAULT_MODELS } from "../../src/connections/cli-command-catalog.js";
import { API_PROVIDER_CATALOG } from "../../src/connections/connections-hub-rpc.js";
import { DEFAULT_COPILOT_MODELS } from "../../src/connections/native-oauth-turn.js";
import {
  currentModel,
  findModel,
  modelOutputLimit,
  offeredModels,
  priceCall,
  PROVIDER_DEFAULTS,
  UNKNOWN_MODEL_RATES,
} from "../../src/models/model-catalog.js";
import { createModelGateway, defaultRoleModelsForProvider, GATEWAY_ROLES } from "../../src/models/model-gateway.js";
import { providerRoute } from "../../src/models/provider-relay.js";

const PROVIDERS = ["anthropic", "openai", "openrouter", "gemini", "deepseek"] as const;
const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, reasoningTokens: 0 };
const NOW = Date.UTC(2026, 11, 22);

function live(provider: string, model: string): void {
  const row = findModel(provider, model);
  expect(row, `${provider}/${model} is in the catalog`).toBeDefined();
  expect(row!.replacement, `${provider}/${model} is not retired`).toBeUndefined();
  expect(row!.rates.output).toBeGreaterThan(0);
  expect(row!.maxOutput).toBeGreaterThan(0);
}

describe("model catalog", () => {
  it("lists no retired model as a default or a choice", () => {
    for (const provider of PROVIDERS) {
      for (const role of GATEWAY_ROLES) live(provider, defaultRoleModelsForProvider(provider)[role]);
      live(provider, providerRoute(provider).model);
      const spec = API_PROVIDER_CATALOG.find((row) => row.id === provider)!;
      for (const model of [spec.defaultModel, ...spec.models]) live(provider, model);
      expect(offeredModels(provider)).toContain(PROVIDER_DEFAULTS[provider].strong);
    }
    expect(defaultRoleModelsForProvider("anthropic")).toMatchObject({ architect: "claude-sonnet-5-6", worker: "claude-haiku-5-5" });
    const lists = [
      ...Object.values(CLI_COMMAND_CATALOG).flatMap((spec) => [spec.defaultModel, ...spec.models]),
      ...Object.values(SUBSCRIPTION_DEFAULT_MODELS),
      ...DEFAULT_COPILOT_MODELS,
    ];
    expect(lists.filter((model) => RETIRED_SUBSCRIPTION_MODELS.has(model))).toEqual([]);
  });

  it("swaps a saved retired id for its replacement", () => {
    expect(currentModel("anthropic", "claude-sonnet-4-20250514")).toBe("claude-sonnet-5-6");
    expect(currentModel("anthropic", "claude-3-5-haiku-latest")).toBe("claude-haiku-5-5");
    expect(currentModel("openai", "gpt-5")).toBe("gpt-6-sol");
    expect(currentModel("gemini", "gemini-2.0-flash")).toBe("gemini-3.5-flash-lite");
    expect(currentModel("deepseek", "deepseek-v4.1-flash-1214")).toBe("deepseek-flash");
    expect(currentModel("openrouter", "deepseek/deepseek-v4.1-flash")).toBe("deepseek/deepseek-v4.1-flash-1214");
    expect(currentModel("custom", "gpt-5")).toBe("gpt-5");
    const gateway = createModelGateway({ projectId: "p", roleModels: { worker: "claude-3-5-sonnet-latest" }, providerOverride: { provider: "anthropic", apiKey: "k" } });
    expect(gateway.routingSummary().roles.worker).toBe("claude-sonnet-5-6");
  });

  it("prices each call by its model and never counts an unknown one as free", () => {
    expect(priceCall("anthropic", "claude-sonnet-5-6", usage, NOW)).toEqual({ costMicroUsd: 12_000_000, unknownModel: false });
    expect(priceCall("openai", "gpt-6-luna", usage, NOW).costMicroUsd).toBe(600_000);
    expect(priceCall("gemini", "gemini-3.8-flash", usage, NOW).costMicroUsd).toBe(4_500_000);
    expect(priceCall("gemini", "gemini-3.8-flash", usage, Date.UTC(2027, 0, 2)).costMicroUsd).toBe(9_000_000);
    // Haiku 5.5 costs five times as much above 100,000 prompt tokens.
    expect(priceCall("anthropic", "claude-haiku-5-5", { ...usage, inputTokens: 100_000, outputTokens: 0 }, NOW).costMicroUsd).toBe(10_000);
    expect(priceCall("anthropic", "claude-haiku-5-5", { ...usage, inputTokens: 200_000, outputTokens: 0 }, NOW).costMicroUsd).toBe(100_000);
    const unknown = priceCall("openrouter", "someone/new-model", usage, NOW);
    expect(unknown).toEqual({ costMicroUsd: UNKNOWN_MODEL_RATES.input + UNKNOWN_MODEL_RATES.output, unknownModel: true });
    expect(unknown.costMicroUsd).toBeGreaterThanOrEqual(priceCall("anthropic", "claude-fable-5-2", usage, NOW).costMicroUsd);
    expect(priceCall("ollama", "llama3", usage, NOW).costMicroUsd).toBe(0);
    expect(priceCall("custom", "codex/gpt-6-sol", usage, NOW).costMicroUsd).toBeGreaterThan(0);
    expect(priceCall("openai", "codex/gpt-5.3-codex", usage, NOW).costMicroUsd).toBe(0);
  });

  it("limits output by the model, not the provider", () => {
    expect(modelOutputLimit("openai", "gpt-4o-mini", 128_000)).toBe(16_384);
    expect(modelOutputLimit("gemini", "gemini-3.8-flash", 64_000)).toBe(65_536);
    expect(modelOutputLimit("openai", "unknown", 128_000)).toBe(128_000);
    for (const provider of PROVIDERS) {
      expect(modelOutputLimit(provider, providerRoute(provider).model, 0)).toBeGreaterThanOrEqual(64_000);
    }
  });

  it("sends a current model only the settings it accepts", () => {
    const base = {
      route: "api_key" as const,
      prefix: { zone1: "rules", zone2: "" },
      messages: [{ role: "user" as const, text: "hi" }],
      tools: [{ name: "read_file", description: "read", kind: "function" as const, parameters: { type: "object" } }],
      replayItems: [],
      reservedOutputTokens: 1_000,
      maxOutputTokens: 1_000,
      temperature: 0.2,
      reasoningEffort: "high" as const,
      clientRequestId: "c",
      idempotencyKey: "i",
      profile: { provider: "openai", supportsToolCalling: true, supportsParallelToolCalls: false, maxOutputTokens: 1_000, routeConstraints: {} } as never,
    };
    const options = { baseUrl: "http://127.0.0.1:9", apiKey: "k" } as never;
    const openai = prepareOpenAICompatibleChat({ ...base, model: "gpt-6-sol" }, options).body as Record<string, unknown>;
    expect(openai).toMatchObject({ max_completion_tokens: 1_000, reasoning_effort: "high" });
    expect(openai).not.toHaveProperty("max_tokens");
    expect(openai).not.toHaveProperty("thinking");
    expect(openai).not.toHaveProperty("temperature");
    const openaiOff = prepareOpenAICompatibleChat({ ...base, model: "gpt-6-sol", reasoningEffort: "off" }, options).body as Record<string, unknown>;
    expect(openaiOff).not.toHaveProperty("reasoning_effort");
    const claude = prepareAnthropicMessages({ ...base, model: "claude-sonnet-5-6" }, options).body as Record<string, unknown>;
    expect(claude).not.toHaveProperty("temperature");
  });

  it("asks the provider for its models when one is gone, and carries on with a listed one", async () => {
    const telemetry = TelemetryDb.open({ filePath: path.join(tempDir("ef-model-catalog"), "telemetry.db") });
    const sent: string[] = [];
    const answer = (model: string): Response => {
      if (model !== "claude-sonnet-5-6") {
        return new Response(JSON.stringify({ type: "error", error: { type: "not_found_error", message: `model: ${model}` } }), { status: 404 });
      }
      const frames = [
        { type: "message_start", message: { usage: { input_tokens: 1000, output_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "done" } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 100 } },
        { type: "message_stop" },
      ];
      return new Response(frames.map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    };
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes("/models")) return new Response(JSON.stringify({ data: [{ id: "claude-sonnet-5-6" }] }));
      const model = (JSON.parse(String(init?.body)) as { model: string }).model;
      sent.push(model);
      return answer(model);
    }) as typeof fetch;
    try {
      const gateway = createModelGateway({
        telemetry,
        projectId: "p",
        fetchImpl,
        providerOverride: { provider: "anthropic", apiKey: "k" },
        roleModels: { worker: "claude-gone-9" },
      });
      const result = await gateway.adapterForRole("worker").completeTurn({ messages: [{ role: "user", text: "hi" }] });
      expect(result.text).toBe("done");
      expect(sent).toEqual(["claude-gone-9", "claude-sonnet-5-6"]);
      // 1000 input at $2 and 100 output at $10 per million.
      expect(result.costMicroUsd).toBe(3_000);

      const unlisted = createModelGateway({
        telemetry,
        projectId: "q",
        providerOverride: { provider: "anthropic", apiKey: "k" },
        roleModels: { worker: "claude-gone-9" },
        fetchImpl: (async (url: string | URL | Request) =>
          String(url).includes("/models") ? new Response("{}", { status: 500 }) : answer("claude-gone-9")) as typeof fetch,
      });
      await expect(unlisted.adapterForRole("worker").completeTurn({ messages: [{ role: "user", text: "hi" }] })).rejects.toThrow(
        'The model "claude-gone-9" is not available on your anthropic account.',
      );
    } finally {
      telemetry.close();
    }
  });
});
