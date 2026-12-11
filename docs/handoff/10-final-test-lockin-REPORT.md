# TASK: 10-final-test-lockin.md

STATUS: PARTIAL

The migration is not finished. The rows below are measured on `tests/migration-finish` in `C:\Users\Ayush\Desktop\ef harness\ef-harness-tests`. A PASS is only claimed where the command exited 0 with the number shown.

## PASS CRITERIA

1. **Per-package vitest configs: PASS.** `0` files match `**/vitest.config.*` outside the root. The only config is `vitest.config.ts`. Package scripts call `scripts/run-tests.mjs`. `tests/e2e/run-vitest.mjs` uses the root config. `apps/opencode-plugin/scripts/wire-local.mjs` does not copy a vitest config (already on `778f56dc`).

2. **Three `pnpm test` runs ≤ 3 min, 0 failures, identical counts: FAIL.** One full run, not three. It was not repeated because it is red and over both the wall target and the strict tier cap; two more copies would not be the required green triple.

   Command: `node scripts/run-tests.mjs` (what `pnpm test` runs), `EF_TEST_BUDGET=strict` (the runner default), isolated `EF_HARNESS_PROFILE` / `EF_HARNESS_PIPE`.

   | | result |
   |---|---|
   | wall | 282.1 s (`elapsed_ms` 282107) |
   | fast tier wall | 279.9 s, over the 60 s strict cap |
   | vitest Duration | 272.51 s (transform 56%, tests 31%, import 11%, setup 2%) |
   | files | 256 failed, 718 passed (974) |
   | tests | 376 failed, 3914 passed, 1 skipped (4291) |
   | system tier | not started; the runner stops after a fast-tier failure |
   | tooling self-tests | 63 passed, 0.3 s |
   | lint (changed-only, inside the runner) | 0 violations, 0.4 s |

   A dist-alias + `deps.optimizer.ssr` trial on the same tree was worse: fast wall 256 s, transform 69%, 244 files failed / 730 passed, named exports arrived as non-functions (`offerPark is not a function` and the same shape elsewhere). That config was reverted. `vitest.config.ts` still resolves `@ef-harness/*` to source. Forks were not switched to threads.

   The fast tier cannot reach 60 s or a 3 min `pnpm test` wall on this machine with source transforms. Many of the 376 failures are `Cannot find module` for source files that are not in this branch (example: `apps/opencode-plugin/src/server/action-forms.ts`, `apps/daemon/src/identity.ts`, `apps/desktop/src/harnessd-ready.ts`). Those imports are already in `HEAD`. Adding the missing modules would be new product source, which this task does not allow.

3. **Ledger, coverage, lint, tooling, tsc**

   | check | result |
   |---|---|
   | `node scripts/test-kit/ledger.mjs check` | PASS. 6013 rows, empty 0, missing 0, errors 0 |
   | `node scripts/test-kit/coverage-map.mjs` | PASS. 115 of 115 behaviours, 0 short areas |
   | `node scripts/test-kit/lint-tests.mjs` | PASS. 1400 files, R1–R7 all 0, 0 violations |
   | `node --test scripts/test-kit/*.test.mjs` | PASS. 63 passed (also inside the `pnpm test` run) |
   | `pnpm exec tsc -b --pretty false` | FAIL. exit 2, 61.7 s. Eight errors, all in `apps/daemon`. See product gaps. The earlier exit 0 was an incremental `tsc -b` that did not rebuild the daemon project. Editing the execution loop forced that rebuild. |

4. **Release tier: the two previously red files are green. The full tier was stopped.**

   `apps/daemon/tests/execution/execution.release.test.ts`: 4 passed (plan preview, worker-loop refs, RAM cap, steering) across two invocations. The RAM-cap case is 34.9 s and emits `queued_for_agent_slot` with `agentSlots: 1`, `queued: 1`.
   `apps/daemon/tests/execution/m4-worker-loop-adapters-pacing.release.test.ts`: 3 passed, file 40.07 s. Gate 0 typecheck/lint/build/unit_smoke are no longer exit 127 on this path. Vault stayed the real vault.

5. **Docs**

   - This file replaces the stale PARTIAL draft.
   - `docs/handoff/21-tests-migration-final-REPORT.md` has the finish-line table.
   - `docs/TESTING.md` exists. Its old "proof not run" lock-in note is superseded by the numbers here.
   - `docs/handoff/00-START-HERE.md` is not in this worktree, so rule 11 was not edited.
   - `docs/plans/TEST-SPEED-PLAN.md` is not in this worktree, so §9.1 and §11 were not edited.
   - `docs/test-migration/DROPPED-REVIEW.md` was left as it was on `HEAD` (a path rewrite of the old-file column was reverted). 0 NEEDS-OWNER was the prior count and was not re-flagged.

6. **Nothing this agent started is left running.** The release-tier process was stopped by pid when a test began downloading Electron. The owner's Electron was not killed. See smoke and the full-tier note below.

## Smoke

BLOCKED. Did not launch and did not kill.

`Get-Process electron` showed six processes started by the owner, image path under `C:\Users\Ayush\Desktop\ef harness\ef-harness-app\node_modules\.bun\electron@44.9.1+...\electron.exe`:

| pid | start (local) |
|---|---|
| 15200 | 2026-12-11 13:52:17 |
| 23196 | 2026-12-11 13:52:17 |
| 29596 | 2026-12-11 13:52:17 |
| 32056 | 2026-12-11 13:52:18 |
| 33540 | 2026-12-11 14:08:20 |
| 35568 | 2026-12-11 13:52:19 |

`tests/system/fused-app.smoke.system.test.ts` was not run. Starter-not-in-the-embed and the harnessd `permissionCards` permission card stay product gaps from the earlier smoke note in `docs/TESTING.md`. The app was not changed to make smoke pass.

## FILES CHANGED

Product source (this session only):

- `apps/daemon/src/execution/build-coordinator-loop.ts`
- `apps/daemon/src/execution/build-coordinator-task.ts`
- `apps/daemon/src/execution/build-coordinator-merge.ts`
- `apps/daemon/src/execution/build-coordinator-verify.ts`
- `apps/daemon/src/execution/build-coordinator-final-audit.ts`
- `apps/daemon/src/execution/sweep-runner.ts`

Tests, ledger, runner, and this report. Vault file fallback was already committed (`108a89f5`, `7f7aaa17`) and was not edited again.

## PRODUCT BUGS FOUND

- `GitWorkspace.checkout` returns `Promise<string>` and the daemon assigned it without `await`, so `path.join` threw `Received an instance of Promise`. Fixed at the six call sites above.
- The build loop never called `agentSlotsFor(os.freemem())`, so the RAM-cap test saw 0 `queued_for_agent_slot` events. It now admits only as many tasks as free RAM allows and leaves the rest for the next pass.
- Landed features left `refs/heads/harness/t/...` behind. The loop now calls `sweepAttemptBranches` after a successful land and keeps refs whose feature did not land.
- `tsc -b` on a real daemon rebuild reports pre-existing errors this task did not fix, because they are outside the execution seam:
  - `runUnsandboxed` is not on `ProjectSandboxSettings`, `OpenHarnessRunEngineOptions`, or `Phase0StackOptions` (`baseline-test-health.ts`, `acceptance-checks.ts`, `build-coordinator-loop.ts` lines 533 and 545, `host-sandbox.ts`)
  - `setRunUnsandboxed` is not on `SandboxTierSelector` (`host-sandbox.ts`)
  - `StateDbKnowledgeGraph` is missing `claimLegacyTurns` (`project-runtime.ts`)
- Hundreds of fast tests import modules that are not in this branch. That is a branch gap, not a linter gap.

## Full release tier

`node scripts/run-tests.mjs release` started at 2026-12-11 18:34 UTC and was stopped by pid after about 7 minutes. `apps/daemon/tests/durable/durable.release.test.ts` ("kill -9 mid-reply on a real harnessd child") printed `Downloading Electron binary...`. Downloads are forbidden, so the process tree was stopped by pid: 24780, 6468, 36324, 26000, 19828, 33660, 23168, 11832, 18476. No final file or test count exists. The owner's six Electron processes were still running afterward with the same pids.

## LEFT RUNNING

none from this agent. Owner Electron was not killed.
