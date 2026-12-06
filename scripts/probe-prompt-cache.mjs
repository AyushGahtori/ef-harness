#!/usr/bin/env node
// Live prompt-cache probe. For each provider family it sends the same large prompt prefix twice
// through EF's own adapters, with the cache policy the gateway would use, and checks that the
// provider reports cached tokens on the second call.
//
//   DEEPSEEK_API_KEY=... OPENAI_API_KEY=... ANTHROPIC_API_KEY=... node scripts/probe-prompt-cache.mjs
//
// Needs a build first (`pnpm exec tsc -b apps/daemon`). A provider without a key is reported as
// BLOCKED, not as a pass. Flags: --require-all (BLOCKED counts as a failure), --only=<provider>,
// --experiments (DeepSeek only: measures which prompt layouts get cache hits, see below).
//
// A key comes from the provider's environment variable, or else from a one-line file named by
// EF_PROBE_<PROVIDER>_KEY_FILE, or else from `.<provider>-key` in the folder above this checkout
// (outside the repository, so it cannot be committed). Keys are never printed, logged or copied.
// Each probe spends a few cents at most (two calls of about six thousand input tokens and a
// handful of output tokens); --experiments makes about sixteen such calls on DeepSeek.
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const load = (relative) => import(pathToFileURL(path.join(root, relative)).href);
const worker = await load("packages/worker-loop/dist/index.js");
const { cachePolicyFor } = await load("apps/daemon/dist/models/cache-policy.js");

const args = new Set(process.argv.slice(2));
const experimentsOnly = args.has("--experiments");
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

function readKey(provider) {
  const fromEnv = process.env[provider.keyEnv];
  if (fromEnv !== undefined && fromEnv.trim().length > 0) return fromEnv.trim();
  const file = process.env[`EF_PROBE_${provider.id.toUpperCase()}_KEY_FILE`] ?? path.resolve(root, "..", `.${provider.id}-key`);
  try {
    const text = readFileSync(file, "utf8").trim();
    return text.length > 0 ? text.split(/\r?\n/)[0].trim() : undefined;
  } catch {
    return undefined;
  }
}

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

// ---------------------------------------------------------------------------------------------
// DeepSeek layout experiments. They use raw chat-completions calls so the exact bytes of each
// prompt are under the script's control, and read `prompt_cache_hit_tokens` from `usage`.
// Every experiment starts its prompts with a fresh nonce line, so one experiment (or an earlier
// run) can never warm the cache for another.
// ---------------------------------------------------------------------------------------------
function block(label, lines) {
  const out = [];
  for (let i = 1; i <= lines; i += 1) {
    out.push(`${label} ${String(i).padStart(3, "0")}: component ${i} keeps its contract, schema, fixture and migration note together, and the owner records every change in the log before review.`);
  }
  return out.join("\n");
}

async function chat(provider, apiKey, messages) {
  const response = await fetch(`${provider.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model: provider.model, messages, max_tokens: 16, temperature: 0, stream: false }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} ${(await response.text()).replace(apiKey, "<key>").slice(0, 200)}`);
  const body = await response.json();
  const usage = body.usage ?? {};
  const hit = usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0;
  const miss = usage.prompt_cache_miss_tokens ?? Math.max(0, (usage.prompt_tokens ?? 0) - hit);
  return { prompt: usage.prompt_tokens ?? hit + miss, hit, miss, reportsHitField: "prompt_cache_hit_tokens" in usage };
}

/**
 * Sends the first prompt to warm the cache, then asks the second after DeepSeek has had time to
 * build it. The second prompt is sent once: a retry would warm the cache with the second prompt
 * itself and make a miss look like a hit. Only the plain stable-prefix check (`retries` > 1) retries,
 * because its second prompt shares its prefix with the first by construction.
 */
async function warmThenAsk(provider, apiKey, first, second, waitMs, retries = 1) {
  const a = await chat(provider, apiKey, first);
  let b = null;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    await sleep(waitMs);
    b = await chat(provider, apiKey, second);
    if (b.hit > 0) break;
  }
  return { first: a, second: b };
}

const pct = (r) => (r.prompt > 0 ? ((r.hit / r.prompt) * 100).toFixed(1) : "0.0");

async function runDeepSeekExperiments(provider, apiKey, out) {
  const waitMs = provider.waitMs;
  const nonce = (name) => `Session ${Date.now().toString(36)}-${name}-${Math.random().toString(36).slice(2, 8)}`;
  const role = (n) => `ROLE ${n}: you are role ${n}. ${block(`role-${n}`, 20)}`;
  const snapshot = block("snapshot", 240);
  const report = (name, status, detail) => out.push({ provider: `ds/${name}`, status, detail });
  const run = async (name, fn) => {
    try {
      await fn();
    } catch (error) {
      report(name, "FAIL", (error instanceof Error ? error.message : String(error)).replace(apiKey, "<key>").slice(0, 300));
    }
  };

  // 1. The same system prompt with only the user question changing: the baseline for "stable prefix".
  await run("stable-prefix", async () => {
    const sys = `${nonce("stable")}\n${snapshot}`;
    const r = await warmThenAsk(provider, apiKey, [{ role: "system", content: sys }, { role: "user", content: "Question one: reply ready." }], [{ role: "system", content: sys }, { role: "user", content: "Question two: reply ready." }], waitMs, 3);
    report("stable-prefix", r.second.hit > 0 ? "PASS" : "FAIL", `2nd call: ${r.second.hit}/${r.second.prompt} cached (${pct(r.second)}%), usage field present: ${r.second.reportsHitField}`);
  });

  // 2. Shared snapshot first and role text after (what the K1 tier layout does) against role text
  //    first. The second call is a different role over the same snapshot.
  await run("snapshot-first", async () => {
    const n = nonce("snapfirst");
    const a = [{ role: "system", content: `${n}\n${snapshot}\n${role(1)}` }, { role: "user", content: "Go." }];
    const b = [{ role: "system", content: `${n}\n${snapshot}\n${role(2)}` }, { role: "user", content: "Go." }];
    const r = await warmThenAsk(provider, apiKey, a, b, waitMs);
    report("snapshot-first", "INFO", `different role, snapshot first: ${r.second.hit}/${r.second.prompt} cached (${pct(r.second)}%)`);
  });
  await run("role-first", async () => {
    const n = nonce("rolefirst");
    const a = [{ role: "system", content: `${n}\n${role(1)}\n${snapshot}` }, { role: "user", content: "Go." }];
    const b = [{ role: "system", content: `${n}\n${role(2)}\n${snapshot}` }, { role: "user", content: "Go." }];
    const r = await warmThenAsk(provider, apiKey, a, b, waitMs);
    report("role-first", "INFO", `different role, role text first: ${r.second.hit}/${r.second.prompt} cached (${pct(r.second)}%)`);
  });

  // 3. A change to the snapshot: rewriting a line in the middle against appending the change at the end.
  await run("snapshot-rewrite", async () => {
    const n = nonce("rewrite");
    const lines = snapshot.split("\n");
    const rewritten = lines.map((line, i) => (i === 40 ? `${line} (changed)` : line)).join("\n");
    const a = [{ role: "system", content: `${n}\n${snapshot}` }, { role: "user", content: "Go." }];
    const b = [{ role: "system", content: `${n}\n${rewritten}` }, { role: "user", content: "Go." }];
    const r = await warmThenAsk(provider, apiKey, a, b, waitMs);
    report("snapshot-rewrite", "INFO", `line 41 of 240 rewritten in place: ${r.second.hit}/${r.second.prompt} cached (${pct(r.second)}%)`);
  });
  await run("snapshot-append", async () => {
    const n = nonce("append");
    const a = [{ role: "system", content: `${n}\n${snapshot}` }, { role: "user", content: "Go." }];
    const b = [{ role: "system", content: `${n}\n${snapshot}` }, { role: "user", content: "Update: component 41 changed its contract. Go." }];
    const r = await warmThenAsk(provider, apiKey, a, b, waitMs);
    report("snapshot-append", "INFO", `same change appended after the snapshot: ${r.second.hit}/${r.second.prompt} cached (${pct(r.second)}%)`);
  });

  // 4. A growing conversation: each turn extends the previous one. Measures the steady-state hit ratio.
  await run("growing-history", async () => {
    const sys = `${nonce("history")}\n${snapshot}`;
    const history = [{ role: "system", content: sys }];
    const ratios = [];
    for (let turn = 1; turn <= 4; turn += 1) {
      history.push({ role: "user", content: `Turn ${turn}: ${block(`turn-${turn}`, 12)}\nReply with one word.` });
      let result = await chat(provider, apiKey, history);
      if (turn > 1 && result.hit === 0) {
        await sleep(waitMs);
        result = await chat(provider, apiKey, history);
      }
      ratios.push(`turn ${turn}: ${result.hit}/${result.prompt} (${pct(result)}%)`);
      history.push({ role: "assistant", content: "ok" });
      await sleep(waitMs);
    }
    report("growing-history", "INFO", ratios.join(" | "));
  });
}

const runId = Date.now().toString(36);
const results = [];
for (const provider of PROVIDERS) {
  if (only !== undefined && only !== provider.id) continue;
  if (experimentsOnly && provider.id !== "deepseek") continue;
  const apiKey = readKey(provider);
  if (apiKey === undefined) {
    results.push({ provider: provider.id, status: "BLOCKED", detail: `set ${provider.keyEnv} (or put the key in ${path.resolve(root, "..", `.${provider.id}-key`)})` });
    continue;
  }
  try {
    const first = await callOnce(provider, apiKey, "Question one: reply with the word ready.", runId);
    let second = null;
    for (let attempt = 1; attempt <= provider.attempts; attempt += 1) {
      await sleep(provider.waitMs);
      second = await callOnce(provider, apiKey, `Question two (try ${attempt}): reply with the word ready.`, runId);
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

if (experimentsOnly) {
  const deepseek = PROVIDERS.find((provider) => provider.id === "deepseek");
  const key = readKey(deepseek);
  if (key !== undefined) await runDeepSeekExperiments(deepseek, key, results);
}

for (const row of results) console.log(`${row.status.padEnd(7)} ${row.provider.padEnd(10)} ${row.detail}`);
const failed = results.some((row) => row.status === "FAIL");
const blocked = results.some((row) => row.status === "BLOCKED");
process.exit(failed || (blocked && args.has("--require-all")) ? 1 : 0);
