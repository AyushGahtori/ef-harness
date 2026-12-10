# 03 — Fix the two blockers: brownfield crash + daemon test failures

Read `00-START-HERE.md` first. You are the **e2e / daemon worker**. Work in
`C:\Users\Ayush\Desktop\ef harness\ef-harness`, branch `main`, NO commits.

## Background (what this is)

`scripts/e2e/run-smoke.mjs` drives the real daemon through 3 scenarios without a GUI:
- **greenfield**: new project → discovery → plan
- **resume**: restart → project reopens with plan kept
- **brownfield**: open existing code folder → X-Ray → baseline test run (records which tests were already broken
  as a `broken_test` anomaly)

Dry-run (no API key needed): `node scripts/e2e/run-smoke.mjs --dry-run --scenario all`

## ALREADY DONE (do NOT redo)

1. E2E driver with 3 scenarios: `scripts/e2e/run-smoke.mjs`, `scripts/e2e/pipe-call.mjs`.
2. greenfield dry-run PASS, resume dry-run PASS.
3. Stale ready-file fix (`apps/daemon/src/bootstrap/ready-file.ts`), desktop pid check.
4. Brownfield attempt-root sentinel `ensureBrownfieldAttemptRoot` in `apps/daemon/src/brownfield/baseline-test-health.ts`.
5. `node --test` allowed in sandbox policy (`packages/sandbox/src/harness-run/command-policy.ts`).
6. `tests/e2e/m2-exit-gate/pipeline.ts`: missing `await` fixed.
7. `docs/OWNER-TEST-CHECKLIST.md` written (partly).

## LEFT TO DO

A. **Brownfield crash (main blocker).** The daemon crashes during the baseline test run. Found cause:
   `packages/sandbox/src/tier-c-d-selector/tier-c-broker.ts` lines ~371–373: the Tier C release worker calls
   `require` inside an `eval` worker → unhandled error → daemon exits. Also the release times out at ~line 469.
   - Fix: do not use `require` inside eval'd worker code (use a real worker file, or pass what it needs in, or use
     the same pattern as `packages/sandbox/src/attempt-folder/detached-removal-main.ts`, which is a real file
     because `node -e` lost its escapes on Windows).
   - The error must never crash the daemon: catch it, log it, and fail only that step.
   - Add a test for the release worker.
B. Make sure a failed baseline is VISIBLE: log `brownfield.step.failed` into the daemon log `harnessd.jsonl` and
   show the failed baseline in the project snapshot (check if already done: search for `brownfield.step.failed`).
C. Get `node scripts/e2e/run-smoke.mjs --dry-run --scenario all` fully green (3/3 PASS). Brownfield must produce
   the `broken_test` anomaly for the fixture's known-broken test.
D. Daemon tests: earlier ~16 daemon test files failed when run together (probably machine load). Run them
   ONE FILE AT A TIME (serial): `cd apps/daemon; npx vitest run <file>`. For each file that still fails alone, either
   fix it (if our change broke it) or prove it also fails on the clean commit (`git show 2cb1953:<path>` to compare;
   do NOT checkout). List them.
E. chat-9001 dedupe test: if a test for de-duplicating the same chat event (id "chat-9001") is missing, add it in
   the daemon tests next to the code that dedupes chat events.

## Files you may edit

- `packages/sandbox/src/tier-c-d-selector/tier-c-broker.ts` (+ new worker file next to it, + its tests)
- `apps/daemon/src/brownfield/*`, `apps/daemon/src/bootstrap/*`, `apps/daemon/tests/**`
- `scripts/e2e/*`
- `docs/OWNER-TEST-CHECKLIST.md` (update the brownfield status only)

## PASS CRITERIA

1. `node scripts/e2e/run-smoke.mjs --dry-run --scenario all` → greenfield PASS, resume PASS, brownfield PASS.
2. Brownfield produces a `broken_test` anomaly (paste the line).
3. A forced error in the release worker does NOT crash the daemon (test proves it).
4. `brownfield.step.failed` appears in `harnessd.jsonl` when a step fails (test or log line pasted).
5. sandbox + daemon typecheck 0 errors.
6. Daemon test files: every file either passes alone, or is listed with proof it also fails on 2cb1953.
7. Scratch profiles and daemons cleaned up.
