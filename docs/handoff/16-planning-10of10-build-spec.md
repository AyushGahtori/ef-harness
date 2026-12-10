# Build spec: make EF produce 10/10 plans

For the agent who implements the fix. Written 2026-12-10. No code has been changed yet.

Background is in [15-planning-quality-fix-plan.md](15-planning-quality-fix-plan.md): section 1a is
the full list of what is missing, section 3 is the target `ARCHITECTURE.md`, section 4 the causes.

Paths below are inside `C:\Users\Ayush\Desktop\ef harness\ef-harness`. Line numbers are approximate.
Each work package says **Read first** where the code was not fully read when this was written.

## 0. Rules

- Branch `main`; the work there is uncommitted. **No git writes** (no checkout, restore, reset,
  stash, commit). Back up first: `git diff > $env:TEMP\ef-before.patch` and
  `git ls-files --others --exclude-standard > $env:TEMP\ef-untracked.txt`.
- Windows 11, PowerShell 5.1, **non-admin** shell. No new dependencies. Never print keys or the
  vault.
- New tests go in new files. Run one file: `npx vitest run <file>`. Type check: `npm run typecheck`.
- Use fake models. Ask the owner before any real model call.
- Never write to `%LOCALAPPDATA%\EFHarness-dev`. Copy what you need.
- After daemon changes, the running `harnessd` must be restarted to load them. Kill only EF dev
  processes, by pid, after checking the command line.
- If an existing test asserts the old bad behaviour, change it and say so in your report.

## 1. First: build a free feedback loop

The plan documents are made without a model, so you can re-render the bad project as often as you
like.

1. Copy `%LOCALAPPDATA%\EFHarness-dev\projects\proj-4c425a26763e13b9\` to a temp folder. Copy
   `C:\Users\Ayush\Documents\Default Project\.ef-harness\plans\features\*.json` too.
2. Write a script that builds a `GoldPlanInput` and calls `renderGoldPlanPack(outDir, input)`.
   Copy how `apps/daemon/src/pipeline/planning-plan-views.ts` (about lines 95–195) builds it:
   - `nodes`: `SELECT ... FROM nodes WHERE status IN ('draft','active')`, with `fields` parsed.
   - `draft`: its `readCheckpointDraft(<db folder>)`.
   - `featurePlans`: the copied JSON files.
   - `tasks`: `{id,title,level,writeScope,featureId,band,dependsOn}` from the `task` nodes
     (**Read first** to confirm the field names).
   - `masterPlan`: the newest master plan record (`plan` nodes).
3. Render once before any change and keep the output as "before".

## 2. Work packages

Do them in this order. Finish each with its tests green.

### WP1. `schema.sql` keeps every constraint

File: `packages/planner/src/views-export/gold-plans/render-schema-sql.ts`, `renderSchemaSql`.

`GoldEntity` already has `indexes`, `uniqueTogether` and `stateMachine`, and `assemble.ts`
(`entityFrom`) already fills them. Only the renderer ignores them.

1. In the column loop, when there is no `enum`, and `entity.stateMachine.column === column.name`,
   emit `CHECK (col IN (states))` with `quoteSql`.
2. After each `CREATE TABLE`, build one list of indexes from: `entity.indexes`,
   `entity.uniqueTogether` (all unique), and the existing automatic `_id` / `deleted_at` indexes.
3. De-duplicate by column list; unique wins over non-unique.
4. Emit `CREATE UNIQUE INDEX IF NOT EXISTS ux_<table>_<cols>` or
   `CREATE INDEX IF NOT EXISTS idx_<table>_<cols>`.
5. Skip, and report, an index naming a column the table does not have.

Test (`packages/planner/tests/views-export/schema-sql-constraints.test.ts`): render an entity with a
unique index, a `uniqueTogether` and a state machine; load into in-memory SQLite (use the driver the
repo already uses); a duplicate row and a bad status must both throw.

### WP2. Right purpose and audience

Files: `render-architecture-md.ts` (`decisionText`, `overviewParagraph`) and
`system-arch/narrative-writer.ts` (`deriveSection`, case `"overview"`).

Replace the patterns `/purpose/` and `/audience|target...|persona/` with exact ids
`D-product-purpose` and `D-product-audience`. The old pattern matches "**persona**l-data".

Test: include a decision titled "What privacy, compliance, or personal-data class applies?" and
assert it is neither purpose nor audience.

### WP3. Readable `ARCHITECTURE.md`

Files: `render-architecture-md.ts`, `render-topic-docs.ts`.

1. Section order: overview, journeys, not in scope, quality targets, system picture, screens, API,
   data, security, operations, risks, open questions, stack and conventions, environment. Print a
   new section only when its data exists (WP14 adds the data).
2. Remove `_[cites: …]_` from the body (`paragraphLine`). Collect ids into a last `## Sources`.
3. Journeys: print `flow.steps` as numbered lines without `(contract …)` or `(entity …)`.
4. API: first a table of method, route, who calls it, auth; then the details already printed.
5. Drop the `data` and `api` narrative sections: the tables say the same thing properly.

**Read first**: `packages/planner/tests/system-arch/narrative-writer.test.ts` and
`packages/planner/tests/views-export`. Snapshot test the new order.

### WP4. Readable `DECISIONS.md`

File: `gold-plans/index.ts`, `renderDecisions`.

1. Headings: Product (`D-product-*`), This project (`D-proj-*`), Platform (`D-corpus-*`),
   Architecture (`adr:*`).
2. Columns: Question, Answer, Basis. Do not cut answers at 180 characters.
3. Leave out rows whose text only repeats the id (`entity.*`, `endpoint.*`, `state.*`,
   `transition.*`, `screen.*`, `role.*`, `field.*`, `integration.*`).

### WP5. One file per task

Files: `render-implementation-tasks-md.ts`, `index.ts`.

1. Write `tasks/NNN-<slug>.md` per task.
2. `IMPLEMENTATION_TASKS.md` stays, as: shared rules once, then a table (number, title, wave, level,
   depends on, link).
3. **Read first**: search `apps` and `packages` for `IMPLEMENTATION_TASKS` and keep every reader
   working.

### WP6. Honest `master-plan.md`

File: `render-master-plan-md.ts` (about line 34).

1. Show the real task range for every wave that has tasks; "projected" only when it has none.
2. List compiled tasks for all waves.
3. Critical path: the longest chain through `task.deps`, numbered 1, 2, 3.
4. Print money, not raw units (**Read first**: confirm the unit of `allocation.totalUnits`).

### WP7. No stub files

`index.ts` writes `state-machine.mmd` with a stub when no diagram exists. Build it from the
entities' state machines instead (reuse `stateMachineSection`), or skip it and its link. Skip the
`payments` topic when it only repeats a flow.

### WP8. A completeness gate

New file: `packages/planner/src/graph-compiler/plan-completeness-gate.ts`, a pure function. The
existing `TraceabilitySqlGate` only sees tasks, requirements and checks, so do not stretch it.

Call it in `apps/daemon/src/pipeline/planning-stage-run.ts` right after the traceability check
(about line 525). Add its messages to `errorMessages` and to `traceabilitySummary.passed`.

Inputs: the contracts, the feature plans, and each feature node's `fields.names` entries of kind
`page_route` and `http_route`. The project already declares `/login`, `/onboarding`, `/settings`,
`/swipe`, `/passed`, `/matches`, `/orders`, `/reveal/:matchId`, `/api/profile`, `/api/waitlist` and
more, and no task builds most of them.

| Rule | Fails when |
| --- | --- |
| G1 | A contract is in no task's `contractIds` as producer |
| G2 | A `page_route` or `http_route` has no task writing its file (`/reveal/:matchId` → `src/app/reveal/[matchId]/page.tsx`; HTTP → `src/app/api/…/route.ts`) |
| G3 | A task id, title, file or write scope contains `LEAFGROUP` |
| G4 | A task consumes another task's export and does not depend on it |
| G5 | A check's entry point is not a module file, `METHOD /path` or `/path`; or a module check expects a prose sentence |
| G6 | A chosen capability has no task (start with refunds, account purge, unsubscribe, rate limit) |

Each failure must name a feature id.

**Read first**: `gateTaskIds` and `offendingFeatureIds` in
`pipeline-orchestrator-execute.ts` (repair loop about line 590). It re-plans features found from
task ids. A missing task has no id, so make it accept feature ids too, or the repair loop will do
nothing.

Test: a fixture shaped like this project must report `contract:onboarding-profile`,
`contract:waitlist-create`, the missing pages and tasks 047–049.

### WP9. Real dependencies

In `planning-stage-run.ts`, after `repairRequirementLinks` (about line 505) and before
`buildCompilationInput`:

1. Map `(featureId, exportName)` to the task that lists it in `exports`.
2. For each task, add to `dependsOn` the owner of every `consumes` entry, and the producer of every
   consumed contract and entity.
3. If an edge would make a cycle, do not add it; report both tasks.
4. A `consumes` with no owner is a gate failure.

**Read first**: whether `compileFeatureWave` accepts dependencies on tasks in other waves.

### WP10. No silent stand-in tasks

File: `apps/daemon/src/pipeline/planning-feature-model.ts`, `guardFeatureModel`. There are two call
paths (`runWithSession` and `ask`); both end in `recordFallback` → `deterministicFeaturePlan`.

1. Add `allowDeterministicFallback`, false by default; true only in offline tests.
2. When false, after the repairs (`MAX_FEATURE_REPAIRS` in `planning-stage-support.ts`) throw a
   typed error naming the feature and the last validation message. The stage fails with Retry, and
   only that feature is planned again.
3. In `normalizeFeaturePlanPayload`, turn a missing, empty or non-string `export_name` into `null`.
4. In the repair message, quote the bad value, the expected format, and the feature's contract
   routes (for the `entry_point must be a non-empty string` case).

Test: feed the two payloads described by the logged errors; expect a failed stage and no
`LEAFGROUP` task.

### WP11. Use the right brief

New file `packages/discovery/src/core/brief-detection.ts`:

```ts
const INSTRUCTION = /^\s*(read|execute|run|follow|implement|fix|continue)\b[\s\S]{0,300}\b[\w./\\-]+\.(md|txt|json)\b/i;
const BRIEF = /\b(build|create|make|design|i want|i would like)\b[\s\S]{0,200}\b(app|application|site|website|platform|tool|service|dashboard)\b/i;
export const isTaskInstruction = (text: string): boolean => text.length < 400 && INSTRUCTION.test(text);
export const isProductBrief = (text: string): boolean => !isTaskInstruction(text) && BRIEF.test(text);
```

1. On an instruction turn, do not settle `product.purpose`, `product.audience` or
   `workflows.primary`. Ask "Which product should I plan?".
2. Two places skip settled decisions: `core/session-manager.ts` (about line 833) and
   `apps/daemon/src/discovery/discovery-controller-batch-flow.ts` (about line 87). When the new turn
   is a product brief and the old value came from a non-brief turn, ask the owner to confirm, then
   replace it with `repo.updateDecision`.
3. Set the `D-proj-*` decisions that came from the old topic to `not_applicable`.
4. In `pipeline-orchestrator-execute.ts` (about line 335), `userBrief` joins every user turn. Leave
   instruction turns out.

Test: replay this project's first two turns; the purpose must be the shop.

### WP12. Keep real answers

Files: `packages/discovery/src/selector/plain-english.ts` (`cleanOptionLabel`, `RAW_KEY`),
`batch-builder.ts` (about line 74).

1. Never return `Choice N`. If a label is not clean, remove only the leaked key; if nothing is left,
   turn the option id into words (`opt_admin_seeded_catalog` → "Admin seeded catalog"). Pass
   `option.id` into the function.
2. Make `RAW_KEY` match only real namespaces (`product|project|auth|billing|data|delivery|deploy|
   privacy|workflows|actors|constraints|integrations|messaging|tenancy|time`).
3. `resolveAnswerValue` (`discovery-controller-support.ts`) stores the label, so it is then correct.

Test: "Next.js", "e.g. admins" and "package.json" survive; no label becomes `Choice N`.

### WP13. Catch contradictions

File: `apps/daemon/src/pipeline/spec-expansion-contradictions.ts`.

The model layer is switched off here: `QUIET_CONTRADICTION_MODEL` (`spec-expansion-support.ts`,
line 20) returns nothing. Add plain rules and put their results into `conflictMap`:

| When | Clashes with |
| --- | --- |
| `billing.activation` = `stripe_subscriptions` | one-time order (`project.checkout_order_scope`) |
| `integrations.external` = `none` | any settled answer naming Stripe, Firebase or another provider |
| over-budget rule showing `$X` | over-budget disclosure saying "no number" |

Each conflict needs two options the owner can pick. Turning on a real model here costs money; ask
first.

### WP14. Ask the architect for the missing content

Files: `system-arch/synthesizer.ts` (`SYSTEM_ARCHITECT_SCHEMA_GUIDE`), `architect-schema.ts`
(top-level keys about line 118), `types.ts`, `persist-skeleton.ts`, `gold-plans/assemble.ts`,
`render-architecture-md.ts`.

New keys:

```json
{
  "product": { "problem": "text", "users": "text", "non_goals": ["text"] },
  "quality_targets": [{ "name": "text", "value": "number with unit", "proved_by": "text" }],
  "screens": [{ "route": "/swipe", "purpose": "text", "states": ["loading","empty","error","ready"], "calls": ["contract:deck-list"], "owner": "F-Feature" }],
  "operations": { "environments": ["text"], "deploy": "text", "logging": "text", "backup": "text", "rollback": "text" },
  "open_questions": [{ "question": "text", "default": "text" }]
}
```

Parser accepts them as optional so old drafts still load; the consistency gate requires them for new
plans, with new repairable codes in `types.ts`.

Add to the prompt: every list screen has a list endpoint; anything that must happen once has a
unique key or a processed-events table; every quality target and risk mitigation says how it is
proved; do not invent facts, list them under `open_questions`.

### WP15. Build on the chosen stack

1. `master-plan/phase0-catalog.ts` hard-codes `src/server.ts`.
   `master-plan-orchestrator.ts` (about line 252) calls `recipes.generate` without the stack; pass
   it. For Next.js the scaffold owns `package.json` with Next, `next.config.mjs`,
   `src/app/layout.tsx`, `src/app/globals.css`.
2. Feature tasks may also write their own `src/app/**/page.tsx` and `src/app/api/**/route.ts`.
   **Read first**: `feature-plan/scope.ts` and `validate-plan.ts`, which limit write scopes.
3. Only Phase 0 writes the schema and migrations.
4. Add a navigation task (links between Deck, Liked and Orders).

### WP16. Tests that run

File: `feature-plan/journey-script.ts`, `renderFeatureJourneyScript`.

1. Entry `METHOD /path`: `fetch(process.env.APP_BASE_URL + path)`; compare status and the expected
   fields.
2. Entry `/path` or `role=…`: run with the project's Playwright.
3. Module entry: as today.
4. In `deterministic-model.ts`, remove the `role=main[name=Feature]` default.

Test: each generated script, run with no app, fails with a connection or assertion error, never
"was not executed".

### WP17. Second-model review

After rendering and before the plan is offered, one call with the brief, the plan and section 3
below. It returns only `{ "blockers": [{ "check": 1, "file": "", "line": 0, "problem": "", "fix": "" }] }`.
Repair the owning part, re-run the gate, at most 2 rounds, then show what is left to the owner.
**Read first**: how model roles are chosen in the model gateway. This costs money per plan; make it
a setting.

## 3. The scorecard

Write `scripts/plan-score.mjs <plans folder> <state.db copy>`. It prints ten lines, pass or fail,
each with evidence. 10/10 means all pass.

| # | Check | Exact test |
| --- | --- | --- |
| 1 | Clear idea | First 40 lines of `ARCHITECTURE.md` hold: what it is, users, journeys, not in scope |
| 2 | Complete | WP8 rules G1, G2, G6 find nothing |
| 3 | Consistent | WP13 finds nothing; every table and column in `ARCHITECTURE.md` is in `schema.sql` |
| 4 | Buildable | G3, G4 find nothing; every route file is under `src/app` |
| 5 | Safe data | `schema.sql` loads; every declared unique key and state list is present |
| 6 | Full API | Every screen's calls exist; every contract has request, response, errors, auth |
| 7 | Quality targets | At least speed, load, security, backup; each with a number and a task |
| 8 | Risks and operations | Every mitigation has a task or test; operations section complete |
| 9 | Real tests | Every check passes G5 and every journey script starts |
| 10 | Readable | No `contract:`/`entity:`/`D-` ids in prose; no file over 500 lines |

"Before" (the current project) should score 0 to 2. Keep that output as proof the script works.

## 4. Final proof (owner's yes needed)

New project folder, paste only the shop brief, run planning, then run the scorecard. Any failing
line goes back to the work package that owns it. Cost is probably about the $2.27 the last project
had spent; that is a guess.

## 5. What to report

For each work package: files changed, test file and result, and anything you could not verify.
Then the scorecard before and after. Do not report 10/10 unless the script says so.

## Paste this to the agent

```text
Read docs/handoff/16-planning-10of10-build-spec.md fully (15-... is background). Implement WP1 to
WP17 in order without stopping between them. Follow section 0 exactly. Build the free feedback loop
in section 1 first and the scorecard in section 3 early. Where a package says "Read first", read
that code before editing. Do not run a real model or section 4 without my yes. Report as in
section 5.
```
