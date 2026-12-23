# EF Harness: where things stand (23 Dec 2026)

All work is on `feat/backend-plan` in `C:\Users\Ayush\Desktop\ef-wt\backend-plan`. Nothing is pushed or released.
Your usual `ef-harness` folder does not have these changes until the branch is merged into it.

**Not yet ready to launch.** The faults found by the audit are mostly fixed in code, but no real AI account has
yet turned an idea into a working app, and several things only you can supply are missing.

## Launch audit: the 16 blockers

| # | Blocker | State |
|---|---|---|
| 1 | Retired AI models offered by default | Fixed. Model names used by the command-line tools are not confirmed |
| 2 | Git, npm, pnpm not shipped | Told before a build; packaging can ship them. **You supply the downloads' checksums** |
| 3 | New app never installed or tried | Fixed: offered, with your consent |
| 4 | Local models and subscriptions could not code | Fixed, stand-in providers only |
| 5 | Spending cap ignored while coding | Fixed |
| 6 | Bad key and usage limits hidden | Fixed: the build pauses and says why |
| 7 | "Please fix the save button" did nothing | Fixed |
| 8 | Added feature landed in a folder nothing used | Fixed: it is planned against the real code |
| 9 | Nothing clicked through the finished app | Fixed. Untested whether a real model writes good click steps |
| 10 | No real AI has ever built an app | **Needs you** |
| 11 | App source is not on the branch, so no release can be built | **Needs you** |
| 12 | Installer unsigned, never tried on a second PC | **Needs you** |
| 13 | Checks failed correct code | Fixed |
| 14 | A tiny change went through the whole interview | Fixed: quick path, asks before landing |
| 15 | AI-written code runs with your own rights | Said plainly on screen. **Your decision** whether that is enough |
| 16 | No licence, privacy note or terms | Drafts written. **Needs you** |

## The three plans

| Plan | State |
|---|---|
| EF Center | Every planned item is built. Checked with a stand-in AI; not yet seen in the installed app. Not built: canvas opening by itself (optional); "wave start" in Combination only records progress |
| Brand | 30 of 34 done. Left: R23 sign-in IDs, R27 your model list, R31 push to GitHub, R33 certificate |
| Backend | Most listed bugs done; see below. No situation in the plan's list is certified, because that needs real AI runs and your check |

## The bug gate (needed before the plan's second phase)

**Not met.** The whole path from idea to finished app has passed once; the plan asks for 20 passes in a row
(about 3 hours of test time: `EF_GATE_RUNS=20`). A model that misbehaves (broken JSON, empty reply, refusal,
timeout, wrong shape, rate limit, half a file) was tested at four stages; each case passed when run by itself,
but the file has not been run from start to finish in one go.

## Still unfinished (not waiting on you)

- Stalls: Git calls inside the build engine, database opening and large reads still block the backend (S2, S7).
- Changed answers: only look-and-feel changes reuse earlier work; others redo the design and plan.
- Contradiction checks cover only a few known pairs.
- Quick fix: no reproduce-first step, typed yes/no instead of buttons, no undo button.
- Paused build: no "raise the cap" button and no countdown.
- Support file: does not include the self-check and has no preview.
- Cross-cutting rules are advice only, and only where a check exists.
- On Windows, a build script with pre/post steps, quotes, variables or pipes still cannot run in the sandbox.
- Error list (E18): mostly handled. Partly: model switching, some Retry buttons, read-only database, no offline
  sandbox. Not handled: one database format error whose cause was never found.

## What only you can do

| Task | What to do |
|---|---|
| Real AI run | Connect a paid account and build one small app |
| Try a subscription and a local model | One build with each |
| Windows vault tests | In an admin PowerShell: `Start-Service VaultSvc` |
| Installer secret scan | Install `gitleaks` |
| Tool checksums | Fill the three values in `scripts/packaging/release-tools.json` |
| App source on the branch | Approve adding `opencode/` (run `scripts/packaging/sync-app.mjs`) |
| Licences | Choose EF's licence; add texts for 35 packages that ship without one |
| Privacy note and terms | Add your name, contact and date to `docs/privacy.md`; write terms |
| Sandbox access to npm/pnpm | Widening the sandbox's search path is a security decision |
| OpenCode free models | Decide whether to turn them off (without a key, prompts can go to opencode.ai) |
| "Antigravity" wording | Remove the name from the Connections screen, or relax the release check |
| Own sign-in IDs and model list | R23, R27 |
| Code signing and second PC | Buy a certificate; try the installer on a clean Windows 10 and 11 |
| Old folders, `todo2` | S4 renaming and repairing `todo2` still need your OK |
| Push and release | Your approval |

## Your test checklist

1. First this branch has to be merged into your `ef-harness` folder: EF can't be started from the branch folder,
   because the desktop app is not next to it. That folder holds uncommitted brand work, so the merge needs your yes.
2. Close EF, rebuild (`npx tsc -b`, the daemon bundle, the plugin, then `bun run build` in
   `ef-harness-app\packages\desktop`), start EF, open a new empty folder and describe a small app.
3. Answer the questions. Attach a PDF and a picture and check the reply uses them.
4. During planning press **Stop**, then start planning again.
5. Read the cost range, press **Start build**, and watch the Now page.
6. When it finishes, check the card lists what was tested and what was not. Open the app and use it.
7. Type "change the button text to Save". Check it shows the difference and changes nothing until you say yes.
8. Type "add a pause button". The build must not pause.
9. Enter a wrong API key and start a build: it should pause and say the key was refused.
10. Set the spending cap very low: the build should pause and say the cap was reached.
11. Try two or three colour themes: EF Center should follow them.

## Test results

To be filled from the final run.
