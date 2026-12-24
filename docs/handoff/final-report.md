# EF Harness: where things stand (24 Dec 2026)

**Draft. Lines marked OPEN are not finished yet.** All work is on `origin/feat/backend-plan`. Nothing is released,
tagged or merged into `main`.

## The most important question: does it build a working app?

Yes for the first app. A Claude model (small, low or medium effort) played the AI behind EF. It saw only what EF sent it.

| Request | EF said "completed" | Used in a real browser | AI calls | Tokens in / out | EF's cost estimate |
|---|---|---|---|---|---|
| A simple to-do list app | Yes, after repairing the app itself three times | Every feature works | 347 | 1,535,530 / 90,733 | see below |
| "Change the button text to Save" | Kept after your yes | Works | 4 | in the total | in the total |
| "Add due dates to the tasks" | Yes | Works, tasks from before are kept | in the total | in the total | in the total |
| **Total for the to-do project** | | | **383** | **1,700,243 / 99,773** | **$10.63** |
| An app for my shop (a bakery) | OPEN | OPEN | OPEN | OPEN | OPEN |

What you should know about these numbers:

- Nobody edited the app's files by hand in this run. An earlier run was patched by hand and does not count.
- The build was restarted several times to load fixes to EF. That made some calls happen twice, so a normal run costs less.
- The spending cap ($10) stopped the build, as it should. I raised it in the test project.
- One check of the to-do app was rewritten once by a script, because "Save" was kept before EF could do that itself.
- No real provider bill was seen. The estimate is EF's own.
- **No paid account has been used from start to finish yet.** Only you can do that.
- Known small fault in the to-do app: deleting two tasks very quickly can show the first again until a reload.

## Tests

| Group | Linux | GitHub's Windows machine |
|---|---|---|
| Fast | 6,083 passed, 0 failed, 23 skipped | Passed |
| System | OPEN | OPEN |
| Release | OPEN | OPEN |
| Misbehaving model | 30 of 30 | Passed |
| Whole path, idea to finished app | 20 runs in a row passed | Passed |
| Whole path in the browser | 3 of 3 | Passed |
| Installer: build, silent install, first start | Windows only | Passed |

A skipped test is not a passed test. The skipped ones need Windows, an account that is not root, or files this machine
does not have. "Tested on GitHub's Windows machine" is not the same as tested on a user's PC.

**Does EF notice a broken app?** We broke working apps on purpose: EF caught 66 of 71 (93%), and called none of the 26
correct apps broken. So about one fault in fourteen of these kinds can still slip through.

## Known limits, said plainly

- Code written by the AI runs with your own rights on your PC. EF says so on screen.
- The installer is not signed. Windows will warn people.
- Package installs see EF's environment variables; install scripts are switched off.
- A worker cannot ask for a package that is not installed.
- For a to-do list for one person EF suggested user accounts, which is more than such an app needs.
- "Undo" in chat does not undo a small fix you already kept. The button in EF Center does.
- Older versions in the public git history contain personal folder paths.
- Lint shows 485 old findings, nearly all unused names. None is a proven fault.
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
