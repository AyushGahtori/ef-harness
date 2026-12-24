# Real-Model Proof Progress

## Status (Post-`5475d05e` Merge)
- Branch: `feat/real-model-proof` in `C:\Users\me\Desktop\ef-wt\real-model-proof`.
- Merged `5475d05e` cleanly (fast-forward, 0 conflicts), removed `docs/handoff/real-model-DONE.md` (`a43bcb9d`).
- Full `pnpm build` passed (exit 0).
- **Run A v3 (`tools/real-model/runs/run-a-todo-v3`):**
  - Discovery (`#001`–`#004`): settled 19/19 with 2 user questions (`strikethrough_in_place`, `single_operator`).
  - Spec expansion (`#005`–`#006`): 68 requirements (down from 84 in v1), still emitted `/api/private/*` 401 rules and M10 PII rules despite no-login/no-PII decisions.
  - Research (`#007`): returned `blocked: true` (MDN scrape contains only nav links).
  - Architecture (`#008`): passed on 1st try (25 keys, R1–R68 covered, Node 24 built-in `node:sqlite` + `node:http`, zero external runtime deps).
  - Feature planner + oracles (`#009`–`#013`): F-TaskStorage had 1 RFC 6902 repair (`#010`: `/api/private/health` rejected against `/api/private/*`; also warned "prove that signing in works" on a no-login app). F-TodoUI and both `oracle-author@1` calls passed on 1st try.
  - `taskAuthor` (`#014`–`#020`): 7/7 passed on 1st try; Phase 0 skipped cleanly (thanks to `89e353a7`).
  - `narrativeWriter` (`#021`–`#024`): 4/4 passed on 1st try.
  - **Planning total:** 24 calls, 134,909 in / 26,054 out, 1 repair (`#010`). `plan_preview` ready (`tasks=14`), **Start build** triggered (`act-5`, `state: building`).
  - **6/6 feature tasks + `FI-APP` ACCEPTED (`findingsCount: 0`):** `task-sqlite-store` (`34a7e342`), `task-http-api` (`380cbee8`), `todo-ui-assets` (`494572b8`), `todo-server` (`bd33f980`), `todoui-feature-integration` (`4028d385`), `taskstorage-feature-integration` (`c9cf3cc5`), `FI-APP` (`2dc99521`, `featureSha: 1d10b5a2`).
  - **Landing verified:** After `1ada9563` (`isUnexecutablePlannerExample` applied to feature-landing callers too + `completion` `writeScope` fallback), **`F-TaskStorage` LANDED cleanly (`integrationSha: 8c9a874b`, `done: true`, `failedConditions: []`)**! Fixed `earlierFeaturesStillPass()` sibling bug (`63034c61`, `isDirectLandingCheck`). Only remaining blocker on existing Run A v3 branch: stale pre-`8f6cf03d` `features/F-TodoUI/journey.test.mjs` calling `loadPlaywright()` before `appUrl()`.
  - **End-to-end app verification (`harness/f/phase0-foundation` archived to scratch, `node src/server.ts` on `127.0.0.1:4173`):** `e2e/journey.spec.ts` -> `E2E_JOURNEY_OK`; live API check -> `LIVE_API_AND_ASSETS_OK`; headless Playwright (10/10 PASS): empty state, blank validation (`"Please enter a task title."`), add `"Buy milk"` + `"Walk dog"`, tick in-place (`line-through`), SQLite reload persistence (`checked=true`), untick, delete + reload persistence, mobile 375x812 horizontal overflow `false`, console/page errors `0`. (Built-in AUIT webview timed out after Step 1 PASS.)
  - **Run A v3 totals (`#001`–`#064`, minus cancelled `#030`):** 63 calls, 391,597 in / 47,984 out, 22.7m model time, **$1.895**.
  - **Run C (`#065`–`#067` on Run A v3):** 3 calls, 2,760 in / 315 out, 0.8m model time, **$0.013**. Both classified on 1st try (`"Change the button text to Save"` -> `edit_existing` -> `task-steer-a64134`; `"Add due dates to the tasks"` -> `add_new_feature` -> `task-steer-e46285` authored cleanly via `taskAuthor`). Bugs noted: truncated steering task title copied old description; `"Your message was passed to the build."` did not start/resume the paused build; `taskAuthor` prompt omits existing exported symbol names; Open question #1 asks for `/build install` on a zero-dep Node 24 app.
- Next:
  1. Complete Run B v2 (`tools/real-model/runs/run-b-bakery-v2`): `"An app for my shop"` (bakery cake orders) -> fresh post-`8f6cf03d` journey scripts -> finished app -> Playwright test on `127.0.0.1`.
  2. Update `docs/handoff/real-model-report.md` (≤150 lines, 9 sections), commit, then recreate `docs/handoff/real-model-DONE.md` last.

## Notes for report (do NOT edit prompts/discovery)
- `#007` `research`: MDN fetch still returns navigation links only.
- `#008` `spec_expansion`: still generates 9 `http|unauthenticated|private|*` rules, 4 `endpoint.*/401`, and 5 M10 PII rules on a single-user local app (68 reqs vs 84 in v1).
- `#010` `feature-planner@1`: wildcard check matcher rejected `/api/private/health` against `/api/private/*`; `journey-coverage` asked a no-login app to prove "that signing in works".
- `#010` patch fixed only `/api/private/*` and EF accepted it without re-demanding sign-in.
- `#029` `task-sqlite-store`: `build.task_audit` passed (`findingsCount: 0`!) and `red_before_green` detected the stub marker cleanly after `5475d05e`.
- **REAL BLOCKER FIXED:** `acceptance-checks.ts` ran `fn.apply(null, [rawInput])` on planner prose/pseudocode unit checks (`validateTaskTitle("   ")`, `create({ title: ... }), update(...)`, `softDelete(id) then update(...)`), causing `"unable to open database file"` and `deepEqual` mismatches against non-JSON shapes (`{ ok: false, field: "title", code: "INVALID_INPUT" }`, `throws INVALID_TRANSITION`). Fixed by adding `isUnexecutablePlannerExample()` in `collectAcceptancePlan` so unexecutable pseudocode unit checks fall back to `module_contract` while real JSON/value unit checks still execute strictly.
- Also noted: `packages/verifier/src/runner/attribution.ts:89` hides the actual exception/detail (`"unable to open database file"`) from the worker on visible check failures, showing only `"did not match the locked expectation"`.
- **FOUND & LOGGED (`todo-ui-assets`):** `ast.marker` flagged HTML attribute `placeholder="What needs doing?"` inside a template literal string in `src/todoui/todo-page.ts:26` as `Unfinished marker "placeholder"`. Fixed in `packages/completeness-gate/src/ast-scanners/terms.ts` (`isMarkerUse`) with regression test in `overrides-and-scope.test.ts`.
- **6/6 feature tasks ACCEPTED (`findingsCount: 0`):** `task-sqlite-store` (`34a7e342`), `task-http-api` (`380cbee8`), `todo-ui-assets` (`494572b8`), `todo-server` (`bd33f980`), `todoui-feature-integration` (`4028d385`), `taskstorage-feature-integration` (`c9cf3cc5`).
- **3 more real blockers found & fixed on `FI-APP` / landing:**
  1. `FI-APP` failed `red_before_green` (`false_green_on_base`) because Phase 0 already created a stub `src/server.ts` and `collectAcceptancePlan` synthesized a `module_contract` check without `preservation: true`. Fixed in `acceptance-checks.ts` for `taskType === "completion"`.
  2. `F-TaskStorage` landing refused (`feature DONE refused: 4`) because `build-coordinator-merge.ts` ran `POST /api/tasks` directly through `DRIVER_SCRIPT` looking for a Next.js route file that does not exist in non-Next apps. Fixed to run `feature_integration`'s unit `module_contract` check at landing and let the live server journey / Layer B test the HTTP API.
  3. `app-boot-port.ts` silently fell back to static `index.html` when `package.json` omitted `start`/`dev` scripts, returning 404 for `/api/tasks`. Fixed to detect runnable `src/server.ts` (`listen`/`createServer`/`start*Server`) and boot `node src/server.ts`.
- **Also noted:** `FI-APP` Stage 0 caught `R8_FAKE_RELATIVE_TS_E2E_IMPORT` clearly and cleanly; rewriting `e2e/journey.spec.ts` to spawn `src/server.ts` hit sandbox `spawn EPERM` with a clear message telling the worker not to change code for it.

## Questions for the lead
- None open.
