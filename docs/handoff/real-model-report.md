# EF Harness Real-Model Proof Report

## 1. Verdict
No — EF Harness cannot yet finish building a working greenfield app with a real model, because Wave 1 Task 1 is blocked on every greenfield project by an empty `name_registry` in `build-coordinator-task.ts` (`check10.unregistered-name` rejects the architecture's own tables, indexes, and env vars) and by `ast.marker` rejecting lowercase `"todo"` inside string literals. Before coding, however, EF's discovery, spec expansion, architecture, and planning pipeline now runs end to end cleanly on a real model: our 8 committed fixes cut Run A's planning cost from $1.186 to $0.620 ($0.486 excluding 3 pause-timeout retries), eliminated all 8 wasted Phase 0 `taskAuthor` LLM calls, removed false-positive narrative `TODO/TBD` rejections, cut `project-local-critic` prompt tokens by 50.9%, and eliminated the 306.7s stub-lockfile stall and Windows >260-char `git worktree` / `git add -A` crashes. Fixing the 4 non-editable blockers in Section 7 should unblock full Wave 1–3 builds.

## 2. Run summary
| Run | Finished? | Time (model / wall) | Calls | Tokens (in / out) | Rejected answers | Repair rounds | Questions asked | Works when used? |
|---|---|---|---:|---|---:|---:|---:|---|
| A v1 (to-do, pre-fix) | No (Wave 1 `R3` deadlock) | 29.7m / ~65m | 46 | 287,679 / 39,154 | 5 (1 arch JSON, 3 narrative `TODO`, 1 Stage 0 `R3`) | 4 | 2 | No (never built) |
| A v2 (to-do, post-fix) | No (Wave 1 `check10` + `ast.marker`) | 20.5m / ~45m | 25* | 131,704 / 22,109 | 1 (`completeness_gate` 4 findings) | 1 (+3 pause timeouts) | 2 | No (blocked Wave 1) |
| B (vague bakery shop) | No (Wave 1 `check10`) | 21.0m / ~20m | 40 | 194,502 / 23,564 | 6 (1 empty JSON slip, 4 `taskAuthor` key/min-len, 1 `check10`) | 5 | 7 (+autopilot for 8) | No (blocked Wave 1) |
| C (follow-ups on A) | Skipped (blocked on A) | — | 0 | 0 / 0 | 0 | 0 | 0 | Not run |

*\*Run A v2 includes 3 idle-pause timeout retries (`#015`, `#016`, `#019`) during session restart; excluding them, A v2 planning used 16 calls (81,201 in / 16,690 out = $0.494).*

## 3. Cost estimate ($3/M in, $15/M out) and top 5 wastes
- **Run A v1:** $1.450 ($0.863 in + $0.587 out) — planning $1.186, Wave 1 deadlock $0.264.
- **Run A v2:** $0.727 ($0.395 in + $0.332 out) — planning $0.620 ($0.494 clean), Wave 1 $0.107.
- **Run B:** $0.937 ($0.584 in + $0.353 out) — discovery $0.113, spec/research/arch $0.114, planning $0.643, Wave 1 $0.067.
- **Five biggest wastes (measured on Run A v1 baseline, $1.450 total, and Run B, $0.937 total):**
  1. `narrativeWriter` prose docs (~35.6% of A v1, $0.516; 32.1% of B, $0.301): 4 docs cost 53k–98k input tokens because the full `<project_snapshot>` + style guide (~9k tokens) is re-sent on every doc, plus 3 false-positive `TODO` retries in A v1.
  2. `taskAuthor` on unexecuted Phase 0 tasks & oversized context (~25.4% of A v1, $0.369; 28.7% of B, $0.269): half of A v1's 16 calls authored `P0.1`–`P0.8` (never executed by workers; fixed in `89e353a7`, saving 8 calls on Run B).
  3. Deadlocked / re-scheduled Wave 1 worker turns (~18.2% of A v1, $0.264; 14.7% of A v2, $0.107): `R3` deadlock + post-`flag_blocked` loops in A v1; `check10` + coordinator re-scheduling after `flag_blocked` in A v2.
  4. Duplicate contract & rule bloat in `feature-planner@1` / `spec-expansion` (~9.5% across runs): `feature-planner@1` repeats every contract 4 times (`<project_snapshot>`, `architectureContext.contracts`, `ownedEndpoints`, `input.contracts`), and `M04` expands 9 HTTP codes × every endpoint (82–113 requirements for tiny local apps).
  5. Broken MDN `research` scrapes + redundant `clarify@1` / critic re-runs (~5% of B, ~$0.045): MDN HTML scrapes return only the navigation bar (`Skip to main content...`), forcing `blocked: true` every run; Run B also ran `discoveryStrongerReviewer` 3 times and `clarify@1` 5 times (including twice on `Q-PSO-01`).

## 4. Rejected or misread honest answers
1. **`architecture` (A v1):** Missing required top-level keys (`product`, `quality_targets`, `screens`, `operations`, `open_questions`) omitted from the prompt's schema snippet -> rejected; **fixed** in `4df4e6a2` (A v2 and B both passed on 1st try).
2. **`narrativeWriter` (A v1, 3×):** Honest docs linking `../tasks/013-todo-page-template.md` and naming `todo-server` -> rejected by `/\b(?:TODO|TBD)\b/i`; **fixed** in `7ad5b5a8` (0/8 narrative rejections across A v2 and B).
3. **Stage 0 `R3` gate (A v1):** Worker imported `node:sqlite` in `src/taskstorage/task-store.ts` -> rejected because no `src/db/*` module existed; **fixed** in `36140ed3` (A v2 and B passed Stage 0 on 1st try).
4. **Completeness gate `check10.unregistered-name` (A v2 & B):** Honest SQLite stores creating `tasks` (`TODO_DB_PATH`, `idx_tasks_status_created_at`) and `cake_orders` (`BAKERY_DB_PATH`, `idx_cake_orders_status_pickup`) -> rejected because `build-coordinator-task.ts` passes empty `registry: { names: [] }` on greenfield projects; **not fixed** (non-editable file, see Section 7).
5. **Completeness gate `ast.marker` (A v2):** Default path `"data/todo.db"` -> rejected as `Unfinished marker "todo"`; **not fixed** (non-editable file, see Section 7).
6. **Discovery keyword trigger (B):** Bakery owner wrote `"message on top"` of a cake -> EF triggered email/SMS `messaging.opt_out` ("unsubscribe") and `messaging.delivery_failure` ("bounce, retry, and dead-letter") and kept asking even after user clarified `"We don't send emails or texts"`; **not fixed** (needs phrase/domain disambiguation in discovery corpus matcher).
7. **Discovery delegation (B):** Bakery owner wrote `"Just pick sensible simple defaults for the rest"` -> `batch-resolve@1` delegated `privacy.activation`, but EF rejected delegation and re-asked `Q-PSO-01` ("GDPR and CCPA export and erasure") until `discovery.autopilot` was called; **not fixed**.
8. **`taskAuthor` (B, 4×):** Used key `steps` (3 items) instead of `scope_steps` (5–9 items) and 3 `edge_cases` instead of 4–8 -> repaired cleanly via RFC 6902 patch; **not fixed** (schema requires explicit top-of-prompt key list).

## 5. Unclear or misleading prompts (with better wording)
1. **`batch-resolve@1` (`infer-or-ask@1`):** Skill example shows camelCase (`criterionId`, `missingDetail`) while closed schema requires snake_case (`criterion`, `missing_detail`, 11 mandatory keys). *Better:* Update the skill JSON example to use the exact 11 snake_case keys.
2. **`oracle-author@1`:** Prohibits `"private src/... path"` while `visibleExamples` passes `"entryPoint": "src/taskstorage/task-store.ts"`. *Better:* Strip `src/...` paths from `visibleExamples` or allow exported symbol names consistently.
3. **`worker-loop` prompt:** Duplicates the entire `System 1` kernel text inside `[zone:kernel]`, and `could:` lists dotted tool names (`kb.search`, `harness.run`) while tool schemas use underscores (`kb_search`, `harness_run`). *Better:* Drop the duplicate `[zone:kernel]` copy and list exact underscore tool names.
4. **`opening-review@1`:** Demands exact 0-based character `start`/`end` offsets (error-prone for any LLM) and omits allowed `domains[].pack` names. *Better:* Match quotes by substring in code instead of requiring integer offsets, and list valid pack IDs.
5. **Discovery user cards (`Q-CORE-15`, `Q-PSO-01`, `Q-PSO-02`, `Q-NTF-04`):** Exposes developer jargon (`GDPR/CCPA`, `conflicts_with`, `dead-letter row`, `PII`) to a non-programmer bakery owner. *Better:* Hide technical/compliance packs on local single-machine apps or phrase in plain shop-owner language.

## 6. Fixes committed (all with failing-first tests)
1. `f7306307` — `packages/planner/src/sequential-runner/git-workspace.ts` (`git-workspace-attempt-folder.system.test.ts`): pass `-c core.longpaths=true` on Windows checkouts. Unblocked `git worktree add` on >260-char `.ef-harness/plans/docs/*` paths.
2. `dfeacbcd` — `packages/planner/src/sequential-runner/git-workspace.ts` (`git-workspace-attempt-folder.system.test.ts`): persist `git config core.longpaths true` in repo config on Windows. Unblocked `native-worker-driver`'s `git add -A` in A v2 and B.
3. `36140ed3` — `packages/worker-loop/src/stage0/shift-left-gate.ts`, `native-worker-loop.ts`, `context-builder.ts` (`stage0.system.test.ts`, `boundaries.test.ts`): only fire `R3` when a DB module exists; stop immediately on `flag_blocked` and consecutive prose loops; dedupe `items [...]` history. Unblocked Stage 0 in A v2 and B; eliminated 2+ wasted turns and history bloat.
4. `7ad5b5a8` — `packages/planner/src/design-docs/validate.ts`, `dependency-population.ts` (`validate.test.ts`, `dependency-population.test.ts`): ignore `todo` inside identifiers/paths/code in narrative validator; fast-fail stub `pnpm-lock.yaml`. Cut narrative rejections from 3 -> 0 and dependency population from **306,700 ms -> 48–55 ms**.
5. `e2dabbb0` — `packages/discovery/src/prompts/project-local-critic.ts` (`prompts.test.ts`): remove doubled instruction/language/transcript. Cut critic input tokens from **2,068 -> 1,015 (−50.9%)** in A v2.
6. `4df4e6a2` — `apps/daemon/src/pipeline/spec-expansion-cells.ts`, `apps/daemon/src/prompts/spec-expansion.ts`, `system-architect.ts` (`ears-matrix.test.ts`): fix `"shopper"`, `"entity.entity."`, `"cu → ff_expired"`, scale `domain-spec@1`, list all 24 `system-architect@1` keys. Architecture passed on 1st try in A v2 ($0.142 -> $0.063, −55.8%) and B.
7. `89e353a7` — `packages/planner/src/task-author/author.ts` (`author-incremental.test.ts`): author Phase 0 recipe tasks deterministically without LLM calls. Cut `taskAuthor` from 16 calls (A v1) to 0/7 leaf-only calls (B saved 8 Phase 0 calls, −53%).
8. `dc2eb06a` — `apps/daemon/src/pipeline/spec-expansion-project-graph.ts` (`ears-matrix.test.ts`): omit fake `role.visitor`/authn/authz, fake `integration.persistence` webhooks, and `personal_data` on single-user local apps. Removed all fake sign-in and webhook requirements in A v2.

## 7. Exact changes needed in non-editable files
1. **`apps/daemon/src/execution/build-coordinator-task.ts` (`executeTaskAttempt`, lines 644–657) & `build-coordinator-verify.ts` (line 325):**
   - *Before:* Passes `...brownfieldLeafAuditFields(brownfieldGateInput(runtime))`, leaving `registry: { names: [] }` on greenfield builds.
   - *After:* Load registered names from `runtime.stateDb` (`SELECT kind, name, owner_feature FROM name_registry` via `bindNameRegistry(runtime.stateDb)`) and merge into `registry.names` for greenfield builds (plus register `db_index` names in `persist-skeleton.ts`), so `check10.unregistered-name` allows the architecture's own tables, indexes, and env vars.
2. **`packages/completeness-gate/src/ast-scanners/terms.ts` (`markerExpression`, lines 18–25) & `markers.ts` (`scanTypeScriptMarkers`, lines 45–55):**
   - *Before:* Runs case-insensitive `\b(?:TODO|FIXME|XXX|HACK)\b` across every string literal (`"data/todo.db"` fails `ast.marker`).
   - *After:* In string literals/templates (outside comments), require uppercase `TODO`/`FIXME` followed by `:` or whitespace/paren (or exclude file paths/URLs/identifiers like `todo.db`, `todo-list`), keeping comment scanning strict.
3. **`apps/daemon/src/execution/build-coordinator-task.ts` (`executeTaskAttempt`, lines 581–604):**
   - *Before:* Checks only `spendStopped = run.result?.outcome === "budget_exhausted"`, falling through to `git.commitAll` and re-scheduling on `outcome === "blocked"`.
   - *After:* Add `const blocked = run.result?.outcome === "blocked";` and if `blocked`, emit `build.task_held` (reason `"worker_blocked"`), mark the task blocked/paused, and `return { taskId: task.taskId, outcome: "held" }` instead of re-auditing and looping.
4. **`apps/daemon/src/bootstrap/daemon-server.ts` (line 2115):**
   - *Before:* Writes `build-activity.json` under `~/.local/state/ef-harness/` even when `EF_HARNESS_PROFILE` is set (causes `EPERM` rename warning on Windows).
   - *After:* Default `build-activity.json` under `profileDir` when `EF_HARNESS_PROFILE` is set and `EF_BUILD_ACTIVITY_FILE` is unset.

## 8. What could not be verified & stronger-model bias
- **Could not verify:** End-to-end Wave 1–3 code generation, clean verifier execution, feature merge onto `harness/integration`, browser UI testing on `127.0.0.1` for Runs A and B, and Run C follow-up edits (`"Change the button text to Save"`, `"Add due dates to the tasks"`), all blocked by Section 7 item #1 (`check10.unregistered-name`).
- **Stronger-model bias:** Being a frontier model made planning look cleaner than a mid-priced model would see: I computed exact 0-based character offsets in `opening-review@1`, navigated `batch-resolve@1`'s camelCase-vs-snake_case conflict on the first try, hit all 24 `system-architect@1` keys and closed `feature-planner@1` / `oracle-author@1` schemas with 0 retries in A v2, and wrote valid RFC 6902 patches for `taskAuthor`. A weaker/cheaper model would incur significantly more schema-repair retries across discovery and planning.

## 9. Repeat commands and commit IDs
- **Repeat Run A:** `node --import tsx tools/real-model/run.ts start --dir tools/real-model/runs/run-a-check --title "Simple To-Do List" --mode custom` then `node --import tsx tools/real-model/run.ts send --dir tools/real-model/runs/run-a-check --text "Build me a simple to-do list app. I want to add tasks, tick them off and delete them, and they should still be there when I come back."`
- **Repeat Run B:** `node --import tsx tools/real-model/run.ts start --dir tools/real-model/runs/run-b-check --title "My Shop" --mode custom` then `node --import tsx tools/real-model/run.ts send --dir tools/real-model/runs/run-b-check --text "An app for my shop"`
- **Commits on `feat/real-model-proof`:** `548c35fb`, `5a484d04`, `f7306307`, `36140ed3`, `7ad5b5a8`, `e2dabbb0`, `4df4e6a2`, `cf62af3f`, `1a861495` (merge `4a1a6dcc`), `89e353a7`, `dc2eb06a`, `dfeacbcd` (plus this report & DONE commits).
