---
task_id: "Task-230"
branch: "task/230-k0-prompt-caching"
base_commit: "5dd0c42fcf6c05e53d6863332bb93f5f38a5fbfb"
owned_paths:
  - "apps/daemon/src/bootstrap/daemon-server.ts"
  - "apps/daemon/src/connections/usage-and-keys.ts"
  - "apps/daemon/src/execution/native-worker-driver.ts"
  - "apps/daemon/src/models/cache-diagnostics.ts"
  - "apps/daemon/src/models/cache-policy.ts"
  - "apps/daemon/src/models/model-gateway.ts"
  - "apps/daemon/src/models/model-session.ts"
  - "apps/daemon/src/models/prompt-layout.ts"
  - "apps/daemon/src/models/token-ledger.ts"
  - "apps/daemon/tests/models/prompt-cache.test.ts"
  - "apps/daemon/tests/replay/cache-baseline.json"
  - "apps/daemon/tests/replay/cache-baseline.ts"
  - "apps/daemon/tests/replay/swipematch-replay.test.ts"
  - "packages/shared-contracts/src/usage-receipt-ledger.ts"
  - "packages/worker-loop/src/index.ts"
  - "packages/worker-loop/src/protocols/anthropic-messages.ts"
  - "packages/worker-loop/src/protocols/cache-policy.ts"
  - "packages/worker-loop/src/protocols/index.ts"
  - "packages/worker-loop/src/protocols/openai-compatible-chat.ts"
  - "packages/worker-loop/src/protocols/openai-responses.ts"
  - "packages/worker-loop/src/protocols/types.ts"
  - "packages/worker-loop/tests/protocols/prompt-cache.test.ts"
  - "packages/worker-loop/tests/protocols/support.ts"
  - "scripts/probe-prompt-cache.mjs"
  - ".agent-handoffs/task-230.md"
status: "ready_for_integration"
commit_only_never_merged: true
---

# Task 230 handoff: prompt caching K0 (measure + quick wins)

Fusion plan section 16, milestone K0. Stays inside the model gateway, ledger and protocol adapters.

## Exports Provided

- `@ef-harness/worker-loop`: `CachePolicy`, `CacheTtl`, `ModelTurnRequest.cache`, `cachingEnabled`, `anthropicCacheControl`, `openAiCacheBodyFields`, `promptCacheKeyOf`, `supportsPromptCacheKey`, `supportsPromptCacheRetention`, `ANTHROPIC_MAX_CACHE_BREAKPOINTS`.
- `apps/daemon/src/models`: `cachePolicyFor`, `defaultLineageKey`, `buildCacheDiagnostics`, `rebuildTokenLedger`, `tokenReceiptOf`, `promptTokensOf`, `layerHashes`, `TokenLedger.fromReceipts` / `byRole`, `ModelGateway.cacheDiagnostics()`, `ModelSession.lineageKey()`, `readUsageReceiptRows`.
- `UsageReceiptInput` / `UsageReceiptRow` gain optional `cacheWriteTokens`, `cacheTtl`, `lineageKey`, `prefixHash`, `t0Hash`, `t1Hash`, `t2Hash`, `stage`. Old receipts still load.
- `connections.usage` (summarize) now also returns `cache`: the per-role cache report for the active project.

## Shared Wiring Needs (Root / Index Barrels)

- `package.json` is frozen, so no script was added. Wanted: `"probe:cache": "node scripts/probe-prompt-cache.mjs"`.
- `packages/worker-loop/src/index.ts` and `protocols/index.ts` barrels were extended with the exports above.

## Dependency Intents (New Packages Requested)

None.

## Contract Change Requests

- Optional cache fields on the usage receipt (above). Additive only.

## Exact Verification Commands & Results

- `npx tsc -b --pretty false` (whole repo): clean. `npx eslint` on every changed file: clean.
- `packages/worker-loop` vitest: 162 passed. `packages/shared-contracts` vitest: 179 passed.
- New tests: `packages/worker-loop/tests/protocols/prompt-cache.test.ts` (12) and `apps/daemon/tests/models/prompt-cache.test.ts` (12) pass. Replay gate (`apps/daemon/tests/replay`, 6 tests) passes against the committed `cache-baseline.json` (taskAuthor 77.3%, narrativeWriter 57.3%, 5 point tolerance). Regenerate with `EF_UPDATE_CACHE_BASELINE=1`.
- Daemon suite (Electron and live-preview tests excluded, the Electron binary is not installed in this worktree): 16 failures in 9 files. The same files fail on a clean `origin/main` checkout (environment: Windows EPERM on temp-dir cleanup in `model-session.test.ts`, timeouts and plan-fixture failures elsewhere). No failure appears only on this branch.
- Live probes: `node scripts/probe-prompt-cache.mjs` is BLOCKED, no DeepSeek, OpenAI or Anthropic key exists in this environment. The script was exercised against local mock providers (all three pass, correct body fields on the wire). Keys needed: `DEEPSEEK_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`. A key is read from the env var, else from `EF_PROBE_<PROVIDER>_KEY_FILE`, else from `.<provider>-key` in the folder above the checkout (outside the repo). `--experiments` (DeepSeek) also measures stable prefix, snapshot-first vs role-first, snapshot rewrite vs append, and a growing history; verified against a local prefix-cache mock only. OpenAI and Anthropic live probes are pending until those keys exist (EF supplies no keys; users bring their own).
- Live DeepSeek probe (2026-12-06, `deepseek-chat`, real API, key from a file outside the repo): through EF's own adapter, 1st call 0 cached, 2nd call 9472 of 9650 prompt tokens cached (98.2%). Experiments: stable prefix 98.0%; different role over a shared snapshot placed first 90.2%; same but role text first 0.0%; snapshot with one line rewritten in place 15.0%; same change appended after the snapshot 98.0%; growing history 0% on turn 1 then 94.7%, 94.7%, 94.6%. Cached counts are multiples of 64 tokens and come from `usage.prompt_cache_hit_tokens`. OpenAI and Anthropic probes remain pending until keys exist.
- Adapters now omit a blank `prefix.zone1`/`zone2` (Anthropic: no empty text block, no wasted breakpoint; chat: no dangling separator).

## Known Limitations / Follow-Ups

- Live probe results (the K0 exit criterion) still need real keys. The Anthropic 1h TTL is sent without a beta header on the strength of secondary sources, so the Anthropic probe is the one to run first.
- Tier hashes `t0Hash`..`t2Hash` are filled from today's layers (role+guide, snapshot, history). K1 re-maps them when the prefix tree lands.
- `prompt_cache_key` is not sent on the ChatGPT subscription route or to DeepSeek, OpenRouter or custom servers. `prompt_cache_options.ttl` (GPT-5.6+) is not sent yet.
- The Cache panel UI is not built; the data is available via `connections.usage` and `ModelGateway.cacheDiagnostics()`.
- The in-process `TokenLedger` still starts empty on restart on purpose (stage logs are per run); the durable view is rebuilt from receipts.
- Worker receipts still use the DeepSeek-flash price formula in `native-worker-driver.ts` (pre-existing); only cache fields were added there.
