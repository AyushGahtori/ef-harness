# Token and cost audit

Read 10 December 2026. No source files were changed. No model API was called. Prices are from DeepSeek's Models & Pricing page, fetched that day: <https://api-docs.deepseek.com/quick_start/pricing>. Reasoning and cache rules are from <https://api-docs.deepseek.com/api/create-chat-completion/> and <https://api-docs.deepseek.com/guides/kv_cache>.

## Verdict

A measured medium swipe-shop plan cost **$1.875** on Sunday 6 December 2026 (143 DeepSeek calls, all inside the off-peak window). One clean pass of the same calls, still on `deepseek-v4-pro` with thinking left on, is about **$1.26**. That is already under the $2–3 the owner remembers, and off-peak pricing is already in the number: the same tokens at peak would be about **$3.75**. The remaining gap to under $1 is the task-author wave. Those 77 calls cost **$1.016** by themselves, because they run on `deepseek-v4-pro` with thinking on, and **76% of their output tokens are reasoning**. Turning thinking off for that role, and keeping the strong model for architecture and feature planning, brings one pass to about **$0.65**. Moving only the task author to `deepseek-flash` brings one pass to about **$0.54**. Against the measured $1.875, that is **$1.22–$1.34 less (65–71%)**. Against the $1.26 one-pass bill, it is **$0.61–$0.72 less (48–57%)**.

The ledger below is `proj-c07d2b4023561da4` ("shoping tinder", Desktop `\tinder`): 77 task-author calls, full token splits, price table `2026.12-deepseek-offpeak`. The Swipe Shop project `proj-4c425a26763e13b9` is a second ledger, **$2.276** across 199 calls (9–10 December), measured later from `run-logs-2026-12-10-2240\harnessd.jsonl`. How its repair loop spent that money is in [Completeness-gate repair](#completeness-gate-repair).

## Official prices (10 December 2026)

Per 1M tokens, USD. Off-peak is exactly half of peak. Peak is Monday–Friday 01:00–04:00 and 06:00–10:00 UTC, excluding Chinese public holidays. Every other hour, including the whole weekend and Chinese public holidays, is off-peak.

| Model | Window | Cache-hit input | Cache-miss input | Output |
| --- | ---: | ---: | ---: | ---: |
| `deepseek-flash` (V4.1-Flash-1017) | Off-peak | $0.003 | $0.15 | $0.60 |
| `deepseek-flash` | Peak | $0.006 | $0.30 | $1.20 |
| `deepseek-v4-pro` (V4-Pro-0813) | Off-peak | $0.022 | $0.66 | $1.98 |
| `deepseek-v4-pro` | Peak | $0.044 | $1.32 | $3.96 |

There is no separate reasoning price. `completion_tokens` includes `completion_tokens_details.reasoning_tokens`, so reasoning is billed as output. `prompt_tokens` = cache-hit + cache-miss. A cache hit is an identical prefix that DeepSeek has already persisted (request boundary, common prefix, or a fixed token interval). The cache is best-effort and takes seconds to build.

`deepseek-chat` and `deepseek-reasoner` are not on this page. The changelog says those names were retired on 24 July 2026.

## 1. Cost table — Sunday 6 December 2026

Source: `telemetry.db` for `proj-c07d2b4023561da4`, 143 receipts, `pricingSource: estimated`, price table `2026.12-deepseek-offpeak`. First call 2026-12-06T10:44:10Z, last 2026-12-06T21:37:10Z. Sunday UTC, so every call is off-peak. Totals match the `costMicroUsd` sum **1,875,331** ($1.875331).

Cache-miss input = `inputTokens - cachedTokens`. Content = `outputTokens - reasoningTokens`. Reasoning is included in `outputTokens`.

| Role | Calls | Model | Input hit | Input miss | Output | Reasoning | Content | $ | % |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| taskAuthor | 77 | v4-pro | 246,272 | 302,390 | 409,498 | 310,801 | 98,697 | 1.0158 | 54.2 |
| featurePlanner | 21 | v4-pro | 43,776 | 108,150 | 219,613 | 171,715 | 47,898 | 0.5072 | 27.0 |
| architect | 6 | v4-pro | 30,720 | 98,757 | 105,115 | 58,402 | 46,713 | 0.2740 | 14.6 |
| planner (oracle-author) | 13 | flash | 11,008 | 37,871 | 88,480 | 67,844 | 20,636 | 0.0588 | 3.1 |
| discoveryPrimary | 25 | flash | 10,624 | 28,271 | 18,111 | 10,057 | 8,054 | 0.0151 | 0.8 |
| discoveryStrongerReviewer | 1 | flash | 1,152 | 828 | 7,115 | 4,245 | 2,870 | 0.0044 | 0.2 |
| **Total** | **143** | | **343,552** | **576,267** | **847,932** | **623,064** | **224,868** | **1.8753** | **100** |

Hit ratio (hit / input): task author 44.9%, feature planner 28.8%, architect 23.7%, oracle 22.5%, discovery 27.3%. On the 61 task-author calls at effort `high` (the real writes, not the patch repairs), the mean is 6,835 input tokens, 3,485 hit (51%), 3,349 miss, 6,297 output, of which 4,707 are reasoning.

The day is six bursts, split by gaps longer than 20 minutes:

| Burst (UTC) | Calls | $ | What the log shows |
| --- | ---: | ---: | --- |
| 10:44–10:59 | 23 | 0.184 | Discovery, architect, then `architecture synthesis rejected` and 7 narrative fallbacks |
| 11:58–12:04 | 9 | 0.110 | Discovery and architect again, 7 more narrative fallbacks, `feature_architecture_rejected` |
| 14:07–14:12 | 7 | 0.140 | Feature planner, then `feature_plan_rejected` |
| 16:28–16:33 | 14 | 0.226 | Feature planner and oracle, then `feature_plan_rejected` |
| 18:05–18:05 | 3 | 0.052 | Three feature-planner calls, then `feature_plan_rejected` |
| 21:11–21:37 | 87 | 1.164 | 6 feature-planner, 4 oracle, all 77 task-author calls, then `traceability_gate_failed` |

### Top 10 calls

All ten are `deepseek-v4-pro`, off-peak, and reasoning is most of the output. Dollars are the logged `costMicroUsd`.

| UTC | Role | Effort | For | In (hit/miss) | Out (reasoning) | $ |
| --- | --- | --- | --- | --- | ---: | ---: |
| 10:58:38 | architect | max | system-architecture synthesis | 13,692 (0/13,692) | 37,512 (23,258) | 0.0833 |
| 12:03:56 | architect | max | system-architecture, second pass | 14,417 (2,688/11,729) | 36,785 (19,572) | 0.0806 |
| 10:49:49 | architect | max | system-architecture, earlier pass | 13,159 (0/13,159) | 26,333 (11,484) | 0.0608 |
| 16:29:08 | featurePlanner | max | F-Auth | 6,057 (2,304/3,753) | 23,507 (18,239) | 0.0491 |
| 16:33:43 | featurePlanner | max | F-ProductCatalog | 5,217 (2,304/2,913) | 23,765 (17,850) | 0.0490 |
| 21:19:21 | featurePlanner | max | F-Checkout | 6,169 (2,432/3,737) | 21,804 (17,504) | 0.0457 |
| 14:07:52 | featurePlanner | max | F-Foundation | 7,782 (0/7,782) | 19,467 (13,373) | 0.0437 |
| 16:28:29 | featurePlanner | max | F-Payments | 4,496 (2,304/2,192) | 20,747 (16,231) | 0.0426 |
| 18:05:21 | featurePlanner | max | F-ProductCatalog again | 5,071 (2,304/2,767) | 20,187 (17,279) | 0.0418 |
| 16:33:06 | featurePlanner | max | F-Onboarding | 4,529 (2,304/2,225) | 19,578 (15,628) | 0.0403 |

No task-author call is in the top 10. The wave is expensive because there are 77 of them (mean about $0.013), not because one call is huge.

## 2. Accounting check

Formula used for the official column, off-peak rates, reasoning included once inside output:

`microUsd = round(miss × missRate + hit × hitRate + output × outputRate)` with rates in USD per token (`rate_per_1M / 1e6`).

The code in `estimateRecordedCostMicroUsd` (`apps/daemon/src/models/model-gateway.ts:589-618`) does the same thing in two steps: it prices `(output - reasoning)` at the output rate and `reasoning` at `reasoningTokenMicroUsdPer1M`, which for both published models is equal to the output rate (flash peak 1,200,000 micro-USD per 1M, pro peak 3,960,000). Cache-read tokens are priced at the cache-hit rate (flash peak 6,000, pro peak 44,000) and are subtracted from `inputTokens` first, so they are not also charged as a miss. The table stores peak rates. If `isDeepSeekOffPeakUtc` is true, the sum is `Math.round(peak / 2)`.

Reprice of all 143 receipts: logged **1,875,331** micro-USD, code formula **1,875,331**, official single-round formula **1,875,298**. Difference **33 micro-USD ($0.000033)**, **0.0018%**. 96 calls match exactly. 47 differ by 1 micro-USD, which is half-up rounding on the divide-by-two. Max absolute error per call: **1 micro-USD**.

Worked example, the 12:03 architect call: miss 11,729 × $0.66 + hit 2,688 × $0.022 + output 36,785 × $1.98, all per 1M, = **$0.080634**. Logged **80,634** micro-USD. The peak column for that call is 161,269 micro-USD, almost exactly double. The run was a Sunday, and the ledger is the half rate.

Twenty calls, evenly spaced through the 143. `err` is official off-peak minus logged, in micro-USD. Every row is off-peak (Sunday).

| UTC | Role | Model | Effort | What | Hit | Miss | Out | Reason | Logged | Official | Peak | err |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10:44:10 | discoveryPrimary | flash | off | opening-review@1 | 0 | 1,327 | 1,139 | 0 | 883 | 882 | 1,765 | -1 |
| 10:46:16 | discoveryPrimary | flash | off | research:feature-researcher | 128 | 1,313 | 606 | 0 | 561 | 561 | 1,122 | 0 |
| 10:53:47 | discoveryPrimary | flash | off | research:feature-researcher | 128 | 1,298 | 554 | 0 | 528 | 527 | 1,055 | -1 |
| 10:59:05 | architect | v4-pro | low | system-architecture repair | 28,032 | 384 | 660 | 608 | 2,177 | 2,177 | 4,354 | 0 |
| 12:03:56 | architect | v4-pro | max | system-architecture | 2,688 | 11,729 | 36,785 | 19,572 | 80,634 | 80,635 | 161,269 | +1 |
| 14:11:56 | planner | flash | max | oracle F-Payments | 256 | 1,418 | 5,819 | 4,789 | 3,705 | 3,705 | 7,410 | 0 |
| 16:29:53 | planner | flash | max | oracle F-Auth | 1,920 | 2,337 | 7,682 | 5,375 | 4,966 | 4,966 | 9,931 | 0 |
| 16:33:50 | planner | flash | low | oracle repair F-Onboarding | 256 | 2,329 | 305 | 261 | 534 | 533 | 1,066 | -1 |
| 21:16:00 | featurePlanner | v4-pro | max | F-Matching | 0 | 6,053 | 12,300 | 9,601 | 28,349 | 28,349 | 56,698 | 0 |
| 21:21:23 | taskAuthor | v4-pro | high | P0.4 | 0 | 3,810 | 5,212 | 3,511 | 12,835 | 12,834 | 25,669 | -1 |
| 21:23:06 | taskAuthor | v4-pro | high | foundation-leaf-failure-policy | 1,664 | 3,882 | 7,816 | 6,151 | 18,074 | 18,074 | 36,149 | 0 |
| 21:24:06 | taskAuthor | v4-pro | high | foundation-leaf-ui-state | 4,224 | 1,693 | 4,617 | 3,053 | 10,352 | 10,352 | 20,704 | 0 |
| 21:25:57 | taskAuthor | v4-pro | high | auth-email-validation | 1,664 | 6,629 | 8,476 | 7,055 | 21,194 | 21,194 | 42,388 | 0 |
| 21:27:11 | taskAuthor | v4-pro | low | repair F-Payments-stripe-client | 0 | 9,727 | 1,170 | 1,111 | 8,737 | 8,736 | 17,473 | -1 |
| 21:28:21 | taskAuthor | v4-pro | high | F-Payments-integration | 4,864 | 4,028 | 4,909 | 3,710 | 12,486 | 12,485 | 24,971 | -1 |
| 21:30:24 | taskAuthor | v4-pro | high | task-1-migration | 1,664 | 5,653 | 7,768 | 5,723 | 19,148 | 19,148 | 38,296 | 0 |
| 21:32:40 | taskAuthor | v4-pro | high | feature-integration-productcatalog | 5,504 | 3,477 | 5,735 | 4,115 | 13,771 | 13,771 | 27,542 | 0 |
| 21:33:47 | taskAuthor | v4-pro | low | repair integration-F-Deck | 1,536 | 5,833 | 891 | 815 | 5,648 | 5,648 | 11,296 | 0 |
| 21:36:12 | taskAuthor | v4-pro | high | checkout-session-creation-service | 1,664 | 6,839 | 8,889 | 6,950 | 22,150 | 22,151 | 44,301 | +1 |
| 21:37:10 | taskAuthor | v4-pro | high | FI-APP | 3,072 | 4,294 | 5,761 | 4,282 | 14,309 | 14,308 | 28,617 | -1 |

Cache-hit tokens are at the hit rate, and reasoning is billed once as output. The suspicion that off-peak is ignored is not what this ledger shows.

## Findings, by dollars on this day

Savings below are for this measured day unless the row says "one pass". One pass is the arithmetic in the verdict: all discovery ($0.015) + the single 10:58 architect synthesis ($0.083) + the feature-planner and oracle calls inside the final burst ($1.164311 − $1.015818 = $0.148) + the task-author wave ($1.016) = **$1.263**. The other **$0.613** is earlier architecture and feature-planning bursts the log marks rejected.

### F1 — Task author thinks on a JSON schema

- **id:** F1
- **file:line:** `apps/daemon/src/models/model-gateway.ts:2494` (`taskAuthor` defaults to `high`); the call sets `taskProfile: { kind: "planning", criticality: "critical" }` at `apps/daemon/src/pipeline/planning-feature-model.ts:731`, and planning roles ignore the task policy at `model-gateway.ts:1260-1266`, so the policy's `max` for `kind: "planning"` (`task-model-policy.ts:115-121`) does not apply. Effort stays `high`.
- **evidence:** 61 calls at `high`: mean 4,707 reasoning tokens and 1,590 content tokens. 16 calls at `low` are patch repairs (`model-session.ts:207-212` sets `kind: "patch_repair"`, which the policy prices at `low`). Across all 77 calls, 310,801 reasoning tokens × $1.98/1M = **$0.615**. Logged task-author total $1.016. Repricing those calls with reasoning removed and content kept is the script's $0.400 task-author remainder (input plus content).
- **saving:** **$0.615 (33% of the day, 48% of the one-pass $1.26)**. One pass lands near **$0.65**. Overlaps BUG-017, which asked for `low` on this role. This log's task-author total is $1.02, not the $1.56 in that bug (that figure was the Swipe Shop run, whose rows are gone).
- **fix:** In `defaultEffortForRole`, return `"off"` for `taskAuthor` (DeepSeek `reasoning_effort: "none"`, which disables thinking). Leave architect and feature planner alone. A repair already uses `low`; the first write is the expensive one.
- **quality risk:** low. The output is one JSON object with a fixed schema and a worked example (`packages/planner/src/task-author/prompt.ts:33-50`). The risk is a few more schema repairs, which on this day were the 16 cheap `low` calls ($0.116 together).
- **confidence:** CONFIRMED for the tokens and the price. LIKELY for quality holding.

### F2 — Rejected bursts were paid in full

- **id:** F2
- **file:line:** `apps/daemon/src/pipeline/planning-feature-model.ts:264-288` (`recordFallback` / `FeaturePlanUnrecoverableError`); the 21:13 log line is the old fallback path. `planning-stage-support.ts:91` still allows a 30-minute planning deadline (`DEFAULT_PLANNING_DEADLINE_MS`).
- **evidence:** Before the final burst, the log has `feature_architecture_rejected` (10:59, 11:18, 11:33, 12:04, 13:41) and `feature_plan_rejected` (14:12, 16:33, 18:05). The final burst then ran all 77 task-author calls and ended `traceability_gate_failed`. At 21:13:28, during that burst, `planning.feature_model.schema_fallback` for F-Deck says "No enabled provider key is configured in Connections." The run continued. Validator lines that did fire are real lint, not a valid answer thrown away: F-Payments route not in the owned list, `weak_visible_check: live_network`, `weak_visible_check: tautology`, `missing_visible_check`, and oracle `requirement_ids must be an array`. No `model gateway retrying` and no `planning.*.network_retry` lines on this day, so the gateway×network stack did not bill anything here.
- **saving:** **$0.613 (33% of the day)** if a later run is one pass. This does not shrink a pass that succeeds the first time. Overlaps BUG-012 (template on failure) and BUG-017 (the retry stack, which was idle in this log).
- **fix:** Keep the current `mustRethrow` for a missing key (already in `planning-feature-model.ts` around the `recordFallback` branch). Add one retry of the key read before failing the feature (BUG-013). Do not start `authorTaskDetails` when any feature was templated or the key read failed. The oracle `requirement_ids` shape should match the schema guide so that repair is not a second full call; that repair spend is inside the $0.059 oracle total, too small to rank on its own.
- **quality risk:** none. A missing key should stop the run. The plan quality of a template feature is worse than stopping.
- **confidence:** CONFIRMED that the rejected bursts and the key fallback happened and what they cost. LIKELY that skipping them is safe. The traceability failure may have more causes than the F-Deck template.

### F3 — Planning roles default to v4-pro

- **id:** F3
- **file:line:** `apps/daemon/src/models/model-gateway.ts:326-329` (`architect`, `featurePlanner`, `taskAuthor`, `narrativeWriter` are `DEEPSEEK_PRO_MODEL`). `task-model-policy.ts:4-5`.
- **evidence:** Those three roles are $1.797 of the $1.875. Repriced at flash off-peak rates, same tokens: task author $0.292 (save $0.724), feature planner $0.148 (save $0.359), architect $0.078 (save $0.196). Flash is $0.60/1M output against pro's $1.98, and $0.15/1M cache-miss input against $0.66.
- **saving:** Task author only, **$0.724 (39% of the day)**. One pass becomes about **$0.54**. Doing F1 and F3 both on the task author double-counts: flash off-peak reasoning is 310,801 × $0.60/1M = $0.186, not another $0.615. Feature-planner and architect savings are real dollars with a high quality risk, so they are not in the "under $1" recommendation.
- **fix:** Change only `taskAuthor` in `DEFAULT_ROLE_MODELS.deepseek` to `deepseek-flash`. This is an alternative to F1, not a stack on top of the full F1 dollar figure. Prefer F1 if the strong model should stay.
- **quality risk:** low for the task author (schema JSON). High if the same change is applied to architect or feature planner. Those two roles are where a wrong structure becomes 70 tasks.
- **confidence:** CONFIRMED for the price delta. LIKELY for task-author quality. The quality risk on architect and feature planner is the reason they stay on pro.

### F4 — Feature planner and architect think at `max` on JSON

- **id:** F4
- **file:line:** `model-gateway.ts:2493` (`architect` and `featurePlanner` return `"max"`). Confirmed by the receipts: 11 feature-planner calls at `max` (mean 14,670 reasoning tokens, 4,276 content) and 3 architect calls at `max` (mean 18,105 reasoning, 15,439 content).
- **evidence:** Feature-planner reasoning 171,715 × $1.98/1M = **$0.340**. Architect reasoning 58,402 × $1.98/1M = **$0.116**. The `low` calls on these roles are repairs with tiny content (feature planner mean 86 content tokens, architect mean 132), so they are not evidence that `low` produces the same plan.
- **saving:** up to **$0.340** on feature planner and **$0.116** on architect, if thinking were disabled and the content stayed. That is the ceiling, not a measured A/B.
- **fix:** Leave architect at `max`. If F1 and F2 are not enough, try feature planner at `high` rather than `off`, and compare one feature's plan before changing the default.
- **quality risk:** high.
- **confidence:** CONFIRMED for the token cost. LIKELY that cutting it changes plan structure. Not a quick win.

### F5 — Discovery puts the changing text first

- **id:** F5
- **file:line:** `packages/discovery/src/prompts/ports.ts:605-611` puts `userText` and `stableData` before the instruction. `discovery-prompt-orchestrator.ts:236` and `:264` pass the full turn list as `stableData` via `turnsData` (`discovery-prompt-orchestrator.ts:114-128`).
- **evidence:** Each user message runs opening review (full turn list), then up to 5 silent batch rounds (`MAX_SILENT_BATCH_ROUNDS` in `discovery-controller-support.ts:93`, loop at `discovery-controller-batch-flow.ts:338`), then a clarify step, then the critic at effort `max` (`discovery-controller-critic.ts:305`). The growing transcript is in the first bytes, so a new turn misses the prefix. On this day that was 25 discovery calls, hit ratio 27%, **$0.015**.
- **saving:** a fraction of **$0.015 (under 1%)**. The order is wrong for the cache; the bill is not.
- **fix:** In `buildPromptEnvelope`, put the instruction and schema guide first, then the prior turns, and put only the newest user message last. Keep `turns` out of the bytes that are supposed to stay identical across a batch.
- **quality risk:** none.
- **confidence:** CONFIRMED.

### F6 — In-run patch repairs resend the conversation at pro rates

- **id:** F6
- **file:line:** `packages/planner/src/task-author/author.ts:10` (`MAX_TASK_AUTHOR_REPAIRS = 2`); `model-session.ts:207`; feature-planner repair loop `planning-feature-model.ts:321-340` (`MAX_FEATURE_REPAIRS`).
- **evidence:** Effort `low` calls, which are these repairs: task author 16 × mean $0.0072 = $0.116; feature planner 10 × mean $0.0063 = $0.063; architect 3 × mean $0.0164 = $0.049; oracle 4 × mean $0.0008 = $0.003. Together **$0.231**. Mean task-author repair input is 8,234 tokens with only 2,104 cached, because the prefix now includes the previous answer and DeepSeek only hits a fully persisted prefix unit.
- **saving:** **$0.23 (12%)** only if the repairs were unnecessary. The logged reasons are real lint and one empty reply, so most of this should stay. The avoidable slice is the two oracle `requirement_ids` shape failures, inside the $0.059 oracle total.
- **fix:** No blanket removal. Fix the oracle schema example so `requirement_ids` is always an array, which removes those two repairs.
- **quality risk:** high if repairs are removed. None for the schema-example fix.
- **confidence:** CONFIRMED for the dollars. LIKELY that the lint repairs were doing useful work.

## Completeness-gate repair

Added 11 December 2026. This is the planning loop the owner described: a feature planner, a task writer, a program that checks the plan, then a repair. The check is against the current code and against the Swipe Shop log (`proj-4c425a26763e13b9`, 199 calls, **$2.276**).

### What one planning pass does

1. **Feature planner**, one call per feature, `deepseek-v4-pro`, effort `max`. On Swipe Shop that was 9 features (Core, Auth, TestOps, Catalog, Engagement, Onboarding, Swipe-Deck, Matches, Checkout): 9 calls, **$0.369** (mean **$0.041**). Four in-feature patch repairs at effort `low` added **$0.015**.
2. **Task writer**, one call per task, same model, effort `high`. The first wave was 67 writes plus 15 patch repairs, **$1.159**. Mean successful write **$0.016**. About three quarters of those output tokens are reasoning, same shape as the Sunday run.
3. **Plan checker**, no model. `checkPlanCompleteness` in `packages/planner/src/graph-compiler/plan-completeness-gate.ts`. G1 a contract has no producing task. G2 a page or route has no task that writes its file. G3 a task is still a `LEAFGROUP`. G6 a capability has no task. G7 a risk or quality target names no task. G8 operations fields are empty. Those six stop the run. G4 (a missing dependency edge) and G5 (a check entry point, including a module check that expects a sentence) are warnings. The only G5 that triggers a repair is a bare name no task exports (`planning-plan-gate.ts:25-38`).
4. **Repair**, up to two times (`MAX_GATE_REPAIR_ATTEMPTS = 2` in `planning-gate-repair.ts:4`). The loop is `pipeline-orchestrator-execute.ts:695-710`.

The three example gaps map onto those rules as follows.

| Gap | Rule in the code | Does it send the feature back? |
| --- | --- | --- |
| The home page `/` has no task that builds it, filed under Auth | G2. The message is `page_route / has no task writing src/app/page.tsx` when the route's architecture node is Auth (`plan-completeness-gate.ts:196-205`). The owner-facing line is `the / page` (`planning-plan-gate.ts:289-293`). | Yes. Only the feature that owns that route. |
| `POST /api/deck/swipe` is not in the API list, filed under Deck | This is the feature-plan validator, not the completeness gate: `Check … calls …, which is not an owned or consumed endpoint` (`packages/planner/src/feature-plan/validate-plan.ts:256`). It runs inside step 1, on that feature's own call. | It asks that feature for a patch (effort `low`, up to two tries, `planning-feature-model.ts:351`). It does not start the other features again. |
| A Catalog check expects a sentence instead of a result | G5: `check … is a module check but expects a prose sentence` (`plan-completeness-gate.ts:237-238`). | No. That G5 is a warning. Catalog is not re-planned for it. |

### The repair does not send every feature back

`completenessOutcomeOf` (`planning-plan-gate.ts:335-354`) groups blocking failures by `featureId` and skips `phase0` and `phase0-foundation`. The orchestrator deletes only those ids from `completedFeatures`, plus any feature that owns a task the traceability compiler named (`offendingFeatureIds`, `planning-gate-repair.ts:56-66`). The next `planOnce` hits `cachedFeatureStillMatches` (`planning-stage-support.ts:456-459`) and logs `planning.feature.resumed_from_checkpoint` for everyone else. Those features make no feature-planner call.

The Swipe Shop log agrees. There is no `planning.gate_repair` line. Feature planner at `max` ran **9 times, once**. After the first pass stalled ("Planning is taking longer than expected") and, later, after `traceability_gate_failed`, both retries resumed all 9 features from the checkpoint. They did not pay for a second design of Auth, Catalog, and the rest.

What the retries did pay for is task writes. After the checkpoint resumes:

| When (UTC) | Task-author calls | $ | Why they ran |
| --- | ---: | ---: | --- |
| 9 Dec 21:41–22:45, first pass | 82 (67 high, 15 low) | 1.159 | The original task wave, plus patch repairs |
| 9 Dec 23:00–23:02 | 14 (8 high, 6 low) | 0.154 | Retry after the stall. Features were resumed. Tasks that had fallen back (`LEAFGROUP-`, `fetch failed`) were written again |
| 10 Dec 08:44–08:52 | 18 (9 high, 9 low) | 0.319 | Retry after the traceability failure. Same: features resumed, a handful of tasks rewritten, several `terminated` after a gateway retry |

Those two retries are **$0.473**, 21% of the $2.276, on top of a first pass that already included its own repairs. They are not a second copy of all 9 feature designs.

The failure that stopped Swipe Shop was the old traceability compiler, not G2: "Tasks lack a requirement: auth-session-cookie, auth-session-route, …" and "Leaf task auth-firebase-admin declares 5 responsibilities". Current code answers that without a model. `repairRequirementLinks` (`planning-gate-repair.ts:20-52`) attaches an existing requirement id before the task author runs, and `leafResponsibilities` (`planning-gate-repair.ts:87-88`) reports one responsibility, the task goal, however many behaviors the plan lists. The unit test is built from that Auth plan (`planning-gate-repair.test.ts:31-32`). A run on today's code should not re-plan the shop to fix those two messages.

### What a named feature still pays

When the gate does name a feature, the live path redesigns it. It does not patch it.

The gap list is stored on `gateRepairNotes` and appended only on the adapter path, as a second user message: "The last plan failed these checks. Fix each one" (`planning-feature-model.ts:250-252`). A real daemon uses sessions (`featureSessionFactory`, line 380: `if (sessionFactory !== undefined) return await runWithSession`). That path asks with `serializeForPrompt(originalInput)` only (lines 326-332). The previous plan and the gap list are not in the prompt. `fresh()` (lines 430-440) also closes any existing conversation for that feature, so the model cannot continue from the answer it already gave. The new call is `taskProfile: { kind: "planning", criticality: "critical" }`, and planning roles keep their own effort (`model-gateway.ts:1260-1266`), which for `featurePlanner` is `max` (`model-gateway.ts:2493`).

Then `authorTaskDetails` runs for every task (`planning-stage-run.ts:619-624`). A task whose packet hash is unchanged makes no call (`author.ts:177-185`). A replanned feature changes that hash, so every task of that feature is written again at effort `high`. A task in another feature is rewritten only when its packet changes, which happens if it lists the replanned task as upstream or downstream (`context-packet.ts:156-158`). The wave-architecture step that runs at the start of every `planOnce` is the deterministic JIT synthesizer (`feature-arch/project-state.ts:50`). It does not call the model.

Priced from the Swipe Shop means:

| Repair shape | Feature planner | Task writer | Together |
| --- | ---: | ---: | ---: |
| One feature, full redesign at `max`, then its tasks rewritten (about 7 of the 67 writes) | $0.041 | $0.11 | **about $0.15** |
| Three features with a gap (Auth, Deck, Catalog), same treatment | $0.123 | $0.33 | **about $0.45** |
| All 9 features sent back, which the current loop does not do | $0.369 | $1.060 | **$1.43**, almost the whole first planning pass ($1.54 of feature planner + task writer) |

A patch is the `low` calls already in the log: feature-planner patches averaged **$0.0038**, task-author patches in the first wave averaged **$0.0066**. Patching the one feature that owns the gap, and leaving the other features' tasks on disk, is about **$0.01** instead of **$0.15** for a full redesign of that feature, and instead of **$1.43** if every feature were sent back.

### The change that matches the cheaper repair

In `runWithSession` (`planning-feature-model.ts:318`), when `gateRepairNotes[featureId]` is non-empty, do not open a fresh session and do not send the original brief alone. Continue the feature's existing session with `session.repair`, and put two things in the instruction: the gap lines, and the current feature plan. Set the effort to `low` for that call (`patch_repair` already does this on the in-feature validator loop). In `authorTaskDetails`, skip every task whose feature was not in the offender list and whose packet hash is unchanged. That last skip already exists; the missing piece is not regenerating the feature plan from scratch, so the hash stays stable for every feature that had no gap.

Quality risk of patching instead of redesigning is low for a missing page task or a route that needs one added name. It is high if the gap means the feature's split is wrong and a patch would paper over it. The gate message should stay in the prompt either way, which it does not on the session path today.

## Other loops that respend

Same log, same question: where else does a small failure, or a check that could have been a patch, pay for a large model call again. Dollars are Swipe Shop (`$2.276` total). Task-author reasoning on the first wave is already F1 and is not repeated here.

### The task writer keeps going after the run has already failed

At 22:41:08 UTC the stage was failed with "Planning is taking longer than expected." In the next 10 minutes the log still records **27 task-author calls, $0.360**. Across the whole file, **59 of 114 task-author calls, $0.832**, are timestamped after that failure. $0.360 is the run that had already been declared dead. The other **$0.473** is the two later retries (23:02 and 08:47), which resumed all 9 features from the checkpoint and still rewrote tasks, because those tasks had not been stored.

`authorTaskDetails` is invoked without the run's abort signal (`planning-stage-run.ts:621-624`). The function accepts `signal` (`planning-feature-model.ts:568`) and the port only forwards it when it is passed (`planning-feature-model.ts:695`). `cancel()` aborts `planningAbort` (`planning-stage.ts:412-413`). The task-author calls never see that abort, so a stall or a stop does not stop the queue. Overlaps BUG-014.

**Fix:** pass `signal` into `authorTaskDetails`, and return before the next task when it is aborted. Do not start a task whose write scope or title contains `LEAFGROUP` (below); store nothing for it until the feature planner has split it.

**Saving:** **$0.36** on this run for the calls after the failure, and the **$0.47** retry only shrinks if the first wave's finished tasks are checkpointed before the stall. Quality risk: none.

### Placeholder tasks are sent to the model, then rejected

The feature planner can emit a task whose write scope is a file named `LEAFGROUP-009.ts`. The task author is then forbidden to write the string `LEAFGROUP-` (`packages/planner/src/task-author/validate.ts:14`) and forbidden to name any file outside that write scope (`validate.ts:22-28`). A real path fails the scope check. The placeholder string fails the phrase check. The call is discarded and a template is stored. The completeness gate then blocks the feature anyway: G3 fires when the title or write scope still contains `LEAFGROUP` (`plan-completeness-gate.ts:211-212`), and task author runs *before* that gate (`planning-stage-run.ts:619` versus the gate further down).

The owner's plan has this exact trio, and the log rejected them on every pass: `task-F-Engagement-LEAFGROUP-009`, `task-F-Onboarding-LEAFGROUP-010`, `task-F-Onboarding-LEAFGROUP-011` (also the fixture in `packages/planner/tests/graph-compiler/plan-completeness-gate.test.ts:56-61`). Each pass paid a task-author call that could not be accepted, and a later repair of that feature redesigns it at effort `max` (the previous section).

**Fix:** do not call the task author for a task whose id, title, or write scope contains `LEAFGROUP`. Fail that feature at G3 first, with the gap list, and patch rather than redesign. Give the feature planner a write scope that is a real path so a later author call can succeed.

**Saving:** the discarded calls on this log are the small `low` repairs matched to those three ids (about **$0.01 to $0.05** each, repeated on three runs). The larger cost is the feature redesign those failures trigger, about **$0.15** per feature from the table above. Quality risk: none. A placeholder task is not a plan.

### Every feature pays a second thinking pass for hidden checks

After the feature planner, `IndependentOracleAuthorSealer` (`packages/planner/src/feature-plan/independent-oracle-author-sealer.ts:45-74`) calls `oracle-author@1` for that feature. The call's profile is `kind: "planning"`, `criticality: "critical"`, so the effort is `max` (`task-model-policy.ts:115-121`). It is supposed to be independent of the task split, which is why it exists. On Swipe Shop that was 9 calls, **$0.070**, and **80,355 of 110,306 output tokens were reasoning** (73%). Three of them then needed a `low` patch because `requirement_ids` was not an array, the same schema miss as the Sunday run. One of the max calls ($0.017, F-TestOps) was followed by a template because the DPAPI key bridge did not start.

**Fix:** keep the separate call, and set its effort to `low` or `off`. It returns a list of checks, not the feature design. Fix the schema example so `requirement_ids` is always an array, which removes the patch.

**Saving:** most of **$0.070**. The reasoning alone is 80,355 × $0.60/1M = **$0.048**. Quality risk: low for turning thinking down on a checklist. High if the oracle is removed and the feature planner grades its own work.

### Same shape, small dollars

These match the pattern and are not worth a redesign by themselves.

- **Research** made 6 calls with one prefix hash and a 4.7% cache hit (`model.stage_tokens` for the stage: 32,912 input, 1,536 hit, **$0.005**). The shared brief was resent six times. One call, or a prefix that hits, is the same fix as F5.
- **Architecture repair** is already a patch (`buildRepairInstruction` asks for an RFC 6902 patch and the session keeps the draft). The first repair on this run still missed the cache: 43,212 input tokens, 0 hit, 610 output, **$0.030**. The second repair hit 43,136 of 43,645 and cost **$0.006**. Waiting for that prefix to persist, or sending only the patch instruction, is the difference.
- **Discovery critic** ran 5 times at effort `max`, **$0.024**, with 21,663 reasoning tokens. One critic at the end of discovery is enough. `discovery-controller-critic.ts:305` hard-codes `max`.

## Off-peak

**Official window, read 10 December 2026** from <https://api-docs.deepseek.com/quick_start/pricing> footnote (2), and the 16 August 2026 change log at <https://api-docs.deepseek.com/updates/>. Off-peak is half of peak for every component (cache hit, cache miss, output), both models. Peak is Monday–Friday 01:00–04:00 UTC and 06:00–10:00 UTC, excluding Chinese public holidays. Weekends and Chinese public holidays are off-peak all day. There is no separate reasoning discount.

For a machine in UTC+1 those peak windows are 02:00–05:00 and 07:00–11:00 local. An evening or weekend plan is already off-peak. This Sunday run was. Scheduling it into "the discount window" would have saved **$0**.

**What the code does today.** `isDeepSeekOffPeakUtc` (`task-model-policy.ts:260-267`) uses UTC hours and treats Saturday and Sunday as off-peak. It does not read the user's time zone, which is correct: the windows are defined in UTC. `estimateRecordedCostMicroUsd` halves the peak table outside those windows (`model-gateway.ts:614-617`). The comment at `model-gateway.ts:399` says holidays are ignored. There is no scheduler and no "plan now / plan off-peak" choice anywhere under `apps/daemon/src`.

**Accounting change.** Add a Chinese public-holiday list (or a yearly feed) to `isDeepSeekOffPeakUtc`, and treat those UTC dates as off-peak for the whole day. Until that exists, a weekday holiday is logged at the peak rate, twice what DeepSeek bills. This Sunday is not such a day. The December 2026 State Council holiday list was not checked.

**Optional schedule.** A setting on the plan action: "Plan now" versus "Plan in the next off-peak window (half price)". Show the next window in local time. Run the pipeline then, same models and same prompts. On a weekday inside 02:00–05:00 or 07:00–11:00 local, that is a 50% cut ($1.875 of this shape would be the peak twin, about $3.75, and waiting would return it to $1.88). Outside those hours the button should say the run is already at the low rate.

## Quick wins

These are the changes with the most dollars and the least quality risk. F1 and the task-author half of F3 overlap; pick one.

1. **F1.** `taskAuthor` reasoning effort `off`. About **$0.62** on this wave. Risk low. One pass of this project shape lands near **$0.65**, under $1, with architect and feature planner still on v4-pro at `max`.
2. **F2.** Do not author all 77 tasks after a missing key or a templated feature. About **$0.61** of the Sunday run was earlier rejected bursts. Risk none.
3. **Pass the abort signal into `authorTaskDetails`.** On Swipe Shop, **$0.36** of task-author calls landed after the stage had already failed, and **$0.47** more was a retry of tasks that were never stored. Risk none. Skip `LEAFGROUP` tasks so those calls are not made and then thrown away.
3. **F3, task author only**, if F1 is declined. Move `taskAuthor` to `deepseek-flash`. About **$0.72**. Risk low. Do not move architect or feature planner.
4. **Holiday list** in `isDeepSeekOffPeakUtc`. $0 on this run. Stops a 2× bookkeeping error on Chinese public holidays.
5. **F5.** Put the discovery instruction first and the new user text last. Under **$0.02**. Risk none. Worth doing while touching that prompt, not for the bill.

Leave feature-planner and architect effort at `max` until a side-by-side plan says otherwise (F4, high quality risk).

## Checked, and not a saving

**The whole architecture is not resent on every task.** The task-author parent snapshot is stack, conventions, and the error envelope (`planning-feature-model.ts:760-768`). The feature fork is primed once with that feature's contracts, entities, and rules (`author.ts:98-101`, `featurePart`). The task packet is the last message (`author.ts:104-114`). On the 61 real writes the uncached tail averages 3,349 tokens. At the pro off-peak miss rate that is about $0.13 of input for the whole wave, which is the task itself.

**Cache prefix for the task author is in the right order.** System preamble, then snapshot, then the role and schema guide, then history, then the task (`prompt-layout.ts:241-250`). 25 distinct prefix hashes across 77 calls match "one hash per feature, plus a new hash when a repair appends the previous answer". 8 calls had zero cache hits. Moving those to the median hit of the others is about **$0.02**. Parallelism is 4 (`runtime-limits.ts:24`, applied at `planning-stage-run.ts:618`). DeepSeek's cache takes seconds to persist, so the first wave of a feature can miss together. That is not where the $2 goes.

**`max_tokens` is not billed.** Planning ceiling is 64,000 and architecture is 96,000 (`task-model-policy.ts:70-72`). Mean task-author output is 5,318 tokens (8% of the ceiling). The largest architect output is 37,512 of 96,000. DeepSeek bills generated tokens. The provider default in thinking mode is 64K, or 128K at effort `max`, so these ceilings are at or under the provider default.

**Narrative prose was not a token cost on this day.** Fourteen `architecture.narrative.fallback` lines, seven sections twice (overview, flows, auth, data-model, api, payments), reason `Volatile text (13-digit epoch number) in stable prompt part: snapshot`. The guard threw before the call, so narrative spend is **$0**. That is BUG-022 as it ran on 6 December. Current code strips numeric time fields (`architecture-stage.ts:183`, `stableNarrativeFields`) and `assertStable` logs instead of throwing unless `strict` (`prompt-layout.ts:198-218`). The next run will pay for those sections. Data and API narratives are written to `docs/data-model.md` and `docs/api.md` (`render-reference-docs.ts:91-112`), and ARCHITECTURE.md links the flow prose to its topic file (`render-architecture-md.ts:40-41` and `:102-108`). They are not dropped on the floor in the current renderer.

**Stacked gateway retries.** Gateway delays are `[2000, 5000]` (`runtime-limits.ts:25`) inside `withNetworkRetry` delays `[2000, 6000, 12000]` (`network-retry.ts:1`). On this day neither retry log line appears. Cost **$0** here. The stack is still real for a dropped connection (BUG-017) and should stay capped, but it is not this bill.

**Discovery is 0.8% of the bill.** 25 calls, $0.015, most of them effort `off` (mean 278 output tokens, 0 reasoning). Three calls at `high` averaged 3,352 reasoning tokens and cost about $0.0025 each.

## Not checked

- **Swipe Shop profile databases.** The live `%LOCALAPPDATA%` logs still do not hold `proj-4c425a26763e13b9`. The usage rows used above are the copy at `run-logs-2026-12-10-2240\harnessd.jsonl` (199 calls, $2.276). That file has no per-call cache-hit field on every line, so the Sunday run remains the one used for the accounting check.
- **DeepSeek's own invoice.** The ledger is EF's estimate. It matches the official formula to the micro-USD. It was not compared to the DeepSeek dashboard.
- **Chinese public holidays in December 2026.** The code ignores them. This run was a Sunday, so the omission does not change it.
- **An earlier project, `proj-79be44318ea9e0ed`.** The prod jsonl has 159 usage lines totalling $1.584 (2–6 December), many without a cache field. A telemetry backup has 98 receipts totalling $1.166 on price table `2026.11-gateway`, including retired model names `deepseek-chat` and `deepseek-reasoner`. Those 20-call recomputes were not done. `EXTRA_MODEL_RATES` still carries rates for those retired names (`model-gateway.ts:423-440`); they are not on the current price page.
- **Whether `low` effort produces the same task JSON as `high`.** The `low` calls in this log are patch repairs with ~100 content tokens, so they are not a fair A/B. F1's quality note is LIKELY for that reason.
- **Narrative cost after the BUG-022 fix.** No `narrativeWriter` receipt exists. The next architecture run will add those calls; this ledger cannot price them.
- **Build-phase (worker) tokens.** This audit is the plan path. The measured project did not get past `traceability_gate_failed`, so there is no coding-wave bill here.
