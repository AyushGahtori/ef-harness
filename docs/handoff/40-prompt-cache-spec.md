# 40 — Prompt cache: append-only requests for every provider

Written 2026-12-31. This is the build spec. Read it whole before editing.

## Why the hit rate is stuck

| Provider | What it stores | What EF does today | Result |
|---|---|---|---|
| DeepSeek | One unit at the end of the user input and one at the end of the reply. A later request must match a unit **in full**. It also stores a prefix once it has seen it twice, and at fixed intervals. | The worker sends one user message that ends in text which changes each step. | The end-of-input unit never matches. EF lives on the two slower rules, one or more steps behind. |
| OpenAI GPT-5.6 and later | A write at the end of the **latest user or tool message**, billed at 1.25x. | The same message ends in changing text. | Almost nothing is read back, and the write is paid each step. |
| OpenAI GPT-5.5 and earlier, Gemini, xAI, local servers | Longest shared prefix. | Works, minus the tail. | Loses the tail. |
| Anthropic | Where `cache_control` is put. | EF cuts the body at each step and marks the last stable block. | Already good. Must not regress. |
| ChatGPT sign-in, Copilot | As OpenAI; Claude through Copilot caches only what is marked. | No cache key and no marks. | Luck. |
| CLIs | The CLI caches inside one conversation. | Every EF turn starts a new conversation with the whole prompt. | Cold on each turn. |

Sources: DeepSeek "Context Caching" guide (api-docs.deepseek.com/guides/kv_cache), OpenAI "Prompt caching" guide
(developers.openai.com/api/docs/guides/prompt-caching), Gemini "Context caching" guide. They were read through a search
tool's summaries and an npm package that quotes the DeepSeek page, because this container cannot open those sites.

## The one rule

> Request N+1 of a conversation is request N, byte for byte, plus new messages at the end.

It holds for every provider, so there is no per-provider special case in the worker loop. The only allowed exception is
a deliberate **epoch** (section A4), which costs one cold call and is logged.

Hit rate is not the goal by itself: cost per task is. Never add tokens to make the ratio look better.

## Contract between the two packages of work

`ModelTurnRequest` (packages/worker-loop/src/protocols/types.ts) gains one optional field. **WP-B adds it.**

```ts
/** How many leading `messages` will be sent again unchanged by a later call. Absent means all of them. */
readonly stableMessageCount?: number;
```

The worker (WP-A) leaves it out: all its messages are stable. Planning calls (WP-B) set it to the count before the
volatile part.

An assistant message with empty `text`, no `toolCalls` and only `replayItems` means "put these reasoning items here".
The Responses adapter emits just the items. Every other adapter skips such a message. **WP-B implements this; WP-A uses it.**

---

## WP-A — the worker loop

Owns: `packages/worker-loop/src/executor/**`, `packages/worker-loop/src/protocols/tool-names.ts`,
`apps/daemon/src/execution/native-worker-driver.ts`, and the tests of those files.

**A1. Segments.** `BuiltContext` gains `segments: readonly string[]`. `body` stays, and is `segments.join("\n")`, so the
digest and every existing reader keep working.

- Segment 0 is the pinned part: kernel, must, should. The checks and the write scope move here from the tail. The step
  number does not appear in it.
- Then one segment per recorded step, in today's format: `step N tool=... result=...`.
- `[zone:tail]` and the repeated `MUST ...` line are deleted. Keep the `zones` field valid.

**A2. State notes.** Working memory, steers and nudges change over time. They are appended when they change and are never
rewritten or removed. The builder keeps a log per attempt: `{ afterStep, kind, text }`.

- `memory`: appended when `canonicalJson(memory)` differs from the last one logged. Empty memory is not logged.
- `steer`: appended once per steer id.
- `nudge` (the "Budget check" text holds the step number, so it differs each step): appended once, then at most every 5 steps.
- `reminder`: every 20 steps, one short segment: the must list, the checks and the write scope. This replaces the
  reminder that was sent on every step.
- A note sits after the step it followed. Its text is frozen when it is logged.
- Building twice for the same state returns the same segments (a retry must keep its digest).
- The log lives in the builder instance. After a restart it is rebuilt from what is known, which costs one cold call.

**A3. The wire.** `createProtocolModelStream` sends each segment as its own user message. `wireRequestText` is applied to
segment 0 only, with the same effect as today; later segments go out as they are. Ollama, LM Studio and custom base URLs
get one joined user message, because some chat templates refuse two user messages in a row, and those servers match the
longest prefix anyway.
For the `openai_responses` protocol the encrypted reasoning items of step K go directly before the segment of step K
(the empty assistant message above), not all together before the last message. `replayItems` on the request is then empty.

**A4. Masking by pressure, not by step number.** Replace `minTurnBeforeMask` and `batchIntervalTurns`.

- Nothing is masked while the estimated prompt is under `min(0.55 * contextWindow, 160_000)` tokens.
- Over it, one epoch: results older than the last 10 steps become `[masked output: N chars]` (only those over 240
  characters), older notes are dropped except the newest memory, and the cutoff is remembered so later steps stay
  append-only again.
- The next epoch needs the limit to be passed again and at least 10 steps since the last, unless the prompt is over
  85% of the window.
- `contextOverflow` forces an epoch.

**A5. Tests** (new files, fast tier):

1. Property test over a 60-step run with memory changes, a steer, nudges and reminders: every request's messages start
   with all the messages of the request before it, except at an epoch, and a 60-step run of ordinary size has no epoch.
2. The same through `createProtocolModelStream` with a fake `fetch`, comparing the real JSON bodies, for: deepseek,
   openai chat, openai responses, anthropic, gemini, openrouter. Strip `cache_control` before comparing Anthropic bodies.
3. The pressure epoch: fires once, then append-only again.
4. A steer and the must list still reach the model.

Update tests that pinned the old tail or step-35 masking, and list each one in the report.

---

## WP-B — providers, planning and the proof

Owns: `packages/worker-loop/src/protocols/**` except `tool-names.ts`, `apps/daemon/src/models/**`,
`apps/daemon/src/connections/native-oauth-turn.ts`, `apps/daemon/tests/replay/**`, `apps/daemon/src/pipeline/**` (only
where B4 needs it), and the tests of those files.

**B1. OpenAI GPT-5.6 and later, on an API key.** When `stableMessageCount` is given and is less than the message count,
send `prompt_cache_options: { mode: "explicit" }` and put `prompt_cache_breakpoint: { mode: "explicit" }` on the last
content block of (a) the system message and (b) the last stable message. Content must be a block array there:
`input_text` for Responses, `text` for Chat Completions. Otherwise send nothing: the default already marks the last
message. One function `supportsCacheBreakpoints(provider, route, model)`, an allow list: gpt-5.6 to gpt-5.9 and gpt-6 on.
A wrong guess is a 400, so a 400 that names `prompt_cache` retries once without these fields and remembers it for the model.

**B2. Anthropic and Claude through OpenRouter.** The conversation marker goes on the last **stable** message, not on a
volatile one. Keep the four-marker limit. `cacheSegments` may go once WP-A no longer needs it; until then keep it working.

**B3. Subscriptions** (`native-oauth-turn.ts`). Pass the lineage key and stable count in from the gateway.
- ChatGPT: `prompt_cache_key` in the body, plus `session_id` in the headers. Look at how the vendored OpenCode does it
  under `opencode/packages/**` (grep for the codex and chatgpt plugin) and copy what it sends, no more.
- Copilot: for Claude models, `copilot_cache_control: { type: "ephemeral" }` on the system message and on the last stable
  message. Check the name in the vendored OpenCode Copilot provider first. If it is not there, leave Copilot's body as it
  is and say so in the report.

**B4. Planning calls.** Set `stableMessageCount` from `PromptLayout` (role, wave pack, history and deltas are stable;
`volatile` is not). Then use the simulator (B5) on the recorded planning run to find where sibling calls miss, for
`architect`, `taskAuthor`, `featurePlanner` and `discoveryStrongerReviewer`. Expected causes, to confirm or reject:
- text that varies per call sits in the role or guide instead of in `volatile`;
- siblings are started at the same time, so none finds a warm cache.
For the second, add a **primer**: when three or more siblings share a stable prefix of 2,048 tokens or more and the
connection bills per token, send the stable messages alone once with the smallest output limit, thinking off, and wait
for it before starting the siblings. On DeepSeek this stores a unit that is exactly the shared prefix. It gets its own
receipt with role `cachePrimer`, and counts against the spend cap. Never prime on a subscription, a CLI or a local
server. A primer that fails is logged and ignored.

**B5. The simulator is the proof**, because no live provider is available. Extend
`apps/daemon/tests/replay/prefix-cache-simulator.ts` with the real rules as separate modes:
`deepseek-units` (end of input, end of output, twice-seen prefix, no fixed interval so the result is a lower bound),
`openai-breakpoint` (write only at the breakpoint; match the longest stored write), `anthropic-marks` (20-block look-back),
`longest-prefix`. Keep the existing mode as it is.
Then a gate test that replays a 25-step worker run and prints, per mode: hit rate over all calls, hit rate over warm
calls (all but the first), and uncached-equivalent tokens. Build the "before" numbers once from the old layout and keep
them as constants in the test's comment. The gate: **warm-call hit rate at least 95% in every mode where the new tokens
per step are at most 4% of the prompt**, and new tokens equal to misses exactly (nothing re-read that was sent before).

**B6. Reporting.** `cache-diagnostics.ts` gets `warmHitRatio` (without the first call of each lineage) next to
`hitRatio`, so a short task's cold start is not read as a fault. Do not touch the UI.

---

## Rules for both

1. No git writes. Other agents edit this checkout at the same time: edit only files you own. If you need another file
   changed, write a `NEEDS:` line in the report.
2. Run single test files from the repo root with `npx vitest run <file>`. Typecheck with
   `npx tsc --noEmit -p <package folder>`. Do not run the full suite, builds or installs.
3. No real model calls. No new dependencies.
4. Do not weaken, skip or delete a test to make it pass. A test that pinned the old behaviour may be updated; list it.
5. Report what you did not do or could not confirm as plainly as what you did. Under 400 words.
