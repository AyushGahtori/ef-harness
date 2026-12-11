# Task 10: lock in the new test system (run LAST, after tasks 07, 08 and 09 report DONE)

Expected effort: about 1–1.5 hours. You are the ONLY worker running tests at this point, so timings are trustworthy.

## 1. Where, rules, what to read
- Same repo, branch and hard rules as `docs/handoff/07-daemon-tests-finish.md` §1 (no git commit/branch/stash/reset/checkout,
  no timeout raises / retries / skip / only, no downloads, never kill processes you didn't start).
- Read: `docs/plans/TEST-SPEED-PLAN.md` (all; §9 budget math, §11 success criteria), `docs/test-migration/README.md`,
  `scripts/run-tests.mjs`, `vitest.config.ts`, `packages/test-kit/src/budget-reporter.ts`, `docs/handoff/00-START-HERE.md` §3 (rule 11).
- Before starting, confirm that no other test or app processes are running (`Get-CimInstance Win32_Process` filtered on vitest / harnessd / electron).
  If something is running that you didn't start, STOP and report it.

## 2. The work, in order
1. **Delete the old per-package vitest configs** (~36 files: `packages/*/vitest.config.ts`, `apps/*/vitest.config.ts`, any `vitest.workspace.*`).
   Before each delete, check that no package.json script or CI file references it. If one does, point it at the root runner (`pnpm test …`).
   Keep any config a non-test tool needs (e.g. Vite app builds use `vite.config.*`, not vitest configs; don't touch those).
2. **Budgets strict:** make the budget reporter fail on overruns by default inside `pnpm test` (`EF_TEST_BUDGET=strict` default in
   `scripts/run-tests.mjs`; keep an opt-out env for local debugging). Budgets: fast file ≤ 2 s, system file ≤ 15 s.
3. **Three full runs, quiet machine:** `pnpm test` (fast + system, 4 system shards). Paste for EACH run: wall time, file/test counts,
   failures, the 10 slowest files per tier. **Target: each run ≤ 3 min wall, 0 failures, identical pass counts across all 3 runs (no flakes).**
   If one fails: fix the cause in the test (you may edit any test file now), or, if it's a product bug, list it. Rerun until 3 clean runs in a row.
4. **Gates:** `node scripts/test-kit/ledger.mjs check` 0 errors (all areas); `node scripts/test-kit/coverage-map.mjs` all areas OK;
   `node scripts/test-kit/lint-tests.mjs` 0 violations repo-wide; `node --test scripts/test-kit/*.test.mjs` all pass;
   `pnpm exec tsc -b --pretty false` 0 errors.
5. **Release tier once:** `pnpm gate:release` (or `node scripts/run-tests.mjs release`). Paste counts and failures. Pure perf-assert
   failures: note them; other failures: list them with file:line.
6. **Docs:**
   - Write `docs/TESTING.md` for a new developer: the 3 tiers and how to pick one, the kit helpers with one example each, the commands
     (`pnpm test`, `test:fast`, `test:system`, `test:changed`, `test:failed`, `test:file <path>`, `gate:release`, `test:lint`),
     the budgets, how to add a test (template), the ledger + covers tags, and the common traps (from the 07/08/09 handoffs §traps).
   - Update `docs/handoff/00-START-HERE.md` rule 11 to the new commands and tiers.
   - Update `docs/plans/TEST-SPEED-PLAN.md` §9.1 with the final measured numbers and §11 with which success criteria are met.
7. **Review the DROPPED rows:** list every ledger row with status DROPPED (area, old file, title, reason) in
   `docs/test-migration/DROPPED-REVIEW.md`, grouped by area, so the owner can approve or object. Flag any DROPPED row
   whose reason is weak (e.g. "slow", "flaky") as NEEDS-OWNER.

## 3. PASS CRITERIA (paste real numbers)
1. 0 per-package vitest configs left (list the deleted ones); every script still works.
2. 3 consecutive `pnpm test` runs: each ≤ 3 min wall, 0 failures, identical counts.
3. Ledger, coverage-map, lint-tests, self-tests, tsc: all 0 / OK.
4. Release tier run once: counts + the failure list.
5. `docs/TESTING.md` written; rule 11 updated; plan §9.1 / §11 updated; `DROPPED-REVIEW.md` written.
6. Nothing left running.

## 4. Report (exact format)
```
TASK: 10-final-test-lockin.md
STATUS: DONE | PARTIAL | BLOCKED
PASS CRITERIA: (1–6 with pasted numbers)
FILES CHANGED:
PRODUCT BUGS FOUND:
LEFT RUNNING: none
```
