# 31: Coding engine, what works and what is left

Updated 2026-12-13. Branch: `feat/coding-engine` (local, not pushed). Plans: `30-coding-phase-plan.md`, `32-coding-next-plan.md`. How it is tested: `33-coding-pipeline-testing.md`.

No real model was called. Everything below was checked with a fake model or a stand-in worker.

## Your list

1. Start the Windows credential service, in PowerShell **as administrator**. It stops after every reboot; saved API keys need it.

       Start-Service VaultSvc

2. Start the app. It is already rebuilt with the new code.

       cd "C:\Users\Ayush\Desktop\ef harness\ef-harness"
       node scripts/bin/ef.mjs stop
       node scripts/bin/ef.mjs

3. Open **Settings → EF Harness**. Choose the **Workers** model (your subscription or an API key model). Under **Build**, set agents at once to 1 and thinking to Low.
4. Set a spend cap, and try one **small** project first (one or two features).
5. Type `/build`. If it says it needs to install packages, type `/build install` to allow it for that project.
6. Watch for: tasks starting, a failed task saying why on its retry, features landing on `harness/integration`, and questions for you (`/answer` lists them).
7. Send me the build log if anything stops. The line `runtime.probed` shows which worker ran.

**Agents at once.** EF runs one more agent for each 1 GB of memory above 4 GB free, and always at least one. On your 16 GB laptop with other programs open that is often just one, whatever number you pick.

**Your PC.** It had 21 unexpected shutdowns in the 30 days to 2026-12-13, with several different blue-screen codes going back to 26 November, one of them a hardware error (`0x124`). A long build may set one off. Worth checking: temperatures and fans, the memory (Windows Memory Diagnostic), BIOS and driver updates.

## What works now

| Before | Now |
|---|---|
| The coding agent never received tool results (file text, search, command output) | It does, up to 16,000 characters each |
| Ten agent tools had no parameters | Real parameters |
| A task could not see the code of the task it depends on | It starts from it |
| A retry did not say what went wrong | The reason is in the brief |
| A module written for a later task was rejected as unused | Reported, not rejected |
| A second, unrelated feature was always refused at landing | Both land |
| One failed task stopped every feature from landing | The others land; the build says failed |
| Coding on your app subscription could not work at all | Agents can call tools on it, and receive EF's instructions |
| The Workers model in settings was ignored | The build uses it |
| A merge conflict failed the task | A merge agent resolves it; it may not drop either side's exports or touch other files |
| No project file, packages not installed, types not checked | `.ef/project.yaml`, a lockfile, install after you allow it, type errors fail the task |
| Your answer to an agent's question was thrown away | `/answer 2 …` saves it and gives it to later agents |
| Long briefs | Capped at 16,000 characters |
| Each wave waited for its slowest task | The next task starts when an agent finishes, never two on the same files |
| No control over agents, models or thinking | Settings → EF Harness → Build, or `/build agents=3 L1=low L3=<model>:max` |

The app changes that existed only as uncommitted files in `ef-harness-app` are saved on a local branch there, `ef-app-saved`. Your working files were not touched and nothing was pushed.

## Where this differs from the plan

| Plan | What was built | Effect for you |
|---|---|---|
| Coding agents as sub-agents in the app | Agents run inside EF and use your subscription through the app | They do **not** appear in the sub-agent window |
| Tasks declare what needs connecting; shared files are removed from their write scope | The planner is unchanged; its own connecting tasks run as ordinary agents. The merge agent handles conflicts | Pages or menu entries can still be missed |
| Ask once per project before installing | You allow it with `/build install` | A project that already has its own lockfile installs as before, without asking |
| Install again whenever `package.json` changes | Packages a task adds are installed after its feature lands | That task's own types may fail on a brand new package |
| Put a waiting task back in the queue | Asking a question never pauses a task; anything that did not pass is offered again on the next `/build` | None |

## Not done

| Item | Effect now |
|---|---|
| Workers in the sub-agent window | See above |
| A Gemini API key together with a subscription model | Not handled |
| OpenCode update (2.4.6 and later) | Needs your permission to download it |
| A real build | A fake model cannot show how a real model behaves. The first real build may still find problems |

## How it was checked

- New tests for each piece of work; details in handoff 33.
- 20 fixes were removed on purpose, one at a time. A test failed every time.
- All tests, 2026-12-13: 69 fail, out of about 5,900. All 69 fail the same way on `main`, so none comes from this branch.
- 7 of the 69 stop because the Windows credential service was off. Three of those are build tests that cover changed code, so they are **not yet confirmed** for this round's changes.
- The new Build section on the settings page has been type-checked and built, but nobody has looked at it on screen.

To go back to the old code: `git checkout main`, then rebuild.
