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
| Settings and project start | none | `/build` words, settings page, chosen stack | `build-crew.test.ts`, `build-settings.system.test.ts`, `stack-overview.test.ts` |
| App subscription | a fake app model that asks for tools | agents write files with no API key | `subscription-build.release.test.ts` |
| Inside the real app engine | a fake provider behind the built `ef-cli.exe` | EF's instructions, thinking level and length limit reach the model | `apps/opencode-plugin/test/host-models-engine.system.test.ts` |
| Merge conflicts | a resolver function | both sides kept, other files untouched, else a question | `merge-agent.release.test.ts` |
| Project file and types | a function that writes files | file written, install only when allowed, type errors fail | `project-setup.release.test.ts` |
| Your answers | a function that records its brief | a later agent receives the answer | `owner-answers.system.test.ts` |
| Scheduling and brief size | a slow and a fast stand-in | a free slot is refilled; briefs stay capped | `continuous-scheduling.release.test.ts`, `brief-limit.test.ts` |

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

Ten more cases cover the later work: app subscription (3), merge agent (2), type errors, install permission, your answers, brief size and scheduling.

All 20 are caught. The scheduling case was missed once: its test could pass by luck of ordering and depended on how much memory was free. It was tightened.

The script is `33-break-on-purpose.mjs` next to this file. Words after the name run only the matching cases:

```powershell
node docs/handoff/33-break-on-purpose.mjs
```

Commit your work before running it. It edits source files and puts each one back. If the PC dies in the middle, the next run repairs the file first.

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

| 10 | A failed type check was still accepted | the judge reads what was observed, not the reported status | the observed result now says the check failed |
| 11 | The app's own instructions reached the model and none of EF's | the plugin listened on the wrong hook, with the wrong message shape | found only by running the real built engine; fixed and tested there |
| 12 | A test run started a real background service | the test daemon's version looked old to the plugin | the engine test pins the version and turns auto-start off |
| 13 | Two daemon tests ran old code | they use a packaged copy that only the fast tier rebuilds | run one fast test first after changing the daemon |
| 14 | The scheduling test ran one agent at a time and proved nothing | EF allows one more agent for each 1 GB above 4 GB free, and the laptop had 4.9 GB free | the test sets the reserve itself and checks both tasks ran together |
| 15 | The PC crashed during the breakage check and left a file broken | unstable machine; the script kept the original only in memory | the original is written to disk first; heavy runs use half the processor |

Five older tests had to change, because the behaviour they checked changed on purpose or their setup was wrong: the merge queue test (`execution.release`), `final-audit.release`, the two worker tests (`m4`, `m6`) and one spiral-guard test.

## What these tests cannot catch

- How a real model behaves: wrong tool arguments, giving up, very long answers.
- The separate OpenCode worker route (used only if a matching `opencode` is found).
- A real package download. The install step is tested with a stand-in.
- The window itself. No test clicks the app.

## Running them

After changing the daemon, run one fast test first so the packaged copy is rebuilt.

```powershell
pnpm exec vitest run --project system --project release apps/daemon/tests/execution packages/planner/tests/phase0
```

Last full run (2026-12-13, after the PC crash, half the processor, `VaultSvc` off): 69 failures. The same files were run on a copy of `main`, and each of the 69 failed there with the same error. The causes seen there include:

| Cause | Tests |
|---|---|
| A worker file is not found when tests run from source (brownfield) | 24 |
| Windows credential service off (all 4 passed once it was started) | 4 |
| Planning tests whose stand-in model runs out of replies, or whose plan is rejected | about 14 |
| Daemon tests that answer "No project is open" or time out | about 12 |
| `OPENCODE_V245_EXE` not set | 3 |
| The quick tier running tests that start programs, and other small causes | the rest |

These are worth fixing as their own piece of work. To compare against `main` again, the copy also needs the daemon bundle, the plugin build and `packages/dictation/dist/vocabulary`, or some tests are silently skipped.
