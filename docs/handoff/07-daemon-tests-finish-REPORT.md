TASK: 07-daemon-tests-finish.md
STATUS: PARTIAL
DRAFT: true — numbers below are prior lane measurements; quiet proof (coordinator) not run by L7.
Repo-wide proof is paused until the owner says "daemon source restore is done". This pass did not run pnpm test, pnpm gate:release, or tsc -b. The handoff's esbuild ENOENT on apps/daemon imports was not reproduced: 0 missing daemon imports in a static resolve, and the sceneRenderer fast run loaded and passed. Product source was not edited to fix it.
Fresh strict run 2026-12-10 19:31: `pnpm exec vitest run --project fast apps/daemon/tests` with `EF_TEST_BUDGET=strict` — 96 files, 395 passed, 0 failed, Duration 32.83s (import 54%, transform 34%, tests 10%). Slowest file 1.76s. The ≤15s wall is not met. Import plus transform is 88% of that wall. Twelve fast files that spawn git or do real sqlite work were renamed to `*.system.test.ts` before this run. The older 317/0 in 23.38s baseline stays in the criteria below. The 78.45s / 292 / 37 run stays invalid. STATUS stays PARTIAL. The finish line is not met.

PASS CRITERIA:
  1. Fast: `vitest run --project fast apps/daemon/tests`
     — 317 passed, 0 failed; vitest Duration 23.38s; ten slowest files each ≤ 0.84s.
     Target vitest duration ≤ 15s: NOT MET — wall over 15s attributed to import ~54% and transform ~35% (not re-profiled in this report).
     Later run, INVALID, do not use: 78.45s / 292 passed / 37 failed.
     Invalid because tracked `apps/daemon/src` was restored from HEAD and uncommitted daemon source was wiped.
     OPEN BLOCKER: that source wipe (uncommitted daemon source not recovered). Do not claim the fast wall improved.
  2. System: single-file runs (prior measurements):
     | file | tests | duration |
     |---|---:|---:|
     | brownfield/brownfield.system | 3/3 | 11.24s (batch); alone 9.86s |
     | daemon.system | not measured | 8.70s |
     | discovery/discovery.system | not measured | 10.18s |
     | durable/durable.system | not measured | 13.52s |
     Full `apps/daemon/tests/**/*.system.test.ts` suite: 122 passed, 0 failed; wall 82.13s.
     Per-file table for all system files: not measured.
     preview/preview.system: NOT green — elapsed 22924 ms vs budget < 10000 ms; first-boot floor cited as 20s.
     Budget ≤ 15s per file: NOT MET for preview (and full-suite wall indicates other files not all verified alone in this draft).
  3. Release: `harnessd.release` — 15/15 in 21.12s.
     Red, not mocked, `VaultError win32=8` (pass counts and durations not measured):
     - connections/usage-and-keys.release
     - execution m4 release (file path not measured)
     - execution.release
     - final-audit.release
     Any other `apps/daemon/tests/**/*.release.test.ts`: not measured in this prompt.
  4. daemon.system.test.ts: alone 8.70s; step counts not measured in this prompt.
  5. Ledger: `node scripts/test-kit/ledger.mjs check` — repo-wide, 2026-12-10: 5999 rows, 33 errors (19 empty desktop statuses, 14 missing rows), 0 invalid targets. Two stale titles were corrected first (35 → 33). Not a daemon-only green.
  6. Coverage: `coverage-map.mjs` — not measured in this draft.
  7. Lint: `lint-tests.mjs apps/daemon/tests` — not measured in this draft.
  8. Typecheck: daemon `tsc --noEmit` — not measured in this draft.
  9. Mutation checks: not measured in this draft.
  10. Clean: not measured in this draft.

FILES CHANGED: not measured in this draft (lane L7 did not re-scan sources).

PRODUCT BUGS FOUND:
  - Windows DPAPI vault: `VaultError win32=8` on real release runs (not mocked):
    - connections/usage-and-keys.release
    - execution m4 release (file path not measured)
    - execution.release
    - final-audit.release
  - preview.system timing / first-boot floor vs 10s assertion (see criterion 2).

NEEDS OTHER FILE:
  - Product vault / DPAPI behaviour on Windows for release tests that persist keys (see PRODUCT BUGS FOUND).

PRIOR-RESUME LOCKED (docs/test-migration/PARALLEL-STATUS.md, 2026-12-10 00:46; not a run executed for this report):
  - Fast wall is not improved: 317 passed, 0 failed, vitest Duration 23.38s. The later 78.45s / 292 passed / 37 failed run stays INVALID because tracked `apps/daemon/src` was restored from HEAD and uncommitted daemon source was wiped.
  - L3 code is paused. Proposal: `docs/test-migration/L3-SEAM-PROPOSALS.md`. `firstBootProbeFloorMs` already exists.
  - The four vault release tests already throw: VaultSvc is stopped: owner runs `Start-Service VaultSvc` as admin.
    Files: `apps/daemon/tests/connections/usage-and-keys.release.test.ts`, `apps/daemon/tests/execution/execution.release.test.ts`, `apps/daemon/tests/execution/final-audit.release.test.ts`, `apps/daemon/tests/execution/m4-worker-loop-adapters-pacing.release.test.ts`.
  - Owner action remains `Start-Service VaultSvc` as admin, then a re-run, and that re-run has not been done.
  - The older `VaultError win32=8` notes above stay. They are not replaced by this locked note.

OPEN BLOCKER:
  - Uncommitted `apps/daemon/src` was wiped when tracked daemon source was restored from HEAD.
    The later fast run (78.45s / 292 passed / 37 failed) is invalid.
    Baseline remains 317 passed, 0 failed, vitest Duration 23.38s. The fast wall is not improved.

LEFT RUNNING: not measured in this draft
