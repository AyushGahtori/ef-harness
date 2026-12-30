# Cloud progress (read after cloud-start.md and cloud-context.md)

The working note of the cloud session. A session that starts again after a usage limit continues from here.
Owner's rule for usage: the AI that plays the model in test runs is Haiku at low or medium effort only; helper agents
are Sonnet at medium effort, two or three at once.

## Owner's rule for helpers
The test AI is Haiku at low or medium effort, nothing else. Helper agents are Sonnet at medium, two or three at once.

Owner's direction, 24 December: planning is the product. Architecture, how the work is divided, feature research, feature
planning and MVP planning have to be excellent; code quality comes second. The lead does the thinking and guides two or
three Sonnet agents at medium effort. The design is in `docs/plans/PRODUCT-PLAN-STAGE.md`. The bakery is planned again
with it before it is built.

## Steps
- [x] Linux set up: Node 24, install, build, fast tests. Chromium needs a link for the version Playwright asks for:
      in `/opt/pw-browsers`, `chromium-1255 -> chromium-1243` and the same for `chromium_headless_shell`.
- [x] Fast and system tests on Linux: every failure fixed or explained, file by file. No full second run yet.
- [ ] `.github/workflows/windows-proof.yml` green. Starts by itself when a push to `feat/backend-plan` changes it.
      Before a push, on Linux: `node scripts/ci/run-shard.mjs check` (the fast tests run it too) says whether every
      test file that needs Windows is in a shard.
      Runs so far failed; a helper agent works on it. The unsigned installer does build there.
- [x] Journey agent's last three points; `whole-path-web` passes 3 of 3 on Linux.
- [x] `feat/release-proof` checked and merged. Its secret leak fix is real. Open from it: ten on-disk crash runs of
      `packages/sim/tests/m0` fail on Windows only; the four Bun suites now pass on Linux (brand 11,
      cli 497, core 8262, desktop 635).
- [ ] Real run: to-do list app until EF says "completed", then "Change the button text to Save", then "Add due dates to
      the tasks", then "An app for my shop" (a small bakery). See the blockers below.
- [x] Read-only review of the large changes by a fresh agent (second review on 29 Dec caught 6 bugs in `take-out.ts`, `change-summary.ts`, `NowPanel.tsx`, and `UndoCard.tsx`; all fixed in `1b356790`)
- [x] Local Windows verification sweep, B5 `windows-walk` verified 13/13 green on GitHub's Windows runner (`52607383254`), B6 release proof, B8 docs/examples/case study, B9 installer build (`EF-Harness-Setup.exe`), Reef Replay `Play` fix (`d5edb4ef`), and live paid DeepSeek `V4.1-Flash-1214` end-to-end smoke (`52611455282`: 93 calls, 3.94M tokens, 78.1% cache hit, `$0.3334`, 12 planned / 8 of 13 tasks built & merged before stopping)
- [x] `final-report.md`, updated on 30 Dec with V2 Blueprint (15 commits), Coding-Engine Master Upgrade (W1–W3), Live DeepSeek `V4.1-Flash-1214` Run 15 (`52745074584`: **13/13 tasks merged including `FI-APP`**, `$0.0698`, `87.6%` worker cache hit, `103` built files, `0` leftover processes, `stateDelta={0,0,0}`), and W3.1 `big-nextjs` LocalCraft Studio benchmark (`52750837694`)

## Blockers the first real to-do run found (all fixed at the cause, each with a test)
1. A planned route without a method became an extra GET task.
2. Workers did not know which packages they may use, and asked for ones that are not installed.
3. The React starter served no API: every `/api` request was a 404. `vite.config.ts` now hands it to `src/server.ts`.
4. The final wiring task got one sentence. It now gets the plan's steps, the finished exports and every journey.
5. A feature's own check was "not supported" when the plan named an export twice, so the feature never landed.
6. Correct page wiring was refused when the page had another name or a `#/` address.
7. Page and API checks ran with no app running, and sealed checks ran in no file: both looked like a broken feature.
8. The final code review was never told what to look for or how to answer, so every review was thrown away.
9. A journey found the new item's id only in `{ id }` or `{ data: { id } }`, not in `{ task: { id } }`.
10. Screen checks and journeys shared one database, so "the list is empty" failed after an earlier journey added to it.
11. Two features worded one message differently. Every task now sees how the finished app will be checked.
12. A stuck repair worker's reason was lost. It is now shown, and a second worker may edit the whole app.
13. A repair of a server error saw only "HTTP 500". It now gets what the server printed.
14. New web apps had no styling, and small problems the review confirmed were never told to the person.

On 24 December EF said "completed" for this first run (189 model calls, about 663,000 tokens in and 60,000 out), and
every feature worked in a real browser.

The first run was planned and partly built on older code, and its starter files were patched by hand. It finds blockers,
it is not the proof. The proof is a new run on the final code without any patch.

## Second run (fresh, no hand patches to the app), blockers so far
15. While planning, every check on a `.tsx` file was refused because the rule read it as `.ts`; each refusal cost a paid call.
16. A hidden check that expects the same error text as a visible one stopped the whole build ("expectation leaked").
17. A worker whose code crashed on a hidden example was told `observed=null` instead of how it crashed.
18. An example on a fixed value, or on one part of the answer (`result['x']`, `result.map(...)`), could never pass.
19. "Tasks builds on Storage" was ignored when the plan named no link between their tasks, so a task called code that was
    not there yet.
20. No task was told where the finished parts it builds on are; only the last wiring task was.
21. A worker's `tsc` was the compiler on the computer, not the project's own, so it reported Node types as missing.
22. The app had no tables: planners are told Phase 0 writes them, but Phase 0 wrote only a placeholder. EF's final check
    found this itself ("the answer was 500"). Phase 0 now writes the planned tables, and the wiring task is told to run
    them and to work without any settings.
23. Each round of the final check repaired only the first fault it met, so faults behind one another used up the two
    rounds. A repaired feature is now used again at once.
24. The final check looked for "Buy milk" and "Loading..." on a freshly opened page, and for a page area with the
    feature's short name. What shows only after typing is left to the journeys; what nobody saw is named "not checked".
    Broken-apps proof after this change: 0 of 26 correct apps called broken, 66 of 71 broken apps caught (was 65).

**24 December, 09:06 UTC: EF said "completed" for the second run**, after repairing the app itself three times. 347
model calls, 1,535,530 tokens in, 90,733 out, counted from the ledger. All ten browser checks pass. No file of the app was
edited by hand; the build was restarted several times to load fixes to EF, and that waste is in the numbers.

"Change the button text to Save": 4 model calls, one line changed, kept after a yes. Found with it:
25. Its type check, tests and start check were "not run", because EF looked for packages only in the person's folder.
26. The plan's checks still clicked "Add task". They now follow the new words. (For this run EF's own function was run
    once by hand, because the change was kept before the fix.)

"Add due dates to the tasks". Found with it:
27. The planner of an added feature saw only file names. It now reads the app's code and the steps that must keep working.
28. Only Phase 0 could change the database, also in a finished app. An added feature may now add its own column.
29. A plan of ten files was cut to eight without a word; the two lost files were the screens. The limit is now sixteen.
30. A worker blocked on a file the short plan missed was blocked again. The next try may now write that file.
31. "Forget about the due dates" was not understood, and a request taken back kept the build waiting for ever.
32. Solved questions of workers stayed open after the app was finished.
33. A new app's `.gitignore` missed `dist/` and the database file, so a worker's own build output was held against it.
34. Two requests that were taken back kept the finished app "paused".
35. The final code review of a feature asked for in chat had nothing to review it against. It gets the person's words now.
36. A reply typed in chat that the model called "partial" led to the same question again, word for word.
37. When the model's answers are empty, EF now says so. Before, it only repeated its question.

**24 December, about 09:33 UTC: EF said "completed" again** with the button "Save" and the due dates in the app. Final
check: passed, 0 blocking. Used in a real browser on a database made before due dates existed: old tasks kept, date
saved, kept after a reload, and an impossible date refused. Run total: 383 calls, 1,700,243 tokens in, 99,773 out,
$10.63 by EF's own estimate (no bill, the model was played). Known small fault in the app: deleting two tasks very quickly
can show the first one again until a reload.

38. "They pay in the shop. No online payment." still brought four questions about card payments.
39. The model never saw the question that a reply answered, so a clear answer could not be matched to it.
40. The feature planner was never told which pages its feature has, and a plan with no page and nothing that saves data was accepted. The bakery plan had 31 tasks and not one page. The planner now gets its pages, and a plan that misses a page, never opens it in the journey, or never saves a table is refused with all three named at once.
41. The bakery design had a password page and no way to create the first account, so nobody could ever sign in. The design is now sent back for repair when that happens.
42. When planning used up the spending cap, EF said the model had failed twice and told the person to add another one. It now names the cap and says to raise it and press Retry.
43. After a change to the plan, the tasks and checks of the earlier plan stayed active. The build ran both plans, and an old check still demanded a login to place an order. A feature that is planned again now drops its earlier, unstarted tasks, checks and links first.
44. The message `password: "Password is required"` was taken for a leaked secret, so a correct sign-in task was refused. Plain words are no longer read as a key.
45. After an earlier version was restored, the next build could not start: the first setup did not accept its own earlier work. Lost setup tasks are now done again, and branches the records do not know are kept under `harness/kept/`.
46. The planner heard one fault per round and gave up after ten. It now hears all of them at once.
47. Files, checks and documents of features that a new design dropped stayed in the plan files.
48. Closing EF while an AI key was being removed left a connection nobody could remove.
49. Every table lost its unique keys, allowed values, defaults and parent tables: the planning step saved a thinner copy over the architect's. `schema.sql`, the planner and the workers now get all of it, and a note such as "now" is never written as a default value.
50. Questions that do not apply were listed at the top of `PRODUCT.md` as wishes that were put off.
51. Restoring an earlier version brought back the plan and not the code. Now both, and the newer code is kept.
52. No task said which wish it builds. Now each task names them, code checks that every wish and rule of version 1 has a task, and the task list shows it as a table. What has none is listed openly in `PRODUCT.md`.
53. Features were linked to guessed addresses instead of the architect's contracts, so half the routes existed twice.
54. A wish that was removed came back through the kept rules, and a restore did not say that files of the built app stay in the folder. Both now said or fixed.
55. Real default texts, dates and times got lost on the way to `schema.sql` (made by the fix for 49); length limits are now checked by the database.
56. The first setup copied the plan's tables once. A plan made again before anything was built was built on the old tables. The build now renews them until the first feature lands; after that a task does it, so saved data is kept.
57. Checks called functions without the database or the present time they ask for (7 of 8 in the bakery plan). The check driver now hands them over, the database in memory and with the plan's tables.
58. Nothing told the workers how to open the database, so each file could open its own. One small module from the first setup does it.
59. Checks were written before the exact signatures and never compared with them. Now they are, when planning and again at every build start, and the worker's brief quotes the repaired check. A check that cannot fit any more only tests that the function exists; the plan says so.
60. "The answer is not readable, try again" was called a hidden error. It is allowed when the page goes on with it.
61. Dates in journeys were fixed at planning time and lay in the past a few days later.
62. A plan change after a build could fail, because parts of EF number their changes from two different counters.
63. A project planned a second time could not land a feature: the shared branch kept the journeys of the old plan. They are now brought in line; a feature waits when one it needs was refused; and the app is not wired early.
64. The plan described server routes in three shapes. One shape is decided once, with a small tested router in the starter.
65. Code tasks had no test of their own. Tasks with logic now name one.
66. The last task could not mend a finished file of another feature, and work refused once was lost after a blocked try.
67. `any` in a test file, and server routes looked for in page files, made EF refuse good work.
68. Pages took server code into the browser through a shared index file and came up blank. The plan now says what is browser, server or shared, and a cheap check names the chain after each task.
69. The final check read EF's own plan files as app code and asked for the same impossible repair again and again.
70. Pages behind a sign-in were called broken because a signed-out visitor looked at them. The feature's full use judges them now, and what nobody saw is named.
71. A setting that only a test reads was asked for in `.env.example`, a file the workers could not even read.
72. EF called a lost second order a small problem. The reviewer now says what a fault does to the person, and that decides.
73. The bakery's shop page had no link to its order page. The final check now names pages nothing leads to; the plan is getting a part about how people get around.
74. The example settings file, which workers may read, can hold a pasted key. A model now sees the names, never a value.
75. If a restore failed halfway, the chosen backup could be pruned and gone.
76. On Windows two processes starting at once compiled a helper into the same file, and one failed.
77. Reopening EF sent two model requests by itself: it sorted its own chat line as if the person had typed it.
78. A third bakery, planned from zero, left the owner's pages open to every customer because nobody had said "password". Pages that manage what strangers may not are now protected unless the owner says no.
79. "On my own computer" was planned so that only that computer could open the shop. An app others use now listens on the local network, and the plan says who can reach it.
80. Guessed addresses outlived the architect's contracts, and "no payment" became a task whose code only answers no.
81. The risk plan promised a refresh and a backup by itself that the product plan never had.
82. Each task brief held the brief before it, so a plan repaired after its own review was refused as too big. EF then dropped every repair without a word and wrote all task texts again, up to three times.
83. The built app's development server gave the database and the project files to everyone on the same Wi-Fi.
84. The model's rewrite of ARCHITECTURE.md replaced the parts EF had drawn itself (screens, menu, quality targets). A second cause, found with the real model: the finished plan reads its stack from a draft file that is already deleted.
85. EF guessed the meaning of a sentence from single words ("nobody ... without a password" was read as "no password"). The model now states it in fields, code checks them, and in doubt the safe side wins.
86. Without a saved key no task texts were written, so the last wiring task was missing and the build still said "completed".
87. A fault found by the plan's own review went to the feature being walked, not to the one that owns the task, so it could not be repaired.
88. HTML and CSS beside an API got no page framework, and so no menu.
89. The document writer was told of a "shared project brief" that does not exist under that name, and wrote that no description was supplied.
90. A plan repair could not change the steps of a journey, and it stopped when new blockers took the place of solved ones.
91. On Windows a killed backend never saved its compiled code, so every start was slow (about 1.15 s, now about 0.8 s).
92. The pipe was open before the new session token was written, so the first hello could be refused.
93. Every app was made to have a sign-in contract, so a private to-do app got a session route and a feature to own it (25 tasks, 12 of them for no wish of the owner).
94. The menu file belonged to no task, and the last wiring task was told to rewrite the starter's router.
95. What the plan's walk left to a task was never audited, so "completed" could be said without it.
96. Nothing said how big a feature is: adding, ticking and deleting a task became three features.
97. After a crash EF could refuse to start: the lock held only the process number, and another program had it. Fixed in `process-lock.ts`, with a test.
98. One page crash was repaired again for every page and width (about 25 calls in `todo5` after the first repair had fixed it). `MendedErrors` now knows page crashes, and a crash names the app's file.

State on 25 December, 20:00 UTC: done. The to-do list (`todo5`) was built to "completed" on the final code, the bakery was planned again (`shop5`), all tests ran on Linux and Windows on 688db61f, and `final-report.md` has the numbers. What is left needs the owner.

**26 and 27 December:** the owner has no Windows PC and wants the work to go on. The jobs, their order and what may be cut are in `two-day-plan.md`. Up to three Sonnet helpers at medium effort; the test AI is only Haiku at low or medium. DeepSeek is not used without a yes of the owner.

Where the two days stand (update this list):
- A1 to A7 are in: false alarms gone, plan check (18 of the 19 old faults), causes fixed, decisions with their other option and price, readable plan, first connection, result page.
- Hair salon (first new kind of app): EF listed "nobody can sign in" under "Comes later". Fixed: each table says how its first row comes to exist, and what stops a case of version 1 is always repaired. A new plan from zero has to show it.
- Hair salon planned again: staff can set a password and sign in, services and hairdressers can be added. Gaps left (made-up opening hours, "too many requests" without a number, no address that says who is signed in) are with a helper.
- Bakery planned on the new code: no contradiction found by code, but 30 feature tasks instead of 19. The planner now has a rule for what belongs in one task; no real run has shown its effect yet.
- A fresh review found eight faults in the first day's work; all fixed. The plan check acts on structure only (0 false alarms in seven correct plans, 75 of 114 planted faults); what rests on words goes to the walk to judge.
- Interview: "come or not" was read as a denial and lost the purpose; fixed. A password is recommended, not an e-mail link.
- In: start file, READ ME FIRST, package installs without EF's keys, safe plan changes (helper finishing), README, SECURITY, CONTRIBUTING, CHANGELOG.
- Stock list plan (code 27b45874): ready after 88 calls, 22 tasks (15 of features), nothing contradicts the answers. It showed: corrections nobody can make, "open it on your phone" in an app only one computer opens, the save limit of 10 stopping a busy owner, a detail page the final check could not open. All fixed since.
- Since then also in: the plan is walked through before the task texts are written, that walk sees what other features build, sign-out ends on the server, EF asks in the owner's language, one item too many or too few no longer costs a call.
- Open (cloud session, 27 Dec): judo club plan (old code, last texts), German garden club (running on newer code, then built: B4), the desktop walk on GitHub's Windows machine (B5), example plan and real pictures in the README (B8), freeze (B9).
- **29 December local Windows handoff session (commits on `feat/backend-plan`, not yet pushed):**
  - `6a0d24f2`: EF Center UI redesign bringing the Octopus Reef to 1-click header and Now-page access (`apps/renderer/tests/{app,shell,swarm}/` 98/98 files, 788/788 passed; Playwright screenshots checked at `820px` and `1360px`).
  - `f4cd9d25` (**B5 fix**): Fixed the `windows-walk` full-restart failure (`30-close-and-open-FAILED`, `bind() 0x2740` on port `9333`) by stopping processes under both `%LOCALAPPDATA%\Programs\com.efharness.desktop\` and `%APPDATA%\com.efharness.desktop\`, closing Playwright before `endAll()`, and passing a fresh debug port (`PORT + 2`) on restart. Verified syntax & AST locally; awaits push to trigger GitHub's `windows-walk.yml`.
  - **B6 verified on Windows**: All 5 safe plan-change & dropped-feature take-out suites (`change-summary`, `take-out`, `change-safety.release`, `plan-twice.release`, `take-out.release`) passed 17/17 on Windows.
  - `ce12aeac` (**B8 done**): Added real screenshots (`docs/brand/screen-ef-center.png`, `screen-plan-ready.png`, `screen-built-app.png`), exported a browsable bakery plan via `renderGoldPlanPack` (`docs/examples/bakery-shop/`), added `docs/case-study.md`, and updated `README.md`.
  - `1b356790` (**B9 review & fixes**): Fresh read-only review of 12 recent files caught 6 bugs (dirty worktree retry reset, unchecked `update-ref`, empty-list / missing-file guards in `take-out.ts`; spaceless rule truncation in `change-summary.ts`; `revision?.nodes` fallback and `hardDependents` array guard in `NowPanel.tsx`/`UndoCard.tsx`). All 6 fixed with regression tests.
  - **B9 local Windows verification**: `tsc -b`, renderer & plugin builds, `run-shard.mjs check` (127 Windows test files), `tools/plan-score/score.test.mjs` (35/35), `consistency-faults.mjs` (97/136 planted faults, 0 false alarms, 15/19 bakery faults), and targeted fast suites across renderer, opencode-plugin, planner/bin, packaging/sandbox, daemon bootstrap/durable, verifier/shared-contracts, and ipc/db/worker-loop all passed. Final unsigned Windows NSIS installer rebuilt locally with all fixes.
  - `15bfcedd`: Fixed a Windows fast-tier guard violation in `apps/daemon/tests/connections/usage-and-keys.test.ts` by moving the real-vault custom-address check into `usage-and-keys.release.test.ts` (verified against Windows DPAPI + `VaultSvc`).
  - `2adf8fe5`: Upgraded DeepSeek defaults across `model-catalog.ts`, `model-gateway.ts`, and `cli-command-catalog.ts` to `DeepSeek-V4.1-Flash-1214` (`deepseek-flash` on direct DeepSeek API, `deepseek/deepseek-v4.1-flash-1214` on OpenRouter) and added test-only `--effort` override to `scripts/e2e/run-smoke.mjs`.
  - `0d504186`: Replaced all 19 native `<select>` dropdowns across EF Center with custom Reef-themed `<ThemeSelect />`, styled custom range sliders, toggle switches, scrollbars, and harmonized all button variants (plus Octopus Reef switcher theme polish).
  - **Still open (needs owner network / provider choice or push):** Live paid DeepSeek `1214` test is ready (`DEEPSEEK_API_KEY` present, `--effort` wired), but `api.deepseek.com:443` timed out on the local network; pushing `feat/backend-plan` to rerun GitHub Actions `windows-proof.yml` and `windows-walk.yml`.
- The owner wants to be reminded of the DeepSeek test later. No yes so far: do not use it.

A first bakery run was thrown away: the played model wrote its answers in a wrong file format, so EF got empty replies.

A read-only review by a fresh agent found six more faults (wrong Google sign-in message, lost build output between
journeys, stale "known failing" list, a used helper counted as an opened page, "no soft delete" read as soft delete, a
repair retry past the spending cap). All fixed.

## Linux test state on 24 December (before the freeze)
Fast: 6048 passed, 2 failed (both explained and fixed or passing alone), 23 skipped. System: 1978 passed, 67 skipped, 3
failures explained and fixed. `tests/system/fused-app.smoke` needs the desktop app, which cannot be built in this
session: one of its packages is fetched from a GitHub repository the session may not read. It runs on GitHub's machine.
Lint: 485 old findings, nearly all unused names and import paths. None is a proven fault.

## How to run the real run on Linux
`EF_HARNESS_TEST_PLAINTEXT_VAULT=1 node --import tsx tools/real-model/run.ts start --dir <folder outside the repo>
--title "Simple To-Do List" --mode custom`. The key store is Windows only; that variable gives tests a stand-in elsewhere.

## Tests that only mean something on Windows
Launcher tests that read Windows paths (20 cases in `scripts/bin/ef*.test.mjs`), the guard, the key store, job objects.
Five more cases need an account that is not root, because root can write to a read-only file.

## The walk through the installed app (windows-walk)
`.github/workflows/windows-walk.yml` installs the unsigned installer on GitHub's Windows machine and clicks through it
with a stand-in AI (`scripts/ci/walk/`). Start it by changing `.github/windows-walk-trigger` or by hand; a line
`until: <step>` there stops after that step. Pictures are also printed into the job log as `PICTURE <name> <base64>`.
- The window's close button does not end EF: it stays in the tray and builds go on. A script that waits for the program
  to end after closing the window will fail. The walk closes the window, opens EF again, and then ends every program of
  the installed app to try a real restart. The tray menu's Quit is not tried.
- After a restart Playwright's `connectOverCDP` did not finish on that machine, so the walk asks each page over the
  debugging port by itself (`scripts/ci/walk/raw-cdp.mjs`) and logs which pages answer.
- In the question card a click on a single choice moves on by itself. Do not press "Next" after it.
