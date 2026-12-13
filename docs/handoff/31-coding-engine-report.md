# 31: Coding engine, what works and what is left

Date: 2026-12-12. Branch: `feat/coding-engine` (local, not pushed). Plan: `30-coding-phase-plan.md`.

No real model was called. Everything below was checked with a fake model or a stand-in worker.

## Your list

1. Open PowerShell **as administrator** and start the Windows credential service. It was stopped after the reboot; saved API keys and three tests need it.

       Start-Service VaultSvc

2. Restart the app so the new code loads.

       node scripts/bin/ef.mjs stop
       node scripts/bin/ef.mjs

3. Try one **small** project first (one or two features), with a spend cap set. Start with:

       /build agents=1 L1=low

4. Watch for: tasks starting one after another, a failed task saying why on its retry, features landing on `harness/integration`, and any question showing up for you.
5. Send me the build log if anything stops. The line `runtime.probed` shows which worker ran.

## Fixed

| Problem found | Now |
|---|---|
| The coding agent never received tool results (file text, search, command output), only a one-line summary | It does, up to 16,000 characters each |
| Ten agent tools had no parameters | Real parameters |
| A task could not see the code of the task it depends on | It starts from it |
| A retry did not say what went wrong | The reason is in the brief |
| A module written for a later task was rejected as unused | Reported, not rejected |
| A second, unrelated feature was always refused at landing | Both land |
| One failed task stopped every feature from landing | The others land; the build says failed |
| Search needed the exact words and could return sealed checks | Any wording; sealed records hidden |
| "Ask the owner" only echoed the question back | Filed in the inbox once, at most 5 per task |
| Initialise ignored the architecture's stack | Reads the architecture's decisions |
| Typecheck printed "ok" with no TypeScript installed | Fails on broken syntax |
| No control over agents, models or thinking | `/build agents=3 L1=low L2=high L3=<model>:max` |

The `/build` words are saved and reused, including by the Start build button. A model you name must belong to the provider of your saved key.

## How it was checked

- New tests: a build with real git, checks and merge (`build-engine-flow.release`), agent tools (`worker-tools`), settings (`build-crew`), initialise (`stack-overview`).
- Each main fix was removed on purpose, one at a time (10 removals). A test failed every time.
- Full run (2026-12-13, `VaultSvc` running): 57 of 58 build tests passed. The one failure (planning, "invalid x-api-key") also fails on `main`. Details in handoff 33.
- Fast tests: 5,183 passed. The failures left are timing or process tests that pass alone, fail on `main` too, or are in code this branch did not change.

A fake model cannot show how a real model behaves. The first real build may still find problems.

## Not done

| Item | Effect now |
|---|---|
| Workers as OpenCode sub-agents in the sub-agent window | Workers run inside EF. Your EF app is 2.4.5, but the background service finds the separate global `opencode` (1.19.6) and rejects it. See handoff 32, section 6 |
| Fixed project file (`.ef/project.yaml`) | Initialise works from the architecture decisions |
| Installing the project's packages | They are listed in `package.json`, not installed; types are not checked until installed |
| Agent that wires features together and solves merge conflicts | A conflict parks the task |
| Waves still wait for their slowest task | Slower, not wrong |
| Shorter task briefs | Each call costs more than it should |
| Your answer to an agent's question reaching later agents | The agent assumes and continues |
| Buttons for agents, model and thinking | Use the `/build` words |

To go back to the old code: `git checkout main`, then rebuild.
