# EF Harness Verification Proof Report

## 1. Verdict
No — a user cannot yet trust "Your app is ready" without the restricted-file fixes in Section 5. Our editable-file fixes lifted fault-specific detection from 66.2% to 91.5% overall (96.4% dev, 73.3% held-back) and cut false alarms in editable stages from 22/26 to 0/26, proving EF can reliably catch most real AI mistakes deterministically at zero model cost. However, three restricted files still cause 100% false alarms on clean greenfield apps, let skipped checks read as passed, and leave held-back detection below the 90% target when planned journeys omit secondary buttons, routes, or inputs.

## 2. Catch Rate and False Alarms (Before vs After)

| Split | Cases | Before (fault-specific) | After (fault-specific) | Target | Notes |
| --- | ---: | ---: | ---: | ---: | --- |
| Dev broken | 56 | 38/56 (67.9%) | 54/56 (96.4%) | >=90% | Met; all 54 give file/line or error |
| Held-back broken (unseen) | 15 | 9/15 (60.0%) | 11/15 (73.3%) | >=90% | Missed target by 3 cases (see Sec. 3) |
| All broken combined | 71 | 47/71 (66.2%) | 65/71 (91.5%) | >=90% | Met overall (+25.3 pts, $0 model cost) |
| Clean base apps (editable stages) | 6 | 5/6 (83.3%) | 0/6 (0.0%) | 0% | Zero false alarms in editable stages |
| Clean base apps (full pipeline) | 6 | 6/6 (100.0%) | 6/6 (100.0%) | 0% | Blocked by restricted files (Sec. 5) |
| Harmless variations (editable stages) | 20 | 17/20 (85.0%) | 0/20 (0.0%) | 0% | Zero false alarms across 20 refactors |
| Harmless variations (full pipeline) | 20 | 20/20 (100.0%) | 20/20 (100.0%) | 0% | Blocked by restricted files (Sec. 5) |

*Fault-specific catch counts only failures beyond pre-existing base-app false alarms (raw fail was 100% on both clean and broken apps because restricted files fail every base app).*

## 3. What Is Still Missed (6 of 71)

| Fault | What the user experiences | Why it is missed | What a fix would take |
| --- | --- | --- | --- |
| `dev-05-discount-added-not-subtracted` | Discount adds to invoice total, overcharging customers | No planned check or test passes `discountPct > 0` | Planner must generate at least one check per CLI flag / option |
| `dev-05-off-by-one-csv-header` | Headerless CSV silently drops row 1 | No planned check exercises headerless CSV | Planner boundary checks must include headerless and 1-row inputs |
| `hb-01-dead-filter-btn` | Clicking Active/Completed filter does nothing | Handler calls `render()` without changing state; journey never clicked filters | Generate journey steps covering every interactive control in the feature |
| `hb-02-dead-cancel-btn` | Clicking Cancel in note editor does nothing | Empty `onCancel={() => {}}` prop; `completeness-gate` only checks `onClick`/`onSubmit` | Scan any JSX `on[A-Z]*` event prop for empty handlers in `completeness-gate` |
| `hb-03-missing-get-by-id` | `GET /api/expenses/:id` returns 404 | API-only app has no frontend caller; journey skipped single-item GET | Add API route inventory check against planned endpoints in Layer B |
| `hb-05-tax-before-discount` | Tax applied before discount, overcharging customers | No check combines `discountPct > 0` with `taxPct > 0` | Planner combinatorial/metamorphic check for interacting numeric options |

## 4. What Was Fixed

| File | Reason | Regression test |
| --- | --- | --- |
| `apps/daemon/src/execution/app-boot-port.ts` | Avoid port-3000 collisions (ephemeral port) and catch servers that crash right after answering (600ms liveness re-probe) | `apps/daemon/tests/execution/app-boot-port-stability.system.test.ts` |
| `apps/daemon/src/execution/browser-check.ts` | Catch blank HTTP-200 pages, `console.error`, and HTTP 404/5xx asset/API errors while allowing 401/403 auth probes | `apps/daemon/tests/execution/browser-check-blank-and-errors.test.ts` |
| `packages/verifier/src/runner/completeness-gate-bind.ts` | Infer exported function `produces` in `verifierLeafAudit` so `ast.stub` catches silent empty/null stub bodies | `packages/verifier/tests/runner/completeness-gate-bind.test.ts` |
| `apps/daemon/src/execution/audit-blocking.ts` | Filter greenfield false alarms (empty registry, domain word `todo`, JS-wired HTML forms/buttons, `<input accept>`); catch empty DOM listeners, unwired `<button id>`, and tautological/existence-only tests | `apps/daemon/tests/execution/audit-blocking.test.ts` |
| `apps/daemon/src/execution/rule-static-checks.ts` | Add AST checks for `X-01` (unprotected sibling route, SQL queries ignoring `userId`), `X-08` (non-multer `public/` uploads), `X-11` (swallowed `!res.ok`, `:memory:` server DB, missing client->server API routes), and `X-14` (login without password check, `verifyPassword` ignoring hash) | `apps/daemon/tests/execution/rule-static-checks-expanded.test.ts` |
| `apps/daemon/src/execution/journey-check.ts` | Fail journeys on `pageerror`/`console.error`/5xx/blank page; retain cookies across `request` steps; probe empty JSON `POST` and empty form submits; verify CLI binaries (`--help`, bad flag, missing file exit code) | `apps/daemon/tests/execution/journey-check-improvements.system.test.ts` |

## 5. Exact Changes Needed in Restricted Files

1. `apps/daemon/src/execution/acceptance-checks.ts` — `collectAcceptancePlan` (line 570)
   - Before: `const concreteFile = [...normalizedScope].find((file) => !file.includes("*") && /\.[a-z0-9]{1,5}$/i.test(file));`
   - After: `const concreteFile = [...normalizedScope].find((file) => !file.includes("*") && /\.(?:[cm]?[jt]sx?)$/i.test(file)) ?? [...normalizedScope].find((file) => !file.includes("*") && /\.[a-z0-9]{1,5}$/i.test(file));`
   - Why: Stops `module_contract` from looking for JS exports inside `package.json` (fixes 4/6 base false alarms).
2. `apps/daemon/src/execution/acceptance-checks.ts` — `materializeContractStubs` (lines 1051–1083)
   - Before: Loops per check and skips `if (fs.existsSync(target)) continue;`, omitting the 2nd export when two checks share one new file.
   - After: Group checks by `stubRel` first; if `target` does not exist on base, emit all unique `stubExport` throwing functions for that file in one write.
   - Why: Fixes red-before-green `check_not_behavioral` false alarms on `02-vite-react-notes` and `04-fullstack-auth`.
3. `apps/daemon/src/execution/build-coordinator-final-audit.ts` — `runLayerAAudit` (line 422)
   - Before: `staticAudit: bindCompletenessGateStaticAudit(createCompletenessGateRunner(), {`
   - After: Wrap `createBuildAuditRunner()` for `runFeatureStaticAudit` too (same false-alarm filters as `runLeafStaticAudit`) and pass `createBuildAuditRunner()` here.
   - Why: Eliminates all Layer A false alarms (`todo`, JS-wired HTML forms, `<input accept>`, empty greenfield registry, `check9.dead-export`/`unused-file` on `vite.config.mjs`).
4. `apps/daemon/src/execution/build-coordinator-final-audit.ts` — `completionAudit` (lines 111–117) & `runLayerBAudit` (line 528)
   - Before: `if (journey.status === "not_tested") continue;` and `if (!isUiProjectKind(kind)) return skipped("non-UI project");`
   - After: Track `notTested` in `FinalAuditSummary.passed` (or flag `unverified: true`) so builds with 0 tested features never claim "passed", and run API/CLI health checks in Layer B for `api_service`/`cli_tool`.
5. `apps/daemon/src/execution/build-coordinator-loop.ts` — `runBuild` (lines 598–608)
   - Before: `if (finalPhaseStatus === "completed" && finalAudit.ran && blockingAuditFindings > 0) { finalPhaseStatus = "failed"; }`
   - After: `if (finalPhaseStatus === "completed" && (!finalAudit.ran || blockingAuditFindings > 0)) { finalPhaseStatus = "failed"; }`
   - Why: A crashed/unrun final audit must never leave `status: "completed"` and show "Your app is ready".
6. `apps/daemon/src/execution/build-coordinator-verify.ts` — `verifyInCleanCheckout` (line 325 & line 435)
   - Before: `verifierLeafAudit({ ... })` omits `visibleExampleLiterals`, and `inScopeRuleIds = CROSS_CUTTING_RULE_IDS.filter(() => false);`.
   - After: Pass visible check input literals to `verifierLeafAudit` (and promote `ast.special-case` to blocking) and derive `inScopeRuleIds` from task `touches` tags.
7. Related non-editable files outside the coordinator (for lead triage):
   - `apps/daemon/src/execution/playwright-browser-port.ts` (`createPlaywrightBrowserPort`, line 112): ignore `401`/`403` on `/api/` auth probes when unauthenticated (fixes `base-04` Layer B false alarm).
   - `packages/sandbox/src/harness-run/engine.ts` (`executeSandboxedCommand`, line 229): apply `packageScriptLaunch` on Windows when `resolved.direct === true` as well as `guard === "C"` (prevents `spawn EINVAL` on `pnpm.cmd` in Layer A).

## 6. Every Place Where "Not Checked" Can Look Like "Passed"

1. `build-coordinator-loop.ts:599`: `finalAudit.ran === false` (e.g., `completionAudit` throws) leaves `finalPhaseStatus = "completed"` and opens `"Your app is ready"`.
2. `build-coordinator-final-audit.ts:112` & `ready-land-flow.ts:68,86`: `not_tested` journeys are skipped (`continue`); `notTried` ignores `behaviour.notTested`, so CLI apps and unplanned features show `"Final check: passed."` and `"Your app is ready"`.
3. `build-coordinator-final-audit.ts:460`: missing `build`/`lint` scripts return `{ passed: true }` in Layer A.
4. `build-coordinator-final-audit.ts:528` & `ready-land-flow.ts:97`: `api_service`/`cli_tool` skip Layer B as `"non-UI project"` and omit any screens/runtime warning.
5. `build-coordinator-final-audit.ts:126`: `staticRuleViolations(...).catch(() => [])` silently turns a crashed git/rule check into 0 violations.
6. `build-coordinator-final-audit.ts:762`: Layer C returns `{ ran: false, findings: [] }` when no shards are planned, with no user-facing note.
7. `project-setup.ts:377`: `typeErrors` returns `""` (pass) if `tsconfig.json` or `node_modules/typescript` is missing.
8. `packages/integrator/src/merge-queue/gate.ts:252,291,317,396`: `CombinedRegressionGate` returns `ok: true` with 0 test files, missing `build`/`typecheck` scripts, or a thrown `GitSafetyScanner` error.
9. `apps/daemon/src/execution/sweep-runner.ts:262-263`: `landSweep` hardcodes `static_audit: "pass"` and `feature_journey: "pass"` even though sweeps never run either check.
10. `acceptance-checks.ts:586` & `ready-land-flow.ts:117`: `contractOnlyTasks > 0` still leaves `status: "completed"` and `"Your app is ready"`.

## 7. What Was Not Done or Could Not Be Verified

- Did not run Layer C LLM audit (paid API calls forbidden) or full end-to-end `BuildCoordinator.startBuild` with Tier C PowerShell sandboxing (16 GB RAM limit; runner executes EF's real checking modules directly with `WorktreeIsolationSelector({ hardening: null, guard: null })`).
- Did not edit restricted files (`acceptance-checks.ts`, `build-coordinator-*.ts`, `playwright-browser-port.ts`, `packages/completeness-gate`, `packages/sandbox`), so full-pipeline clean-app false alarms remain 6/6 until Section 5 patches are applied.
- Did not re-tune any code after revealing the 15 held-back variants; held-back catch rate (73.3%) is reported as measured.

## 8. Repeat Commands and Commit IDs

Repeat full benchmark (one split at a time, `--maxWorkers=1`, from `C:\Users\Ayush\Desktop\ef-wt\verify-proof`):
```powershell
$env:EF_BENCH_FILTER='base'; $env:EF_BENCH_OUT='test-results\phase2-base.json'; node node_modules/vitest/vitest.mjs run benchmarks/broken-apps/verify-proof.system.test.ts --project system --maxWorkers=1
$env:EF_BENCH_FILTER='harmless'; $env:EF_BENCH_BASE_JSON='test-results\phase2-base.json'; $env:EF_BENCH_OUT='test-results\phase2-harmless.json'; node node_modules/vitest/vitest.mjs run benchmarks/broken-apps/verify-proof.system.test.ts --project system --maxWorkers=1
$env:EF_BENCH_FILTER='dev'; $env:EF_BENCH_BASE_JSON='test-results\phase2-base.json'; $env:EF_BENCH_OUT='test-results\phase2-dev.json'; node node_modules/vitest/vitest.mjs run benchmarks/broken-apps/verify-proof.system.test.ts --project system --maxWorkers=1
$env:EF_BENCH_FILTER='held_back'; $env:EF_BENCH_BASE_JSON='test-results\phase2-base.json'; $env:EF_BENCH_OUT='test-results\phase2-held-back.json'; $env:EF_BENCH_REVEAL_HELD_BACK='1'; node node_modules/vitest/vitest.mjs run benchmarks/broken-apps/verify-proof.system.test.ts --project system --maxWorkers=1
```
Unit/system regression tests:
```powershell
node node_modules/vitest/vitest.mjs run packages/verifier/tests/runner/completeness-gate-bind.test.ts apps/daemon/tests/execution/audit-blocking.test.ts apps/daemon/tests/execution/browser-check-blank-and-errors.test.ts apps/daemon/tests/execution/ui-check-no-stub.test.ts apps/daemon/tests/execution/rule-static-checks.test.ts apps/daemon/tests/execution/rule-static-checks-expanded.test.ts --project fast --maxWorkers=1
node node_modules/vitest/vitest.mjs run apps/daemon/tests/execution/app-boot-port-stability.system.test.ts apps/daemon/tests/execution/journey-check-improvements.system.test.ts packages/verifier/tests/runner/clean-verifier-runner.system.test.ts --project system --maxWorkers=1
```
Commits on `feat/verify-proof`: `74486224`, `e0b3ea20`, `eb8f931d`, `ce9a77e7`, `4468e73e`, `5a1d2486`, `5e8cc8d0`, `e9119110`, `dd82bc67`, `c8821d7d` (plus the final report commit).
