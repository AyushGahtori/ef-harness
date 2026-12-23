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

**Not met.** The plan asks for 20 passes in a row of the whole path, from idea to finished app. In total 25 runs
passed, the test process crashed natively once (it did not happen again in 14 further runs), and one run stalled
with no task finished after five minutes. The cause of the stall is unknown. The longest streak was 9.
The series needs about 80 minutes of heavy work: `EF_GATE_RUNS=20` on `apps/daemon/tests/bug-gate/whole-path`.

**Misbehaving-model tests, run as one file:** 19 passed, 3 failed, and then the test process crashed with the same
native code as above (0xC0000409), so 8 cases did not run. All 3 failures pass when run alone: something carries over
between cases in one process. The cause is not confirmed, and it could matter for a backend that stays open a long
time. The crash has happened twice, only in long runs that start the backend many times, and Windows kept no record
of it, so it is not known whether EF or the laptop is at fault.

## Your laptop

It blue-screened at 03:56 during the night, and 8 times in the past 30 days, with different stop codes, among them
a hardware error (0x124) and a memory-management one (0x4E). That points to the machine (memory or a driver),
though the logs alone cannot prove it. Run `mdsched.exe` and update drivers and BIOS.

## Done overnight (23 Dec)

- Changing an answer now re-plans only what it affects; more contradictions are caught.
- A paused build can be acted on: raise the cap, try a stronger model, leave a task out or bring it back,
  rate-limit countdown.
- Quick fix: yes/no and undo buttons, and it says whether the fault showed before and is gone.
- Support file: includes the self-check and is previewed before saving.
- Git no longer stalls a running build; startup recovery runs after the window connects.
- Newer data is never overwritten by an older app; clearer read-only database message.
- A reviewer read the day's changes and found real bugs, now fixed: a "yes" to a question could put an
  unapproved fix in; "keep" could carry other commits onto another branch; test steps could call other servers;
  the daily spending limit did not stop planning or chat.
- Also fixed: a reply cut off by shutdown, a long silent wait when offline, Stop during an unanswered call,
  planning that hung after two garbled replies, and two sandbox gaps.

## Still unfinished (not waiting on you)

- Database opening and large reads at startup still run on the main thread.
- No "restore the newest compatible backup" button when a newer EF wrote the data.
- Contradiction checks are keyword rules, so unusual wording is missed.
- A quick fix still runs its start check outside the sandbox unless the change touches how the app starts.
- Cross-cutting rules are advice only, and only where a check exists.
- On Windows, a build script with pre/post steps, quotes, variables or pipes cannot run in the sandbox.
- Contrast and layout of the newest cards have not been seen on screen.

## What only you can do

| Task | What to do |
|---|---|
| Real AI run | Connect a paid account and build one small app |
| Try a subscription and a local model | One build with each |
| Windows key storage | Save an API key in EF. The vault test fails in my terminal even with the service running |
| Installer secret scan | Install `gitleaks` |
| Tool checksums | Fill the three values in `scripts/packaging/release-tools.json` |
| App source on the branch | Approve adding `opencode/` (run `scripts/packaging/sync-app.mjs`) |
| Licences | Choose EF's licence; add texts for 35 packages that ship without one |
| Privacy note and terms | Add your name, contact and date to `docs/privacy.md`; write terms |
| Sandbox access to npm/pnpm | Widening the sandbox's search path is a security decision |
| Requirement limits (P2) | The plan says "about 40 / 100 / 200" without saying what counts as small or large |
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

Fast and system tiers, 23 Dec, one file at a time: **7,430 passed, 6 failed, 13 skipped.** After two small fixes,
four of the six pass when run alone. The other two are setup limits: the Windows vault service is stopped, and the
desktop app is not built next to this folder. The release tier was not run again in full tonight; its files were
run earlier in the day, and several need things only you can provide (see above).
