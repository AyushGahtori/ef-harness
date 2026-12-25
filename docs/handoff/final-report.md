# EF Harness: where things stand (25 Dec 2026)

All work is on `origin/feat/backend-plan`. Nothing is released,
tagged or merged into `main`.

## The most important question: does it build a working app?

Yes, for both test apps. A Claude model (small, low or medium effort) played the AI behind EF. It saw only what EF sent it.

| Request | EF said "completed" | Used in a real browser | AI calls | Tokens in / out | EF's cost estimate |
|---|---|---|---|---|---|
| A simple to-do list app | Yes, after repairing the app itself three times | Every feature works | 347 | 1,535,530 / 90,733 | see below |
| "Change the button text to Save" | Kept after your yes | Works | 4 | in the total | in the total |
| "Add due dates to the tasks" | Yes | Works, tasks from before are kept | in the total | in the total | in the total |
| **Total for the to-do project** | | | **383** | **1,700,243 / 99,773** | **$10.63** |
| A to-do list again, new project, on the newest planning code | Yes, after three repairs of its own | 18 of 18 checks, and tasks survive a restart | 145 | 862,806 / 65,813 | $6.45 |
| An app for my shop (a bakery), last plan and build | Yes, after EF repaired the app itself | 26 of 26 checks, all features | 357 | 2,429,844 / 189,013 | see below |
| **Total for the bakery project**, with two older plans that were thrown away | | | **827** | **6,453,549 / 795,218** | **$88.47** |

What you should know about these numbers:

- Nobody edited the app's files by hand in this run. An earlier run was patched by hand and does not count.
- The build was restarted several times to load fixes to EF. That made some calls happen twice, so a normal run costs less.
- The spending cap ($10) stopped the build, as it should. I raised it in both test projects, to $100 for the bakery.
- The test model has no price list, so EF assumed a high price ($10 and $50 per million tokens in and out). With a known
  model EF uses that model's own price.
- EF said "completed" for the bakery once too early: a second order from the same page was lost, and the shop page had no
  link to the order page. I found both by hand. EF's final check was made stricter, and EF then found and repaired both
  by itself. Before that, false alarms of EF's own checks had to be fixed in EF, and stored checks of the plan were
  corrected by EF's code. Nobody edited the bakery's files by hand.
- One check of the to-do app was rewritten once by a script, because "Save" was kept before EF could do that itself.
- No real provider bill was seen. The estimate is EF's own.
- **No paid account has been used from start to finish yet.** Only you can do that.
- In the second to-do run EF's final check found two real faults by itself: ticking a task failed, and the page crashed.
  It then sent the AI after the same crash again for every page and screen width: about 25 wasted calls. Fixed since.
  One task failed first because the test model answered in the wrong form, and I pressed "Start build" again.
  Nobody edited the app's files. The app shows its menu twice (at the top, and again on the page).
- Known small fault in the first to-do app: deleting two tasks very quickly can show the first again until a reload.

- **Which app proves which code:** the first to-do app and the bakery were built before the large planning
  changes of 25 December. The second to-do list was built after them, and only it proves the newest planning code in a build.

## The plan, which is the heart of EF

The bakery was planned once more from zero on the newest code, with the same small test model. It was not built.

| Checked | Result |
|---|---|
| Answers of the owner the plan contradicts | 0 (by code for two rules, the rest read by me) |
| Points that block the build | 0 |
| Things in version 1 without a task | 0 of 5 |
| Pages nobody can reach | 0 of 7 |
| Features / tasks | 3 / 30 (7 are setup, 1 connects everything) |
| Cost of the interview and the plan | 80 AI calls, 594,939 / 83,494 tokens, $10.12 by EF's estimate |

The plan says what version 1 does, what comes later, what it will not do and why, who may do what, and what EF assumed.
The owner's pages have a password, and customers order without an account.

**Correction, later the same evening:** the plan does not contradict the owner, but it contradicts itself in many places,
and EF's own plan check did not notice. The list and the work on it are in `two-day-plan.md`.

What is still weak in it:

- Three rules that forbid something ("nothing is paid in the app") are shown as "no task yet (open point)". That reads
  like a gap, but there is nothing to build for them.
- One line under "Comes later" says other devices cannot reach the app. The same page says correctly that they can.
- The page "order placed" is not opened by any automatic check of the plan.
- Two cases disagree: the product page says a double tap makes two orders, the design says one. The design is right.
- The facts about "apps of this kind" are general knowledge. This test model has no web search.

## Tests

| Group | Linux | GitHub's Windows machine |
|---|---|---|
| Fast | 6,654 passed, 0 failed, 23 skipped | 6,558 passed, 0 failed, 1 skipped |
| System | 2,176 passed, 0 failed, 72 skipped | 2,215 passed, 0 failed, 4 skipped |
| Release | 575 passed, 7 failed, 34 skipped (see below) | see the next two rows |
| The other Windows groups: key storage, sandbox, launchers, crash and restart, release proof, desktop app | Windows only | 688 passed, 0 failed, 5 skipped |
| Start-up speed | in the release row | 2 passed, **3 failed** |
| Misbehaving model | 30 of 30 | Passed |
| Whole path, idea to finished app | 20 runs in a row passed | Passed |
| Whole path in the browser | 3 of 3 | Passed |
| Installer: build, silent install, first start | Windows only | 26 passed, 0 failed |

Both rounds ran on the same final code (Windows: commit 688db61f, run 51837492250).

The 7 release failures on Linux: six tests need a copy of OpenCode's own source code that this machine does not have, so
they have never passed in the cloud. One is a speed limit: EF's backend must start within 0.8 seconds. It took 1.04
beside other tests, and 0.66 alone, which passes.

The 3 failures on Windows are all speed limits. The shipped backend took 0.96 seconds. Nothing broke, it is only slower
than our own goal.

**Found in the last hours:** after a crash EF could refuse to start, because Windows had given its old process number to
another program. Fixed. Before that, the test that kills EF at random moments failed twice on Windows. After it, it passed
24 of 24 runs (10 kills each). One of the two failures looks like a slow test machine, so the cause is not proven for both.

A skipped test is not a passed test. The skipped ones need Windows, an account that is not root, or files this machine
does not have. "Tested on GitHub's Windows machine" is not the same as tested on a user's PC.

**Does EF notice a broken app?** We broke working apps on purpose: EF caught 66 of 71 (93%), and called none of the 26
correct apps broken. So about one fault in fourteen of these kinds can still slip through.

## Known limits, said plainly

- Code written by the AI runs with your own rights on your PC. EF says so on screen.
- The installer is not signed. Windows will warn people.
- Package installs see EF's environment variables; install scripts are switched off.
- With only one AI model, "Try again" on a failed task asks for a stronger one. "Start build" tries it again.
- A worker cannot ask for a package that is not installed.
- For a to-do list for one person, and for a shop open to anyone, EF suggested user accounts, which is more than such an app needs.
- "Undo" in chat does not undo a small fix you already kept. The button in EF Center does.
- If EF cannot tell who manages an app, no page gets a password. The plan says so before you build.
- "No password wanted" is only understood in English and German. In other languages the password stays.
- There is no way back in after a forgotten owner password, except with access to the computer the app runs on.
- With this test model EF found no real web sources for its feature research.
- The first start after an install or update is slower: about 2.6 seconds until EF's backend answers, then about 0.8 to 1 on GitHub's
  machine. Our own limit is 0.8, so this test is red.
- A crash report of EF can still name no file when the browser does not say where it happened.
- Apps built before 25 December do not get the new protection of the database on the Wi-Fi by themselves.
- Older versions in the public git history contain personal folder paths.
- Lint shows about 513 old findings: 308 unused names, 144 imports across layers that should not be, 35 loose types.
- The desktop app itself could not be built in the cloud session, only on GitHub's machine.

## What only you can do

| What | Why it needs you | What to do |
|---|---|---|
| One build with a real paid account | It needs your key and your money | Connect a key, set a low spending cap, build one small app |
| Try it on a normal Windows PC | No Windows PC is available here | Download the installer from GitHub Actions, install it, build one app |
| Name and contact in `docs/privacy.md` | They become public | Send me the name and address to use |
| GitHub Copilot sign-in | EF presents itself as VS Code there, which may break GitHub's rules | Say "hide it" (my advice) or "keep it" |
| Your own sign-in IDs | They belong to your accounts | Decide later; not needed for a preview |
| Code signing | It costs money and needs your identity | Optional. Without it Windows shows a warning |
| Legal check of the terms and privacy note | I am not a lawyer | Have them read before a real launch |
| Release | You decide | Say yes, and I prepare the merge and the release |
