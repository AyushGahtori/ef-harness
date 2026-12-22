// covers: AREA-CONN — prompt cache keys and reuse
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TelemetryDb } from "@ef-harness/db/auxiliary-dbs/telemetry-db.js";
import { openProjectStateDb } from "@ef-harness/db/state-db/project-state-db.js";
import * as apiKeys from "@ef-harness/providers/api-keys/index.js";
import type { UsageReceiptRow } from "@ef-harness/shared-contracts";
import type { ChatTransportRequest } from "../../src/chat/send-chat.js";
import { readUsageReceiptRows } from "../../src/connections/usage-and-keys.js";
import { buildCacheDiagnostics, rebuildTokenLedger } from "../../src/models/cache-diagnostics.js";
import { cachePolicyFor, defaultLineageKey } from "../../src/models/cache-policy.js";
import {
  createModelGateway,
  estimateRecordedCostMicroUsd,
  type GatewayTurnInput,
  type GatewayTurnResult,
} from "../../src/models/model-gateway.js";
import { ModelSessions, type SessionGateway } from "../../src/models/model-session.js";
import { ModelSessionStore, hasSessionTables, sessionDbFromWriter } from "../../src/models/model-session-store.js";
import { TokenLedger, promptTokensOf } from "../../src/models/token-ledger.js";
import { tempDir } from "@ef-harness/test-kit/temp.js";

const dirs: string[] = [];
const closers: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function openTempTelemetry(): TelemetryDb {
  const dir = tempDir("ef-prompt-cache");
  dirs.push(dir);
  const telemetry = TelemetryDb.open({ filePath: path.join(dir, "telemetry.db") });
  closers.push(() => telemetry.close());
  return telemetry;
}

const sse = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

function anthropicReply(usage: Record<string, number>): string {
  return (
    sse("message_start", { type: "message_start", message: { usage } }) +
    sse("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) +
    sse("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "{}" } }) +
    sse("content_block_stop", { type: "content_block_stop", index: 0 }) +
    sse("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } }) +
    sse("message_stop", { type: "message_stop" })
  );
}

function chatReply(usage: Record<string, number>): string {
  return (
    `data: ${JSON.stringify({ choices: [{ delta: { content: "{}" }, finish_reason: "stop" }] })}\n\n` +
    `data: ${JSON.stringify({ choices: [], usage })}\n\n` +
    "data: [DONE]\n\n"
  );
}

const layout = {
  role: "You are the discovery model.",
  stageGuide: "Return one JSON object.",
  snapshot: { revision: "r1", body: { a: 1 } },
  history: [] as const,
  volatile: [{ role: "user" as const, text: "next question" }],
};

describe("gateway prompt caching", () => {
  it("asks Anthropic for tail breakpoints and the 1-hour lifetime, and records writes, TTL, lineage and layer hashes", async () => {
    const telemetry = openTempTelemetry();
    const bodies: Array<Record<string, unknown>> = [];
    const gateway = createModelGateway({
      telemetry,
      projectId: "proj-a",
      providerOverride: { provider: "anthropic", apiKey: "anthropic-test-key-0001" },
      transport: {
        async post(request: ChatTransportRequest) {
          bodies.push(JSON.parse(request.body) as Record<string, unknown>);
          return {
            status: 200,
            body: anthropicReply({ input_tokens: 3, cache_read_input_tokens: 900, cache_creation_input_tokens: 100 }),
          };
        },
      },
    });
    await gateway.completeRoleTurn("discoveryPrimary", { layout, expectJson: true, messages: [], taskProfile: { kind: "discovery_review" } });

    const text = JSON.stringify(bodies[0]);
    expect((text.match(/"cache_control":\{"type":"ephemeral","ttl":"1h"\}/g) ?? []).length).toBe(3);
    const messages = bodies[0]!.messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(messages.at(-1)!.content.at(-1)).toMatchObject({ cache_control: { type: "ephemeral", ttl: "1h" } });

    const [row] = readUsageReceiptRows(telemetry, { project: "proj-a" });
    expect(row).toMatchObject({
      inputTokens: 3,
      cachedTokens: 900,
      cacheWriteTokens: 100,
      cacheTtl: "1h",
      lineageKey: defaultLineageKey("proj-a", "discoveryPrimary"),
      role: "discoveryPrimary",
    });
    expect(row?.t0Hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.t1Hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.t2Hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.prefixHash).toMatch(/^[0-9a-f]{64}$/);

    // Anthropic reports input_tokens as only the new part, so the ledger adds the cache counts back.
    const total = gateway.tokenLedger.total();
    expect(total.inputTokens).toBe(1003);
    expect(total.cacheHitTokens).toBe(900);
    expect(total.cacheWriteTokens).toBe(100);
    expect(total.cacheHitRatio).toBeCloseTo(900 / 1003, 6);
  });

  it("does not invent input tokens for a reply served wholly from the cache", async () => {
    const telemetry = openTempTelemetry();
    const gateway = createModelGateway({
      telemetry,
      projectId: "proj-a",
      providerOverride: { provider: "anthropic", apiKey: "anthropic-test-key-0001" },
      transport: {
        async post() {
          return { status: 200, body: anthropicReply({ input_tokens: 0, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0 }) };
        },
      },
    });
    const result = await gateway.completeRoleTurn("worker", {
      messages: [{ role: "user", text: "x".repeat(400) }],
      expectJson: true,
      taskProfile: { kind: "planning" },
    });
    expect(result.usage.inputTokens).toBe(0);
    expect(result.usage.cacheReadInputTokens).toBe(5000);
    expect(gateway.tokenLedger.total()).toMatchObject({ inputTokens: 5000, cacheHitRatio: 1 });
  });

  it("sends a lineage key to first-party OpenAI, retention only on models that take it, and nothing to DeepSeek", async () => {
    const telemetry = openTempTelemetry();
    const sent: Record<string, Record<string, unknown>> = {};
    const makeGateway = (provider: "openai" | "deepseek", usage: Record<string, number>) =>
      createModelGateway({
        telemetry,
        projectId: "proj-b",
        providerOverride: { provider, apiKey: `${provider}-test-key-0001` },
        roleModels: { planner: provider === "openai" ? "gpt-5.1" : "deepseek-flash", worker: "gpt-5.4" },
        transport: {
          async post(request: ChatTransportRequest) {
            sent[`${provider}:${(JSON.parse(request.body) as { model: string }).model}`] = JSON.parse(request.body) as Record<string, unknown>;
            return { status: 200, body: chatReply(usage) };
          },
        },
      });
    const openai = makeGateway("openai", { prompt_tokens: 2000, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 1536 } } as never);
    await openai.completeRoleTurn("planner", { messages: [{ role: "user", text: "hi" }], expectJson: true, taskProfile: { kind: "planning" } });
    await openai.completeRoleTurn("worker", { messages: [{ role: "user", text: "hi" }], expectJson: true, taskProfile: { kind: "worker_code" } });
    const deepseek = makeGateway("deepseek", { prompt_tokens: 2000, completion_tokens: 5, prompt_cache_hit_tokens: 1920 });
    await deepseek.completeRoleTurn("planner", { messages: [{ role: "user", text: "hi" }], expectJson: true, taskProfile: { kind: "planning" } });

    expect(sent["openai:gpt-5.1"]).toMatchObject({ prompt_cache_key: "proj-b:conversation", prompt_cache_retention: "24h" });
    expect(sent["openai:gpt-5.4"]).toMatchObject({ prompt_cache_key: "proj-b:worker" });
    expect(sent["openai:gpt-5.4"]).not.toHaveProperty("prompt_cache_retention");
    const deepSeekBody = Object.entries(sent).find(([key]) => key.startsWith("deepseek:"))![1];
    expect(deepSeekBody).not.toHaveProperty("prompt_cache_key");
    expect(deepSeekBody).not.toHaveProperty("prompt_cache_retention");

    // Cached tokens come from either provider's usage field, and the OpenAI prompt already includes them.
    expect(openai.tokenLedger.stage("planning")).toMatchObject({ inputTokens: 2000, cacheHitTokens: 1536 });
    expect(deepseek.tokenLedger.stage("planning")).toMatchObject({ inputTokens: 2000, cacheHitTokens: 1920 });
  });

  it("rebuilds the per-role cache report from persisted receipts after a restart", async () => {
    const telemetry = openTempTelemetry();
    const options = {
      telemetry,
      projectId: "proj-c",
      providerOverride: { provider: "anthropic" as const, apiKey: "anthropic-test-key-0001" },
      transport: {
        async post() {
          return {
            status: 200,
            body: anthropicReply({ input_tokens: 10, cache_read_input_tokens: 800, cache_creation_input_tokens: 190 }),
          };
        },
      },
    };
    const first = createModelGateway(options);
    await first.completeRoleTurn("discoveryPrimary", { layout, expectJson: true, messages: [], taskProfile: { kind: "discovery_review" } });
    await first.completeRoleTurn("discoveryPrimary", { layout, expectJson: true, messages: [], taskProfile: { kind: "discovery_review" } });

    // A brand-new gateway (a restarted process) has an empty in-memory ledger but the same report.
    const second = createModelGateway(options);
    expect(second.tokenLedger.total().calls).toBe(0);
    const report = second.cacheDiagnostics();
    expect(report?.project).toBe("proj-c");
    expect(report?.roles).toHaveLength(1);
    expect(report?.roles[0]).toMatchObject({
      role: "discoveryPrimary",
      calls: 2,
      promptTokens: 2 * 1000,
      cacheReadTokens: 1600,
      cacheWriteTokens: 380,
      hitRatio: 0.8,
    });
    // The second call's layers match the first's, so its miss is only the new tail.
    expect(report?.roles[0]?.misses).toMatchObject({ cold: 1, tail: 1 });
    expect(report?.roles[0]?.savedMicroUsd).toBeGreaterThan(0);
  });
});

describe("cache diagnostics", () => {
  const base: UsageReceiptRow = {
    timestamp: 1,
    project: "p",
    feature: "",
    taskId: "t",
    role: "architect",
    connection: "deepseek",
    model: "deepseek-flash",
    phase: "paperwork",
    currency: "micro_usd",
    inputTokens: 1000,
    cachedTokens: 0,
    outputTokens: 10,
    reasoningTokens: 0,
    costMicroUsd: 1,
    windowDeltaPpm: 0,
    premiumRequests: 0,
    tokPerSec: 0,
    gpuMs: 0,
    pricingSource: "estimated",
    priceTableVersion: "v",
    provider: "deepseek",
    kModel: "",
    windowKind: "5h",
    allowanceUsedPpm: 0,
    resetAt: 0,
  };
  const flatPrice = (_p: string, _m: string, usage: { inputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number }) =>
    usage.inputTokens * 10 + usage.cacheReadInputTokens * 1 + usage.cacheCreationInputTokens * 12;

  it("names the first layer that changed when a call missed", () => {
    const rows: UsageReceiptRow[] = [
      { ...base, timestamp: 1, lineageKey: "L", t0Hash: "a", t1Hash: "b", t2Hash: "c" },
      { ...base, timestamp: 2, lineageKey: "L", t0Hash: "a", t1Hash: "b2", t2Hash: "c" },
      { ...base, timestamp: 3, lineageKey: "L", t0Hash: "a", t1Hash: "b2", t2Hash: "c2" },
      { ...base, timestamp: 4, lineageKey: "L", t0Hash: "a", t1Hash: "b2", t2Hash: "c2" },
      { ...base, timestamp: 5, lineageKey: "L", t0Hash: "z", t1Hash: "b2", t2Hash: "c2" },
      { ...base, timestamp: 6, lineageKey: "L" },
      { ...base, timestamp: 7, lineageKey: "L", cachedTokens: 1000 },
    ];
    const report = buildCacheDiagnostics(rows, flatPrice);
    expect(report.roles).toHaveLength(1);
    expect(report.roles[0]?.misses).toEqual({ cold: 1, t0: 1, t1: 1, t2: 1, tail: 1, unknown: 1 });
    expect(report.total.calls).toBe(7);
  });

  it("measures money saved against the same prompt with no caching, negative when writes outweigh reads", () => {
    const readHeavy: UsageReceiptRow = { ...base, cachedTokens: 900 };
    expect(buildCacheDiagnostics([readHeavy], flatPrice).total.savedMicroUsd).toBe(1000 * 10 - (1000 * 10 + 900));
    // The mock prices input at 10 per token whether cached or not for OpenAI-style rows, so reads add cost:
    // the point is only that the sign follows the price function.
    const anthropicWrite: UsageReceiptRow = { ...base, provider: "anthropic", inputTokens: 10, cacheWriteTokens: 990, cachedTokens: 0 };
    expect(buildCacheDiagnostics([anthropicWrite], flatPrice).total.savedMicroUsd).toBeLessThan(0);
  });

  it("ignores other projects and non-dollar receipts", () => {
    const rows: UsageReceiptRow[] = [
      { ...base, project: "p" },
      { ...base, project: "other" },
      { ...base, currency: "allowance_ppm" },
    ];
    expect(buildCacheDiagnostics(rows, flatPrice, "p").total.calls).toBe(1);
    expect(rebuildTokenLedger(rows, "p").total().calls).toBe(1);
  });
});

describe("token ledger cache accounting", () => {
  it("counts the whole prompt for Anthropic and the reported prompt for everyone else", () => {
    const usage = { inputTokens: 10, cacheReadInputTokens: 800, cacheCreationInputTokens: 190 };
    expect(promptTokensOf("anthropic", usage)).toBe(1000);
    expect(promptTokensOf("openai", usage)).toBe(10);
    expect(promptTokensOf("deepseek", usage)).toBe(10);
  });

  it("tracks cache writes by stage and role, and rebuilds the same totals from receipts", () => {
    const receipts = [
      { stage: "planning", role: "architect", inputTokens: 1000, cacheHitTokens: 0, cacheWriteTokens: 1000, outputTokens: 5, reasoningTokens: 0, costMicroUsd: 3 },
      { stage: "planning", role: "architect", inputTokens: 1100, cacheHitTokens: 1000, cacheWriteTokens: 100, outputTokens: 5, reasoningTokens: 0, costMicroUsd: 1 },
      { stage: "planning", role: "taskAuthor", inputTokens: 500, cacheHitTokens: 500, outputTokens: 5, reasoningTokens: 0, costMicroUsd: 1 },
    ];
    const live = new TokenLedger();
    for (const receipt of receipts) live.record(receipt);
    const rebuilt = TokenLedger.fromReceipts(receipts);
    expect(rebuilt.byRole()).toEqual(live.byRole());
    expect(live.byRole().map((row) => row.stage)).toEqual(["architect", "taskAuthor"]);
    expect(live.byRole()[0]).toMatchObject({ calls: 2, inputTokens: 2100, cacheHitTokens: 1000, cacheWriteTokens: 1100 });
    expect(live.stage("planning")).toMatchObject({ cacheWriteTokens: 1100, cacheHitRatio: 1500 / 2600 });
  });
});

describe("cache policy", () => {
  it("picks the lifetime by provider and by whether a person is waiting between calls", () => {
    const policy = (provider: string, role: string) => cachePolicyFor({ provider, role, projectId: "p" });
    expect(policy("anthropic", "discoveryPrimary")).toEqual({ mode: "auto", ttl: "1h", lineageKey: "p:conversation" });
    expect(policy("anthropic", "worker")).toEqual({ mode: "auto", lineageKey: "p:worker" });
    expect(policy("anthropic", "architect").ttl).toBeUndefined();
    // Roles that read the project's conversation share one key, so a router that sends by key keeps
    // them on one machine and they find each other's project tier warm.
    expect(policy("openai", "planner").lineageKey).toBe(policy("openai", "discoveryPrimary").lineageKey);
    expect(policy("openai", "discoveryStrongerReviewer").lineageKey).toBe("p:conversation");
    expect(policy("openai", "architect").lineageKey).toBe("p:architect");
    expect(policy("openai", "architect").lineageKey).not.toBe(policy("openai", "taskAuthor").lineageKey);
    expect(policy("openai", "taskAuthor").ttl).toBe("24h");
    expect(policy("openai", "worker").ttl).toBeUndefined();
    expect(policy("deepseek", "planner").ttl).toBeUndefined();
    expect(cachePolicyFor({ provider: "openai", role: "planner", projectId: "p", lineageKey: "custom" }).lineageKey).toBe("custom");
  });
});

describe("1-hour Anthropic cache writes", () => {
  it("cost 2x the input price instead of 1.25x", () => {
    const estimator = new apiKeys.VersionedPriceTableEstimator();
    estimator.applyPolicyUpdate({
      priceTableVersion: "test",
      models: [
        {
          modelId: "claude-test",
          provider: "anthropic",
          inputMicroUsdPer1M: 3_000_000n,
          outputMicroUsdPer1M: 15_000_000n,
          cachedInputReadMicroUsdPer1M: 300_000n,
          cacheWriteMicroUsdPer1M: 3_750_000n,
          reasoningTokenMicroUsdPer1M: 15_000_000n,
        },
      ],
      mode: "upsert",
    });
    const usage = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 1_000_000, reasoningTokens: 0 };
    expect(estimateRecordedCostMicroUsd(estimator, "anthropic", "claude-test", usage, 0)).toBe(3_750_000);
    expect(estimateRecordedCostMicroUsd(estimator, "anthropic", "claude-test", usage, 0, { cacheTtl: "1h" })).toBe(6_000_000);
    expect(estimateRecordedCostMicroUsd(estimator, "anthropic", "claude-test", usage, 0, { cacheTtl: "24h" })).toBe(3_750_000);
  });
});

describe("session lineage keys", () => {
  it("gives a fork the root's key, and the same key after a restart", async () => {
    const dir = tempDir("ef-lineage");
    dirs.push(dir);
    const stateDb = openProjectStateDb({ projectId: "proj-lineage", rootDir: dir });
    closers.push(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });
    const sessionDb = sessionDbFromWriter(stateDb.writer);
    if (!hasSessionTables(sessionDb)) throw new Error("session tables missing");
    const store = new ModelSessionStore(sessionDb, () => 1);
    const seen: Array<string | undefined> = [];
    const gateway: SessionGateway = {
      async completeRoleTurn(_role, input: GatewayTurnInput): Promise<GatewayTurnResult> {
        seen.push(input.lineageKey);
        return {
          role: "architect",
          provider: "deepseek",
          model: "m",
          text: "{}",
          usage: { inputTokens: 1, outputTokens: 1, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, reasoningTokens: 0, totalTokens: 2, costMicroUsd: null },
          costMicroUsd: 0,
        };
      },
    };
    const spec = { projectId: "proj-lineage", stage: "planning", key: "root", revision: "r1", role: "architect" as const, rolePrompt: "role", stageGuide: "guide" };
    const root = new ModelSessions(gateway, store).open(spec);
    await root.ask({ instruction: "one", taskProfile: { kind: "planning" } });
    const fork = root.fork("child");
    const grandchild = fork.fork("grandchild");
    await fork.ask({ instruction: "two", taskProfile: { kind: "planning" } });
    await grandchild.ask({ instruction: "three", taskProfile: { kind: "planning" } });
    expect(new Set(seen).size).toBe(1);
    expect(seen[0]).toBe(`proj-lineage:${root.id}`);

    const reopened = new ModelSessions(gateway, store).open(spec);
    expect(reopened.id).toBe(root.id);
    expect(reopened.lineageKey()).toBe(root.lineageKey());
  });
});
