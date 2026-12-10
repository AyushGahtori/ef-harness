# 02 — Finish the sandbox pool startup sweep

Read `00-START-HERE.md` first. You are the **sandbox / checkout worker**. Work in
`C:\Users\Ayush\Desktop\ef harness\ef-harness`, branch `main`, NO commits.

## Background (what this is)

When a build starts, each task gets a git worktree. node_modules comes from a warm **pool** (pre-installed copies)
so checkout is fast. The pool copy is locked read-only (Medium integrity label) when it is prepared ("protect at
refill"), so checkout does not need a slow ACL walk. When an agent's worktree is removed, it is renamed into a
`<slotRoot>-removing` folder and a **detached child process** deletes it in the background.

## ALREADY DONE (do NOT redo)

1. Protect-at-refill ("option C"): `packages/sandbox/src/tier-c-d-selector/tier-c-broker.ps1` (ProtectPool),
   `tier-c-broker.ts` (protectPool), `packages/sandbox/src/attempt-folder/acl-port.ts`,
   `packages/planner/src/sequential-runner/dependency-pool.ts`, `packages/sandbox/src/attempt-folder/checkout.ts`.
   Unprotected pool entries are never handed out.
2. Detached removal: `packages/sandbox/src/attempt-folder/detached-removal.ts` + `detached-removal-main.ts`;
   `git-workspace.ts` removeSlot is now ~0.2 s.
3. Measured on the real repo: checkout hit 5.5–7.3 s (target < 20 s ✔), miss 91 s.
4. Guard test `packages/planner` `dependency-live.test.ts` passes (agent can't edit shared modules).
5. Suites passed: sandbox 115+23 tests, planner sequential-runner 59 tests, both typechecks 0.
6. **Startup sweep code was being added** when the worker was stopped: see `git-workspace.ts` around line 296
   ("Startup sweep: hands the attempt trees a crashed run left under `<slotRoot>-removing` to a detached removal").
   It is NOT verified. It may be incomplete or not called anywhere.

## LEFT TO DO

A. Read `packages/planner/src/sequential-runner/git-workspace.ts` lines ~280–380. Finish the startup sweep:
   - On construction/start (find where GitWorkspace is created or started by the daemon), any folder left in
     `<slotRoot>-removing` from a crashed run is handed to the detached-removal child.
   - It must ONLY touch `<slotRoot>-removing` of THIS project's slot root. Never anything else.
   - It must not block startup (fire and forget, errors logged, not thrown).
B. Add a test in `packages/planner/src/sequential-runner/` (next to `git-workspace-cleanup.test.ts`):
   create a fake `<slotRoot>-removing/old-tree` folder, start the workspace, assert the folder is gone after the
   detached removal finishes (poll with a bounded wait ≤ 30 s), and assert a sibling folder outside it is untouched.
C. Do NOT edit `packages/sandbox/src/tier-c-d-selector/tier-c-broker.ts` — task 03 owns it.
D. Delete the probe scripts in `C:\Users\Ayush\AppData\Local\Temp\claude\s\689429324250\scratchpad\`:
   `acl-*.ps1`, `acl-variants.mjs`, `detach-*.mjs`, `measure-*.mjs`. Keep `*.log`.

## Files you may edit

- `packages/planner/src/sequential-runner/git-workspace.ts` and tests in that folder
- `packages/sandbox/src/attempt-folder/detached-removal*.ts`
- the daemon line that constructs GitWorkspace, ONLY if the sweep must be called from there (say which file in report)

## PASS CRITERIA

1. New startup-sweep test passes; it proves the removing tree is deleted AND a sibling folder is untouched.
2. `packages/planner`: typecheck 0 errors; `npx vitest run src/sequential-runner` all pass (was 59; now 60+).
3. `packages/sandbox`: typecheck 0 errors; attempt-folder + tier-c-d-selector + worktree-isolation tests all pass.
4. Planner and sandbox dists rebuilt (`npm run build` in each) after your last change, exit 0.
5. Probe scripts deleted, logs kept.
6. Nothing left running.
