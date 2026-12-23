# Verify-Proof Progress Log

Branch: `feat/verify-proof`
Worktree: `C:\Users\Ayush\Desktop\ef-wt\verify-proof`

## Status

- [x] Initial build (`pnpm build` succeeded, exit 0; Node v24.16.0, Playwright Chromium verified working)
- [x] Code audit of all verification modules (`apps/daemon/src/execution/*`, `packages/verifier`, `packages/completeness-gate`, `packages/integrator`, `apps/opencode-plugin/src/server/ready-land-flow.ts`)
- [x] Phase 1 Step 1: Verification pipeline map written to `benchmarks/broken-apps/check-pipeline-map.md`
- [x] Phase 1 Step 2: Created 6 realistic benchmark apps in `benchmarks/broken-apps/apps/`
- [x] Phase 1 Step 3: Created 71 broken variants (56 dev + 15 held-back) + 20 harmless variations
- [x] Phase 1 Step 4-6: Ran EF's real checking code across all 97 cases (0 product code changes)
- [ ] Phase 2 Step 1-4: Fix root causes & false alarms with regression tests (without inspecting held-back variants), fix honesty gaps
- [ ] Phase 2 Step 5: Re-run full benchmark including held-back variants; document exact patches for restricted files
- [ ] Final report: `docs/handoff/verify-proof-report.md` (<= 150 lines) + `docs/handoff/verify-proof-DONE.md`

## Phase 1 Baseline Results (No Product Code Changes)

- **Clean base apps (6):** `6/6` false alarms (**100.0%**)
- **Harmless variations (20):** `20/20` false alarms (**100.0%**; 4 also triggered extra alarms beyond their base app)
- **Clean combined (26):** `26/26` false alarms (**100.0%**)
- **Dev broken variants (56):**
  - Raw pipeline fail (inflated by 100% base false alarms): `56/56`
  - **True fault-specific caught (new failure beyond clean base false alarms):** `38/56` (**67.9%**)
- **Held-back broken variants (15, blind aggregate only):**
  - Raw pipeline fail: `15/15`
  - **True fault-specific caught:** `9/15` (**60.0%**)
- **All broken variants (71):**
  - **True fault-specific caught:** `47/71` (**66.2%**)

### Root Causes of Phase 1 False Alarms (Clean Apps)

1. `ast.marker` (`completeness-gate`): flags ordinary domain word `"todo"` in code/imports/HTML attributes of a to-do list app as an unfinished marker (`base-01`, all 4 `harmless-01-*`).
2. `ast.dead-control` (`completeness-gate`): flags standard HTML `<form id="...">` and `<button type="submit">` when submit/click handlers are attached in JS (`base-01`, `base-04`, `base-06`).
3. `check10.unregistered-name` (`completeness-gate`): `verifierLeafAudit` and `build-coordinator-final-audit.ts:422` pass empty `registry: { names: [] }`, rejecting every Express route, SQL table, and `process.env.PORT` / `DB_PATH` / `NODE_ENV` (`base-02`, `base-03`, `base-04`, `base-06`, plus `harmless-03-router-split` / `harmless-03-dev-stack-guard`).
4. `check10.missing-asset` (`completeness-gate`): parses `<input type="file" accept=".txt,.pdf,.png">` as missing asset `public/.txt,.pdf,.png` (`base-06`).
5. `check9.dead-export` / `check9.unused-file` in Final Audit Layer A (`build-coordinator-final-audit.ts:422` calls raw `createCompletenessGateRunner()` with `entryPoints: [snapshot.entryFile]` = `README.md`/`.env.example`): flags `vite.config.mjs`, `NotesStats`, `countWords`, `summarizeExpenses`, `roundHalfAway`, `NotesAction` (`base-02`, `base-03`, `base-05`, `harmless-02-use-reducer`).
6. `acceptance-checks.ts:570` (`module_contract`): picks first file in `writeScope` (`package.json`) and asserts JS export (`createExpenseApp`, `runCli`, `openAuthDb`, `createUploadApp`) exists in `package.json`.
7. `acceptance-checks.ts:1059` (`materializeContractStubs`): when 2 checks target different exports in the same new file (`src/store.ts`, `src/auth.mjs`), skips writing the 2nd export, failing red-before-green with `check_not_behavioral`.
8. `playwright-browser-port.ts:112`: flags expected HTTP `401` from `/api/me` on signed-out load of full-stack auth app as a blocking high-severity error (`base-04`).
9. `app-boot-port.ts:129`: probes hardcoded port `3000` first, causing transient cross-process collisions (`Books` app / `ERR_CONNECTION_REFUSED`) when other work runs on the machine.
10. `packages/sandbox/src/harness-run/engine.ts:229`: `packageScriptLaunch` only rewrites `pnpm.cmd` when `guard === "C"`, throwing `spawn EINVAL` in direct mode on Windows Node 24.

### Phase 1 Dev Misses (18 of 56)

- `dead-control` (2/4 missed): `dev-01-dead-delete-btn`, `dev-04-dead-logout-btn`
- `empty-input-crash` (2/4 missed): `dev-01-empty-submit-crash`, `dev-06-null-submission-crash`
- `persistence-lost` (1/4 missed): `dev-03-memory-only-db`
- `server-starts-then-dies` (1/2 missed): `dev-03-server-dies-after-boot`
- `missing-route` (1/3 missed): `dev-04-missing-logout-route`
- `swallowed-error` (2/4 missed): `dev-04-swallowed-bookmark-error`, `dev-06-swallowed-upload-error`
- `auth-bypass` (2/3 missed): `dev-04-login-skips-password`, `dev-04-unprotected-bookmarks`
- `cross-user-leak` (2/2 missed): `dev-04-list-all-users-bookmarks`, `dev-04-idor-get-bookmark`
- `wrong-calculation` (1/3 missed): `dev-05-discount-added-not-subtracted`
- `off-by-one` (1/2 missed): `dev-05-off-by-one-csv-header`
- `always-pass-test` (1/1 missed): `dev-05-tautology-test`
- `cli-contract-broken` (1/2 missed): `dev-05-zero-exit-on-error`
- `security-or-validation` (1/6 missed): `dev-06-public-uploads`

## Questions for the Lead

1. **False alarms in non-editable files (`acceptance-checks.ts`, `build-coordinator-final-audit.ts`, `playwright-browser-port.ts`, `packages/completeness-gate`):**
   Even after fixing every false alarm reachable via the allowed edit list (`audit-blocking.ts`, `packages/verifier`, `app-boot-port.ts`, `browser-check.ts`, `journey-check.ts`, `rule-static-checks.ts`, `sweep-runner.ts`, `audit-repair.ts`), `build-coordinator-final-audit.ts:422` invokes raw `createCompletenessGateRunner()`, `acceptance-checks.ts:570,1059` rejects `package.json`-first scopes and multi-export stubs, and `playwright-browser-port.ts:112` blocks on unauthenticated `401 /api/me`.
   **Safest option chosen:** Do NOT edit any forbidden file; fix all root causes achievable cleanly inside the allowed files, document exact before/after patches for the restricted files in Section 5 of `docs/handoff/verify-proof-report.md`, and report honest numbers for both the allowed-edits-only tree and exact breakdown of remaining restricted-file false alarms.
