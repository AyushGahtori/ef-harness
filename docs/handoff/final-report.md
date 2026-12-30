# EF Harness: where things stand (updated 30 Dec 2026)

All work is pushed to `origin/feat/backend-plan` (not yet tagged or merged into `main`).

## 30 December 2026 update — V2 Architecture Blueprint, Coding-Engine Master Upgrade (W1–W3) & Live DeepSeek Run 15 (`13/13` tasks merged for `$0.0698`)

- **V2 Architecture Blueprint (15 verified commits, documented in `docs/plans/V2-ARCHITECTURE-BLUEPRINT.md`):**
  - Attempt #1 visible `expected=`/`observed=` diffs (`e35b54a8`), CFG-aware swallow/UI exemptions + `ast.security-omission` scanner (`7d857d70`), direct `node.exe <worktree/node_modules/<tool>>` resolution + isolated package-manager caches (`c542cca6`), failure-classified retry recovery + Structured Post-Mortem (`9fa3e710`), hash-anchored range edits (`0fbcac9f`), KV-cache-preserving epoch-batched observation masking + DeepSeek V4 `reasoning_content: ""` guard (`76a115ec`, `3ca0a2b1`), startup crash reconciliation (`7b223fe2`), adaptive `XS`/`S`/`M`/`L` complexity tier classifier (`52fe4d3f`), Layer B interactive bounding-box overlap probe (`b6f83505`), MergirafSemi duplicate-export AST merge gate (`782c766b`), Contract-First `PlanBundleV2` Zod schema (`2ef6fb29`), contributor-doc ingestion (`CLAUDE.md`, `.cursorrules`, `.github/copilot-instructions.md`) (`b5ad1acf`), pre-launch reparse-point/hardlink worktree guard (`3fda38cc`), and EU zero-China data-residency preset (`6d3cb824`).
- **Coding-Engine Master Upgrade (Waves 1–3, documented in `docs/plans/CODING-ENGINE-UPGRADE-PLAN.md`):**
  - **W1.1 (`5d4ef78c`, `e2cecb17`, `b53500ab`):** State DB additive migration v10 (`assumptions` + `verification_cache`), MCP-grade KB retrieval (`offset`/`maxChars` pagination up to 16k chars, `kinds`/`feature` filters, `kb.get_decisions`/`kb.get_contract`/`kb.get_schema`, camelCase/kebab weighted OR relaxation, 1-hop typed edge expansion, `search_reads` provenance, secret-redacted `fields`), 3-tier `harness.record_assumption` governance, and `harness.request_dependency`.
  - **W1.2 (`36c2a8ff`):** Contract-stubs-first parallel wave wiring (`frozenContractIds`) and `isolateSharedLeafScopes` stripping reserved Phase-0/FI-APP root paths from parallel leaf tasks (`8` wave-0 leaf tasks admitted across 4 Next.js features with `0` `scopesOverlap` conflicts).
  - **W1.3 (`bfe5a020`):** Next.js 16 Windows Turbopack-safe Phase 0 (`next.config.mjs` with `serverExternalPackages: ["node:sqlite"]` and `EF_NEXT_DIST_DIR`, `@types/react` / `@types/react-dom`, Tailwind/Radix/Recharts/Lucide/Zod deps), `verifyWorktreeModulesBoundary`, direct `node.exe <pnpm.cjs>` spawning, and `build.install_started`/`build.install_completed` lifecycle events.
  - **W1.4 (`80bffc48`):** Discovery cross-pack recommended-default contradiction guard (`reconcileRecommendedOptions`) and automated realistic Owner Simulator (`scripts/e2e/owner-simulator.mjs`) holding 8 explicit non-recommended **LocalCraft Studio** rules.
  - **W2.1 (`99382d0a`):** Persistent `(tree_sha, check_kind)` `verification_cache` in `typeErrors`, React/Next.js hydration mismatch hard-fail gate in both `playwright-browser-port.ts` and `browser-check.ts`, and clean-context citation-enforced Feature Spec-Compliance Critic (`feature-spec-critic.ts`).
  - **W2.2 (`20938d3`):** Confirmed live Reef KB hand-off (`onKnowledgeCall` -> `swarm.observeKnowledgeRequest/Deliver`), added `assumptions` & `auditProof` `StatePatch` sections, live install banner & collapsible `Worker assumptions` card in `NowPanel.tsx`, and `VERIFICATION & KNOWLEDGE PROOF` card in `ShipPanel.tsx`.
  - **W3.1 (`f9e4ec7e`, `b53500ab`):** Added `--scenario big-nextjs` (**LocalCraft Studio**, 5-feature Next.js + Tailwind + Radix + Recharts + `node:sqlite`, `owner-simulator.mjs`, Track 8 metrics); local dry-run **PASS** (`29s`, `0` leftover procs, `stateDelta={0,0,0}`, `profileRemoved=true`); live paid DeepSeek `V4.1-Flash-1214` Run 16 (`52750837694`, `$4.50` cap, `--effort medium`) launched on GitHub's Windows runner.
- **Live DeepSeek `V4.1-Flash-1214` Progression (Runs 13–15 on GitHub Windows runner):**
  - Run 13 (`52730422874`, `37m45s`, `$0.1778`, `89.1%` worker cache hit): `11/12` tasks merged; exposed `"Senior"` case-sensitive step-cap bug on `FI-APP` (fixed in `64927ec5`).
  - Run 14 (`52736969629`, `43m42s`, `$0.1336`, `88.4%` worker cache hit, `maxParallelAgents = 2`): `11/17` merged on a Next.js App Router app; exposed missing React/Next.js JSX & DOM `tsconfig.json` flags (fixed in `277072cf`).
  - **Run 15 (`52745074584`, `43m13s`, `$0.0698`, `87.6%` worker cache hit, `84.65%` overall, `$0.7275` saved):** **13 of 13 tasks (`100%`, including `FI-APP`) built, verified, and merged (`103` files on `harness/integration`)**, plus **2 live final-audit self-repairs (`FI-APP #1002` & `tasks-page #1002`) merged**, `3/3` worktrees cleaned, `0` leftover processes, `stateDelta = {0,0,0}`, `profileRemoved = true`; paused at final-audit round 2 (`phase=paused`).

## 29 December 2026 freeze update (Windows + GitHub Actions CI + Live DeepSeek `V4.1-Flash-1214`)

Since the 25 Dec report below and the 26–27 Dec two-day plan (`docs/handoff/two-day-plan.md`), all remaining items plus post-freeze UI, DeepSeek `1214` upgrades, real Windows desktop walk verification, and live paid DeepSeek `V4.1-Flash-1214` testing were completed and pushed:

- **EF Center UI redesign, custom Reef controls & Replay Play fix (`6a0d24f2`, `0d504186`, `06390e0d`, `356ef440`, `d5edb4ef`):** Reworked dashboard hierarchy, surfaced 1-click Octopus Reef navigation, replaced all 19 native `<select>` dropdowns with custom `<ThemeSelect />`, replaced native sliders/checkboxes/number spinners/scrollbars, fixed light-theme Preview toolbar button contrast (caught from real `windows-walk` screenshots), and fixed Reef Replay `Play` auto-stopping after ~0.1s (separated 1s `Date.now()` mood ticks from `requestAnimationFrame` `performance.now()` playback ticks + synced `--range-pct` slider fill).
- **DeepSeek `1214` model upgrade & test-only effort control (`2adf8fe5`, `2760373e`):** Upgraded default DeepSeek routing from `deepseek-v4-pro` to `deepseek-flash` (`DeepSeek-V4.1-Flash-1214`) across all roles, updated OpenRouter to `deepseek/deepseek-v4.1-flash-1214` with automatic alias upgrades, and added test-only `--effort` & `--cap` overrides to `scripts/e2e/run-smoke.mjs` without altering app defaults.
- **B5 `windows-walk` verified 13/13 GREEN on GitHub's Windows runner (`f4cd9d25`, `03712ee4`, Run `52607383254`, `19m45s`):** Unsigned NSIS installer built, cached, silently installed, and walked through all 13 steps (`first-start`, `new-project`, `idea-without-ai`, `connect-ai` via custom `<ThemeSelect />`, `idea`, `questions`, `plan`, `start-build`, `ready` `6/6` tasks accepted, `open-my-app`, `add-task`, `put-in-folder`, and `close-and-open` full restart in `20s`).
- **Live paid DeepSeek `V4.1-Flash-1214` end-to-end smoke on GitHub's Windows runner (Runs `52603865907`, `52607223199`, `52611455282`):**
  - Run 4 (`52603865907`) exposed a real discovery bug where negated auth wording (`"No user accounts needed"`) still activated the `auth` pack and clashed with `"password"`; fixed with `authStance()` and subset-denial guards (`1da02f9e`, `6309a399`, `121/121` discovery fast tests + `13/13` `interview-count` + `8/8` `small-app-questions` + `21/21` remaining discovery system tests passing on Windows).
  - Run 5 (`52607223199`) cleared discovery (only 2 domain questions), spec expansion, architecture (`11` calls), and feature planning (`6` calls) on `deepseek-flash` (`$0.3659` across 59 calls, `56.2%` cache hit) before hitting the 20m planning timeout at `high` task-author reasoning.
  - Run 6 (`52611455282`, `--effort medium` → `low` reasoning for testing, `$5.00` cap) completed full **discovery → spec expansion → research → architecture → planning (`12` tasks)** AND **built, verified, and merged `8 of 13` tasks** via **93 live DeepSeek `V4.1-Flash-1214` calls** (`54` worker calls with **91.0% prompt cache hit rate**, **78.1% overall**, `3,942,634` total tokens, **`$0.3334` actual cost**, `$0.2042` saved via prompt caching). The build then transitioned to `phase=stopped` at `8/13`; `run-smoke.mjs` waited for the 45m build timeout because `waitForBuildIdle` lacked a `phase === "stopped"` handler and `EF_BUILD_ACTIVITY_FILE` leaked 1 file into `~/.local/state/ef-harness` (both fixed in `scripts/e2e/run-smoke.mjs`).
- **B6 safe plan-change & dropped-feature take-out proof:** All 5 unit and release suites (`change-summary`, `take-out`, `change-safety.release`, `plan-twice.release`, `take-out.release`) passed **17 of 17** on Windows.
- **B8 Show it (`ce12aeac`):** Added real screenshots to `README.md` (`docs/brand/screen-ef-center.png`, `screen-plan-ready.png`, `screen-built-app.png`), exported a browsable bakery example plan via EF's own `renderGoldPlanPack` (`docs/examples/bakery-shop/`), and added `docs/case-study.md` (0 broken links across all 8 public/handoff docs).
- **B9 fresh read-only review, Windows CI fix & full local verification (`1b356790`, `15bfcedd`):**
  - Independent read-only review of 12 recent files caught 6 bugs in `take-out.ts`, `change-summary.ts`, `NowPanel.tsx`, and `UndoCard.tsx`; all 6 fixed with regression tests.
  - Caught and fixed a Windows-only fast-tier guard failure in `apps/daemon/tests/connections/usage-and-keys.test.ts` (moved the real-vault custom-address check into `usage-and-keys.release.test.ts`, verified with live Windows DPAPI + `VaultSvc`).
  - Verified `npx tsc -b`, renderer + `opencode-plugin` builds, `run-shard.mjs check` (127 Windows test files), `tools/plan-score/score.test.mjs` (35/35), `consistency-faults.mjs` (**97 of 136** planted faults caught, **0** false alarms, **15 of 19** on bakery), and full fast suites across `apps/renderer` (all 112 files + 12/12 system files), `apps/opencode-plugin` (112/112, 802 tests), `apps/daemon` (all fast subsystems + discovery/project system tests), `packages/planner` (146/146, 1,047 tests), `packages/verifier` + `shared-contracts` (319 tests), `packages/ipc` + `db` + `worker-loop` (608 tests), `packages/{providers,ship-deploy,completeness-gate,governor,intake,git-engine}` (408 tests), and remaining 13 packages (1,022 tests).
  - Rebuilt and silently installed `dist/win-installer/EF-Harness-Setup.exe` (`385 MB`, exit code `0`) locally on Windows.

---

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
| Push `feat/backend-plan` and check GitHub Actions | Local commits (`6a0d24f2`..`1b356790` + docs) are not pushed | Push when ready to run `windows-proof.yml` and `windows-walk.yml` on GitHub's Windows runner |
| DeepSeek $5 live test (optional) | Uses a real paid DeepSeek key/balance | Say yes (with a $5 cap) or skip and run with your own provider key |
| One build with a real paid account | Needs your key and your money | Connect a key in EF Harness, set a low spending cap, build one small app (and optionally rerun B4 bakery) |
| Name and contact in `docs/privacy.md` | They become public (currently `[owner name]` / `[contact address]`) | Send the name, contact address, and effective date to fill in |
| GitHub Copilot sign-in | EF presents itself as VS Code there, which may break GitHub's rules | Say "hide it" (recommended) or "keep it" |
| Public example-plan site (GitHub Pages) | Optional public hosting | Say yes to publish `docs/examples/bakery-shop/` via Pages, or keep examples in the repo |
| Your own sign-in IDs | They belong to your accounts | Decide later; not needed for a preview |
| Code signing | Costs money and needs your identity | Optional. Without it Windows SmartScreen shows a warning |
| Legal check of the terms and privacy note | Not legal advice | Have them read before a real launch |
| Release | You decide | Say yes to prepare the merge into `main` and a tagged release |
