# Task 08: finish the test migration for planner / sandbox / git-engine / integrator

You are ONE worker in a team. Others edit other parts of this repo at the same time. Touch ONLY the files in §3.
Expected effort: about 2–3 hours. Work until every pass criterion in §6 is met, or until only truly blocked items remain.

## 1. Where, rules, what to read
- **Repo, branch, shell, hard rules, the tier table, the kit, the commands and the one-file migration method are the SAME as in
  `docs/handoff/07-daemon-tests-finish.md` §1, §2 and §5. Read those sections first, fully.** Every rule there applies here
  (no git commit/branch/stash/reset/checkout; never run the old suites as a whole; no timeout raises, retries, skip/only;
  no downloads; no real profile or keys; never kill processes you didn't start; scripts never read+write the same file in one pass).
- Then read: `docs/plans/TEST-SPEED-PLAN.md` §3, §4, §7, §8 "Lane 3", §9.1; `docs/test-migration/README.md`;
  `packages/test-kit/src/git.ts` (gitRepo templates) and `packages/test-kit/examples/`.

## 2. What is ALREADY done (don't redo it)
- Fast tier for these 4 packages: ~753 tests, all passing alone. The old 5-minute freeze (detached removal) is fixed.
- Real bug fixes done: the harness-run timeout kills the whole process tree (`packages/sandbox/src/tier-c-d-selector/command-runner.ts`,
  `killProcessTree`, injectable `ProcessPort`; tests in `tests/tier-c-d-selector/command-runner.test.ts`); design-system's wrong option key;
  checkout dispose uses the ACL double; tier-c-release-worker uses `vi.resetModules()`.
- Moved to release (`*.release.test.ts`): controller, merge-queue (most), undo-engine (most), tier0-queue (most), barrel-rollback,
  perf asserts (graph-compiler stress, revisions impact-walk + engine, scheduler heft-rank + simulation, plan-preview interactive editor, views-export benchmark).
- Small CORE system files already rebuilt (≤ 15 s): planner `sequential-runner/journey.system` (8.9 s), merge-queue core, undo-engine core,
  tier0-queue core, `git-engine snapshots.system` (7.9 s), `git-engine refs/ref-lease-manager.system` (5.9 s),
  `planner sequential-runner/parallel-worktrees.system` (6.9 s), `integrator landing/landing-matrix.system` (~11 s, NOT measured per file),
  `integrator feature-integrator/engine.system` (~14 s, NOT measured per file), `integrator feature-integrator/journey-gate.system` (6.8 s).
- Ledger for AREA-PLAN, WORKTREE, SANDBOX and VERIFY: 0 empty, 0 invalid. The checker keys on `docs/test-migration/inventory.baseline.csv`.
- **The previous worker was STOPPED mid-edit:** it was moving one "UI" test from a fast file into an `orchestrator` system file
  (the copy step had failed on an anchor mismatch). FIRST, find that half-done move (search the ui-checks / orchestrator test files for a
  title that exists in both or in neither), finish it cleanly, and repoint its ledger row.

## 3. Your files (and ONLY these)
MAY EDIT: `packages/planner/tests/**`, `packages/sandbox/tests/**`, `packages/git-engine/tests/**`, `packages/integrator/tests/**`;
ledger rows whose OLD file is in those folders (AREA-PLAN, WORKTREE, SANDBOX, VERIFY, plus any rows for these folders in other area files);
`packages/{planner,sandbox,git-engine,integrator}/src/**` ONLY to add a test injection seam (optional param/port with the real default, no behaviour change; list each one).
MUST NOT EDIT: `apps/**` (another worker owns `apps/daemon/tests`; the Problems worker edits `apps/daemon/src`), `packages/test-kit`,
`packages/db`, `packages/governor`, `vitest.config.ts`, `scripts/**`, `docs/plans/**`. List needs under NEEDS OTHER FILE.

## 4. The work, in order
1. **Finish the half-done UI-test move** (§2, last bullet). ~10 min.
2. **Core system files for the 10 files that are release-only right now.** For each: keep the 1–2 behaviours that matter most
   in a small `*.system.test.ts` (≤ 15 s single-file, vitest per-file duration), with the rest staying in its `.release.test.ts`.
   Ledger: the core rows → MIGRATED to the system file; the rest stay MOVED-RELEASE. ~90 min.
   | File (now release) | Package | Core to keep in system |
   |---|---|---|
   | slot-pool | git-engine | acquire + release a slot; a slot is reused after release |
   | branch-lifecycle | integrator | branch created → merged → cleaned up |
   | dependency-freshness | integrator | a stale lockfile is detected; a fresh one passes |
   | ui-checks adversarial | verifier/integrator ui-checks | one adversarial UI case is caught |
   | ui-checks pipeline | same | the pipeline runs one check end to end |
   | cli-and-flake | integrator | a flaky test is detected (one rerun case) |
   | inspect-folder | sandbox/planner | inspecting a real folder reports the expected entries |
   | gate0-verifier | planner phase0 | gate0 passes a good attempt and refuses a bad one |
   | tier-c-live | sandbox | one real Tier C launch runs a command and returns its exit code (skip-proof: if the PC lacks Tier C, assert the clear refusal reason) |
   | parallel-wave | planner | two independent tasks run in one wave (if it can't fit in 15 s, leave it in release with a written reason) |
   Speed recipe: ONE repo per file from `gitRepo()` templates (copy, never rebuild); a cheap git env via env vars only
   (`GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=<empty temp file>`, `GIT_CONFIG_COUNT/KEY_n/VALUE_n` for `gc.auto=0`,
   `maintenance.auto=false`, `core.fsync=none`, `core.fscache=true`); no polling; fake clock where accepted. Concurrency inside a
   git file was tried on undo-engine and made it slower, so only use `describe.concurrent` when each test has its own repo copy and you measured a gain.
3. **Measure per file:** landing-matrix.system and feature-integrator engine.system (single-file runs). Slim either one if > 15 s. ~15 min.
4. **Tests that are slow only under load:** planner `lifecycle` first test (~0.8 s alone), `high-risk-diff-reviewer` (~5 s under load),
   `project-state-wave`. Find the real cost (first import of a heavy module? DB migrate? FakeWorkspace setup?) and cut it.
   Target: each test < 300 ms alone. No bound raises. ~30 min.
5. **Ledger gap:** `packages/integrator/tests/smoke.test.ts` "publishes a stable package identity" has no ledger row. Add it. ~5 min.
6. **Final checks** (§6). ~20 min.

## 5. Known traps
- The system project has ~10 s of one-time global setup per RUN; judge files by vitest's per-file duration.
- Real git on this Windows PC: `git worktree add` is 0.2–1 s; anything slower in a test is setup waste.
- Temp-folder EPERM on cleanup = a child process or watcher still holds it (`command-runner.killProcessTree` exists; use it).
- `isolate:false` in fast: module-level state is shared between files. Reset it per file (`vi.resetModules()` or an explicit reset).
- Never import `apps/**` from these packages (layer rule).

## 6. PASS CRITERIA (paste real numbers)
1. Fast: `vitest run --project fast packages/planner packages/sandbox packages/git-engine packages/integrator`: 0 failed, vitest duration ≤ 30 s; the 10 slowest files are each ≤ 2 s.
2. System: every `*.system.test.ts` in those 4 packages passes in a single-file run, ≤ 15 s each. Paste a table: file | tests | duration.
3. Release: every `*.release.test.ts` in those 4 packages passes once (counts + durations; machine-load failures of pure perf asserts may be noted with a quiet re-run).
4. Each of the 10 files in §4 step 2 has a core system file, OR a written reason it stays release-only.
5. `node scripts/test-kit/ledger.mjs check`: 0 errors for rows in these 4 packages.
6. `node scripts/test-kit/lint-tests.mjs packages/planner packages/sandbox packages/git-engine packages/integrator`: 0 violations.
7. Typecheck each package's tests: `node node_modules/typescript/bin/tsc -p packages/<pkg> --noEmit`: 0 errors (also any test tsconfig the package has).
8. One mutation check per new system file (list them).
9. No processes or temp repos left; no probe files in the repo.

## 7. Report (exact format)
```
TASK: 08-packages-tests-finish.md
STATUS: DONE | PARTIAL | BLOCKED
PASS CRITERIA: (1–9 with pasted numbers)
FILES CHANGED: (new / renamed / deleted tests; every src seam)
PRODUCT BUGS FOUND: (file:line, evidence)
NEEDS OTHER FILE: (file, change, reason)
LEFT RUNNING: none
```
