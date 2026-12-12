# Tests migration finish line

Branch: `tests/migration-finish` at `e1db7e2b` plus uncommitted work in `C:\Users\Ayush\Desktop\ef harness\ef-harness-tests`.

The migration is **not** finished. Items below are PASS only with the command and the number that was measured. Not merged. Not pushed.

## Finish line

| item | result | command and measured number |
|---|---|---|
| One root vitest config | PASS | Glob `**/vitest.config.*` returns 1 file: `vitest.config.ts` |
| Ledger | PASS | `node scripts/test-kit/ledger.mjs check` — 6013 rows, 0 errors |
| Coverage map | PASS | `node scripts/test-kit/coverage-map.mjs` — 115 of 115, 0 short areas |
| Test lint | PASS | `node scripts/test-kit/lint-tests.mjs` — 1400 files, 0 violations (was 263 in 139 files: R1 137, R4 21, R5 25, R6 80) |
| Tooling self-tests | PASS | `node --test scripts/test-kit/*.test.mjs` — 63 passed |
| `tsc -b` | FAIL | `pnpm exec tsc -b --pretty false` — exit 2 in 61.7 s, 8 errors in `apps/daemon` (listed under product gaps). Prior exit 0 did not rebuild this project. |
| `pnpm test` × 3 | FAIL | One run of `node scripts/run-tests.mjs`: wall 282.1 s, fast tier 279.9 s (cap 60 s), vitest 272.51 s (transform 56%, tests 31%, import 11%, setup 2%), 256 files failed / 718 passed, 376 tests failed / 3914 passed / 1 skipped. System tier did not start. Not run three times. |
| Dist alias speed trial | FAIL, reverted | Same runner after pointing fresh packages at `dist` and enabling `deps.optimizer.ssr`: fast wall 256 s, transform 69%, 244 files failed / 730 passed. Named exports were not functions. Config restored to source aliases. Threads were not used. |
| `execution.release.test.ts` | PASS | 4 passed. RAM-cap case 34.9 s. Worker-loop refs empty after the feature lands. Plan preview accepted. |
| `m4-worker-loop-adapters-pacing.release.test.ts` | PASS | 3 passed, file 40.07 s. Real vault. Gate 0 commands were not exit 127. |
| Full release tier | FAIL | `node scripts/run-tests.mjs release` started 2026-12-11 18:34 UTC and was stopped by pid after ~7 min. `apps/daemon/tests/durable/durable.release.test.ts` printed `Downloading Electron binary...`. No final count. Owner Electron pids unchanged. |
| Fused-app smoke | BLOCKED | Not launched. Six owner `electron.exe` processes from `ef-harness-app` (pids 15200, 23196, 29596, 32056, 33540, 35568). None killed. |
| Prompt hash | PASS (unchanged) | `system-architect.schema-guide` was not bumped. The prompt text change is not on this branch. |
| Docs 00-START-HERE rule 11 | NOT DONE | `docs/handoff/00-START-HERE.md` is not in this worktree. |
| TEST-SPEED-PLAN §9.1 / §11 | NOT DONE | `docs/plans/TEST-SPEED-PLAN.md` is not in this worktree. |

## Product-source edits

Vault DPAPI file fallback and `closeOpenProjectStateDbs` were already on the branch. They were not expanded. The vault was not mocked and no other credentials were deleted.

| file | reason | diff | risk |
|---|---|---|---|
| `apps/daemon/src/execution/build-coordinator-loop.ts` | RAM-cap test saw 0 `queued_for_agent_slot` events, and landed features left `harness/t` refs | Before admission, `agentSlotsFor({ freeRamMb: os.freemem()/1024/1024 })` keeps only that many ready tasks. The rest are not granted, and a `build.task_debug` event records `queued_for_agent_slot`. After a land, `sweepAttemptBranches` deletes attempt refs whose feature is in `landing.landed` and keeps the rest. | A machine with under about 5 GB free runs one coding agent at a time. High-RAM machines are unchanged. A landed feature's attempt branches are deleted, including a failed attempt of a feature that later landed. |
| `apps/daemon/src/execution/build-coordinator-task.ts` | `git.checkout` is async. The un-awaited promise made `path.join` throw, so the worker never ran. | `await` on the attempt checkout and the red-before-green base checkout. | None beyond waiting for the worktree that the type already required. |
| `apps/daemon/src/execution/build-coordinator-merge.ts` | Same missing await on the land slot. | `await git.checkout(...)`. | Same. |
| `apps/daemon/src/execution/build-coordinator-verify.ts` | Same missing await on the verifier slot. | `await git.checkout(...)`. | Same. |
| `apps/daemon/src/execution/build-coordinator-final-audit.ts` | Same missing await on the final-audit slot. | `await git.checkout(...)`. | Same. |
| `apps/daemon/src/execution/sweep-runner.ts` | Same missing await on the sweep slot. | `await git.checkout(...)`. | Same. |

Not edited, recorded as gaps: the eight `tsc -b` errors (`runUnsandboxed` / `setRunUnsandboxed` / `claimLegacyTurns`). m4 passed without removing `runUnsandboxed` because the extra property is ignored at runtime. Removing it everywhere is a wider product change than this seam.

Test fixture, not product: `apps/daemon/tests/execution/execution.release.test.ts` now sends a real `contract:auth-session` with `method: "GET"` and `route: "/api/session"`, so the feature architect does not synthesize an empty route. The product screen validator was not loosened.

## Moved and renamed tests

Lint rule used: fast timeout above 5 s, a real sleep of 50 ms or more, or a `child_process` import moves to `*.system.test.*`. A timeout above 30 s moves to `*.release.test.*`. A fast or system file that needs a daemon, git, a browser, or a timer and did not import the kit got `import { repoRoot } from "@ef-harness/test-kit"`. Assertions, timeouts, and skips were not weakened.

Untracked new file beside a deleted old file (27):

- `apps/daemon/tests/pipeline/planning-activity.system.test.ts` → `.release.test.ts`
- `apps/daemon/tests/pipeline/planning-feature-model.fallback-policy.system.test.ts` → `.release.test.ts`
- `apps/daemon/tests/pipeline/planning-gate-repair.system.test.ts` → `.release.test.ts`
- `apps/daemon/tests/pipeline/planning-stall-cancel.test.ts` → `.release.test.ts`
- `apps/daemon/tests/pipeline/stage-watchdog-follow.test.ts` → `.system.test.ts`
- `apps/daemon/tests/pipeline/stage-watchdog.test.ts` → `.system.test.ts`
- `apps/desktop/tests/updater/branch-update.test.ts` → `.system.test.ts`
- `apps/renderer/tests/canvas-graph/mermaid-csp.system.test.ts` → `.release.test.ts`
- `benchmarks/tests/semi-built-vibe-app.test.ts` → `.system.test.ts`
- `packages/db/tests/state-db/project-state-db.test.ts` → `.release.test.ts`
- `packages/governor/tests/vault/dpapi-file-fallback.system.test.ts` → `.release.test.ts`
- `packages/ipc/tests/transport/client-close-unhandled.test.ts` → `.system.test.ts`
- `packages/ipc/tests/transport/oversized-reply.test.ts` → `.system.test.ts`
- `packages/meta-lab/tests/fault-sim/host-processes-not-probed.test.ts` → `.system.test.ts`
- `packages/planner/tests/scripts/plan-score.test.ts` → `.release.test.ts`
- `packages/test-kit/tests/fast-guard.test.ts` → `.system.test.ts`
- `spikes/execution-capacity/tests/execution-capacity.test.ts` → `.release.test.ts`
- `spikes/foreign-runtimes/tests/foreign-runtimes.test.ts` → `.release.test.ts`
- `spikes/node-sqlite-electron/node-sqlite-electron.test.ts` → `.release.test.ts`
- `spikes/test-services-windows/tests/job-object.test.ts` → `.release.test.ts`
- `spikes/test-services-windows/tests/localhost-cookies.test.ts` → `.release.test.ts`
- `spikes/tests/windows-sandbox.test.ts` → `.release.test.ts`
- `spikes/windows-sandbox/windows-sandbox.test.mjs` → `.release.test.mjs`
- `tests/e2e/full-lifecycle/completeness.test.ts` → `.release.test.ts`
- `tests/e2e/full-lifecycle/journey-cli-and-api.test.ts` → `.system.test.ts`
- `tests/e2e/full-lifecycle/journey-greenfield-full.test.ts` → `.release.test.ts`
- `tests/e2e/full-lifecycle/journey-multi-project-broker.test.ts` → `.system.test.ts`

Fast copies whose system or release sibling already had the same test titles were deleted so the suite does not run them twice. `node scripts/test-kit/ledger.mjs check` is 0 after that. Eleven ledger target cells in `docs/test-migration/ledger/AREA-TOOLING.md` were pointed at the file that still exists. The old-file column was restored from `HEAD` and was not rewritten.

One-line re-exports that only imported a file which had moved to `*.release.test.ts` were removed: `spikes/tests/execution-capacity.test.ts`, `spikes/tests/foreign-runtimes.test.ts`, `spikes/tests/node-sqlite-electron.test.ts`. The ledger already marks those paths DROPPED. `spikes/tests/windows-sandbox.release.test.ts` now runs `windows-sandbox.release.test.mjs`.

## Vitest and run-tests

| | before | after |
|---|---|---|
| alias | `@ef-harness/*` → `src` | same, after the dist trial was reverted |
| `deps.optimizer.ssr` | off | tried on, reverted (360-class named-export failures, fast wall 256 s, transform 69%) |
| pool | forks | forks |
| fast tier | previously reported ~175 s, over the 60 s cap | this run 279.9 s, transform 56% of 272.51 s |
| `scripts/run-tests.mjs` | no esbuild path | if `ESBUILD_BINARY_PATH` is unset, point it at the already-installed `node_modules/.pnpm/@esbuild+win32-x64@*/.../esbuild.exe`. `packages/test-kit/node_modules/esbuild` does not see that optional package, and the first `pnpm test` died in `ensureDaemonBundle` with "The package @esbuild/win32-x64 could not be found". No download. |

## Merge notes

- Branch: `tests/migration-finish`. Do not merge from this report.
- Commits already on the branch: `778f56dc` test: lock the suite onto one root vitest config; `e1db7e2b` chore: keep daemon bundles out of the branch; plus the vault commits `7f7aaa17` and `108a89f5`.
- New commits: `e054d50e` fix(execution): await worktree checkout and cap agents by free RAM; `e1f338fd` test: move over-tier tests and record the lock-in measurements.
- Files likely to conflict with `main`: `apps/daemon/src/execution/build-coordinator-*.ts`, `apps/daemon/src/execution/sweep-runner.ts`, `apps/daemon/tests/execution/execution.release.test.ts`, `vitest.config.ts`, `scripts/run-tests.mjs`, `docs/test-migration/ledger/AREA-TOOLING.md`, and every renamed test path above. `main` has a large uncommitted tree in the other checkout; this branch does not contain that tree.
- Prompt hashes: do not regenerate `system-architect.schema-guide` from this branch. If `main` later changes that prompt text, regenerate the hash on `main` after the text lands. This branch did not change it.

## Not done, and why

- Three green `pnpm test` runs. The one measured run is 282 s and 376 failures. The 60 s fast cap and the 3 min wall are not reachable by the dist alias that was tried, and threads are disallowed because native modules segfault.
- Full `tsc -b` clean. The eight daemon errors are pre-existing relative to this seam and were not edited.
- Full release-tier count. The run was stopped when `durable.release.test.ts` started downloading an Electron binary. Continuing would break the no-download rule. There is no file/test total.
- Smoke. Owner Electron is open.
- `00-START-HERE.md` rule 11 and `TEST-SPEED-PLAN.md` §9.1 / §11. Those files are not in this worktree.
- Missing product modules imported by fast tests (`action-forms.ts`, `identity.ts`, `harnessd-ready.ts`, and the rest of the `Cannot find module` set). Creating them would be product source outside the vault / state-db / execution seam.

## Release-tier update

Stopped. No summary line was printed. The last stdout before the kill was `Downloading Electron binary...` from `apps/daemon/tests/durable/durable.release.test.ts` > `kill -9 mid-reply on a real harnessd child`. Killed pids: 24780, 6468, 36324, 26000, 19828, 33660, 23168, 11832, 18476. Owner Electron pids 15200, 23196, 29596, 32056, 33540, 35568 were still present after the stop.
