# Prompt: token and cost efficiency audit of EF Harness planning

Paste everything below the line into the agent.

---

You are auditing EF Harness for wasted model tokens and wrong cost accounting. This is a **read-only audit**: change no source file, make no git writes, make **no real model/API calls**. Write one report file: `docs/handoff/19-token-cost-audit-report.md`.

## Context

- Repo: `C:\Users\Ayush\Desktop\ef harness\ef-harness` (Windows 11, path has a space, quote it). It is a pnpm monorepo. The backend daemon is `apps/daemon`, the OpenCode plugin is `apps/opencode-plugin`, and the shared packages are in `packages/*`, especially `planner`, `discovery`, `spec-expansion`, `research-engine`, `providers`, `governor`.
- The product takes a one-paragraph app idea, then:
  1. runs a discovery interview (questions and answers);
  2. runs four pipeline stages: spec expansion, research, architecture, planning (feature planner, task author, oracle author, gate/repair loops);
  3. writes plan files (`ARCHITECTURE.md`, `schema.sql`, `tasks/*.md`, …).
- The provider is the **DeepSeek API**. A full run for a medium app (about 70 tasks) costs **$2–3**. The owner believes the same result should cost **under $1** if done efficiently, for example by giving all instructions to DeepSeek's own official harness. Your job is to find out where the difference goes, with numbers.
- Two suspicions to confirm or reject with evidence:
  1. **Off-peak pricing is ignored.** DeepSeek has discounted off-peak hours. Look up the CURRENT official DeepSeek pricing page: windows (UTC), discount per model, cache-hit vs cache-miss input price, output price, and reasoning-token billing. Then check whether EF's cost calculation knows about the time window and the user's time zone, and whether it schedules or batches work to use it.
  2. **Tokens are wasted.** Look for repeated context, retries, unused outputs, oversized prompts, reasoning effort set too high, and broken prompt caching.
- A separate fix wave (2026-12-10) has just changed planning code. Read `docs/EF_HARNESS_BUG_REVIEW.md` BUG-017, BUG-012, BUG-022, BUG-033 and `docs/handoff/17-fix-wave-agent-rules.md` section 2. Audit the code as it is now, and note where a finding overlaps those bugs.

## Evidence sources (read-only)

- Logs: copy `%LOCALAPPDATA%\EFHarness-dev\logs\harnessd.jsonl` (and `logs/failures/*.json`) to a temp folder first; never write inside `%LOCALAPPDATA%\EFHarness-dev`. Lines containing `model call usage recorded` carry role, input/output/reasoning/cached tokens and `costMicroUsd` per call. A run around Dec 9–10 for project `proj-4c425a26763e13b9` (Swipe Shop) cost about $2.27.
- Code: `apps/daemon/src/models/model-gateway.ts`, `models/prompt-layout.ts`, `models/prompt-serialize.ts`, role/model defaults (grep `reasoningEffort`, `taskAuthor`, `featurePlanner`, `oracleAuthor`, `architect`), `pipeline/*` (architecture-stage, planning-stage-run, planning-feature-model, network-retry, planning-gate-repair), `packages/planner/src/system-arch/synthesizer.ts`, narrative-writer, task-author, `packages/discovery/**` (opening review, rubric, batch-resolve, clarify, critic), `packages/providers/**` (DeepSeek adapter, pricing tables), `packages/governor/**` (budgets, cost).

## What to measure

1. **Cost table per run** from the logs: for each role, the number of calls, total input (cache hit / miss), output, reasoning tokens, $ and % of the run. Find the top 10 most expensive individual calls and say what each was for.
2. **Cost accounting correctness**: recompute the $ of 20 logged calls by hand from the official price sheet, with off-peak applied when the timestamp falls in the window, and compare with `costMicroUsd`. Report the error. Check that cache-hit input tokens are priced at the cache-hit rate, and that reasoning tokens are billed as output.
3. **Prompt caching**: DeepSeek caches by an identical prompt prefix. For each role, is the stable part (system prompt, schema guide, shared project facts) byte-identical and FIRST across calls, with the volatile part (the current feature or task) last? Find anything that breaks the prefix (timestamps, ids, ordering of maps or JSON keys, per-call nonces) and measure the cache-hit ratio per role from the logs.
4. **Repeated context**: does each of the ~70 task-author calls resend the whole architecture or plan? Estimate the tokens per call that are not needed for that task.
5. **Retries and repairs**: stacked retries (gateway retries × network retries × schema repairs × gate repairs). Count calls in the logs that were retries or repairs, and their $. Find failure causes that are avoidable, such as schema drift or validators that reject valid answers.
6. **Reasoning effort**: the effort per role. Which roles produce structured JSON that does not benefit from high reasoning? Estimate the saving per role.
7. **Unused output**: model calls whose result is discarded, overwritten, replaced by a template, or never read. Examples: narrative sections not printed; the `data` and `api` narratives dropped from `ARCHITECTURE.md`; discovery calls whose result is thrown away; duplicate critic passes.
8. **Discovery**: model calls per user turn, and whether the whole transcript is resent every turn.
9. **Output size**: `max_tokens` per role versus the size actually used, and verbose JSON fields nobody reads.
10. **Parallelism and timing**: whether anything could be batched into fewer calls, and whether off-peak scheduling is possible (for example, offering "plan now" vs "plan in the off-peak window at −50%").

## Output: `docs/handoff/19-token-cost-audit-report.md`

1. A one-paragraph verdict: what a run costs today, what it should cost, and the gap in $ and %.
2. The cost table from step 1, and the accounting-error table from step 2.
3. Findings, ranked by $ saved per run. Each finding has:
   - id;
   - file:line;
   - evidence (a log numbers or code quote);
   - estimated saving in $ and %;
   - the exact fix (what to change, in which file);
   - the risk to plan quality (none, low or high);
   - confidence (CONFIRMED or LIKELY).
4. Off-peak: the current official windows and discounts, with the source URL and the date read; what the code does today; the exact change needed for correct accounting and for an optional off-peak schedule.
5. A list of quick wins: the changes that save the most for the least risk.
6. Not checked: anything you could not verify.

## Rules

- Every number comes from the logs or a calculation you show. Never guess a price: cite the official page.
- Never reduce plan quality to save money without saying so. A finding that saves $ but risks quality is marked as such.
- Do not print keys or vault contents.
- Use targeted reads (Grep first, then Read with offset/limit), and don't read huge files whole.
