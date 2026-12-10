# Planning quality: how to get from 3/10 to 10/10

Date: 2026-12-10. Status: plan only. No code was changed.

Reviewed: the plan files EF created for "Swipe Shop" (`proj-4c425a26763e13b9`) in
`C:\Users\Ayush\Documents\Default Project`, traced back to the generator code in this repo.

Contents: 1 verdict · 2 what 10/10 means · 3 what a 10/10 `ARCHITECTURE.md` looks like ·
4 causes · 5 the one-pass fix · 6 every other file at 10/10 · 7 the current project ·
8 brief to paste to an agent · 9 not checked.

## 1. Verdict

**Today: 3 out of 10. Do not press Start build on this plan.**

Planning ran to the end (71 tasks) but is not complete, and the build has not started.

Good parts, to keep:

- Core tasks 009–020: exact signatures, edge cases, named tests.
- API contracts: route, producer, request, response, error table.
- A 9-row risk table with impact, mitigation and owner.
- 7 state machines, 3 user flows with failure cases, a full environment variable list.
- Sound decisions: price hidden until the match, only the signed webhook marks an order paid,
  money stored as integer minor units.

Bad parts: wrong purpose, missing features, files that Next.js would not serve, tests that cannot
run, constraints lost between `ARCHITECTURE.md` and `schema.sql`, and an unreadable top half.

Correction to the first version of this review: it said there were no risks. There is a risk table
(near line 1178). It also blamed missing `UNIQUE` keys on the architect model. The model declared
them; the SQL writer drops them (cause C6).

## 1a. Everything behind the 3/10: what is missing or wrong

The 3 is a judgement, not a calculation. This list is its basis. "Fix" points to a step in section 5.

### Your brief, line by line

| You asked for | In the plan | What is missing |
| --- | --- | --- |
| Sign up and log in | Partial | Auth routes and a provider component; no sign-in page |
| Onboarding: city, likes and dislikes, budget | **Missing** | Only placeholder tasks; no screen and nothing saves the answers |
| Products by city | Covered | In the deck query and seed data |
| Swipe cards: photos, title, use case, specs, hidden price | Partial | Components exist; no page shows them |
| Budget check on right swipe | Covered | The "over budget" message has two clashing rules |
| Liked tab that reveals the price | Partial | Reveal exists; no call that lists your liked items |
| Buy Now with payment | Partial | Logic exists; not placed where Next.js can serve it |
| 20 mock products | Covered | Task 042 |
| Next.js, Tailwind, Stripe | **Missing** | No task creates a Next.js app |

### Missing pieces

| # | Missing | Fix |
| --- | --- | --- |
| M1 | Onboarding screen | B2, C-1 |
| M2 | `PUT /api/profile` (save city, budget, likes) | B1, C-1 |
| M3 | `POST /api/waitlist` (join the city waitlist) | B1, C-1 |
| M4 | Working notifications: retry, dead-letter, unsubscribe (one placeholder task only) | C-1 |
| M5 | `GET /api/matches` (list for the Liked tab) | B2, D2 |
| M6 | Served routes for `/api/cities` and `/api/categories` (only contract files) | B5, C-5 |
| M7 | Served routes for checkout and the Stripe webhook (plain modules only) | B5, C-5 |
| M8 | Next.js app: layout, pages, config | C-5 |
| M9 | Sign-in page | C-5, D1 |
| M10 | Navigation between Deck, Liked and Orders | D1 |
| M11 | Saved "Passed" list and re-deal (today it lives only in screen memory and is lost on reload) | D1, D2 |
| M12 | Refunds (you chose partial refunds; no task) | B2 |
| M13 | Delete-my-account, and the job that purges it after 30 days (only a policy constant) | B2 |
| M14 | One shared rate limiter for edge and app (only some tasks mention limits) | B2, D1 |
| M15 | Screens for the Catalog Admin and Support Agent roles that were declared | D1, or remove the roles |

### Missing safety

| # | Missing | Fix |
| --- | --- | --- |
| S1 | Unique keys in `schema.sql` (none at all): double orders, double swipes and duplicate users are possible | A1 |
| S2 | `CHECK` on status values | A1 |
| S3 | Saved record of processed Stripe events. Task 015 keeps them in memory, so a restart forgets them and an order could be fulfilled twice | D2, B7 |
| S4 | Correct dependencies between tasks | B4 |
| S5 | Journey tests that run (9 of 9 do not) | C-6, B6 |
| S6 | Load or speed test | D1, B7 |

### Missing from the documents

| # | Missing | Fix |
| --- | --- | --- |
| D-1 | Plain statement of the product and the problem | D1, A3 |
| D-2 | Not-in-scope list | D1 |
| D-3 | Quality targets with numbers | D1 |
| D-4 | Screen list with states and calls | D1 |
| D-5 | Deployment, logging, backup and rollback description | D1 |
| D-6 | Open questions | D1 |
| D-7 | Real state diagram file (`state-machine.mmd` is a stub) | A7 |
| D-8 | Time estimate | A6 |
| D-9 | Meaning of six answers saved as "Choice 1" | C-3 |

### Present but wrong (these cost points too)

| # | Wrong | Fix |
| --- | --- | --- |
| W1 | About 11 tasks and 4 tables for a test-migration tool, plus its two environment variables | C-2 |
| W2 | "Purpose" is the test migration; "Audience" is the privacy answer | C-2, A2 |
| W3 | Test-migration roles written into shop requirements (for example in `LEAFGROUP-011`) | C-2 |
| W4 | Three placeholder tasks with generated names | C-1, B3 |
| W5 | Clashes: subscriptions vs one-time checkout; "no third parties" vs Firebase and Stripe; two over-budget rules | C-4 |
| W6 | Tables defined twice (`db/schema.sql` and per-feature migrations) | C-5 |
| W7 | `master-plan.md` calls existing tasks "projected" | A6 |
| W8 | Internal ids and question text in prose; 553 KB task file | A3, A4, A5 |

## 2. What 10/10 means

10/10 is ten checks, one point each. All must be machine-checkable where possible, so a plan cannot
score itself well by writing confident prose.

| # | Check | Today | Pass rule | How it is checked |
| --- | --- | --- | --- | --- |
| 1 | Clear idea | Fail | First 40 lines give problem, users, main journeys, in scope, not in scope | Required sections exist and are not empty; reviewer pass |
| 2 | Complete | Fail | Every brief feature and chosen capability has a screen or contract, and a task | Gate |
| 3 | Consistent | Fail | No two decisions clash; `ARCHITECTURE.md`, `schema.sql` and tasks agree | Contradiction check + generator test |
| 4 | Buildable | Fail | Every path works in the chosen framework; every dependency is listed | Gate |
| 5 | Safe data | Partial | Every declared unique key and status list is in the SQL, and the SQL loads | Load into in-memory SQLite in a test |
| 6 | Full API | Partial | Every screen has the calls it needs; each has request, response, errors, auth | Gate |
| 7 | Quality targets | Fail | Numbers for speed, load, security, backup; each has a test or task | Schema + gate |
| 8 | Risks and operations | Partial | Every mitigation has a task; deploy, logs, rollback are written | Gate |
| 9 | Real tests | Fail | Every check runs today and fails on an assertion | Dry-run in the gate |
| 10 | Readable | Fail | Plain sentences, no internal ids in prose, no file over about 500 lines | Lint on the output |

Honest limit: these checks prove structure, completeness and consistency. They cannot prove a design
is wise. For that, add one review pass by a second model (section 5, step D3) and your approval.

## 3. What a 10/10 `ARCHITECTURE.md` looks like

Order, top to bottom. Items marked **new** do not exist in the generator today.

1. Product in five lines: what it is, who it is for, the problem (**new**).
2. Main journeys, numbered steps with failure cases (exists, move up, rewrite in plain words).
3. In scope, and not in scope (**new**).
4. Quality targets with numbers (**new**).
5. System picture: one diagram and one paragraph per part (diagram exists).
6. Screens: route, purpose, states, calls it makes (**new**).
7. API: one table of all routes, then details per route (details exist).
8. Data: tables, keys, state machines (exist).
9. Security and privacy (partly exists).
10. Operations: environments, deploy, logs, backup, rollback (**new**).
11. Risks (exists). Open questions (**new**).
12. Stack, folder layout, conventions, environment variables (exist).

Example of the opening for this project. The numbers are suggestions for you to confirm:

```markdown
# Swipe Shop — system architecture

## What it is
A web shop where you swipe through products one card at a time. The price is hidden while you
swipe. Swipe right on something within your budget and it moves to "Liked", where you see the
price and can buy it. For shoppers who have a budget and want picks for their city.

## Main journeys
1. First visit: sign in → set city, budget, likes → first card → first price reveal.
2. Buy: Liked tab → Buy Now → Stripe page → order marked paid by webhook → receipt.
3. Nothing left: filters loosen (price, then category) → or join the city waitlist.

## Not in this version
Seller accounts, stock counts, a shopping cart, shipping tracking.

## Quality targets
| Target | Value | Proved by |
| --- | --- | --- |
| Next card appears | under 300 ms for 95% of swipes | load test task |
| Shoppers at once | 200 | load test task |
| Price before match | never in any response or log | contract test |
| Double charge | impossible | unique key + processed-events table |
| Data loss after a failure | at most 24 hours | daily backup + restore drill |
```

## 4. Causes found in the code

"Confirmed" means checked in code or logs.

| Id | Cause | Where |
| --- | --- | --- |
| C1 | Turn 1 was "Read docs/handoff/11-tests-finish-parallel.md … execute it". It became the product purpose; the shop brief came later and never replaced it. So about 11 tasks and 4 tables build a test-migration tool. Confirmed | discovery decisions `D-product-purpose` |
| C2 | The planner returned a wrong shape for F-Onboarding and F-Engagement. After 2 repairs EF silently used stand-in tasks (`LEAFGROUP-*.ts`) with no contracts. So nothing serves `PUT /api/profile` or `POST /api/waitlist`. Confirmed in `logs/failures` | `apps/daemon/src/pipeline/planning-feature-model.ts` (fallback near line 155) |
| C3 | The gate counts requirements, tasks and checks, not contracts. Confirmed | `packages/planner/src/graph-compiler/traceability-sql-gate.ts` |
| C4 | Journey tests only run `.ts`/`.js` files; URL and screen entry points exit 1. All 9 do. Confirmed by running them | `packages/planner/src/feature-plan/journey-script.ts` |
| C5 | Six answers are stored as "Choice 1": a label that looks like an internal key is replaced, and the replacement is saved. The pattern also matches "e.g." and "Next.js". Confirmed | `packages/discovery/src/selector/plain-english.ts:83`, `batch-builder.ts:74` |
| C6 | The SQL writer ignores `uniqueTogether`, declared `indexes` (including unique ones) and state machine states. `ARCHITECTURE.md` lists unique indexes on 9 tables and 5 "unique together"; `schema.sql` has no unique key and no `CHECK`. Confirmed | `packages/planner/src/views-export/gold-plans/render-schema-sql.ts` (about lines 84–118) |
| C7 | Phase 0 is a fixed list with `src/server.ts` as the entry. It looks at project kind, not the chosen stack. Confirmed | `packages/planner/src/master-plan/phase0-catalog.ts` |
| C8 | Audience lookup `/audience\|target[._-]?user\|persona/i` matches "**persona**l-data class". Confirmed | `render-architecture-md.ts` (`overviewParagraph`) and `narrative-writer.ts` (`deriveSection`) |
| C9 | The overview and topic documents are built by joining rows into sentences. Confirmed | `narrative-writer.ts` `deriveNarrative` |
| C10 | The architect's answer has no field for problem, non-goals, quality targets, screens or operations, and extra keys are rejected. Confirmed | `system-arch/synthesizer.ts` (`SYSTEM_ARCHITECT_SCHEMA_GUIDE`), `architect-schema.ts` |
| C11 | `master-plan.md` prints "projected" for waves 2+ even when the tasks exist. Confirmed | `render-master-plan-md.ts` (around line 34) |
| C12 | Many tasks say `Depends On: none` although they use other features' code. Confirmed in output; the exact place to fix is where `planning-stage-run.ts` builds the graph | `apps/daemon/src/pipeline/planning-stage-run.ts` |

Not caught by anything: "Stripe Subscriptions" billing vs one-time checkout; "no third parties" vs
Firebase and Stripe; "Over budget by $X" vs "no number" (task 056 still quotes the old rule);
partial refunds chosen but no task; the risk table asks for a processed-events table that no entity
declares.

## 5. The one-pass fix

One agent can do all of this in one run, in this order, without stopping between steps. Each step
ends with its test passing. Only the last step costs model money.

The key trick: the plan documents are built from the project database without any model. Copy this
project's `state.db`, load its nodes in a test, and re-render. That gives free, repeatable feedback
for steps A and B, and the current bad output is the "before" case.

### Step A — fix the writers (no model needed)

| Step | Change | File | Done when |
| --- | --- | --- | --- |
| A1 | Write unique indexes, `uniqueTogether`, declared indexes, and `CHECK` from state machine states | `render-schema-sql.ts` | SQL loads; duplicate `(email, city_id)` and a bad status are rejected |
| A2 | Look up purpose and audience by exact decision id | `render-architecture-md.ts`, `narrative-writer.ts` | "Audience" shows shoppers |
| A3 | New section order of section 3; one route table; no `_[cites: …]_` in prose (move to an appendix) | `render-architecture-md.ts`, `render-topic-docs.ts` | Snapshot test; no `contract:`/`entity:` in body text |
| A4 | `DECISIONS.md` grouped by topic: question, answer, why, replaced by. Drop name-only rows | `gold-plans/assemble.ts`, `gold-plans/index.ts` | No `endpoint.`, `state.`, `transition.` rows |
| A5 | One file per task in `tasks/`, plus a short index; repeated rules stated once | `render-implementation-tasks-md.ts`, `index.ts` | No file over about 500 lines |
| A6 | Real task ranges, real critical path, money in currency, time or "not estimated" | `render-master-plan-md.ts` | No "projected" for a wave that has tasks |
| A7 | Skip empty diagrams and duplicate topic files | `mermaid.ts`, `render-topic-docs.ts` | No stub `state-machine.mmd` |

Check what reads `IMPLEMENTATION_TASKS.md` before A5, and keep an index with that name.

### Step B — make the gate refuse bad plans (no model needed)

The gate must fail with a plain list when:

1. A contract has no producing task (C3).
2. A brief feature, screen, endpoint or chosen capability has no task.
3. A task title, path or check contains `LEAFGROUP-` (C2).
4. A task uses a contract or table and does not depend on its producer (C12). Better: add these
   dependencies automatically, then fail only on cycles.
5. A route file is outside the framework's route folder.
6. A check cannot be run by its runner, or its expected value is a sentence (C4).
7. A risk mitigation or quality target has no task or test.
8. A declared unique key or status list is missing from the SQL.

Done when: this project's current graph fails and names profile, waitlist, the journeys and the
route folders.

### Step C — fix how the plan is made (fake models in tests)

| Step | Change | File | Done when |
| --- | --- | --- | --- |
| C-1 | Repair turn quotes the exact error and expected type; accept a null `export_name`; after repairs fail, stop with Retry for that feature. Never use stand-in tasks in a real run | `planning-feature-model.ts`, `planning-stage-run.ts` | The two logged bad answers end in a retryable stop |
| C-2 | Use the product description as the brief, not an instruction; a later full brief replaces it and retires its questions; show "this is the product I am planning" for you to confirm | discovery `session-manager.ts`, `opening-review.ts` | Turns 1 and 2 of this project give the shop |
| C-3 | Save the option's real text; narrow the key pattern | `plain-english.ts`, `batch-builder.ts` | No value matches `^Choice \d+$`; "Next.js" survives |
| C-4 | Check settled answers for clashes and ask before planning; remove replaced text everywhere | `spec-expansion-contradictions.ts` | The three clashes in section 4 are raised |
| C-5 | Choose Phase 0 by stack. Next.js: `src/app/layout.tsx`, pages, config; contracts at `src/app/api/**/route.ts`; screens at `page.tsx`; one schema source | `phase0-catalog.ts`, `phase0-recipe-generator.ts`, feature path rules | Gate rule B5 passes |
| C-6 | Journeys: URL and screen entries run with HTTP or Playwright, modules with Node | `journey-script.ts` | Journeys fail on an assertion before the build |

### Step D — ask for the missing content

D1. Add these fields to the architect answer: `problem`, `users`, `non_goals`, `quality_targets`
(name, number, how proved), `screens` (route, purpose, states, calls), `operations`,
`open_questions`. Each needs all of: schema guide, parser, persistence, `assemble.ts`, renderer.
Files: `synthesizer.ts`, `architect-schema.ts`, `persist-skeleton.ts`, `types.ts`, `assemble.ts`.

D2. Add these rules to the architect prompt:

- Every list screen has a list endpoint.
- Every write that must happen once has a unique key or processed-events table.
- Every quality target and risk mitigation names how it is proved.
- State only what a decision supports; put the rest under open questions.

D3. Add one review pass before the plan is offered: a second model gets the brief, the plan and the
ten checks, and returns only blockers with the file and line. Repair, then run the gate again.
Limit it to 2 rounds, then show you what is left.

### Step E — one real run (costs money, ask first)

New folder, only the shop brief. Score it with the ten checks. Anything below 10 goes back to the
step that owns that check. This project had spent $2.27 in total; expect about that size, as a rough
guess only.

## 6. Every other file at 10/10

| File | 10/10 means |
| --- | --- |
| `ARCHITECTURE.md` | Section 3, readable by someone who never saw the chat |
| `schema.sql` | Loads; every key, status list and foreign key from the architecture; one source only |
| `DECISIONS.md` | By topic, real answers, no clashes, history of what was replaced |
| `tasks/NNN-*.md` | Goal, files, dependencies, contract, steps, edge cases, tests, definition of done |
| `master-plan.md` | Waves match tasks, real dependencies and critical path, cost, time |
| `docs/*.md` | Only topics that add something to the architecture; no copies |
| `diagrams/*.mmd` | Parse, are not stubs, match the tables and routes |
| `features/*` | Short summary and links; no second copy of the tasks |
| journey tests | Run now, fail for the right reason, pass only when the journey works |

## 7. The current project

Do not repair its files by hand: the wrong brief is inside the decisions they are generated from.
Use it as the "before" test case for steps A and B, then plan again in a new folder (step E).

## 8. Brief to paste to an agent

**The detailed build spec is [16-planning-10of10-build-spec.md](16-planning-10of10-build-spec.md).**
Give the agent that file; its last section has the text to paste. The short version below is kept
for reference only.

```text
Read docs/handoff/15-planning-quality-fix-plan.md and implement steps A, B, C and D in order,
without stopping between steps.
- Repo C:\Users\Ayush\Desktop\ef harness\ef-harness, branch main. Work is uncommitted.
  No git writes. Back up first (git diff, and the list of untracked files).
- Windows 11, non-admin shell. No new dependencies. Never print keys.
- Put new tests in new files; run per file: npx vitest run <file>. Use fake models.
- For A and B, test against a COPY of the Swipe Shop state.db. Never write the original.
- Do not run a real model or step E without my yes.
- At the end, report each of the ten checks as pass or fail with the evidence.
```

## 9. Not checked

- `ARCHITECTURE.md` and `IMPLEMENTATION_TASKS.md` were read by section and with scripts, not line
  by line. `.harness/views` was sampled.
- C12 and the discovery changes (C-2, C-4) need a closer read of the code before editing.
- Which label text produced each "Choice 1" is not stored.
- No new planning run was made, so no step here has been tried yet.
