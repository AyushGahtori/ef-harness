# Complete Everything: test migration finish line

Plan: docs/handoff/11-tests-finish-parallel.md §5, under docs/handoff/12-tests-resume-safe.md.
Baseline: no EF electron or harnessd process at 2026-12-10 19:18. VaultSvc Status Running. Git writes forbidden.

## Plan items

- [x] Reef ≤ 15s — 42/42, Duration 12.24s, file 10.56s. Mutation restored (960→961 failed, restore 42/0).
- [x] sceneRenderer fast file ≤ 2s — 7/0, file budget 0.58s. Process Duration 27.81s is import time.
- [x] Daemon fast wall measured and explained — strict `vitest run --project fast apps/daemon/tests` 2026-12-10 19:31: 96 files, 395 passed, 0 failed, Duration 32.83s (import 54%, transform 34%, tests 10%). Slowest file 1.76s. Wall is over 15s because import+transform is 88%. Tests are about 3s. No product or vitest config edit.
- [x] Preview crash detection < 10s — `pnpm exec vitest run --project system apps/daemon/tests/preview/preview.system.test.ts` exit 0, 3/3, crash elapsed 2192ms, first-boot probe 3669ms, file 13.57s, process Duration 26.31s. Lock held.
- [ ] Vault release files green or only the VaultSvc message — 2026-12-10 19:24: VaultSvc is Running. Four files, 5 failed / 4 passed, Duration 149.93s. Four failures are VaultError win32=8 while the service is Running. execution.release also failed one case with "No connections context is configured." Not mocked.
- [ ] Renderer and plugin fast walls ≤ 15s — prior 12.01s and 13.94s; remeasure if daemon proof changes the machine
- [ ] Smoke 7/7 real or proven gaps ≤ 45s — isolated temp profile only; refuse if a foreign electron appears
- [ ] `pnpm test` ×3 ≤ 3 min, 0 failed, identical counts — one run 2026-12-10 19:32 exit 1. Fast 175.4s, 8 failed / 4827 passed. System tier not started.
- [ ] `pnpm gate:release` once
- [ ] Typecheck 0 errors without emitting dist (`tsc -b --noEmit` or equivalent)
- [x] `node scripts/opencode-fork/verify-patches.mjs` ok — exit 0, 29 patches, 2026-12-10 19:21
- [x] Ledger 0 errors — `node scripts/test-kit/ledger.mjs check` exit 0, 6013 rows, empty 0, missing 0, errors 0. 2026-12-10 19:32.
- [x] Coverage map green — `node scripts/test-kit/coverage-map.mjs` exit 0, 115 of 115, short areas 0
- [ ] Test lint clean, or every remaining violation is in a file this pass must not edit
- [ ] Reports 07–10 carry the fresh numbers

## Human gates

- [ ] Dist rebuild and `tsc -b` with emit — blocked by: resume-safe rule. Typecheck uses `--noEmit` only.
- [ ] Dev pipe `\\.\pipe\efharness-dev-*` and `%LOCALAPPDATA%\EFHarness-dev` — blocked by: resume-safe rule. Smoke must keep its temp profile.

## Verification ladder

- [ ] focused fast/system/release files
- [ ] typecheck --noEmit
- [ ] ledger check
- [ ] coverage map
- [ ] verify-patches
- [ ] pnpm test ×3
- [ ] gate:release
- [ ] completion judge
