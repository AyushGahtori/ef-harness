# Parallel status (task 11)

Coordinator owns this file. Lanes do not edit it. Official timings require `docs/test-migration/.measure.lock`.

Resumed under docs/handoff/12-tests-resume-safe.md at 2026-12-10 18:50. No git writes. No product source edits. L1 and L3 code are paused. No repo-wide tests until the owner says daemon source restore is done. Vitest slot is free. The reef mutation lock was removed.

| Lane | Current item | Last measured number | Blockers |
|---|---|---|---|
| L1 Smoke | Paused. | Launch never run. Prior file 78.03s. | Owner app must stay untouched. |
| L2 Reef ([Reef sleep audit](9939e7af-0795-4d77-9812-39f5d9c36f10)) | Done. Sleep audit plus mutation restored. | Official wall stays 42/42, Duration 12.24s (file 10.56s). Mutation: invert width 960→961 failed (`expected 960 to be 961`, exit 1); restore passed 42/0, Duration 23.71s (file 21.73s), not a new wall. | The 300ms unmount wait stays. `reefRecord.release.test.ts` 1s settle stays unedited. Fail run also timed out the resize step; that step passed on restore. |
| L3 Preview and vault ([Preview vault recheck](c4984db9-8b54-43b5-a6d5-f55a1bb84e34)) | Done this wave. Recheck appended to `docs/test-migration/L3-SEAM-PROPOSALS.md`. | No test run. No drift. | Code paused. Owner runs `Start-Service VaultSvc` as admin before a green re-run. Do not start it from here. Next safe backlog waits so it does not collide with ledger, reports, or the vitest slot. |
| L4 Daemon wall | Not restarted. | Baseline 317/0 in 23.38s. Later 78.45s / 292 / 37 is invalid. | Needs restored daemon source. |
| L5 Renderer and plugin ([Renderer file budget](9e74c28f-fb58-4f01-8153-5b1799d67a55)) | Done this wave. No test edit. Lock released. | `sceneRenderer.test.ts` 7/0, file budget 0.58s (under 2s). Vitest Duration 27.81s is process time, import 79%, not the file budget. Prior walls stand: plugin 427/0 in 13.94s; renderer 824/0 in 12.01s; `gui.system.test.ts` 9.76s, 12/0. | Lint is report-only: 1222 files, 64 violations in 51 files. Clock-import warnings left in place. No product change. |
| L6 Config ([Daemon bundle ENOENT](7762e3bc-65c3-4902-8844-5ced943fdd2e)) | Done. Note at `docs/test-migration/VITEST-ENOENT.md`. | 227 daemon files, 1179 specifiers, 0 missing. The later sceneRenderer run loaded and passed 7/0. | Product source and `vitest.config.ts` were not edited. |
| Ledger ([Ledger row repair](f408637a-cf77-42b7-8edb-fced94df78e1)) | Done. Two stale MIGRATED titles corrected in `AREA-CONN.md` and `AREA-PLAN.md`. | `node scripts/test-kit/ledger.mjs check`: 5999 rows, errors 35 → 33, empty 19, missing 14, invalid targets 0. | The 19 blank desktop statuses and 14 missing rows were left. No sibling status proved them. |
| Docs ([Resume report drafts](e1d68852-60bf-4ba0-bfe2-e72838ec7bb8)) | Done. Wait-gate sentence is in 07, 09, 10 and `docs/TESTING.md`. Coordinator then replaced the retired 2.50s sceneRenderer note with the 0.58s file budget and added the reef mutation. | Proof not run. 08 stays 628/0 in 26.65s. | `docs/plans/TEST-SPEED-PLAN.md` was not edited. It is outside the write allow-list. |

## Previous resume (2026-12-10 00:46)

| Lane | State |
|---|---|
| L1 Smoke | Paused. Owner app must stay untouched. |
| L2 Reef (`99725e47`) | Done. 42/42. Mutation restored. Lock released. Official Duration 12.24s (budget file time 10.56s). Restore run 15.44s was not the locked number. |
| L3 Preview and vault | Paused for code. Proposal written at `docs/test-migration/L3-SEAM-PROPOSALS.md`. Seam already in the runner. Vault tests already throw the VaultSvc message. No test run this pass. Owner runs `Start-Service VaultSvc` as admin before a green re-run. Do not start it from here. |
| L4 Daemon wall | Not restarted. Needs restored daemon source. |
| L5 Renderer and plugin (`13450655`) | Stopped. Walls passed. Did not edit `swarm/reef/sceneRenderer.test.ts` (mtime 23:28, inside the two-hour window). Plugin 427/0 in 13.94s. Renderer 824/0 in 12.01s. `gui.system.test.ts` alone 9.76s, 12/0. `sceneRenderer.test.ts` still 2.50s. |
| L6 Config | Not editing vitest.config.ts. ENOENT on daemon imports is reported, not fixed. |
| Docs (`8671c0a6`) | Checks done. No files edited. Ledger exit 1: 5999 rows, 33 errors, 0 invalid targets. Coverage 115/115. Lint 43 violations in 37 files, report-only. 07, 09, and 10 drafts and `docs/TESTING.md` were written at 22:44, inside the two-hour window, so the wait-gate sentence was not added. |

| Lane | State |
|---|---|
| L1 Smoke | Stopped. Launch never run. Owner electron still open. |
| L2 Reef | Stopped. Last number 42/42 in 21.27s. |
| L3 Preview and vault | Stopped. Seam written. Runs not accepted. |
| L4 Daemon wall | Stopped. Source wipe stands. Wall not valid. |
| L5 Renderer and plugin | Stopped. Last combined fast run 1146/0 in 32.62s. |
| L6 Config | Stopped. Own-file work already recorded. |
| L7 Reports | Stopped. Drafts exist. Proof runs not started. |

Stale lock `L3 22:20:16 vault-release` was removed. No vitest was running.

Backlog, in order, after a lane's main goal: (1) mutation checks still missing, (2) replace fixed sleeps with events or `waitFor`, (3) duplicate `pipeline.stage.start` logs — **L4 only**, (4) `gui.system.test.ts` alone — **L5 only**, (5) send numbers to L7, do not edit L7's docs.
