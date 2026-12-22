# Why generated projects get thin markdown, and the fix

Date: 2026-12-15
Source repo: `C:\Users\Ayush\Desktop\ef harness\ef-harness`
Observed project: `C:\Users\Ayush\Desktop\todo\build-me-a-small-to-do-list-web-app-with-two-pag`
Completeness reference: `C:\Users\Ayush\Documents\Default Project\.ef-harness\plans\**`
(and `C:\Users\Ayush\Desktop\tinder\.ef-harness\plans\features\*.json`)

Design/style reference: the EF Harness repository's own root documents —
`architecture.md`, `provider-connections.md`, `roadmap.md` and `IMPLEMENTATION_TASKS.md`.
Those are the documents the user calls "the best that we can ever have". The final generated
pack must read like those documents, not only contain the same data tables.

## 1. What the user sees

The todo project contains:

- `.ef-harness/draft/features/F-TaskList.md` — 10 lines, four task bullets.
- `.ef-harness/draft/architecture/nodes.md` — a flat node dump (361 lines).
- `.ef-harness/draft/tasks/...` — one page per task with steps, edge cases, invariants,
  exports, handoff and acceptance (30–52 lines each).
- `.ef-harness/draft/spec/{requirements,cells,rules}.md` — long machine-shaped lists.
- `.ef-harness/plans/features/*.json` — the real feature plans, 181–2435 lines.
- `.harness/views/` — absent.
- `.ef-harness/plans/ARCHITECTURE.md`, `IMPLEMENTATION_TASKS.md`, `master-plan.md`,
  `DECISIONS.md`, `schema.sql`, `docs/`, `diagrams/`, `tasks/` — absent.

The reference project has the complete `plans` pack and `.harness/views`. Its feature
documents are 54–134 lines with purpose, owned endpoints, owned entities, a task table,
task scopes, journey check and seams. Its `IMPLEMENTATION_TASKS.md` has the same shape as
the EF Harness plan: per-task Scope And Implementation Requirements, Edge Cases,
Invariants, Multi-Agent Harmony, Verification and Acceptance.

The gap is not only which files exist. After the completeness fixes below, a real preview of
the todo pack produced `ARCHITECTURE.md` (274 lines), seven feature files (60–88 lines each),
`master-plan.md` (108 lines), an 82-line `IMPLEMENTATION_TASKS.md` index and 37 task files
(51–72 lines each). That is data-complete, but it is still not the reference design style:

- `ARCHITECTURE.md` is a chain of tables (screens, API, data, stack, features) plus the
  narrow `narrative-writer@1` paragraphs. It does not explain the product, the main user
  journeys, the research, or the failure cases in the voice of the root `architecture.md`.
- `features/F-TaskList.md` lists the purpose, endpoints, entities, task table, task scopes,
  journey check and seams. It never explains what the feature is, how it will be implemented,
  or what can go wrong in prose. The root feature documents (`provider-connections.md` and
  the other topic documents) do all of that.
- `master-plan.md` is a wave/task/cost table. The root `roadmap.md` explains why the order is
  what it is and what each stage proves.
- The task files are already the strongest generated output: they have Scope And
  Implementation Requirements, Edge Cases And Failure Modes, Bug Prevention And Invariants,
  Interfaces And Handoffs, Multi-Agent Harmony and Verification. They are linked from the
  feature and plan documents; they are not the part this change rewrites.

So there are two separate problems: (1) the plan did not reach the final export at all, and
(2) the final export was not asked to write design documents in the root-document style.
Sections 3–5.8 fix (1). Section 5.9 fixes (2).

## 2. What writes what today

Two different paths write Markdown:

1. **Live drafts** — `apps/daemon/src/pipeline/draft-files.ts`
   - `DraftFiles.specification()` writes grouped, one-line-per-item spec files.
   - `DraftFiles.architecture()` writes `architecture/nodes.md` and `architecture/edges.md`.
   - `DraftFiles.feature()` writes a task bullet list only.
   - `DraftFiles.task()` writes the authored task detail page.
   - These run while planning is in progress and **stay when planning stops**.

2. **The final, rich pack** — `apps/daemon/src/pipeline/planning-plan-views.ts`
   - `exportPlanViews()` reads the committed nodes, the checkpoint draft and the saved
     feature plans, then calls `renderGoldPlanPack()` from
     `packages/planner/src/views-export/gold-plans/index.ts`.
   - That one call writes `ARCHITECTURE.md`, `DECISIONS.md`, `IMPLEMENTATION_TASKS.md`,
     `master-plan.md`, `schema.sql`, `diagrams/*.mmd`, `docs/*.md`, `features/*.md` and
     `tasks/NNN-*.md`.
   - It also exports `.harness/views` through `KnowledgeViewExporter`.
   - It is called only after the planning result is accepted, at the very end of
     `planning-stage-run.ts`.
   - On success `draftFiles(workspaceDir).clear()` removes the draft folder.

So the thin feature file is **not a feature-renderer bug in isolation**. It is the live
draft format, and it is the only format left behind because planning stopped before the
rich pack was rendered.

## 3. Why the todo planning run stopped

The daemon log for the todo project (`proj-778ad3b7299f8361`) shows two consecutive
planning runs end with:

```
planning failed, reason plan_incomplete
Missing: the F TaskList:GET local tasks id contract, the F TaskList:GET local undo taskId contract,
/auth/session endpoint, /util/format-date endpoint, /local/storage/journal endpoint,
/util/redact-log endpoint, /local/tasks endpoint, /local/tasks/:id endpoint,
/local/undo/:taskId endpoint, a task that still needs splitting into leaf tasks and a risk or
quality target that no task or test covers.
```

Those are the **leftover completeness gaps**. The planning repair loop ran two passes.
Every model repair of the affected features was rejected:

```
planning.repair.feature_patch_rejected F-TaskList   changeTasks names unknown task feature-integration
planning.repair.feature_patch_rejected F-CrossCuttingRules changeTasks names unknown task crosscuttingrules-integration
planning.repair.feature_patch_rejected F-DateUtilities changeTasks names unknown task dateutilities-feature-integration
planning.repair.feature_patch_rejected F-LocalStoragePersistence task journal-service depends on missing task redact-log
```

(These repair log rows do not carry `projectId`; the timestamps fall inside the todo run
and the feature ids are the todo features.)

The result never receives a final plan pack, so `renderGoldPlanPack()` and the view
exporter never run.

## 4. Root causes, with evidence

### R1 — Three features reuse the integration task id `feature-integration`

`F-LocalStoragePersistence`, `F-Navigation` and `F-TaskList` all declare
`integration.id = "feature-integration"`. The compiler detects this as
`duplicate_task_id` (`packages/planner/src/graph-compiler/cycles.ts`), and the state
database can only hold one `task` node with that id (34 task nodes instead of 36).
This alone makes the global task graph invalid and blocks `compileFeatureWave()`.

The feature plan validator checks task ids only inside one feature
(`validateFeaturePlan`, `assertUnique(ids)`), so the duplicate is accepted during the
per-feature step and only fails later, where the feature repair loop does not see it as a
completeness gap.

### R2 — Semantic repairs cannot touch the integration task

`applySemanticRepair()` in `apps/daemon/src/pipeline/planning-stage-support.ts` looks
only in `base.tasks` for a `changeTasks` id. The integration task is
`base.integration`, so every repair reply that updates `dependsOn` on the integration
task is rejected by `changeTasks names unknown task <integration id>`. The model's
otherwise valid added/modified tasks are discarded with it. This explains the repeated
rejections in the log.

### R3 — The repair patch refuses legitimate cross-feature dependencies

`applyValidatedPatch()` in `apps/daemon/src/pipeline/planning-repair-patch.ts` checks a
dependency against only the feature's own tasks plus its integration task. The model
correctly proposed `journal-service -> redact-log` (redact-log is in F-PrivacyCompliance
and is already in the global task plan), and the patch was rejected. Feature plans may
legally depend on other features' tasks after global dependency wiring; the validation
is scoped too narrowly.

### R4 — G3 leaf-group ids leak into task titles and paths

`toGroupedRequirement()` in `apps/daemon/src/pipeline/planning-leaf-tasks.ts` gives each
synthetic requirement group the file hint
`src/<slug>/<leafgroup-id>.ts`, for example
`src/features/crosscuttingrules/leafgroup-001.ts`. The feature planner copied that path
and the group id into task titles:

```
leafgroup-001 — "Implement the 29 entity access ... rules from LEAFGROUP-001."
  files: src/features/crosscuttingrules/leafgroup-001.ts
```

G3 (`plan-completeness-gate.ts`) blocks any task whose title or write scope contains
`LEAFGROUP`. The task author's own validation also blocklists `LEAFGROUP-`, so every
authoring call for those tasks ends in the generic fallback and the repair passes are
wasted. This is the "the feature file looks useless" content on the user's screen.

### R5 — G2 accepts only a write-scope string for non-Next stacks

For a React/Vite project the completeness gate maps a route only to a literal occurrence
in a task's write scope. The feature plans instead carry the route in their checks
(`GET /auth/session`, `GET /util/format-date`, `/local/tasks role=main[...]`, etc.) and
in their API contract checks. The gate therefore reports every route as missing even
though a task exercises it. `applyRouteAdapters()` only adds route-file tasks for
Next.js, so no deterministic repair exists for this stack, and the feature repair patches
that tried to add the missing contract tasks were rejected by R2/R3.

### R6 — G1 contracts added after feature planning have no producer task

`derivedHttpContracts()` adds stub contracts for the architecture's `http_route` names
(for example `contract:F-TaskList:GET-local-tasks-id` and
`contract:F-TaskList:GET-local-undo-taskId`). Feature plans were produced before these
stubs and do not mention them. G1 requires a task of the producing feature to list every
contract id. The repair reply that would add those tasks is the one rejected by R2.

### R7 — G7 cannot be satisfied by a first-pass architecture

The architect writes risks and quality targets before any task exists. G7 requires each
risk mitigation and quality target (`provedBy`) to name an existing task id, task number
or check id. The todo architecture says, correctly, "proved by Vitest unit test" and
"mitigation: ... unit tests assert ..." — it cannot know the task or check ids that will
exist later. Because G7 is classified as blocking and is owned by `phase0`/architect,
`classifyFailure()` gives it rung `stop`; the repair loop never attempts it. Every new
project with an architect-sourced quality target or risk therefore ends in
`plan_incomplete` even when the plan would otherwise be complete. The gate's own design
comment says G7 stops the run, but no step exists that can ever satisfy it on a first
run.

### R8 — The live draft writer is intentionally minimal

Even after R1–R7 are fixed, the files a user sees while planning runs (and if it stops)
are still the draft writer's task bullet list. The final renderers exist; only the
final-export path uses them. This is why the "feature file" in the failure state is
useless even when the underlying feature plan has 30–50 lines of useful detail per task
in `.ef-harness/draft/tasks/`.

### R9 — The architect prompt explicitly forbids prose

`apps/daemon/src/prompts/system-architect.ts` has:

> Output strictly one valid JSON object matching system-architect@1. Do not emit markdown prose.

The system architect is a closed JSON synthesizer. Its output is nodes, edges, contracts,
entities, decisions, risks and a feature map. The only design prose written by a model is the
separate `narrative-writer@1` pass: two to five short paragraphs per section, each paragraph
citing plan ids, stored as `doc_section` nodes. That is useful grounding, but it is a citation
mechanism, not a design-document author. The generated architecture has no "why", no concrete
example, and no failure/bug narrative that the root documents have.

### R10 — Feature documents have no authoring prompt at all

`features/F-*.md` is produced by `renderFeatureMd()` from the feature plan and architecture
nodes. It prints purpose, owned endpoints, owned entities, a task table, task scopes, journey
check and seams. There is no prompt for a feature design document. The feature-plan and
task-author prompts produce JSON for execution; neither sees the final feature document as a
document. This is why the feature file can contain every task and still answer none of the
user's questions: what is this feature, why, how will it work, what can go wrong, how do we
know it works.

### R11 — The plan is a wave/cost table, not an implementation plan

`renderMasterPlanMd()` writes wave tables, compiled tasks, crew, cost and critical path. It
lists what is scheduled; it does not explain why a wave must come before another, what each
wave proves, how ownership and integration work, or which scheduling risks exist. The root
`roadmap.md` and the front of `IMPLEMENTATION_TASKS.md` do all of that.

### R12 — There is no shared project brief or reference style for a document author

The architecture prompt sees the project decisions. The narrative writer sees section facts.
The feature planner sees slice facts. The task author sees one task's packet. No single
prompt receives the whole settled plan plus the reference documents' voice and required
sections. The prompts therefore produce local, schema-shaped output rather than documents
that explain the system.

## 5. Fix plan

The goal is: a project like the todo app must finish planning and write the same rich
`.ef-harness/plans` pack as the reference, with an architecture, feature documents and a
step-by-step plan at the reference detail level.

### 5.1 Make integration ids globally unique (R1)

- Add a pure helper in the daemon planning pipeline that finds integration task ids that
  occur more than once across all feature plans and renames the duplicates deterministically
  (`integration-<feature-slug>` or the feature id, with a suffix if needed).
- Run it after all feature plans are present (and in every repair recheck) before
  dependency wiring and compilation.
- Persist the corrected feature plans to `.ef-harness/plans/features/*.json` and refresh
  the draft feature file, so the final export reads the same ids.
- Add a prompt line and a validation guard so future feature planners generate unique ids
  (`feature-integration-<feature-slug>`), never a shared `feature-integration`.
- Test: two features whose integration ids collide produce a unique graph and compile.

### 5.2 Let semantic repairs target the integration slot (R2)

- In `applySemanticRepair()`, accept a `changeTasks` entry whose id is the integration
  task id. Merge only fields that preserve the integration contract; the planner always
  recomputes `dependsOn` to include every leaf, so the model cannot orphan a task.
- In `applyValidatedPatch()`, continue to use the recomputed integration dependency set.
- Add tests for a repair that adds a task and updates the integration slot in one reply.

### 5.3 Allow cross-feature task dependencies in repair patches (R3)

- Extend `applyFeatureRepairPatch()` / `applyValidatedPatch()` with the set of task ids
  known across the whole plan. A dependency outside the feature is accepted when it names
  one of those ids; the global compiler still rejects genuinely dangling edges.
- Pass the global id set from the repair hooks (which already hold all completed
  features).
- Test: `journal-service -> redact-log` from another feature is accepted; an unknown id
  is still rejected.

### 5.4 Stop leaking LEAFGROUP into task text and add a deterministic G3 repair (R4)

- Change `toGroupedRequirement()`'s default file hint from the group id to a neutral,
  stable path (`requirements-<index>.ts`), and add a feature-planner instruction that
  task ids, goals and file paths must be descriptive and must never contain a
  requirement id or `LEAFGROUP`.
- Add a deterministic repair step for G3 that, for any task whose goal/title or
  write scope contains `LEAFGROUP-<n>`:
  - removes the internal reference from the goal,
  - renames `leafgroup-<n>.ts` to `rules-<n>.ts` in all owned paths,
  - renames the task id when it is the generic `leafgroup-<n>` id,
  - rewrites every dependency reference to the new id across all plans.
- Keep the G3 gate as the final guard. The repair makes the existing todo checkpoint
  pass without a model call.
- Tests: a leafgroup task is repaired into a normal task with its dependencies and
  integration edge intact; the gate reports zero G3 failures.

### 5.5 Let a route be covered by a route check on non-Next stacks (R5)

- In `checkPlanCompleteness()`, for stacks other than Next.js, count a route as covered
  when a task of the owning feature has a check whose entry point addresses that route
  (method+path or page path), in addition to the existing write-scope match.
- Keep the Next.js rule strict: the App Router file must be written by a task.
- Add tests for the Express/React/Vite branch: a route named only in a check passes; a
  route present nowhere still fails; the Next.js file rule is unchanged.

### 5.6 Deterministically bind missing contracts to tasks (R6)

- In the repair step, for every contract with a producer feature that no task of that
  feature lists in `contractIds`:
  - first, if an existing task has a check or file addressing the contract route, add the
    contract id to that task;
  - otherwise add a small leaf task under the feature root with that contract id, a
    route/API check, a distinct `contracts/<slug>.ts` file, and wire it into the
    integration task's dependencies.
- Re-run after derived contracts are added so G1 clears in the same repair pass.
- Test: a missing contract yields one listable task, no duplicate task ids, and no
  overlapping write scopes; an already-owned contract is left alone.

### 5.7 Treat G7 as a warning, not a first-run blocker (R7)

- Remove `G7` from the blocking rule set in `planning-plan-gate.ts`. G7 failures remain
  visible in the warnings/logs and in the plan, but no longer turn a complete plan into
  `plan_incomplete` for a target that the architecture cannot yet name.
- Update the gate tests to assert the warning classification and that G6 still blocks.
- Rationale: the architecture is authored before tasks, so a first-run quality target
  cannot name a task id. The real proof is attached during planning/build; treating it as
  feedback instead of an impossible precondition is the only way a first run can pass.

### 5.8 Keep the rich renderers as the completeness fallback

- The renderers in `packages/planner/src/views-export/gold-plans/` remain the deterministic
  data pack and the reliable fallback when no model is available. They produce every file
  and every table the build needs. They are not the final design-document style; section 5.9
  adds the authoring pass that replaces the three prose documents after this pack exists.
- Verify the todo project produces the full pack:
  - `ARCHITECTURE.md`, `features/F-*.md`, `master-plan.md`,
  - `IMPLEMENTATION_TASKS.md`, `tasks/`, `DECISIONS.md`, `schema.sql`, `docs/`,
  - `diagrams/*.mmd`, `.harness/views`.
- A regression test that drives the planning stage on the saved todo feature-plan shape
  through the gate checks the pack exists and the feature file is larger than the draft.
- The live draft writer remains a progress/safety view. Once planning succeeds it is
  cleared; the final pack is the acceptance target.

### 5.9 Add the design-document author: prompt, facts, validation, function call (R9–R12)

The final documents must be written as documents. The structured plan stays the source of
truth; the model is called to turn it into Markdown in the voice and section shapes of the
root EF Harness design documents. The call is a Markdown call, not another schema call.

**The prompt contract (planner).**

- Add `packages/planner/src/design-docs/` with a versioned role prompt
  (`design-doc.role@1.0.0`), style guide (`design-doc.style-guide@1.0.0`) and prompt version
  `design-doc@1`.
- The style guide fixes the voice and shape:
  - write as an engineer explaining a design to a new teammate, open with the why,
    use concrete actor/action/result examples, explain trade-offs;
  - use "Decisions in plain words" numbered bold-lead decisions;
  - require a "What can go wrong" section with real failure modes, edge cases, seams,
    potential bugs and mitigations;
  - require "How we verify it" and "Research and evidence";
  - require exact relative links to feature docs, task files and `.mmd` diagrams;
  - forbid JSON output, internal ids such as `LEAFGROUP`, placeholders and copied facts JSON;
  - include excerpts of `architecture.md`, `provider-connections.md` and `roadmap.md` as
    style samples, with an instruction never to reuse their subject matter.
- Required headings:
  - Architecture: Decisions in plain words; How the system fits together; Features; User
    journeys; Data and interfaces; Security, privacy and operations; What can go wrong; How
    we verify it; Research and evidence; Open questions and not in scope; Where to go next.
  - Feature: Decisions in plain words; How it works; Data and interfaces; How we will
    implement it; What can go wrong; How we verify it; Seams and dependencies; Research and
    evidence; Open questions and not in scope; Where to go next.
  - Plan: Decisions in plain words; Phases and waves; What each wave delivers; Dependencies
    and critical path; Ownership and integration; What can go wrong; How we verify each
    wave; Research and evidence; Open questions and assumptions; Where to go next.
- The prompt explicitly asks for raw Markdown starting with one `#` title. The author call
  uses `expectJson: false`; no document is wrapped in a JSON object.

**The facts passed to the author.**

- `buildDesignDocumentBundle()` assembles from the same `GoldPlanInput` the rich renderer
  uses, so the prose agrees with the task files and diagrams:
  - shared project brief: title/brief/purpose/audience, product/non-goals, stack, topology,
    conventions, error envelope, environment, components, auth, seams, events, business
    rules, operations, decisions, ADRs, risks, quality targets, screens, open questions,
    research facts, diagram list and the Git/worktree/integration process;
  - feature facts: the feature, its dependencies/dependents/journey/routes/owned names,
    every task with its goal, checks, files, behaviors and authored task detail, owned and
    consumed contracts, owned entities, screens, flows, sewn seams, events and owned risks;
  - plan facts: master-plan identity, budget, waves with their tasks, phase 0 recipes,
    completion task and the computed critical path;
  - per-document `paths` (root-relative for architecture/plan, `../`-relative for features),
    so every link the model emits resolves from the file's own location.
- `.mmd` diagrams are not rewritten here. The architecture and feature prompts link to the
  existing `diagrams/*.mmd` files and explain what to read in them; those files remain the
  architecture renderer's output and feed the canvas.
- Task files are not rewritten here. The feature document receives the full task detail and
  links the existing `tasks/NNN-*.md` files; the task author/renderer remains responsible for
  those sections.

**The function call (daemon).**

- `apps/daemon/src/pipeline/planning-doc-author.ts` runs after `renderGoldPlanPack()`:
  - open one `narrativeWriter` session with the design-doc role/style and the shared project
    brief as the session snapshot;
  - fork one child per document, call `session.ask({ instruction, expectJson: false })`;
  - validate the returned Markdown with `validateDesignDocument()`;
  - on a miss, make one follow-up call that lists the exact validation problems;
  - write only the accepted documents to `ARCHITECTURE.md`, `features/*.md` and
    `master-plan.md`. Every other file stays as the renderer wrote it;
  - on any model error, invalid output or missing capability, keep the renderer's file and
    log `planning.docs.*`. This pass never fails planning.
- The validation contract (`design-docs/validate.ts`) requires:
  - exactly one `#` title and at least one introductory paragraph before the first `##`;
  - every required heading, at least 900/500/600 words and at least 6/4/4 explanatory
    paragraphs for architecture/feature/plan;
  - the required relative links (feature/task/task-index/diagram) per document kind;
  - no JSON document, facts block, `LEAFGROUP`, `[object Object]`, or TODO/TBD outside the
    open-questions section;
  - normalizes a leading "here is the document" preamble or outer code fence.
- Wiring:
  - `PlanningStage` gets `authorDesignDocs` (default false so direct stage tests keep the
    deterministic pack); `exportPlanViews()` calls the author only when it is true.
  - The pipeline orchestrator passes `authorDesignDocs: true` for real runs.
  - `renderGoldPlanPack()` is still the first write; the authoring pass is an overlay, never
    a dependency of the task graph, the completeness gate or the build.

**Tests (new).**

- `packages/planner/tests/design-docs/prompts.test.ts`:
  - pins prompt version/role/section templates;
  - reads `architecture.md`, `provider-connections.md` and `roadmap.md` from the repository
    root and asserts the reference samples and required markers still match them;
  - checks the bundle produces one architecture doc, one per feature, one plan, with the
    right task/file/diagram relative links;
  - checks the title shortening and project brief.
- `packages/planner/tests/design-docs/validate.test.ts`:
  - a complete architecture/feature/plan passes;
  - the current data-summary feature file (purposes/endpoint/task tables) fails the contract;
  - missing heading, missing link, placeholder outside open questions, leaked planner tokens,
    JSON-as-document and missing title all fail;
  - an outer fence and short preamble are normalized; TBD inside open questions is legal.
- `apps/daemon/tests/pipeline/planning-doc-author.test.ts`:
  - a model that returns valid reference-shaped docs replaces the three documents and leaves
    a task file untouched; the call uses `narrativeWriter`, the design-doc prompt and the
    shared snapshot;
  - a first invalid answer gets one repair turn and succeeds;
  - two invalid answers keep all three deterministic files;
  - no gateway means no calls and no changes.
- Prompt hashes: update `packages/planner/tests/prompts/prompt-hashes.json` for
  `design-doc.role` and `design-doc.style-guide`.

**Non-goals / future.**

- The `.harness/views` exporter is still the state-graph view. The authored design pack lives
  under `.ef-harness/plans`; if the UI's reading pane should show the authored documents as
  its primary view, that is a separate view-exporter change.
- The live draft writers are not rewritten. They exist while planning is running and are
  cleared on success. The final authored pack is the deliverable.

## 6. Expected outcome

- Planning the todo project (and any similar Vite/React project) completes; the
  `plan_incomplete` failure caused by the five gaps is gone.
- The full `.ef-harness/plans` pack and `.harness/views` are written, and the thin
  `.ef-harness/draft` folder is removed on success as designed.
- `ARCHITECTURE.md`, every `features/F-*.md` and `master-plan.md` are authored as design
  documents: decisions in plain words, how the feature works and will be implemented,
  failure/edge/potential-bug sections, research/evidence, verification and links to the
  task files and `.mmd` diagrams. The deterministic renderer remains the fallback and the
  source of the data tables and task files.
- A future feature whose integration id collides is fixed automatically; a future
  leaf-group id no longer leaks into a task; a repair can add tasks and update the
  integration slot; and an architecture quality target is reported as a warning instead
  of blocking the whole plan.
- The failure modes remain visible: G1/G2/G3 still block when no deterministic repair
  exists; route checks are only accepted when a task of the owning feature exercises the
  route; and G7 warnings remain in the event log and plan.
- If no model gateway (or the model's Markdown) is available, the plan still succeeds with
  the complete deterministic pack; no new failure path is added to planning.

## 7. Verification commands

- `pnpm --filter @ef-harness/planner typecheck`
- `pnpm --filter @ef-harness/daemon typecheck`
- `pnpm exec vitest run --config vitest.config.ts --project fast packages/planner/tests/graph-compiler/plan-completeness-gate.test.ts packages/planner/tests/graph-compiler/risk-quality-gate-d8.test.ts`
- `pnpm exec vitest run --config vitest.config.ts --project fast packages/planner/tests/design-docs packages/planner/tests/prompts/prompt-hashes.test.ts`
- `pnpm exec vitest run --config vitest.config.ts --project fast apps/daemon/tests/pipeline/planning-plan-gate.test.ts apps/daemon/tests/pipeline/planning-repair.test.ts apps/daemon/tests/pipeline/planning-plan-normalize.test.ts apps/daemon/tests/pipeline/planning-doc-author.test.ts`
- `pnpm exec vitest run --config vitest.config.ts --project fast apps/daemon/tests/prompts/prompt-hashes.test.ts`
- A read-only replay over the todo project's saved feature plans and state database,
  printing the completeness split and the compiler diagnostics before and after the
  deterministic fixes.
- A real planning run in the rebuilt desktop app (requires a configured provider key) to
  inspect the model-authored documents in `.ef-harness/plans`. This is the final acceptance
  check still pending.

## 8. Execution log

- 2026-12-15 — Diagnosed the todo failure and the missing final pack. Fixed the planning
  gate/repair chain:
  - integration task ids are made unique across features (`planning-plan-normalize.ts`);
  - semantic repairs can change the integration slot, and known cross-feature dependencies
    are accepted by repair patches;
  - leaf-group ids are removed from task ids/goals/paths deterministically, and the leaf
    group file hint no longer uses `LEAFGROUP`;
  - G1 missing-contract producers are added deterministically;
  - non-Next G2 accepts route coverage in a task check;
  - G7 is a warning;
  - the feature-planner guide carries the new id/path rules (version 1.4.0, prompt hash
    updated).
- 2026-12-15 — Tests: planner completeness/risk tests 26 pass; daemon planning gate/repair/
  normalization tests 41 pass; prompt hash tests pass. A temporary replay of the todo
  feature plans and state database produced no blocking completeness failures after the
  deterministic repairs (the G4/G7 warnings remained visible as intended).
- 2026-12-15 — Rendered the todo pack in a temporary directory after the gate fixes. All
  expected files exist (architecture, 7 feature files, master plan, task index, 37 task
  files, diagrams, docs, views). This confirmed the completeness fix but also confirmed
  the style gap described in section 1: the architecture/feature/plan files are data-heavy
  and are not the root design documents.
- 2026-12-15 — Implemented the design-document author:
  - `packages/planner/src/design-docs/` — role/style prompts, reference samples, facts
    builder, Markdown validator, prompt version `design-doc@1`;
  - `apps/daemon/src/pipeline/planning-doc-author.ts` — model session, per-document raw
    Markdown call, one repair, validation and fallback;
  - `PlanningStage.authorDesignDocs` (default off) and the orchestrator-enabled final
    export wiring;
  - new prompt hashes for `design-doc.role` and `design-doc.style-guide`.
- 2026-12-15 — New tests: `packages/planner/tests/design-docs/` (13 tests) and
  `apps/daemon/tests/pipeline/planning-doc-author.test.ts` (5 tests) pass. The reference
  tests read `architecture.md`, `provider-connections.md` and `roadmap.md` from the
  repository root and fail if the prompt samples drift from them.
- 2026-12-15 — Real-provider verification (using a temporary copy of the user's EF
  Harness profile, with the saved DeepSeek key; the temporary tests and profile copy were
  removed afterwards):
  - A single architecture call produced 2,275 words, 24 explanatory paragraphs and no
    validation problems in 94 seconds. It contains decisions in plain words, the system
    graph and diagram links, the feature list, data/interfaces, security/operations, a
    failure-mode table with potential bugs, verification, research/evidence, open
    questions and next links.
  - A full run through `authorDesignDocuments` authored 9 of 9 documents
    (architecture, 7 features, master plan), with 0 fallbacks and 0 skips in 710 seconds.
    The generated feature documents are about 10–12 KB each; the architecture and plan
    are 18 KB and 161 lines. The run used the repaired plan and wrote the complete pack.
    This is the strongest evidence that the document contract and prompt work with the
    real model.
- 2026-12-15 — Found a pre-existing **plan-data** inconsistency while inspecting the real
  output (not introduced by the document author):
  - The architecture has exactly two screens (`/` owned by F-TaskList, `/about` owned by
    F-AboutPage). The saved feature plans also contain an F-LocalStoragePersistence UI
    task/journey at `/localstoragepersistence`, and UI checks for F-TaskList and
    F-Navigation that use the API path `/local/tasks`. The generated docs faithfully
    reproduce those plan facts; that is why the F-LocalStorage feature document describes
    a third visible page.
  - Root cause in planning, not in the document prompts: `planning-stage-run.ts` forces
    `screens: max(feature.screens.length, 1)` for every non-api/cli feature,
    `planning-wave-architecture.ts` synthesizes a default screen for every web feature
    without explicit screens (`/${slug}` when no route hint exists), and
    `feature-arch/screen-spec.ts` rejects a web feature with no screen. The feature plan
    then treats those synthesized screens (and in some cases an HTTP path) as UI routes.
  - A second, compounding issue is **UI route mapping**. The current feature architecture
    for F-TaskList has its screen at `/`, and F-Navigation's current feature architecture
    screen is `/navigation`, but the saved feature-plan UI checks for both use
    `/local/tasks`. The feature-plan seals are close to the architecture timestamp, so this
    is primarily how the feature planner/task author maps UI entry points (it used an HTTP
    endpoint or another feature's path rather than the feature's screen route). The
    planning checkpoint also has no architecture-revision key on completed features, so a
    feature plan cached from an earlier revision could survive an architecture change; that
    needs a separate validity check.
  - Fix path for a follow-up: classify a feature's surface from its architecture routes
    (endpoint-only features should be api/service, not web-with-a-page), allow
    screen-less service features and component-only navigation, enforce that UI
    task/journey checks use the architecture page route rather than an HTTP API path, and
    validate cached feature plans against the current architecture/feature-architecture
    revision. This requires a feature-architecture/planning/resume change and replanning;
    it is separate from the document-authoring change. Until then the new docs will keep
    showing the plan's mapped routes and extra screen rather than hiding them.
- 2026-12-15 — Rebuilt and installed the desktop app. The installed `harnessd-main.js` now
  contains `design-doc@1`, `design-doc.role`, `planning.docs.authored` and the
  `authorDesignDocs` wiring. I then triggered a real retry from the installed CLI against
  the rebuilt app sidecar, in the todo chat session:
  - The retry resumed discovery, spec expansion, research, architecture and all 7 cached
    feature plans. It applied the deterministic G1/G2/G3 repairs and the feature-planner
    repair for the F-CrossCuttingRules leaf split, then completed the planning stage in
    2,411,955 ms (40m12s). The F-CrossCuttingRules feature plan grew from 4 to 19 tasks;
    the accepted plan has 54 tasks total, 7 features, 54 task files and 5 diagrams. The
    `.ef-harness/draft` directory was removed.
  - The installed app's `authorDesignDocuments` then authored all 9 final design documents
    with 0 fallbacks and 0 skipped documents:
    - `ARCHITECTURE.md` — 2,423 words, 27 paragraphs, 16,347 bytes, 171 lines;
    - feature documents — F-AboutPage 1,972/22, F-CrossCuttingRules 1,611/26,
      F-DateUtilities 1,349/17, F-LocalStoragePersistence 1,946/20, F-Navigation 1,528/19,
      F-PrivacyCompliance 1,707/24, F-TaskList 1,864/26 (words/paragraphs);
    - `master-plan.md` — 1,974 words, 22 paragraphs, 15,518 bytes.
  - `.harness/views` is generated as the state-graph export: 92 files including
    `overview.mmd` plus architecture, feature, task, requirement and check views. The full
    `.ef-harness/plans` pack is final. This satisfies the full-pack and views portion of
    the goal. The app now reports the plan ready for approval; its build-budget check
    shows $6.86 remaining against a $7.95 build estimate, so the build was not started.
  - The plan-data caveat above is still visible in the final documents: the architecture
    and plan describe two pages, while F-Navigation uses `/local/tasks` for the task-list
    page and F-LocalStoragePersistence documents a `/localstoragepersistence` diagnostic
    page. The document author is faithfully describing the accepted plan; hiding those
    facts would make the documents lie about what will be built. Fixing them requires the
    feature-architecture/surface and UI-route change described above plus a replan.
- Remaining follow-up:
  - Decide whether to change the feature-architecture screen/surface policy and UI-route
    mapping described in the plan-data bullet above. That is a separate planning change,
    not part of the document-authoring change.
  - The `.harness/views` exporter is intentionally unchanged; it remains the state-graph
    view. The authored design documents live in `.ef-harness/plans`.
