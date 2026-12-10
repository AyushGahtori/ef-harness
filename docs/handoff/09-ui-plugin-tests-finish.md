# Task 09: finish the renderer + plugin test migration and the desktop-app smoke test

You are ONE worker in a team. Others edit other parts of this repo at the same time. Touch ONLY the files in §3.
Expected effort: about 2–3 hours. Work until every pass criterion in §6 is met, or until only truly blocked items remain.

## 1. Where, rules, what to read
- **Repo, branch, shell, hard rules, the tier table, the kit, the commands and the one-file migration method are the SAME as in
  `docs/handoff/07-daemon-tests-finish.md` §1, §2 and §5. Read those first, fully.** EXCEPTION to rule 7 there: you ARE allowed to
  launch the desktop app, but ONLY through the test fixture with a temp profile, and every window must be closed by the test.
- Then read: `docs/plans/TEST-SPEED-PLAN.md` §3, §4, **§6 (the fused-app smoke: the 7 steps)**, §8 "Lane 4"; `docs/test-migration/README.md`;
  `packages/test-kit/src/browser.ts`, `packages/test-kit/src/fused-app.ts`; `scripts/bin/ef.mjs` (how the owner launches the app);
  `docs/OWNER-TEST-CHECKLIST.md` (the features the owner will test).

## 2. What is ALREADY done (don't redo it)
- Renderer + plugin ledger: 1,309 rows, all with a status. Coverage map SWARM 5/5, UI 7/7, PLUGIN 8/8, APP OK.
- `apps/renderer/tests/reef.system.test.ts` merges the 11 old Chromium files into step modules (`apps/renderer/tests/**/*.steps.ts`)
  on the shared browser (`apps/renderer/tests/support/shared-browser.ts`). Sequential: 42/42 pass in 52 s. With `describe.concurrent`:
  36/42 in 25 s. 6 fail with "Target page, context or browser has been closed", because the shim uses the GLOBAL `onTestFinished`/`expect`,
  which bind to the wrong test under concurrency.
- Moved to release: 300-node layout (`canvas-graph/interactive-canvas-layout.release`), 10k-receipts paging (`connections/analytics-paging.release`),
  the 10 s Reef recording (`swarm/reef/reefRecord.release`, NOT yet run), plugin continuity (`apps/opencode-plugin/test/continuity.release`, NOT yet run).
- `apps/opencode-plugin/test/pipe-client.system.test.ts`: fixed (replays from seq 0), 3/3.
- Desktop-app smoke: `packages/test-kit/src/fused-app.ts` (`fusedApp()`) and `tests/system/fused-app.smoke.system.test.ts` exist.
  The last launch opened the app with the 'Ef-Company' provider in a temp project. Only `ef-perm-card` / `ef-perm-allow` data-testids exist
  (in `apps/opencode-plugin/src/gui/index.tsx`).
- **Problems seen in the last runs (YOU must fix them):**
  a) Test windows stayed open on the owner's screen and errored again and again ("Managed service port 64701 … already in use",
     from `ef-harness-app/packages/cli/src/server-process.ts:186`): OpenCode's managed-service port/state live OUTSIDE the temp Electron profile.
  b) Closing the window shows "EF Harness keeps running in the background" (Quit / Open Settings) and the app keeps running.
  c) The home screen shows the stock "opencode" logo (a branding gap; report it, don't fix it).
  d) The fixture starts the CLI from source (85–90 s). The owner's `ef` launch is the reference.
- **The previous worker was STOPPED while a smoke run was in progress** (its windows were force-closed). Check for half-written edits in
  `fused-app.ts`, the smoke file and plugin `gui/*` (look for a restored-from / `HeaderStatus` "restored" kind / connect-gate banner change) and finish or revert them.

## 3. Your files (and ONLY these)
MAY EDIT: `apps/renderer/tests/**`, `apps/opencode-plugin/test/**`, `packages/test-kit/src/fused-app.ts`, `tests/system/fused-app.smoke.system.test.ts`,
plugin/renderer UI source ONLY to add `data-testid` attributes, ledger rows for those test folders (areas SWARM, UI, PLUGIN, APP), and the §6 id list in
`docs/plans/TEST-SPEED-PLAN.md` (ids only).
MUST NOT EDIT: `apps/daemon/**`, `packages/**` (except fused-app.ts), `vitest.config.ts`, `scripts/**` (except reading), the fork repo
`../ef-harness-app` (change it ONLY via `scripts/opencode-fork/patches.mjs`; you should not need to). List needs under NEEDS OTHER FILE.

### ⚠️ Incident from the owner's run (read before any launch)
While the owner was USING the app, this task's smoke fixture launched the same dev app. Electron's single-instance lock handed the
launch to the OWNER's running app ("Open 'project' as a project? A link asked OpenCode to open this folder: Temp\efh-fused-…\project"),
extra windows with the plain Electron logo appeared, and the owner's window was killed ("EF Harness window terminated unexpectedly, Reason: killed").
Rules from now on:
- The fixture MUST use its own app identity: a distinct `userData`/app name (and a distinct single-instance lock), so it can never
  hand off to, or be handed off by, the owner's instance. Verify with the owner's app running in another profile.
- Never launch if a `com.efharness.desktop.dev` / EF Harness process you didn't start is running: skip the smoke and report.
- Only ever kill YOUR root pid tree (`taskkill /PID <your root> /T /F`), never by image name or command-line match.

## 4. The work, in order
1. **Fixture isolation (FIRST; no app launch until it's done).** ~40 min.
   - Find every place OpenCode/EF stores state: XDG_CONFIG_HOME, XDG_STATE_HOME, XDG_DATA_HOME, XDG_CACHE_HOME, OPENCODE_* env,
     `%USERPROFILE%\.local\state\ef-harness`, `%APPDATA%`, `%LOCALAPPDATA%` entries the fork reads (grep `ef-harness-app/packages/{cli,desktop}/src`
     and `scripts/bin/ef.mjs`). Point ALL of them at the temp profile. Pick a free managed-service port per run (bind port 0, read it, close it, pass it in).
   - Snapshot (list + mtime) the owner's real state folders before and after one run, and prove nothing changed.
   - **Quit for real:** use the app's real quit path (the tray/menu "Quit" or the IPC the fork uses, e.g. `app.quit` via the main process),
     or set the "keep running in background" setting off in the temp profile, so closing exits. In `afterAll` (also on failure):
     quit → wait ≤ 10 s → `taskkill /PID <root> /T /F`. After every run, check that no process with the temp profile path is alive.
2. **Launch it like the owner** (~30 min): read `scripts/bin/ef.mjs` end to end and reproduce its launch in `fusedApp()` (reuse its exported
   functions if any): the plugin registration, env, the built CLI instead of source, the daemon. Report the launch time (target: window ready < 20 s).
3. **The 7 smoke steps on the REAL surfaces** (~45 min): inspect the real DOM (`page.locator('[data-testid]')`, screenshots into the temp
   folder) and map each plan §6 step to what really exists: connect gate / key entry, starter prompt, accept all, plan preview, start build,
   Reef view + tabs, permission card + Allow, restored-from after restart. Add `data-testid`s to those REAL components (ids only).
   Use the provider double `scripts/opencode-fork/conformance/provider-double.mjs` with a fake key; NEVER a real key. Update the plan §6 id list.
   If a surface truly doesn't exist in the fused app, mark that step BLOCKED with evidence (screenshot path + the DOM search), and keep the other steps running.
   Budget: the file ≤ 45 s (one app launch for all steps).
4. **reef.system concurrency** (~20 min): switch the shim and the steps to the test-context forms (`it("…", async ({ onTestFinished, expect }) => …)`)
   so each test cleans up only its own context. Target 42/42 in ≤ 15 s.
5. **Run the never-run release files once:** reefRecord.release, continuity.release, interactive-canvas-layout.release, analytics-paging.release
   (perf asserts may fail under load; quiet re-run before reporting). ~10 min.
6. **Final checks** (§6). ~20 min.

## 5. Known traps
- `--user-data-dir` only isolates Electron's own data, NOT OpenCode's CLI state (that's how the port clash happened).
- `describe.concurrent` + the global `expect`/`onTestFinished` = cross-test cleanup bugs. Always use the test-context versions.
- The shared Chromium comes from the kit (`browser.ts`), one per worker. Never `chromium.launch` in a test file.
- `happy-dom` is NOT approved. DOM-only tests use the existing renderer mount helpers or the shared browser.
- Never leave an app window open on the owner's screen. Check processes after EVERY run.

## 6. PASS CRITERIA (paste real numbers)
1. Isolation evidence: the list of state paths redirected + the before/after snapshot of the owner's real folders showing no change.
2. Fast: `vitest run --project fast apps/renderer/tests apps/opencode-plugin/test`: 0 failed, vitest duration ≤ 15 s (10 slowest listed, each ≤ 2 s).
3. `reef.system.test.ts`: 42/42, ≤ 15 s.
4. Fused-app smoke: each of the 7 steps PASS or BLOCKED-with-evidence; file ≤ 45 s; 0 app processes after the run (paste the check).
5. All 4 release files run once (counts + durations).
6. `node scripts/test-kit/ledger.mjs check`: 0 errors for rows in your folders. Coverage map SWARM/UI/PLUGIN/APP OK.
7. `node scripts/test-kit/lint-tests.mjs apps/renderer/tests apps/opencode-plugin/test`: 0. ESLint on changed source files: 0 errors.
8. Typecheck: renderer `tsc -b` and plugin `tsc -p tsconfig.json --noEmit` (+ gui/tui configs): 0 errors.
9. Branding note: where the stock "opencode" logo on the home screen comes from (file in the fork), for the owner.

## 7. Report (exact format)
```
TASK: 09-ui-plugin-tests-finish.md
STATUS: DONE | PARTIAL | BLOCKED
PASS CRITERIA: (1–9 with pasted numbers)
SMOKE STEPS: (1–7: PASS / BLOCKED + evidence)
FILES CHANGED:
PRODUCT GAPS FOUND: (missing EF surfaces, branding)
NEEDS OTHER FILE:
LEFT RUNNING: none (paste the process check)
```
