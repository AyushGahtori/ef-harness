TASK: 10-final-test-lockin.md
STATUS: PARTIAL
DRAFT: true — prep work recorded; quiet proof runs NOT done (await coordinator + measure lock).
Repo-wide proof is paused until the owner says "daemon source restore is done". This pass did not run pnpm test, pnpm gate:release, or tsc -b. The handoff's esbuild ENOENT on apps/daemon imports was not reproduced: 0 missing daemon imports in a static resolve, and the sceneRenderer fast run loaded and passed. Product source was not edited to fix it.
Proof run 2026-12-10 19:32: `pnpm test` once, exit 1, fast tier 175.4s, 8 failed / 4827 passed / 1 skipped, 819 files. System tier and smoke did not start because fast failed first. Fast tier wall 174.64s is over the 60s strict cap (transform 64%). `pnpm test` ×3 and `pnpm gate:release` were not repeated. The finish line is not met.

Alone, outside that suite: docx, pipe, catalog-layer, and daemon-boot passed. `swarm-events-repo.test.ts` now expects state version 9 and passed 8/8. `prompt-hashes.test.ts` still fails because `system-architect.schema-guide` changed text and is still version 1.0.0 in `packages/planner/src/prompts/index.ts`. `scripts/bin/ef.test.mjs` still fails alone (2 failed / 67 passed) and was not edited. VaultSvc is Running; the four vault release files still throw VaultError win32=8. `tsc -b --noEmit` cannot run (TS6310). Emitting `tsc -b` was not run.

PASS CRITERIA:
  1. Per-package vitest configs removed: 35 vitest configs deleted (count from prep); scripts pointed at root runner — individual paths not listed in this prompt.
     `wire-local.mjs` no longer copies a vitest config into the plugin tree.
     Re-verify "0 left" at proof time: not measured in this draft.
     Budget default: `EF_TEST_BUDGET=strict` in `scripts/run-tests.mjs` (prep). Fail-on-overrun behaviour at proof: not measured.
  2. Three consecutive `pnpm test` runs (each ≤ 3 min wall, 0 failures, identical counts): NOT RUN (coordinator gate).
  3. Ledger, coverage-map, lint-tests repo-wide, test-kit self-tests, `pnpm exec tsc -b`: NOT RUN in this draft.
  4. `pnpm gate:release` once: NOT RUN in this draft.
  5. Docs / policy prep (done or in tree; not re-audited line-by-line by L7):
     - `docs/TESTING.md` — written (accuracy pass deferred to post-proof if counts change).
     - `docs/handoff/00-START-HERE.md` rule 11 — updated to new commands/tiers (not re-read in this draft).
     - `docs/plans/TEST-SPEED-PLAN.md` §9.1 / §11 — draft lane facts and open blockers recorded. Final proof numbers: not written (proof not run).
     - `docs/plans/TEST-SPEED-PLAN.md` this pass: blocked, not updated (outside the write allow-list in `docs/handoff/12-tests-resume-safe.md`).
     - `docs/test-migration/DROPPED-REVIEW.md` — 124 DROPPED rows listed; 0 flagged NEEDS-OWNER.
  6. Nothing left running after proof: not measured (proof not run).

FILES CHANGED (prep; not re-diffed by L7):
  - Deleted per-package `vitest.config.ts` files (35).
  - `scripts/run-tests.mjs` — strict budget default.
  - `apps/opencode-plugin/scripts/wire-local.mjs` — no vitest config copy.
  - `docs/TESTING.md`, `docs/handoff/00-START-HERE.md` (rule 11), `docs/test-migration/DROPPED-REVIEW.md`, plan §9.1/§11 when updated.

PRODUCT BUGS FOUND: none recorded in this draft (proof not run).

L7 THIS PASS (does not replace the prep numbers above):
  - STATUS stays PARTIAL. Proof not run.
  - 08 stays DONE (628 passed, 0 failed, vitest Duration 26.65s). No newer run.
  - 07 fast wall is not improved. Baseline remains 317 passed, 0 failed, 23.38s.
    A later run of 78.45s / 292 passed / 37 failed is INVALID: tracked `apps/daemon/src` was restored from HEAD and uncommitted daemon source was wiped. That source wipe is an open blocker.
  - 09: opener fixed in code. Official ≤45s smoke NOT done because the owner's EF Harness electron is running. Unofficial run: 2.47s, 7 skipped (does not replace the prior 78.03s file duration). Steps 3 and 6 remain product gaps (starter is not in the embed; permission card is harnessd permissionCards, not chat).
  - Prior-resume locked measurements from `docs/test-migration/PARALLEL-STATUS.md` (2026-12-10 00:46), not runs executed for this report:
    - 09 combined fast stays 1146 passed, 0 failed, 32.62s. That combined command is not claimed ≤15s.
    - Reef earlier stays 42/42 in 21.27s. Newer locked run: 42/42, official Duration 12.24s, budget file time 10.56s. A restore run of 15.44s was not the locked number. ≤15s is met on 12.24s only.
    - Later split walls, not merged into the 1146 count: plugin fast 427/0 in 13.94s; renderer fast 824/0 in 12.01s; gui.system.test.ts alone 9.76s, 12/0. sceneRenderer.test.ts file budget is 0.58s (7/0, exit 0, 2026-12-10 18:52). The 27.81s vitest Duration on that command is process time, import 79%. The earlier 2.50s figure is retired. No test edit.
    - Reef mutation, not a new wall: width expectation 960→961 failed (`expected 960 to be 961`); restored; restore run 42/0 in 23.71s (file 21.73s). Official reef wall stays 12.24s.
    - Smoke stays paused. Official ≤45s run was not done. Prior file duration 78.03s. Unofficial 2.47s with 7 skipped does not replace it. No Electron was launched.
    - L3 code is paused. Proposal: `docs/test-migration/L3-SEAM-PROPOSALS.md`. `firstBootProbeFloorMs` already exists. The four vault release tests already throw: VaultSvc is stopped: owner runs `Start-Service VaultSvc` as admin. Owner action remains `Start-Service VaultSvc` as admin, then a re-run, and that re-run has not been done.
    - Prep baselines stay: 35 per-package vitest configs deleted; 124 DROPPED rows, 0 flagged NEEDS-OWNER.
    - `docs/plans/TEST-SPEED-PLAN.md` is blocked, not updated.
    - Ledger check, 2026-12-10: `node scripts/test-kit/ledger.mjs check` — 5999 rows, errors 35 → 33 after two stale MIGRATED titles were retargeted. Remaining: 19 empty AREA-DESKTOP statuses, 14 missing rows. Invalid targets 0. Those 33 were not guessed.

LEFT RUNNING: not checked — `pnpm test` / `gate:release` not started by L7.
