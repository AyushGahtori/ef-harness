# 36: Launch gaps, tasks 1 to 3 — what was done

Written 2026-12-14 on `feat/coding-engine`. The plan is `35-launch-gaps.md`. **Nothing here is committed or pushed.**

## In short

| Task | State |
|---|---|
| 1. Safe landing, "your app is ready" card, preview, `/ship` guard, secret scan | Done, tested, checked on screen |
| 2. Real browser checks, no more fake UI checks | Done, tested, checked on screen |
| 3. Wiring, spend warning, new packages, safety and crash fixes | Done except step 3F |
| 3F. Two builds with a real model | **Not done.** It needs your API key and spends your money |

Until 3F is done, nothing has been proved against a real model. Every test uses a stand-in.

## What works now

**Task 1**
- A finished build shows a card: put it in my folder and run it, put it in my folder, just run it, or not now.
- `/land`, `/land undo` and `/run` work. Uncommitted edits are kept. Nothing is stashed or force-reset.
- `/ship` stops if a build has not been put in your folder yet.
- Starting a build no longer commits `.env` files or keys.
- Landing no longer writes files next to your project folder.

**Task 2**
- At the end of a build the app is started and each page is opened in a real browser at phone and desktop width.
- Page errors, failed requests, broken images, sideways scrolling and unlabeled controls fail the build.
- The ready card says what was seen and where the screenshots are.
- A screen check can no longer be passed by writing an empty stand-in file.

**Task 3**
- Before a build the card shows an estimate against your cap, and offers to raise the cap.
- Where no sandbox can block the internet, a build starts only after you allow it.
- Features no longer edit the shared menu or route list. One checked step connects them all afterwards.
- A package added during a build is installed before the code is checked.
- Grouped tasks no longer collide between projects.
- After the background service crashes, the app starts it again by itself.

## Bugs found along the way

These were not in the plan. Most would have hit a first real user.

1. **Any project with a package would fail to finish.** The check run when a feature is merged had no packages installed, so every import of one was an error. The landing checks had the same gap.
2. **The app could not recover from a crash of its background service.** A leftover "ready" file made it wait 20 seconds and give up, every time.
3. **The plan card and the ready card hid their main text.** The chat screen does not show a card's title, so the estimate was invisible.
4. **A command sent just as the service died failed** with "connection closed". Reads are now asked again.
5. **The slow tests ran an old copy of the service**, so a broken change could still pass.
6. **The old preview runner could not run a real project.**
7. **The browser library was not listed** as something the service needs.
8. **A project with nothing to run failed the final check.**
9. **One crash test had stopped working.** It never opened a project, so it waited until it timed out.

## Where this differs from the plan

- There is no separate "landed" project phase.
- The test that landing keeps its files in the data folder is in the medium-speed tier, not the fast one.
- The estimate is a flat $0.15 per task. **This is a guess.** Your handoff 33 puts a medium build near $17, so it may read low. It means little for subscription models. The real builds should set the figure.
- To run the screen checks, the app is started outside the sandbox.
- Screen checks are run by new code in `browser-check.ts`, not by the existing `UiInteractionContractVerifier`.
- I did not try the Windows AppContainer route for blocking the internet. I took the plan's other route: say it is open and ask first.
- Only shared files in the root of the app are taken away from tasks.

## What was not checked

- The Preview panel inside the desktop app. My screen checks ran in a browser, which cannot load that panel.
- The plan card was shown with a made-up spend and task count. Clicking "Raise cap to $10" did save the new cap and the internet permission.
- The reconnect test expects OpenCode 2.4.5, which is not on this laptop. I ran it with the app's own OpenCode build.
- The setup steps in section 1.1 of the plan (offline bundles, blocking pushes from the app fork, two branches) were not done.

## Test results

**Break-it-on-purpose checks: 23 of 23 caught.** Each one breaks the code and confirms a test fails.

**Crash tests: 5 of 5 each**, in a row.

**The whole suite.** I ran every fast and medium test (6,847), and the slow tests for the daemon, integrator and planner (340). Then I ran the failing files again on an untouched copy of the last pushed commit.

- **87 failures happen on the untouched copy too.** They are older than this work and are not fixed here. The largest groups are the brownfield import tests (24), the test-guard tests (9), the planning pipeline tests and the durable recovery tests.
- **Six failures were new.** Three came from this work and are fixed. Two were timing tests that passed when run again. One fails with "No project is open", a check that was already in the pushed code.
- The plugin's slow tests were not run as a set, because they need OpenCode 2.4.5.

**Lint:** eight errors in the changed files, all on lines that were already there.

## What to do next

1. Commit this work, or take a new backup. The copy in `backup-2026-12-14` is older than these changes.
2. Do the two real builds (step 3F). Start with the small one and a cap of $8.
3. Fix the older failing tests. With this many, a new break is easy to miss.
4. Stop tracking `apps/daemon/dist-bundle` in git. It is a built file, and the committed copy is out of date.
