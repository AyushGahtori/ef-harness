# Plan 25: targeted repair (≤3 visible passes), gaps prevented up front, cost cut, log bugs fixed

Written 2026-12-11 by the orchestrator, from the live Swipe Shop run (`proj-779bd7685ef0af59`, $4.31, more than an hour with no stall, **3 full passes**), the live `harnessd.jsonl`, the code, and `docs/handoff/19-token-cost-audit-report.md`.
Every item gives **evidence → root cause (file:line) → exact fix → test → mistakes to avoid**. Agents should not need to investigate again; they verify the cited lines and implement.

---

## 0. Verdict

- **Finding gaps is the most valuable step. Keep it and make it louder.** The checker (`checkPlanCompleteness`, `findContradictions`) makes no model call and catches exactly what a small build agent would turn into bugs.
- **The repair is broken in three ways:**
  1. **It redesigns instead of patching.** `pipeline-orchestrator-execute.ts:696-708` deletes every offending feature from `completedFeatures` and calls `planOnce()` again. Each such feature gets a fresh feature-planner call at effort `max`. Its task ids and packets change, so their hash changes, so `reuse()` (`packages/planner/src/task-author/author.ts:176-185`) misses, so **every task of that feature is re-authored** at effort `high`.
  2. **It names every feature**, because the gaps below exist in every feature.
  3. **It cannot converge.** The main gaps come from our own code: the gate demands things that the planner is never told. A redesign recreates them. The log proves it: `planning.gate_repair` attempt 1 (14:12) and attempt 2 (15:04) both list all 7 features with the same G2 messages.
- **Cost of that today:** about $2 of $4.31 went to passes 2 and 3.
- **The fix in one sentence:** prevent the code-side gaps in pass 1; close the rest with deterministic code first, then patch only the named task or feature with a small model call. At most 3 passes, stop early when nothing improves, and show every pass and gap in the UI.

---

## 1. Root causes of today's gaps, each with its exact fix

### 1.1 G2: "page_route `/` has no task writing `src/app/page.tsx`" (the biggest one, in every feature)

**Evidence.** The latest `planning.gate_repair` message is all G2. Examples:
- `F-Auth G2: page_route / has no task writing src/app/page.tsx`
- `page_route /login … src/app/login/page.tsx`
- `http_route /api/auth/magic-link/request … src/app/api/auth/magic-link/request/route.ts`

**Root cause: three parts of the code disagree.**
1. The gate takes the route list from the **architecture's feature `names`** entries (`kind` `page_route` or `http_route`; `planning-plan-gate.ts:100-126`). For Next.js it requires the exact file from `nextRouteFile()` (`plan-completeness-gate.ts:126-134`): `src/app/<segments>/page.tsx` or `…/route.ts`, with `:id` becoming `[id]`.
2. The feature planner is **never given those routes or file names.** `architectureContextFor` (`apps/daemon/src/pipeline/planning-stage-support.ts:190-215`) only passes `ownedEndpoints` and `consumedEndpoints`, derived from **contracts**. Pages (`page_route`) aren't passed at all, and neither are `http_route` names without a contract.
3. The feature validator only **allows** App Router files (`NEXT_APP_FILE_GLOBS`, `packages/planner/src/feature-plan/scope.ts:134`, used in `validate-plan.ts:238`). It never **requires** them. No prompt mentions `src/app` (grep of `packages/planner/src/prompts` and `feature-plan` finds nothing). So the model naturally writes `src/features/profiles/routes/profile-get.ts`, and the gate fails it.

**Exact fix (Agent D: planner; Agent C: daemon plumbing).**
1. **Plumbing (C).** In `planning-stage-support.ts` `architectureContextFor`, add
   `requiredRouteFiles: { kind: "page_route" | "http_route"; route: string; file: string }[]`.
   Compute it from that feature's `names` routes (same source as `routesFromArchitecture` in `planning-plan-gate.ts:100`), with `file = nextRouteFile(route)` when the stack is Next.js. For other stacks, leave it empty.
   - Export `nextRouteFile` and `isNextjs` from `@ef-harness/planner` if they aren't exported already. **Do not copy the logic**: one function, two users.
   - Add the field to the context type in `packages/planner/src/feature-plan/types.ts` (or wherever `ArchitectureContext` lives) and to `feature-plan-guard.ts:73-79`, the same way `ownedEndpoints` is passed.
2. **Prompt (D).** In the feature-planner prompt (find it with `grep -rn "feature-planner" packages/planner/src/prompts`), add a **"Required route files"** block that lists each `route → file` and states the rule:
   - every listed file must be in exactly one task's `files` and `writeScope`;
   - the file is a thin adapter: a page renders the feature component; a route handler parses input, calls the feature service, and returns the envelope;
   - the logic lives in the feature root.
   - Include one example (a page task and a route task).
   - Bump the prompt version and regenerate `packages/planner/tests/prompts/prompt-hashes.json` with the repo script.
3. **In-call validator (D).** In `validate-plan.ts` `assertArchitectureRules`, after the root check: for each `requiredRouteFiles` entry not in any task's `files`, throw
   `FeaturePlanError("route_file_missing", "Route <route> needs a task that writes <file> (a thin adapter that calls this feature's code). Add it to an existing task or add one task.", { route, file })`.
   This fires **inside the feature's own call**, so the existing in-call patch loop (`MAX_FEATURE_REPAIRS = 2`, `planning-stage-support.ts:217`, effort `low`) fixes it for a few cents. It never reaches the global gate.
4. **Deterministic fallback (C, rung R0 in §2).** If a route file is still missing after the in-call patch, **generate a task** with no model call:
   - `id: <feature>-route-<slug>`, `files` and `writeScope` `[file]`, `level: "Junior"`;
   - `dependsOn`: the feature task that exports the handler or component for that route (matched by name or contract), else the feature's integration task;
   - one visible check `GET <route>` (page) or `<METHOD> <route>` (API).
   - Log `planning.repair.route_adapter_added`.

**Tests.**
- **Unit (`validate-plan`):** a Next.js context with `requiredRouteFiles` `[/login → src/app/login/page.tsx]` and a plan without it throws `route_file_missing`; adding it passes.
- **Unit (R0):** the adapter-task generator produces a valid task that passes `checkPlanCompleteness` G2.
- **Regression:** a non-Next.js stack still passes with no `requiredRouteFiles`.

**Mistakes to avoid.**
- Don't loosen G2.
- Don't hardcode Next.js anywhere except `nextRouteFile` and `isNextjs`.
- Don't put route logic in the adapter.
- `[id]` segments must match `nextRouteFile` exactly; reuse the function.

### 1.2 Contradiction: "`POST /api/auth/magic-link/request` is not a route of any contract"

**Evidence.** `planning.contradictions` at 14:57 lists `route_not_in_contracts` for the magic-link request and exchange, `GET /api/auth/session`, `POST /api/auth/logout`, `GET /api/cities`, and `/api/cities/nearby`.

**Root cause.** The architecture declares these as feature `names` (`http_route`), but the architecture's **contracts** list doesn't include them. `findContradictions` (`packages/planner/src/plan-quality/contradictions.ts:125-145`) checks routes in the task text against contracts plus `phase0Routes` only. So the architecture contradicts itself, and the tasks are blamed. Rewriting tasks can never add a contract.

**Exact fix (C).**
1. **At the end of the architecture stage** (`apps/daemon/src/pipeline/architecture-stage.ts`, where the locked skeleton or contracts are finalized), add a deterministic **"contract completion"** step. For every active feature's `http_route` name with no contract route matching it (use `routeMatches` from `validate-plan.ts`), add a **stub contract**:
   - `{ id: "contract:<feature>:<method>-<path-slug>", featureId, route: "<METHOD> <path>", requestType: "unknown", responseType: "unknown", consumers: [] }`;
   - mark it `origin: "derived"` so the docs can say "shape decided by the feature plan".
   - Log `architecture.contracts.completed` with the count.
2. Because `ownedEndpoints` comes from contracts, the feature planner then sees these routes, and its `check_route_not_owned` errors stop too.
3. **Optional (R3 rung):** if the request and response shape matter, one architect call at effort `low` fills in the stub shapes. Only stubs that a check reads go into that call.

**Tests.**
- An architecture with a `names` `http_route` and no contract → after completion it has a contract, and `findContradictions` reports no `route_not_in_contracts` for it.
- An existing contract is never duplicated (method and path normalized).

**Mistakes to avoid.**
- Method parsing: a name may be `/api/x` without a method. Use the method from the name's `method` field, and default to `GET` for reads only if the field is null.
- Don't create contracts for `page_route`.

### 1.3 The LEAFGROUP self-contradiction: tasks replaced by generic template text

**Evidence.** There were 10 `planning.task_author.fallback` lines today, nearly all reading `contains the generic or internal phrase "LEAFGROUP-"; say something specific to this task` (for `core-leaf-001…004`, `core-wiring`, and others). In the checkpoint, task packets show `must: [{ id: "LEAFGROUP-007", text: "<one long paragraph mixing images, budget, likes, matching…>" }]`.

**Root cause.**
- `planning-leaf-tasks.ts:11-30` creates internal group ids `LEAFGROUP-NNN` and puts the members' texts together.
- `packages/planner/src/feature-plan/worker-brief.ts:26` builds `must: requirements.map(r => ({ id: r.id, text: r.ears }))` with the **group** id and the merged text.
- The task writer is shown that id and echoes it.
- `task-author/validate.ts:14` (`AUTHOR_BLOCKLIST` contains `"LEAFGROUP-"`) rejects the output. After 2 repairs, `author.ts` `derived()` (`:188-199`) replaces the task with `deterministicTaskDetail`, the generic template.

So **we feed the model a word, then fail it for saying it.** The quality loss is double: a generic task, plus a blob requirement.

**Exact fix (D).**
1. **Expand groups before any prompt.** Where the task-author packet and worker brief are built, map requirement ids through `expandRequirementIds(ids, memberIdsByGroupId)` (already in `planning-leaf-tasks.ts:323`). Each member keeps its own id (e.g. `REQ-profile-budget`) and its own EARS sentence.
2. **Keep only what's relevant, at most 5 per task.** Rank the members by overlap with the task's `entityIds`, `touches`, `exports`, the words of its goal, and its files. Keep the top 5. The rest go to a single line: "Other requirements of this feature are owned by other tasks."
3. Never show `LEAFGROUP-` to a model: add `assertNoInternalIds(promptText)` in the prompt builder that throws in tests and logs in production.
4. Keep `"LEAFGROUP-"` in `AUTHOR_BLOCKLIST` as a last guard, since it can no longer be triggered by our own input.
5. G3 (`plan-completeness-gate.ts:211`) stays as it is.

**Tests.**
- A packet built for a task whose requirementIds = [LEAFGROUP-007] has 1–5 `must` entries with member ids and no `LEAFGROUP` substring.
- A fake model echoing the ids passes validation.
- A snapshot test of one packet.

**Mistakes to avoid.**
- `requirementIds` on the **plan** may stay as group ids if the traceability compiler needs them (`planning-master-plan.ts:369` skips group ids). Change only what the **model sees**.
- Don't drop requirements from traceability.

### 1.4 G4: "task `checkout-orchestration` consumes `getMatch` from `matches-feature-integration` but does not depend on it"

**Evidence.** These are warnings at 14:57 and 15:04 (they don't block, but they make wrong build orders).

**Root cause.** `planning.real_dependencies.added` adds edges within the known export map. Exports of **another feature's integration task** aren't in that map: there's also a `planning.real_dependencies.unowned` warning for `catalog-ui` and `auth-wiring`.

**Exact fix (C).** In the step that logs `planning.real_dependencies.added` (grep in `apps/daemon/src/pipeline`):
- build the export map from **all** tasks of all features, the integration tasks included;
- add the missing edge `consumer → producer`;
- before adding, check for a cycle (DFS over `dependsOn`); if it would create one, keep the warning and pass it to R2 for that feature.

**Tests.** The exact log case: Checkout's `checkout-orchestration` consumes `getMatch`, which Matches' integration exports → the edge gets added. A cycle case → no edge, and a warning.

### 1.5 G5: "check `unit-checkout-buy-now` is a module check but expects a prose sentence"

**Root cause.** `expectsProse` (`plan-completeness-gate.ts:109-112`) flags `expected` text of 6 or more words without code-like characters. The feature planner writes `expected` as a sentence. The prompt doesn't forbid that.

**Exact fix (D).**
- Add to the feature-planner prompt and schema guide: "`expected` is a value or shape (`{ ok: true, orderId: string }`, `200`, `[]`, `throws BudgetError`), never a sentence".
- Add the same rule as an **in-call validator** error `check_expected_prose`, so it's fixed in-call.
- R1 handles leftovers: rewrite only that check, effort `low`.

---

## 2. The new repair loop (Agent C)

### 2.1 Gap ids

- Give every completeness failure and contradiction a stable `gapId = "<rule>:<featureId>:<subject>"` (the `subject` already exists on `CompletenessFailure`, `plan-completeness-gate.ts` `add()`).
- Contradictions: `"C:<type>:<route or export>"`.

### 2.2 The ladder: what runs for each gap

| Rung | When | How | Model | Approx. cost |
|---|---|---|---|---|
| **R0** | G2 route file, G4 edge, contract stub, G5 trivial (`expected` is a quoted literal inside the sentence) | Deterministic code (§1.1.4, §1.2, §1.4) | none | $0 |
| **R1** | One task's text or check is wrong (G5, a weak check, a task author fallback) | Re-author **only that task**, given `{gap message, current packet, current detail}` | task writer, effort `low` | ~$0.005 |
| **R2** | A feature misses a task or behaviour (G1 contract with no producer, G6 capability, G2 handler missing) | **Feature patch call:** send the current feature plan and the list of gaps for that feature; the model returns a **patch** (`addTasks`, `changeTasks`, `removeTaskIds`, with a reason per change), validated by `applyPatchedOutput` (`planning-stage-support.ts:225`) and the normal validator | feature planner, effort `high` | ~$0.02 |
| **R3** | A contract shape is needed | Architect patch of the stub shapes only | architect, effort `low` | ~$0.01 |
| **Stop** | Pass budget used, or no progress | `plan_incomplete` with the plain list, plus **Retry** and **Accept with warnings** (G4 and G5 only) | none | $0 |

**Key code changes.**
1. **`pipeline-orchestrator-execute.ts:694-709`: replace the loop.** Don't `delete completedFeatures[featureId]`. Instead:
   ```ts
   for (let pass = 1; pass <= MAX_REPAIR_PASSES && hasBlocking(planResult); pass++) {
     const gaps = gapsOf(planResult);                       // §2.1
     emitPass(pass, gaps);                                    // §3
     const r0 = applyDeterministicRepairs(completedFeatures, gaps);   // §1.1.4, §1.2, §1.4
     const r1 = await patchTasks(gapsNeedingTaskPatch(gaps));          // only named tasks
     const r2 = await patchFeatures(gapsNeedingFeaturePatch(gaps));    // only named features, as patches
     planResult = await recheck();                            // re-runs gate + contradictions on the patched plan
     if (blockingCount(planResult) >= gaps.blocking.length) { log("planning.repair.no_progress"); break; }
   }
   ```
2. **`recheck()` must not re-run feature planning.** Split `planningStage.run` so the **assemble, author changed tasks, compile, gate** part can run alone on the current `completedFeatures`. Feature planning is skipped because every feature hits `cachedFeatureStillMatches` (`planning-stage-support.ts:456-459`), so a plain `planOnce()` with the patched features also works. Verify that cached features make **no** feature-planner call (the log line is `planning.feature.resumed_from_checkpoint`).
3. **Task re-authoring only for changed tasks.** `reuse()` keys on `hash`. Patching a feature must keep unchanged tasks **byte-identical**, so their hash and stored detail are reused. Add a test: patch one task of a 6-task feature → exactly 1 task-author call.
4. **Constants.** In `planning-gate-repair.ts:5`: `MAX_REPAIR_PASSES = 3` (it replaces `MAX_GATE_REPAIR_ATTEMPTS = 2`). Add `REPAIR_SPEND_CAP_RATIO = 0.5`: if the repair spend so far exceeds 50% of the first pass's planning spend, stop with the list. The spend comes from the gateway ledger by project.
5. **Never redesign inside the loop.** A full feature re-plan only happens on an explicit owner action, "Re-plan feature X", or a normal Retry after a stop.
6. **`finalGateRepair` and `gateRepairNotes`** stay, but they're only used by the R2 patch prompt.

**Tests (fake models).**
- Pass 1 has 3 G2 gaps → R0 closes them → 0 feature-planner calls, 0 task-author calls except for the new adapter tasks.
- A G1 gap → exactly 1 R2 call for that feature, at most N task calls for the changed tasks.
- Gaps that don't shrink → stop after 2 passes with `planning.repair.no_progress`.
- The spend cap stops the run.
- A Retry after a stop continues with checkpoints intact.

**Mistakes to avoid.**
- A fixed gap must be verified by the **re-check** (its gapId gone), never assumed.
- An R2 patch that removes tasks not named in the gaps is rejected.
- Keep `phase0` owners (G7/G8 with no feature) out of R1 and R2. They go to the stop list.
- Don't hold a model call open while the database lock is held.

---

## 3. UI: show passes, gaps and changed files (Agent B)

**Events (daemon, C emits; small payloads):**
- `planning.repair.pass { pass, max, gapsBefore, gapsAfter }`
- `planning.gap { gapId, rule, featureId, label, state: "found" | "fixing" | "fixed" | "left", rung: "auto" | "task" | "feature" | "architect" }`, where `label` is plain words, e.g. "the /login page", "the getMatch link from Checkout to Matches"; reuse `plainMissingList` wording in `planning-plan-gate.ts:285-300`
- `planning.files_changed { files: string[] }`, at most 20 paths per event

**Plugin (`apps/opencode-plugin/src/server/live-progress.ts`, `gui/view-model.ts`, the header surface):**
- Under the header ("EF · Desktop · Planning · $x"), a compact block:
  - `Checking plan · pass 2 of 3`
  - `Gaps: 9 found → 2 left ▸`, which expands to one line per gap: `✓ /login page: route file added (auto)`, `⟳ Checkout → Matches link (fixing)`, `✗ Cities API: contract shape (asking architect)`
  - `Files changed: tasks/012-login-route.md, features/F-Auth.json …`
- **In chat:** one line per pass start and end ("Plan check found 9 gaps. Fixing them: pass 1 of 3"), plus the gap lines.
- **On stop:** `Planning stopped after 3 passes · 2 gaps left · [Retry] [Accept with warnings]`. Accept is enabled only if all remaining gaps are G4 or G5.

**Tests:** view-model maps the events to the block; the gap state changes from found to fixed; the stop card shows its buttons.

---

## 4. Prevent gaps in pass 1 (Agent D, with §1)

- Every validator rule has a prompt line and one example. This is the rule behind three failures this week: `missing_visible_check`, the leaf requirement, LEAFGROUP. Add a test that, for each `FeaturePlanError` code, finds the matching text in the prompt (a table `code → prompt sentence`).
- The feature planner receives its required route files (§1.1), owned and consumed endpoints, and the `expected`-format rule (§1.5).
- Bump each prompt version and regenerate the hashes.

---

## 5. Task quality for a small build agent (Agent D)

The target is **a Haiku-class agent at medium effort one-shots each task**: no guesses left, but no literal code.

1. **Keep the current structure**, which is good:
   - goal;
   - owned files;
   - a checklist of steps with exact names, signatures and shapes;
   - edge cases with expected behaviour;
   - invariants;
   - exports and handoffs;
   - acceptance.
2. **Allow short code peeks, ban code bodies.** In `task-author/validate.ts` add:
   - any fenced block or inline code longer than 5 lines → error `code_body`, "give the signature and shape, not the implementation";
   - signatures and type shapes are allowed.
3. **Focused requirements:** 1–5 sentences per task (§1.3).
4. **Behaviour acceptance, not "file exists".** Today `Verification` has lines like "Expected output exists: `package.json`" (seen in the Default Project plan). In the renderer (`render-*` in `apps/daemon/src/pipeline` or `packages/planner/src/render`, grep `"Expected output exists"`), drop those lines when the task has at least one real check. Require each task to have at least one runnable check: a route or page check when a surface exists, otherwise a module check with a concrete `expected`.
5. **No foreign-document text.** The earlier plan quoted test-migration rules. Add a guard: a decision quoted in a task must come from this project's decisions (`knownSourceIds`, `task-author/context-packet.ts`). Add a regression test with a foreign source id.

---

## 6. Bugs from today's logs (exact causes and fixes)

| # | Evidence (today's log) | Root cause | Exact fix | Owner |
|---|---|---|---|---|
| 6.1 | `rpc.slow_sync` and `rpc.slow` **4,346× for `projects.summary`** (≈300 ms each). It's the top slow method by far; next are `discovery.controls` 652, `resume.status` 627, `connections.list` 314, `plan.get` 234 | `projectsSummaryRpc` (`daemon-server.ts:3461-3485`) **synchronously opens every registered project** with `runInProject` and reads its `stateDb` on every call, and the app polls it constantly | Cache the summary per project. Invalidate on that project's events (phase change, plan snapshot, spend). TTL 5 s. Never open a closed project for a summary; use the registry row plus the last cached values. Also find who polls (grep `projects.summary` in `ef-harness-app` and the plugin) and make it event-driven or ≥5 s | A |
| 6.2 | `loop.stall` 182× | Caused by 6.1, plus a synchronous 2.3 MB checkpoint write | 6.1, plus 6.3 | A |
| 6.3 | The checkpoint `WI-PROJECT.json` (2.3 MB) is rewritten on **every** feature or task note | `checkpoint-store.ts:225-245` merges and calls `saveAtomic` (`:162`, `writeFileSync`) with the whole document each time | Split the planning stage into **one file per feature** (`dev-checkpoints/WI-PROJECT/planning/<featureId>.json`) plus a small index. Write only the changed feature. Debounce (≥1 s, with a flush on stage end and on shutdown). Keep reading the old single file for compatibility | A |
| 6.4 | `ipc.notify_frame_too_large` 43×, e.g. `events.batch`, 2,294 events, 4.36 MB | `sendBatch` (`daemon-server.ts:3220-3246`) builds the whole batch, fails, logs an **error**, then halves recursively, so a 4 MB batch is serialized several times on the main loop. Nothing is lost, but it's expensive and noisy | Split **before** encoding: walk the events, accumulating `Buffer.byteLength(JSON.stringify(event))`, and send chunks under 1 MiB, keeping `from_seq`/`to_seq` per chunk. Log `debug` (not error) on a split. Also cap the catch-up replay on reconnect (the 2,294 events): send only the last N per project and a "resync" marker | B |
| 6.5 | Progress lines sometimes say "**$0.00 so far**" while the header says $4.31 | `live-progress.ts:193-194` uses `costUsd()`, which is `lastSpendUsd` (`opencode-plugin/src/server/index.ts:204, 405`), taken from `status().budget.usdSpent`. That's very likely a session or process figure: `projectsSummaryRpc` uses `gateway.spentMicroUsd()`, the process-lifetime spend, which restarts at 0 after a daemon restart | Use one source, the **project ledger total**, for both the header and the progress lines (the same RPC the header uses). Show the cost only when it's known; never print `$0.00` when it's unknown. Verify the source first: log both values once | B |
| 6.6 | $0.36–0.47 of task-author calls after the stage had already failed (audit §quick win 3) | `authorTaskDetails` has no abort signal | Pass `AbortSignal` from the pipeline into `authorTasks(…)` (`author.ts` worker loop) and check it before each call and in `authorOne` | C |
| 6.7 | A second daemon at launch took 56 s before it exited | `ef` and the plugin both spawn one | The plugin waits up to 20 s for `ready.json` and the pipe (with the profile check) before spawning its own | A |
| 6.8 | A corrupt `m1` blocks all startup (open since A12) | `daemon-server.ts` `startUnguarded` (~473-530) opens `m1` unconditionally | Run `healStateDatabase` on `m1` before opening; if it's still bad, start in degraded mode (projects work, the m1 features are off) and show a banner | A |

---

## 7. Cost changes from the audit (doc 19), mapped to code

| Audit | Change (exact) | Saving | Risk / guard |
|---|---|---|---|
| **F1** | `model-gateway.ts:2494` `defaultEffortForRole`: `taskAuthor` → `"off"` for `taskKind: "planning"`; keep `low` for `patch_repair` | ~$0.6 per pass (76% of task-author output is reasoning) | **A/B first:** 10 tasks with a fake replay is impossible, so run 5 real tasks once at each setting (~$0.10, owner OK) and compare the validator pass rate and fallback count. Keep it only if fallbacks don't rise |
| **F3** (only if F1 is rejected) | `DEFAULT_ROLE_MODELS.deepseek.taskAuthor` → `deepseek-flash` | ~$0.7 | Never for architect or featurePlanner |
| **F2** | In `planning-feature-model.ts` near `recordFallback` (`:264-288`): if any feature is templated or the key read failed, **don't start `authorTaskDetails`**; retry the key read once | up to $0.6 per bad run | none |
| **F6** | Fix the oracle schema example so `requirement_ids` is always an array (`packages/planner/src/prompts`, oracle-author) | small | none |
| **F4** | R2 feature patches at `high`, not `max` (first designs stay `max`) | per repair | low |
| **Off-peak** | `task-model-policy.ts:260-267` `isDeepSeekOffPeakUtc`: add a dated Chinese public-holiday list (2026–2027, from the State Council notice) as a constant with a source comment | 0 today; fixes a 2× overestimate on holidays | none |
| **Off-peak schedule (optional)** | Plan action menu: "Plan now" / "Plan at the next half-price time (HH:MM local)"; the daemon schedules the start; the UI shows the countdown | up to 50% on weekday peak hours | the owner chooses |
| **F5** | Discovery prompt order: instruction first, the new user text last (`packages/discovery/src/prompts/ports.ts:605-611`) | < $0.02 | none |
| **This plan §2** | Targeted repair instead of redesign | ~$2 on today's run | low |

**Target:** a clean medium plan at **$0.6–0.9**; a repair at **$0.02–0.2**; never a second full pass.

---

## 8. Work split: 4 Haiku agents in two waves, no shared files

**Wave 1 (parallel).**
- **C (pipeline):** §1.1 plumbing and the R0 adapter, §1.2 contract completion, §1.4 edges, §2 loop and gap ids, the §3 event emission, §6.6 abort.
  Files: `apps/daemon/src/pipeline/*` (except `planning-leaf-tasks.ts`), `architecture-stage.ts`.
- **D (planner):** the §1.1 prompt and validator, §1.3 LEAFGROUP expansion, the §1.5 rule, §4 prompt-to-rule table, §5 task quality, F6.
  Files: `packages/planner/src/**`, `apps/daemon/src/pipeline/planning-leaf-tasks.ts`, `packages/planner/tests/prompts/prompt-hashes.json`.
- **B (UI and IPC):** §3 UI, §6.4 frame splitting, §6.5 cost source.
  Files: `apps/opencode-plugin/src/**`, `daemon-server.ts` `sendBatch` only (re-read it before editing; A edits other functions in the same file in wave 2).

**Wave 2 (after C, D and B report).**
- **A (performance and cost):** §6.1–6.3, §6.7, §6.8, §7 F1 (wiring only; the owner runs the A/B), F2, holidays, F5.

**Interface contract between C and D (agree before coding):**
- `ArchitectureContext.requiredRouteFiles` (D defines the type in the planner; C fills it);
- the `FeaturePlanError` codes `route_file_missing` and `check_expected_prose`;
- the R2 patch shape `{ addTasks, changeTasks, removeTaskIds, reasons }`, already handled by `applyPatchedOutput`; D documents it in the prompt and C calls it.

**Rules for every agent:**
- No git writes. Never write to `%LOCALAPPDATA%\EFHarness-dev`; copy the DB with `-wal` and `-shm` to read it.
- No real model calls (fake models).
- Run only your own test files. End with `npx tsc -b` (exit 0) and the plugin build.
- **Report:** files with line numbers, tests with counts, and anything not done.

---

## 9. Acceptance (the owner's next real run, fresh empty folder, Swipe Shop brief)

1. **Pass 1:** 0 G2 gaps, 0 `route_not_in_contracts`, 0 `task_author.fallback` for LEAFGROUP.
2. Any remaining gaps close by R0, R1 or R2. Zero "Planning feature N of 7" redesign lines after the first pass. At most 3 passes, shown in the header block.
3. **Plan cost ≤ $1.2 total** (≤ $0.9 with F1). Repair ≤ $0.2.
4. **Logs:**
   - `projects.summary` slow count under 50;
   - `loop.stall` under 10;
   - no `notify_frame_too_large` at error level;
   - no `$0.00 so far` mid-run.
5. **One `tasks/0NN-*.md`:**
   - exact paths and signatures;
   - 1–5 focused requirement sentences;
   - at least one behaviour check;
   - no code body over 5 lines;
   - no `LEAFGROUP`;
   - no foreign text.
6. `node --import tsx scripts/plan-score.mjs <plans> <stateDbCopy>` scores 8/10 or higher.
