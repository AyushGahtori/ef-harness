# How the coding pipeline is tested

Branch: `feat/coding-engine`. Written 2026-12-13.

## The aim

A real build costs about $17, so only one or two are possible. The tests have to find the errors without a real model.

## The approach

**Replace only the model. Keep everything else real.** Real git repositories, real worktrees, real checks, real merge queue, real database.

| Level | What stands in for the model | What it proves | File (under `apps/daemon/tests/execution/`) |
|---|---|---|---|
| Whole build | a function that writes files | task order, dependencies, retries, partial failure, landing | `build-engine-flow.release.test.ts` |
| Agent conversation | a fake model server the worker loop talks to | what the agent **receives**: tool results, chosen model and thinking level | `m4-worker-loop-adapters-pacing.release.test.ts` |
| Agent tools | none, direct calls | search, hidden checks, question filing | `worker-tools.test.ts` |
| Settings and project start | none | `/build` words, chosen stack | `build-crew.test.ts`, `stack-overview.test.ts` |

**Then break the code on purpose.** A passing test proves nothing until it has failed for the right reason. Each main fix was removed, one at a time, and a test had to fail:

| Removed | Caught by |
|---|---|
| dependency code merged into a task's start | build flow |
| the retry reason in the brief | build flow |
| second feature judged on the merged result | build flow |
| unused-export rule no longer rejects | build flow |
| tool output sent back to the agent | agent conversation |
| the chosen model | agent conversation |
| sealed checks hidden from search | tools |
| search with different words | tools |
| duplicate questions filtered | tools |
| bad `/build` settings refused | settings |

All ten were caught. The script is `33-break-on-purpose.mjs` next to this file:

```powershell
node docs/handoff/33-break-on-purpose.mjs
```

Commit your work before running it. It edits source files and puts each one back; if it is interrupted, check `git status`.

## Problems met while building the tests

| # | Problem | Cause | Solution |
|---|---|---|---|
| 1 | Old tests passed although the agent never saw any tool result | the stand-in wrote files directly and never read a reply | the fake model now asserts on what was **sent to it** |
| 2 | The first whole-build run failed on correct code | the audit rejected a module that a later task would use | build checks report unused code instead of rejecting it |
| 3 | A second, unrelated feature was always refused | the feature branch was compared without the first feature's files, which looked like deletions | the merged result is judged; earlier features' checks run again |
| 4 | Undoing one temporary change with `git checkout` also removed a real fix | the whole file was reverted | the fix was reapplied; temporary breaks are now done by a script that restores the exact text |
| 5 | An interrupted command left a debugging line in a test | the edit was made to the real test file | restored; debugging moved to throwaway copies, then deleted |
| 6 | Three tests failed with "VaultSvc is stopped" after a reboot | the Windows credential service was off | start it as administrator: `Start-Service VaultSvc` |
| 7 | Git flow tests cannot be quick tests | the quick tier blocks starting other programs, and git is one | they are in the release tier, which takes several minutes |
| 8 | I tried to rehearse the OpenCode route and dropped it | the global `opencode` is too old | **my mistake:** EF's own `ef-cli.exe` 2.4.5 was available and I did not look for it. That route is still not rehearsed |
| 9 | One planning test failed with "invalid x-api-key" (it still does on `main`) | it faked the architect but not the feature planner, so that step called the real provider with a made-up key | the planner is faked too, and the test's network is cut. The stand-in plan also needed a task that owns the auth contract, or the plan gate refused it |

Five older tests had to change, because the behaviour they checked changed on purpose or their setup was wrong: the merge queue test (`execution.release`), `final-audit.release`, the two worker tests (`m4`, `m6`) and one spiral-guard test.

## What these tests cannot catch

- How a real model behaves: wrong tool arguments, giving up, very long answers.
- Anything on the OpenCode or subscription routes. Reading the code shows the subscription route cannot work (see handoff 32, problem A). No test covered it.
- Installed packages. Generated projects are not installed, so their types are not checked.
- The window itself. No test clicks the app.

## Running them

```powershell
pnpm exec vitest run --project system --project release apps/daemon/tests/execution packages/planner/tests/phase0
```

Last run (2026-12-13, with `VaultSvc` running): 57 of 58 passed in about 16 minutes. The one failure was problem 9. After fixing it, its file was run again and all 4 of its tests passed, so **all 58 pass**.
