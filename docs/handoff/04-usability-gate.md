# 04 — Usability gate: prove the app works for the owner

Read `00-START-HERE.md` first. **Start ONLY after tasks 01, 02, 03 report DONE.**
Work in `C:\Users\Ayush\Desktop\ef harness\ef-harness`, branch `main`, NO commits.

## Goal

The owner will open the app and test it by hand. It MUST be usable: every main feature in the flow
(see 00-START-HERE §1) must work. Your job: build everything fresh, run every feature through the real code paths,
fix anything that blocks a main feature, and finish `docs/OWNER-TEST-CHECKLIST.md`.

You may NOT click on the screen (no computer-use / GUI automation). Use daemon RPC, plugin RPC, the e2e driver, and
the existing headless Playwright/Electron tests under `tests/e2e/` and `apps/*/tests/`.

## ALREADY DONE

- `docs/OWNER-TEST-CHECKLIST.md` exists with sections Launch, Build, Feature checks, e2e, Cleanup. Many rows say
  "NOT RUN (GUI)". Known issues listed there: (1) `pnpm build` fails in meta-lab — fixed by task 01;
  (2) brownfield crash — fixed by task 03; (3) `node scripts/bin/ef.mjs --version` → `NOT_FOUND` in dev because
  `resources/ef-cli.version` is only written by the installer.

## STEPS

1. Fresh build: `pnpm build` at repo root → must exit 0. Then kit `verify-patches` → ok.
2. Launch with a scratch profile: `$env:EF_HARNESS_PROFILE = "$env:TEMP\ef-worker-04"; pnpm fused:start`
   (run in background, capture output to a log). Confirm daemon ready file appears and the plugin loads (log lines).
3. For EACH feature row below, find an automated way to prove it (existing test, RPC call via
   `scripts/e2e/pipe-call.mjs`, or Playwright test). Run it. Record evidence.

| # | Feature | Proof needed |
|---|---|---|
| a | App starts, plugin loads, EF branding, daemon up | launch log + window title test |
| a2 | Restart shows "Restored from", Retry works | resume dry-run + any renderer test for the header |
| b | No key → "Connect a model to start"; `connections.saveKey` works (use a FAKE key string like `test-key-not-real`) | RPC call result |
| c | New project → discovery → 5-prompt starter, Accept all, Autopilot, stage picker | greenfield dry-run + plugin tests |
| c2 | X-Ray on a brownfield folder | brownfield dry-run |
| d | Plan preview → approve → `build.start` creates one worktree per task | dry-run fixture as far as possible without a key |
| e | `/reef` mounts; Board/Office switch; tabs Overview, Board, Members, Graph, Replay, Context; permission card strip | renderer tests |
| f | Sidebar badges, welcome-back Resume, `/undo` `/fix-myself` `/ship` registered, Canvas/Preview open | plugin tests |
| g | `C:\efc\staging\resources\ef-cli.exe --version` prints version | run it |

4. Anything that blocks a main feature: fix it (small, with a test). If the fix is in a file another task owns and
   that task is done, you may edit it — say so in the report.
5. Fix the dev `ef.mjs --version` NOT_FOUND if it is small (e.g. fall back to the fork's package.json version when
   `resources/ef-cli.version` is missing). Test it.
6. Rewrite `docs/OWNER-TEST-CHECKLIST.md`: exact launch commands; per feature: what to click/type, what the owner
   should see, and status VERIFIED (with evidence) / KNOWN ISSUE (with workaround) / OWNER CHECK (GUI-only, tell
   exactly what to look at). Keep the secure key prompt command for the keyed e2e run:
   ```powershell
   $k = Read-Host -Prompt "Provider API key" -AsSecureString
   $env:EF_E2E_PROVIDER_KEY = [System.Net.NetworkCredential]::new("", $k).Password
   node scripts/e2e/run-smoke.mjs --scenario all
   Remove-Item Env:EF_E2E_PROVIDER_KEY
   ```
7. Stop everything you started. Delete `$env:TEMP\ef-worker-04`.

## Files you may edit

Any file needed to fix a blocker of a main feature (keep it small, add a test), plus `docs/OWNER-TEST-CHECKLIST.md`.
NOT `scripts/packaging/*` (task 05 owns it). NOT the fork directly (only via `scripts/opencode-fork/patches.mjs`).

## PASS CRITERIA

1. `pnpm build` exit 0.
2. App launches with a scratch profile; daemon ready; plugin loaded (log lines pasted).
3. Every feature row a–g is VERIFIED with evidence, or KNOWN ISSUE with a workaround, or OWNER CHECK (GUI-only).
   Zero rows where a main feature is broken with no workaround.
4. `node scripts/e2e/run-smoke.mjs --dry-run --scenario all` 3/3 PASS.
5. Checklist rewritten; a non-technical owner can follow it top to bottom.
6. Nothing left running; scratch profile deleted.
