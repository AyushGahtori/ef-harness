TASK: 09-ui-plugin-tests-finish.md
STATUS: PARTIAL
DRAFT: true — numbers below are prior lane measurements; quiet proof not run by L7.
Repo-wide proof is paused until the owner says "daemon source restore is done". This pass did not run pnpm test, pnpm gate:release, or tsc -b. The handoff's esbuild ENOENT on apps/daemon imports was not reproduced: 0 missing daemon imports in a static resolve, and the sceneRenderer fast run loaded and passed. Product source was not edited to fix it.
Opener is fixed in code. The official ≤45s smoke run was not done (owner's EF Harness electron is running). An unofficial run was 2.47s with 7 skipped. That run does not replace the 78.03s file duration below.
Smoke stays paused. Official ≤45s run was not done. Prior file duration 78.03s. Unofficial 2.47s with 7 skipped does not replace it. Steps 3 and 6 remain product gaps (starter not in the embed; permission card is harnessd permissionCards, not chat). No Electron was launched. STATUS stays PARTIAL. The finish line is not met.

PASS CRITERIA:
  1. Isolation evidence (state paths redirected + owner before/after): not measured in this prompt.
  2. Fast: `vitest run --project fast apps/renderer/tests apps/opencode-plugin/test`
     — 1146 passed, 0 failed; vitest Duration 32.62s; ten slowest files each ≤ 1.53s; import ~75%.
     Target ≤ 15s: NOT MET (32.62s). Do not claim that combined command is now ≤15s.
     Later split walls (prior-resume locked measurements from docs/test-migration/PARALLEL-STATUS.md, 2026-12-10 00:46; not a run executed for this report; not merged into the 1146 count):
     - plugin fast 427/0 in 13.94s
     - renderer fast 824/0 in 12.01s
     - gui.system.test.ts alone 9.76s, 12/0
     - sceneRenderer.test.ts: the 00:46 note said 2.50s. Later locked file run, 2026-12-10 18:52: `pnpm exec vitest run --project fast apps/renderer/tests/swarm/reef/sceneRenderer.test.ts` — exit 0, 7 passed / 0 failed, file budget 0.58s (579 ms in test-results/timings.json). Vitest Duration 27.81s is process time, import 79%, not the file budget. No test edit. The 2.50s figure is retired.
  3. reef.system.test.ts: 42/42 in 21.27s (earlier). Target ≤ 15s on that earlier number: NOT MET.
     Prior-resume locked measurement from docs/test-migration/PARALLEL-STATUS.md (2026-12-10 00:46), not a run executed for this report: 42/42, official Duration 12.24s, budget file time 10.56s. A restore run of 15.44s was not the locked number. ≤15s is met on 12.24s only.
     Mutation, 2026-12-10, not a new wall: `reefSmoke.browser.steps.ts` width expectation 960→961 failed (`expected 960 to be 961`, exit 1). Restored to `toBe(960)`. Restore run 42 passed / 0 failed, Duration 23.71s, file time 21.73s. Official wall stays 12.24s. On the failing run the resize step also timed out; it passed on the restore run.
  4. Fused-app smoke (`tests/system/fused-app.smoke.system.test.ts`):
     - File duration: 78.03s. Target ≤ 45s: NOT MET.
     - Step 1: PASS — title "EF Harness" window; 2487ms.
     - Step 2: BLOCKED — no `ef-connect-gate` in DOM.
     - Step 3: BLOCKED — no starter / accept / plan surfaces (no starter/accept/plan testids).
     - Step 4: BLOCKED — no `ef-start-build`.
     - Step 5: BLOCKED — no composer, therefore no `/reef`.
     - Step 6: BLOCKED — no permission card (`ef-perm-card` / allow).
     - Step 7: BLOCKED — relaunch 2775ms but no `ef-restored-from`.
     - Process check after run: not measured in this prompt.
     Later (not the official ≤45s proof, and not a replacement for 78.03s):
     - Opener: fixed in code (`packages/test-kit/src/fused-app.ts`, `openProjectFromLaunchArgs`). A missing "Open project" button is not success; the helper waits until the deep-link dialog's button is visible and the click lands, or the session composer is open with that dialog gone.
     - Official ≤45s run: NOT DONE. The owner's EF Harness electron is running, so Electron was not launched for an official timing.
     - Unofficial run: 2.47s, 7 skipped.
     - Steps 3 and 6 remain product gaps (see PRODUCT GAPS THAT REMAIN). Steps 2, 4, 5, and 7 were not re-measured officially.
  5. Release files (reefRecord, continuity, interactive-canvas-layout, analytics-paging): not measured in this prompt.
  6. Ledger check / coverage map SWARM·UI·PLUGIN·APP: not measured in this prompt.
  7. Lint renderer + plugin tests; ESLint on changed source: not measured in this prompt.
  8. Typecheck renderer `tsc -b` and plugin configs: not measured in this prompt.
  9. Branding note (report only; do not restyle): fork `Logo` in
     `ef-harness-app/packages/ui/src/components/logo.tsx` is drawn by
     `packages/app/src/new-session/wordmark.tsx` on the home screen (stock opencode branding gap).

SMOKE STEPS:
  1. PASS — EF Harness window title; 2487ms.
  2. BLOCKED — missing `ef-connect-gate`.
  3. BLOCKED — missing starter/accept/plan surfaces.
  4. BLOCKED — missing `ef-start-build`.
  5. BLOCKED — no composer → no Reef route.
  6. BLOCKED — no permission card.
  7. BLOCKED — relaunch OK (2775ms) but no `ef-restored-from`.

OPENER (later; code fix, not an official ≤45s result):
  - Fixed in code. Official ≤45s run NOT DONE — the owner's EF Harness electron is running.
  - Unofficial run: 2.47s, 7 skipped. Does not replace step timings above or the 78.03s file duration.

FILES CHANGED: not enumerated in this report (lane L7 did not re-scan sources). Opener fix is in `packages/test-kit/src/fused-app.ts` (`openProjectFromLaunchArgs`); L7 did not re-diff that file.

PRODUCT GAPS FOUND:
  - Missing EF smoke surfaces / testids (prior 78.03s run): connect gate, starter, accept, plan, start build, composer/Reef, permission card, restored-from banner.
  - Branding: opencode logo path as noted in criterion 9.

PRODUCT GAPS THAT REMAIN:
  - Step 3: starter is not in the embed.
  - Step 6: permission card is harnessd permissionCards, not chat.

NEEDS OTHER FILE:
  - Fork/plugin UI to add real `data-testid` hooks and surfaces for smoke steps 2–7, or document intentional absences.

LEFT RUNNING: not measured in this draft
