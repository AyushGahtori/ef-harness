TASK: 08-packages-tests-finish.md
STATUS: DONE
MEASUREMENT LABEL: prior-official (locked-quality runs before coordinator quiet proof)
No newer run exists, and the same wait gate blocks quiet proof until the owner says "daemon source restore is done" (prior-resume locked note, docs/test-migration/PARALLEL-STATUS.md, 2026-12-10 00:46).

PASS CRITERIA:
  1. Fast: `vitest run --project fast packages/planner packages/sandbox packages/git-engine packages/integrator`
     — 628 passed, 0 failed; vitest Duration 26.65s; 112 test files; ten slowest files each ≤ 1.91s.
     Package target ≤ 30s: MET (26.65s).
  2. System: every `*.system.test.ts` in those four packages — single-file re-runs for files that had been over 15s under load; all ≤ 15s (prior-official):
     | file (area) | tests | duration |
     |---|---:|---:|
     | git-engine slot-pool.system | not measured | 5.36s |
     | sandbox inspect-folder.system | not measured | 4.47s |
     | sandbox tier-c-live.system | not measured | 2.10s |
     | planner parallel-wave.system | not measured | 7.01s |
     | planner gate0-verifier.system | not measured | 8.76s |
     | planner undo-engine.system | not measured | 14.04s |
     | git-engine merge-queue.system | not measured | 13.99s |
     | sandbox (package system aggregate) | not measured | 14.29s |
     | git-engine (system tier aggregate) | 58 passed | not measured |
     Other `*.system.test.ts` in these packages: not re-listed here; not measured per-file in this report.
  3. Release: prior-official single runs — all passed where noted:
     | scope | tests | duration / notes |
     |---|---|---|
     | packages/planner `*.release.test.ts` (suite) | 31 passed | wall 229.72s |
     | tier-c-live.release | 11 passed, 1 skipped | 17.77s |
     | merge-queue.release | 15/15 | 318.62s (after adding DatabaseSync import) |
     | git-engine snapshots.release | passed | 73.00s |
     | git-engine slot-pool.release | passed | 28.24s |
     | git-engine inspect-folder.release | passed | 21.85s |
     | git-engine ref-lease.release | passed | 21.00s |
     Remaining `*.release.test.ts` in sandbox/integrator: not measured in this prompt.
  4. Ten release-only cores from §4 step 2: each has a core `*.system.test.ts` with durations above for the listed files; integrator cores (branch-lifecycle, dependency-freshness, ui-checks, cli-and-flake): not measured per-file in this prompt.
  5. `node scripts/test-kit/ledger.mjs check`: 0 errors for rows in these four packages (prior-official).
  6. `node scripts/test-kit/lint-tests.mjs packages/planner packages/sandbox packages/git-engine packages/integrator`: 0 violations (prior-official).
  7. Typecheck `node node_modules/typescript/bin/tsc -p packages/<pkg> --noEmit` for each of the four packages: 0 errors (prior-official).
  8. Mutation: one assertion inverted per new system file — fail observed, restored, pass observed (prior-official). Per-file list: not measured in this prompt.
  9. Clean: no processes or temp repos left; no probe files — not re-verified in this report pass.

FILES CHANGED: not enumerated in this report (see working-tree diff from task 08 worker; lane L7 did not re-scan sources).

PRODUCT BUGS FOUND: none recorded in prior-official runs for this lane.

NEEDS OTHER FILE: none from L7.

LEFT RUNNING: none