# Token and cost audit

Read 10 December 2026. No source files were changed. No model API was called. Prices are from DeepSeek's Models & Pricing page, fetched that day: <https://api-docs.deepseek.com/quick_start/pricing>. Reasoning and cache rules are from <https://api-docs.deepseek.com/api/create-chat-completion/> and <https://api-docs.deepseek.com/guides/kv_cache>.

## Verdict

A measured medium swipe-shop plan cost **$1.875** on Sunday 6 December 2026 (143 DeepSeek calls, all inside the off-peak window). One clean pass of the same calls, still on `deepseek-v4-pro` with thinking left on, is about **$1.26**. That is already under the $2–3 the owner remembers, and off-peak pricing is already in the number: the same tokens at peak would be about **$3.75**. The remaining gap to under $1 is the task-author wave. Those 77 calls cost **$1.016** by themselves, because they run on `deepseek-v4-pro` with thinking on, and **76% of their output tokens are reasoning**. Turning thinking off for that role, and keeping the strong model for architecture and feature planning, brings one pass to about **$0.65**. Moving only the task author to `deepseek-flash` brings one pass to about **$0.54**. Against the measured $1.875, that is **$1.22–$1.34 less (65–71%)**. Against the $1.26 one-pass bill, it is **$0.61–$0.72 less (48–57%)**.

The named Swipe Shop project `proj-4c425a26763e13b9` has no surviving usage rows (see Not checked). The $2.27 figure in `docs/handoff/15-planning-quality-fix-plan.md` was not recomputed. The ledger below is `proj-c07d2b4023561da4` ("shoping tinder", Desktop `\tinder`): same product shape, 77 task-author calls, full token splits, price table `2026.12-deepseek-offpeak`.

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

## Off-peak

**Official window, read 10 December 2026** from <https://api-docs.deepseek.com/quick_start/pricing> footnote (2), and the 16 August 2026 change log at <https://api-docs.deepseek.com/updates/>. Off-peak is half of peak for every component (cache hit, cache miss, output), both models. Peak is Monday–Friday 01:00–04:00 UTC and 06:00–10:00 UTC, excluding Chinese public holidays. Weekends and Chinese public holidays are off-peak all day. There is no separate reasoning discount.

For a machine in UTC+1 those peak windows are 02:00–05:00 and 07:00–11:00 local. An evening or weekend plan is already off-peak. This Sunday run was. Scheduling it into "the discount window" would have saved **$0**.

**What the code does today.** `isDeepSeekOffPeakUtc` (`task-model-policy.ts:260-267`) uses UTC hours and treats Saturday and Sunday as off-peak. It does not read the user's time zone, which is correct: the windows are defined in UTC. `estimateRecordedCostMicroUsd` halves the peak table outside those windows (`model-gateway.ts:614-617`). The comment at `model-gateway.ts:399` says holidays are ignored. There is no scheduler and no "plan now / plan off-peak" choice anywhere under `apps/daemon/src`.

**Accounting change.** Add a Chinese public-holiday list (or a yearly feed) to `isDeepSeekOffPeakUtc`, and treat those UTC dates as off-peak for the whole day. Until that exists, a weekday holiday is logged at the peak rate, twice what DeepSeek bills. This Sunday is not such a day. The December 2026 State Council holiday list was not checked.

**Optional schedule.** A setting on the plan action: "Plan now" versus "Plan in the next off-peak window (half price)". Show the next window in local time. Run the pipeline then, same models and same prompts. On a weekday inside 02:00–05:00 or 07:00–11:00 local, that is a 50% cut ($1.875 of this shape would be the peak twin, about $3.75, and waiting would return it to $1.88). Outside those hours the button should say the run is already at the low rate.

## Quick wins

These are the changes with the most dollars and the least quality risk. F1 and the task-author half of F3 overlap; pick one.

1. **F1.** `taskAuthor` reasoning effort `off`. About **$0.62** on this wave. Risk low. One pass of this project shape lands near **$0.65**, under $1, with architect and feature planner still on v4-pro at `max`.
2. **F2.** Do not author all 77 tasks after a missing key or a templated feature. About **$0.61** of this day was earlier rejected bursts, and the final $1.16 wave still failed the gate after the F-Deck key fallback. Risk none.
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

- **`proj-4c425a26763e13b9` (Swipe Shop) usage rows.** `%LOCALAPPDATA%\EFHarness-dev\logs\harnessd.jsonl` is two lines from 9 December 2026, 20:49 UTC (listening, then the sandbox probe). No `model call usage recorded`. The dev profile's `global.db` has no projects. The prod log and prod `global.db` contain `proj-c07d2b4023561da4` and `proj-79be44318ea9e0ed` only. Plan files for the shop sit in `Documents\Default Project` (features written 9 December, 23:10–23:31 local) with no `telemetry.db`. The $2.27 in the handoff note was not recomputed.
- **DeepSeek's own invoice.** The ledger is EF's estimate. It matches the official formula to the micro-USD. It was not compared to the DeepSeek dashboard.
- **Chinese public holidays in December 2026.** The code ignores them. This run was a Sunday, so the omission does not change it.
- **An earlier project, `proj-79be44318ea9e0ed`.** The prod jsonl has 159 usage lines totalling $1.584 (2–6 December), many without a cache field. A telemetry backup has 98 receipts totalling $1.166 on price table `2026.11-gateway`, including retired model names `deepseek-chat` and `deepseek-reasoner`. Those 20-call recomputes were not done. `EXTRA_MODEL_RATES` still carries rates for those retired names (`model-gateway.ts:423-440`); they are not on the current price page.
- **Whether `low` effort produces the same task JSON as `high`.** The `low` calls in this log are patch repairs with ~100 content tokens, so they are not a fair A/B. F1's quality note is LIKELY for that reason.
- **Narrative cost after the BUG-022 fix.** No `narrativeWriter` receipt exists. The next architecture run will add those calls; this ledger cannot price them.
- **Build-phase (worker) tokens.** This audit is the plan path. The measured project did not get past `traceability_gate_failed`, so there is no coding-wave bill here.
