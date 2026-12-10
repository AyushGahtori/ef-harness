# 11 — Finish tasks 07, 09 and 10 in parallel (6–7 agents, zero idle time)

You are the **coordinator**. You run 6–7 composer agents at the same time, each in its own **lane** with its own files.
Repo: `C:\Users\Ayush\Desktop\ef harness\ef-harness`, branch `main`, uncommitted work. Fork: `C:\Users\Ayush\Desktop\ef harness\ef-harness-app`.
Windows 11, PowerShell 5.1. Read first: `docs/handoff/00-START-HERE.md` (§3 rules + rule 11), `docs/TESTING.md`, `docs/plans/TEST-SPEED-PLAN.md`,
and the four task files `docs/handoff/07..10-*.md` (09 has an **incident section**: read it before any Electron launch).

## 0. Where things stand (your own last report, condensed)
- **08 DONE.** Package fast 628/0 in 26.65s, system ≤15s per file, release green, gates clean. Only its report is left to write.
- **07 PARTIAL.** Daemon fast 317/0 in 23.38s (every file ≤2s; the wall is import ~54% + transform ~35%). System files ≤15s alone. `harnessd.release` 15/15.
  Red on purpose: `preview.system` crash detection 22.9s vs <10s (the first-boot health probe floor is 20s in `live-preview-daemon-runner.ts`);
  4 release files fail with `VaultError` win32=8 from the real Windows vault.
- **09 PARTIAL.** Renderer+plugin fast 1146/0 in 32.62s (import ~75%). Reef 42/42 in 21.27s (budget 15s). Smoke: step 1 passes, steps 2–7 BLOCKED, file 78s (budget 45s).
  Known opener bug: the project-open helper returns as soon as the "Open project" button is missing, before the dialog has even appeared.
- **10 PARTIAL.** Docs written, 35 per-package configs deleted, `EF_TEST_BUDGET=strict` default. The proof runs were not done.

## 1. New since your last report (other agents changed the product; account for it)
New test files (no ledger rows needed; they must still pass and meet their tier budgets):
`apps/daemon/tests/bootstrap/idle-grace.system.test.ts`, `apps/daemon/tests/pipeline/stage-watchdog.test.ts`,
`apps/daemon/tests/pipeline/stage-stall-surfacing.system.test.ts`, `apps/daemon/tests/pipeline/stage-event-log.test.ts`,
`apps/daemon/tests/discovery/discovery-controls-fallback.test.ts`, `apps/daemon/tests/discovery/discovery-qa.test.ts`,
`apps/daemon/tests/models/output-delta-draft.test.ts`, `apps/daemon/tests/models/header-deadline.system.test.ts`,
`apps/opencode-plugin/test/{thinking-stream,harnessd-ephemeral-events,stage-picker-and-dictation-status,launch-calm-state,context-panel,context-panel-rpc}.test.ts`,
`packages/worker-loop/tests/protocols/transport-header-deadline.test.ts`, `scripts/bin/ef-dev-runtime.system.test.mjs`.
Product changes that affect the smoke:
- The launch banner is now one calm "Starting EF Harness…". There is no "Trying N of M"; the red banner appears only on `failed`. `view-model-states.test.ts` was updated for this.
- The stage chip is never "loading"; it shows "Stage: MVP (default)" while the stage is unknown. Dictation shows a neutral "Dictation off".
- Fork patches **F26** (`OPENCODE_DESKTOP_PREBUILT_CLI=1` skips the source CLI build) and **F27** (`session.panel.top` slot: the EF section in the Context tab) were added.
  `node scripts/opencode-fork/verify-patches.mjs` must stay ok.
- Launcher: `scripts/bin/ef.mjs` pre-spawns harnessd and uses a prebuilt CLI cache (`ef --prepare-only` builds it). The daemon now gets a 5-minute idle grace before its first client (`EF_HARNESS_INITIAL_IDLE_MS`).
- The pipeline has a stage watchdog and provider header deadlines; stage start/complete/fail is logged to harnessd.jsonl.

## 2. Hard rules (break one and the work is rejected)
1. No git commit, branch, stash, reset or checkout. No downloads or new dependencies. No admin/UAC. Never weaken an assertion to make it pass.
   Never mock the thing a test is meant to prove.
2. **The owner may be using the app.** Before ANY Electron launch, check for a running `com.efharness.desktop.dev` / EF Harness / electron process you didn't start.
   If there is one, don't launch: do code work and launch later. Launches use their own app identity (own userData, own single-instance lock),
   own `EF_HARNESS_PROFILE` under `%TEMP%`, own pipe, own free ports. Kill only YOUR root pid tree (`taskkill /PID <root> /T /F`), never by name or match.
3. The fork changes only through `scripts/opencode-fork/patches.mjs`. Product code may change only as a **test seam whose production default stays the same**,
   or for a real bug you prove with a failing test first.
4. Every new or changed system/release test gets the **mutation check**: invert one key assertion, see it fail, restore it, see it pass. Write it down.
5. No script reads and writes the same file in one pass. Ledger edits touch only rows whose old file is in your lane.
6. Fake keys only. Never print or log secrets or `service-local.json` contents.

## 3. Lanes (one agent each; files are exclusive)
| Lane | Owns | Goal / done when |
|---|---|---|
| **L1 Smoke** (the ONLY lane that may launch Electron) | `apps/renderer/tests/fused-app/**`, `packages/test-kit/src/fused-app.ts`, data-testids on EF components | Fix the opener (wait for the dialog OR the opened project, with a bounded poll, not "button missing → done"). Step 2: make the connect gate testable without faking connection (a fixture with NO host model configured, or open the EF Settings key page directly and save a fake key there). Steps 3–7 on the real surfaces. The file ≤ 45s with 7/7 real PASS, or each remaining block proven as a product gap with evidence. Mutation-check it. |
| **L2 Reef** | the reef test file + its helpers | 42/42 ≤ 15s. Profile first (where do the 21s go: browser start, per-test page, waits?). Reuse one context per describe, replace fixed sleeps with `waitFor`, batch assertions per page. No parallel module-scope bundle (it failed before). |
| **L3 Daemon product reds** | `apps/daemon/src/preview/live-preview-daemon-runner.ts` (seam only), `preview.system.test.ts`, the 4 vault release files | Preview: add an option (e.g. `firstBootProbeFloorMs`), production default 20s unchanged; the system test passes a small value and proves detection <10s. Vault: win32=8 is the Credential Manager service (VaultSvc) being stopped on this machine. Add a precondition that FAILS with the clear message "VaultSvc is stopped: owner runs `Start-Service VaultSvc` as admin" (not a skip, not a mock). Then the owner starts it and these get re-run. |
| **L4 Daemon fast wall** | `apps/daemon/tests/**` fast files only, plus import paths in daemon src used only by tests | Daemon fast ≤ 15s wall. Measure import cost per file (`--reporter=verbose`, vitest `--logHeapUsage`, or time `import()` in isolation). Cut barrel imports in tests (import the module, not `index.ts`), lazy-load heavy deps behind the functions that need them. The transform cache is set in the root config only (L6 owns that). |
| **L5 Renderer+plugin fast wall** | `apps/renderer/tests/**` (except fused-app, reef), `apps/opencode-plugin/test/**` | ≤ 15s wall each, using the same method as L4. The new plugin files from §1 must stay green. |
| **L6 Config + new-test integration** | root `vitest.config.ts`, `scripts/run-tests.mjs`, `packages/test-kit/**` except fused-app.ts, ledger checker | Try the shared transform/deps cache settings (measure before/after; keep only what helps). Run every §1 new file in its tier under strict budgets; fix tier names if a file breaks a budget (e.g. move it to system/release). Run repo-wide ledger, coverage, test lint, `node --test scripts/test-kit/*.test.mjs`. |
| **L7 Proof + reports** (starts by writing, then measures last) | `docs/TESTING.md`, `docs/plans/TEST-SPEED-PLAN.md` §9.1/§11, `docs/handoff/*-REPORT.md` | Now: write the 08 report (done) and drafts of 07/09/10. When L1–L6 are green: the quiet proof: `pnpm test` ×3 (each ≤ 3 min, 0 failed, identical counts), `pnpm gate:release` once, `tsc -b`, verify-patches, then the final numbers in §9.1/§11 and the final reports. |

If a lane needs a file it doesn't own, it asks the coordinator, and the coordinator moves the ownership. It never edits the file directly.

## 4. Zero idle time (how the coordinator works)
- Keep **all 7 lanes busy at all times**. Each lane has a queue: its main goal first, then these backlog items in order (hand them out the moment a lane frees up):
  1. A mutation check for any system/release file that doesn't have one.
  2. Remove fixed `sleep`/`setTimeout` waits in tests in your area (replace with event or `waitFor`).
  3. Close the duplicate `pipeline.stage.start` logs in `pipeline-orchestrator-execute.ts` (~lines 77, 176, 277) against the new stage-event log (one lane only, with a test).
  4. The `gui.system.test.ts` budget (it ran 20.9s once under load; measure it alone).
  5. Help L7 draft its reports from your lane's numbers.
- **Long commands go in the background** (vitest system/release, builds). While one runs, the agent does the next item; it never sits and waits.
- **Measurements are serialized, development is not.** Budget numbers only count on a quiet machine. Use a lock file `docs/test-migration/.measure.lock`
  (create it with your lane name; delete it when done). Only the lane holding it takes official timings; the others keep coding and run single files.
  Official numbers come only from runs taken while holding the lock.
- **Only L1 launches Electron.** The reef and plugin lanes use their existing headless/Chromium setup, not the desktop app.
- After every lane report, the coordinator: (a) checks the numbers against "done when", (b) hands that lane its next item immediately, (c) updates a single
  status table at the top of `docs/test-migration/PARALLEL-STATUS.md` (lane, current item, last measured number, blockers).
- When a lane is blocked on the owner (VaultSvc, the app is open), it records the blocker in PARALLEL-STATUS.md and moves to its next backlog item. It never waits.

## 5. Finish line
All of: smoke 7/7 real (or proven product gaps) ≤ 45s · reef ≤ 15s · preview <10s via the seam · vault tests fail only with the VaultSvc message
(green after the owner starts it) · daemon/renderer/plugin fast walls ≤ 15s (or measured and explained, if import cost truly can't go lower) ·
`pnpm test` ×3 ≤ 3 min each, identical counts · `pnpm gate:release` green · `tsc -b` 0 · verify-patches ok · ledger/coverage/lint clean ·
reports 07–10 written with real numbers. Then stop every agent and leave nothing running.

## 6. Report format (to the owner, at the end)
Per task: status, the measured numbers (command, count, wall), the mutation checks, product bugs found (with evidence), owner actions
(e.g. `Start-Service VaultSvc` as admin, then the re-run command), and what is still open, if anything.
