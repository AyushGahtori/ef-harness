# Release proof report

## Verdict

The release tests are a reason to hold launch: 119 of 152 included files passed, and several failures point to product or policy defects. I fixed one confirmed secret leak and corrected the fake OpenCode model catalog; the catalog fix passed its two affected release tests. Nine failures remain unclassified, most because the requested solo reruns were not completed after the user asked to stop.

## Results

| Files in requested set | Passed | A product | B out of date | C missing prerequisite | D timing | Unclassified | Not run |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 152 | 119 | 7 | 2 | 12 | 3 | 9 | 3 excluded |

All 152 included files ran once, sequentially, with `--maxWorkers=1`; each first-run log is in ignored `test-results/release/<n>.log`. The three exclusions were `whole-path.release`, `whole-path-web.release`, and `bad-model.release`. They were excluded because another worker was running them. The 33 initial failures were: 15, 16, 22, 47, 56–60, 64, 83, 88, 102, 106, 108–112, 114, 117, 118, 121, 124, 131, 135, 145, 147–152.

## Product and policy failures

- **A — task author (file 47):** `task-author-sessions.release.test.ts` failed the same three assertions in the sweep and solo run. The user would get derived task detail instead of model-authored detail, a sibling task would miss its own model call, and unchanged packets would not be returned as cached. No intentional product change was proved. The required change is in protected `packages/planner/src/task-author/author.ts`, function `authorTasks`: preserve a model result and one task call per task, share only the leading feature context across siblings, and return unchanged stored detail with `cached: true` and `modelCalls: 0`. I did not edit this protected file.
- **A — crash persistence (file 106):** `m0.release.test.ts` failed both in the sweep and alone. All 10 disk crash runs failed (`expected report.failed to be 0; received 10`); the 500 memory runs and the two other tests passed. I could not identify the cause after these two runs. No product fix was made.
- **A — withdrawn vendor wording (files 112, 131, 135, 145, 151):** policy and provider-term checks found `antigravity` in `apps/daemon/src/connections/cli-structured-turn.ts`; the M4 gate reported `termsWithdrawn`. The user-facing auth hint and the classifier both contain that name. Remove the withdrawn name from the classifier and hint, use neutral Google sign-in migration wording, and update the auth test input to a neutral migration error. These five files were not solo-rerun, so the shared cause is based on their exact scan output, not a solo confirmation.
- **Unclassified (file 147):** the security certification audit returned exit code 1. Its findings were not printed in the test log, and I did not rerun it alone.

## Out-of-date test

- Files 15 and 16 rejected `openai/gpt-6-sol` in the fake ACP. `git log -S'gpt-6-sol' -- apps/daemon/src/models/model-catalog.ts` identifies product commit `1fb7ad25`, which added the current default. I added that exact model to `packages/runtime-adapters/tests/opencode/fake-opencode-acp.mjs` in `2e93de3f`, retaining rejection for unknown models. File 15 then passed 4/4 in 267.9 seconds; file 16 passed 1/1 in 83.2 seconds.

## Missing prerequisites and timing

- **C — files 56–60:** each solo rerun still failed because `OPENCODE_V245_EXE` is unset. These tests need the OpenCode v2.4.5 executable at that environment variable.
- **C — files 108, 109, 111:** each solo rerun still failed because `C:\Users\Ayush\Desktop\ef-wt\ef-harness-app` is absent. The task prohibited touching that sibling folder.
- **C — files 110:** root `pnpm build` did not create `apps/opencode-plugin/dist/gui-experimental.cjs`. I ran `pnpm --filter @ef-harness/opencode-plugin build`, which completed. The post-build test rerun was interrupted before it returned a result.
- **C — files 118, 124, 148:** tests reported that PowerShell found `Get-Acl` in `Microsoft.PowerShell.Security` but could not load that module. This needs a working PowerShell Security module on this PC. `VaultSvc` was running; I did not change it.
- **D — file 22:** the existing-manifest case initially could not import `greet` (125.0 seconds). Solo, both cases passed in 164.4 seconds. No code change was made.
- **D — files 64 and 102:** timing assertions failed at 58.6 ms vs 50 ms and 250.1 ms vs 150 ms in the sweep. Each passed alone. No limits were raised.
- **Unclassified — file 83:** 14/15 merge-queue cases passed; temp cleanup failed with Windows `EPERM`. Solo rerun not done.
- **Unclassified — file 88:** one test timed out at 30 seconds; another measured 2.09 seconds vs a 2 second limit. Solo rerun not done.
- **Unclassified — file 114:** one case exceeded its 60 second timeout; the full file took 109.1 seconds. Solo rerun not done.
- **Unclassified — file 117:** the temporary installer smoke reported `bundled git init/status failed`; output said Git, npm and pnpm were not shipped and referenced `EF_TOOLS_DIR`. Solo rerun not done.
- **Unclassified — file 121:** export certification measured incremental state at 1.35 seconds vs 150 ms, rehydrate at 40.1 seconds vs 2 seconds, and graph compile at 179 ms vs 100 ms. Solo rerun not done.
- **Unclassified — file 149:** the first case timed out at 120 seconds and later cases hit `UNIQUE constraint failed: work_items.id`. A solo rerun is needed to tell whether the duplicate is a product issue or fallout from the timed-out case.
- **Unclassified — file 150:** M3 reported a missing zombie parent PID and Windows `EPERM` while removing temp directories. Solo rerun not done.
- **Unclassified — file 152:** M5 reported an `l0Latency` marker and a 30 second timeout. Solo rerun not done.

## Security review

I read `packages/sandbox/src`, `packages/governor/src/vault`, `packages/ipc/src`, `apps/daemon/src/connections`, and `apps/daemon/src/chat/attached-files.ts`.

- **Confirmed and fixed:** direct worktree commands used inherited `process.env`, exposing daemon environment variables to project code. A test used a temporary worktree and synthetic `EF_HARNESS_RELEASE_PROOF_SENTINEL`: before the fix, the child wrote `synthetic-secret-sentinel` to a file; after the fix, it wrote `<absent>`. I added `buildScrubbedEnv` to the direct branch and the targeted worktree system suite passed 14/14. Commit: `853dce72`.
- No other security issue was proved with a temporary-file test. The README discloses that direct worktree code has the user's OS rights.

## Setup, unfinished work, and repeat command

`pnpm install --frozen-lockfile` and `pnpm build` succeeded. The root build showed two Vite warnings about `import.meta` with IIFE output. I read `README.md`, `docs/release.md`, and `docs/handoff/final-report.md`. I did not open `.env` files, keys, tokens, or sign-in files; I did not call a paid API or start the installed app.

Not done: 17 solo reruns (83, 88, 112, 114, 117, 118, 121, 124, 131, 135, 145, 147–152), the post-build rerun for 110, the four Bun package test suites (`brand`, `cli`, `core`, `desktop`), and the remaining product fixes. The user requested that work stop before these ran. No `release-proof-DONE.md` was created.

Resume the initial runner with `node tools/release-proof/run.mjs`. It skips files recorded in `test-results/release/state.json`. A single release file uses: `$env:EF_TEST_BUDGET='warn'; node node_modules/vitest/vitest.mjs run <file> --project release --maxWorkers=1 --testTimeout=900000`.

Commits made on `feat/release-proof`: `c3850683`, `79da5166`, `c5423cd3`, `913886c1`, `0effaee5`, `15a1f61b`, `4516859c`, `54f1cbe2`, `ba238338`, `0c242451`, `2d8da398`, `ae3a68d2`, `922aaac1`, `df78fca1`, `2e93de3f`, `853dce72`, `ecc30baa`.
