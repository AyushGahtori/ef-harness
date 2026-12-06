#!/usr/bin/env node
// Live prompt-cache probe. For each provider family it sends the same large prompt prefix twice
// through EF's own adapters, with the cache policy the gateway would use, and checks that the
// provider reports cached tokens on the second call.
//
//   DEEPSEEK_API_KEY=... OPENAI_API_KEY=... ANTHROPIC_API_KEY=... node scripts/probe-prompt-cache.mjs
//
// Needs a build first (`pnpm exec tsc -b apps/daemon`). A provider without a key is reported as
// BLOCKED, not as a pass. Flags: --require-all (BLOCKED counts as a failure), --only=<provider>.
// Keys are read from the environment only and are never printed. Each probe spends a few cents at
// most (two calls of about six thousand input tokens and a handful of output tokens).
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const load = (relative) => import(pathToFileURL(path.join(root, relative)).href);
const worker = await load("packages/worker-loop/dist/index.js");
const { cachePolicyFor } = await load("apps/daemon/dist/models/cache-policy.js");

const args = new Set(process.argv.slice(2));
const only = [...args].find((arg) => arg.startsWith("--only="))?.slice("--only=".length);

const PROVIDERS = [
  {
    id: "deepseek",
    keyEnv: "DEEPSEEK_API_KEY",
    adapter: () => new worker.OpenAICompatibleChatAdapter(),
    baseUrl: process.env.EF_PROBE_DEEPSEEK_BASE_URL ?? "https://api.deepseek.com",
    model: process.env.EF_PROBE_DEEPSEEK_MODEL ?? "deepseek-chat",
    protocol: "openai_compatible_chat",
    // DeepSeek builds its cache asynchronously, so the second call may need a moment.
    attempts: 4,
    waitMs: 5_000,
  },
  {
    id: "openai",
    keyEnv: "OPENAI_API_KEY",
    adapter: () => new worker.OpenAICompatibleChatAdapter(),
    baseUrl: process.env.EF_PROBE_OPENAI_BASE_URL ?? "https://api.openai.com/v1",
    model: process.env.EF_PROBE_OPENAI_MODEL ?? "gpt-4.1-mini",
    protocol: "openai_compatible_chat",
    attempts: 4,
    waitMs: 4_000,
  },
  {
    id: "anthropic",
    keyEnv: "ANTHROPIC_API_KEY",
    adapter: () => new worker.AnthropicMessagesAdapter(),
    // Not ANTHROPIC_BASE_URL: that variable often points a coding tool at a proxy, not at the API.
    baseUrl: process.env.EF_PROBE_ANTHROPIC_BASE_URL ?? "https://api.anthropic.com",
    model: process.env.EF_PROBE_ANTHROPIC_MODEL ?? "claude-haiku-4-5",
    protocol: "anthropic_messages",
    attempts: 2,
    waitMs: 2_000,
  },
];

/** About six thousand tokens, over every provider's minimum cacheable prefix, and identical on every run. */
function stablePrefix() {
  const lines = [];
  for (let i = 1; i <= 260; i += 1) {
    lines.push(
      `Rule ${String(i).padStart(3, "0")}: when component ${i} changes its contract, the owner updates the schema, the fixture and the migration note before the review starts, and records the decision in the log.`,
    );
  }
  return lines.join("\n");
}

function profileFor(provider) {
  return worker.normalizeModelProfile({
    id: provider.model,
    provider: provider.id,
    family: provider.id,
    contextWindow: 128_000,
    maxOutputTokens: 64,
    editFormat: "search_replace",
    supportsParallelToolCalls: false,
    supportsReasoningReplay: false,
    supportsStreamingToolArgs: true,
    toolCallReliabilityTier: "medium",
    supportsPromptCaching: true,
    supportsToolCalling: false,
    smallContext: false,
    routeConstraints: {
      protocol: provider.protocol,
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
}

async function callOnce(provider, apiKey, question, runId) {
  const id = `probe-${provider.id}-${runId}-${Math.random().toString(36).slice(2, 8)}`;
  const request = {
    model: provider.model,
    profile: profileFor(provider),
    route: "api_key",
    prefix: { zone1: "You are a terse assistant used for a cache probe.", zone2: stablePrefix() },
    messages: [{ role: "user", text: question }],
    tools: [],
    replayItems: [],
    reservedOutputTokens: 64,
    maxOutputTokens: 64,
    temperature: 0,
    clientRequestId: id,
    idempotencyKey: id,
    cache: cachePolicyFor({ provider: provider.id, role: "discoveryPrimary", projectId: `probe-${runId}` }),
  };
  let usage = null;
  for await (const event of provider.adapter().stream(request, { baseUrl: provider.baseUrl, apiKey })) {
    if (event.type === "usage") usage = event.usage;
    if (event.type === "error") throw event.error;
  }
  return usage;
}

function summary(usage) {
  if (usage === null) return "no usage reported";
  return `input ${usage.inputTokens}, cache read ${usage.cacheReadInputTokens}, cache write ${usage.cacheCreationInputTokens}`;
}

const runId = Date.now().toString(36);
const results = [];
for (const provider of PROVIDERS) {
  if (only !== undefined && only !== provider.id) continue;
  const apiKey = process.env[provider.keyEnv];
  if (apiKey === undefined || apiKey.trim().length === 0) {
    results.push({ provider: provider.id, status: "BLOCKED", detail: `set ${provider.keyEnv}` });
    continue;
  }
  try {
    const first = await callOnce(provider, apiKey.trim(), "Question one: reply with the word ready.", runId);
    let second = null;
    for (let attempt = 1; attempt <= provider.attempts; attempt += 1) {
      await sleep(provider.waitMs);
      second = await callOnce(provider, apiKey.trim(), `Question two (try ${attempt}): reply with the word ready.`, runId);
      if ((second?.cacheReadInputTokens ?? 0) > 0) break;
    }
    const read = second?.cacheReadInputTokens ?? 0;
    // Anthropic's input_tokens excludes the cached part, the others include it.
    const prompt =
      provider.id === "anthropic"
        ? (second?.inputTokens ?? 0) + read + (second?.cacheCreationInputTokens ?? 0)
        : (second?.inputTokens ?? 0);
    results.push({
      provider: provider.id,
      status: read > 0 ? "PASS" : "FAIL",
      detail: `1st: ${summary(first)} | 2nd: ${summary(second)} | hit ratio ${prompt > 0 ? ((read / prompt) * 100).toFixed(1) : "0.0"}%`,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    results.push({ provider: provider.id, status: "FAIL", detail: message.replace(apiKey, "<key>").slice(0, 300) });
  }
}

for (const row of results) console.log(`${row.status.padEnd(7)} ${row.provider.padEnd(10)} ${row.detail}`);
const failed = results.some((row) => row.status === "FAIL");
const blocked = results.some((row) => row.status === "BLOCKED");
process.exit(failed || (blocked && args.has("--require-all")) ? 1 : 0);
