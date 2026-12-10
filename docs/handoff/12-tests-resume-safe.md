# 12 — Resume the test migration safely (read before doing ANYTHING)

This replaces the "how" of `11-tests-finish-parallel.md`. Its goals (§3 lanes, §5 finish line, §6 report) still stand.
Repo `C:\Users\Ayush\Desktop\ef harness\ef-harness`, branch `main`. Fork `C:\Users\Ayush\Desktop\ef harness\ef-harness-app`.

## 0. What went wrong last time (don't repeat it)
At about 22:16 local, git operations ran in this checkout: `checkout main → feat/wave6-integrated`, 3 merges
(combo-contracts-db, combo-audit-orchestrator, combo-rpc-ui-metalab), a commit (2cb1953), then `checkout main` + a fast-forward.
That **overwrote other agents' uncommitted product fixes** in `apps/daemon/src/**` (watchdog, provider deadlines, live progress,
the idle grace, the Q&A panel RPC). The owner's running app still works only because it runs an older built copy.
Another agent is restoring that work **right now**. If you did any of those git operations, say so in your first message, with the exact commands.

## 1. Absolute rules (break one = stop and report)
1. **No git writes of any kind**: no `checkout`, `switch`, `restore`, `reset`, `stash`, `merge`, `rebase`, `pull`, `commit`,
   `cherry-pick`, `clean`, `worktree add` on this checkout, and no branch creation. Read-only git only (`status`, `diff`, `log`, `show`).
2. **Never write a product source file** (`apps/*/src/**`, `packages/*/src/**`, `scripts/bin/**`, `scripts/opencode-fork/**`,
   the fork). The ONLY exception is a test seam you have proven necessary. Then STOP and ask the owner first, naming the file and the exact change.
3. **Never rebuild a dist** (`apps/daemon/dist`, `apps/opencode-plugin/dist`, any `packages/*/dist`), and never run `pnpm build` or `tsc -b` with emit.
   The owner's running app loads these live; a rebuild changes or breaks their session. Typecheck only with `--noEmit`.
4. **Never touch the owner's running app**: no launching Electron or the desktop dev app, no `ef`, and no stopping or starting any
   `harnessd`, `bun`, `ef-cli-dev`, or `electron` process, and no use of the pipe `\\.\pipe\efharness-dev-*` or the profile `%LOCALAPPDATA%\EFHarness-dev`.
   The fused-app smoke (L1) is **paused** until the owner says the app is closed.
5. **Files you may write**: test files (`**/tests/**`, `**/test/**`, `*.test.ts`, `*.system.test.ts`, `*.release.test.ts`),
   `packages/test-kit/**` (except `src/fused-app.ts`), `docs/test-migration/**`, `docs/TESTING.md`, and the `*-REPORT.md` files in `docs/handoff/`.
   **Do NOT edit or delete these new test files from other agents** (they belong to the product work):
   `apps/daemon/tests/{bootstrap/idle-grace.system,bootstrap/startup-failure.system,pipeline/stage-watchdog,pipeline/stage-stall-surfacing.system,pipeline/stage-event-log,discovery/discovery-controls-fallback,discovery/discovery-qa,models/output-delta-draft,models/header-deadline.system}.test.ts`,
   `apps/opencode-plugin/test/{thinking-stream,harnessd-ephemeral-events,stage-picker-and-dictation-status,launch-calm-state,context-panel,context-panel-rpc,gui-error-text,supervisor-recover,harnessd-stale-retire,harnessd-park.system,thought-gate,launch-reliability}.test.ts`,
   `packages/worker-loop/tests/protocols/transport-header-deadline.test.ts`, `packages/ipc/tests/transport/client-close-unhandled.test.ts`,
   `scripts/bin/*.test.mjs`. Run them; if one fails, report it. Don't change it.
6. **Before writing any file**, check its modification time and `git diff` for it. If someone else changed it in the last 2 hours and it's
   not yours, don't touch it: report it instead. Never use a script that reads and writes the same file in one pass. Never bulk-rewrite files.
7. No downloads, no new dependencies, no admin, no real keys.

## 2. Wait gate
Don't run repo-wide test runs until the owner confirms **"daemon source restore is done"** (the restoring agent will say so).
Until then, work only on items that don't depend on the daemon source: L2 reef, L5 renderer and plugin test files, ledger/docs, and
drafting the 07–10 reports. Known now: the root `vitest.config.ts` fails to load with esbuild ENOENT in `apps/daemon` imports, a side effect of the merges.
Don't "fix" daemon imports; report them.

## 3. How to work fast without collisions
- Run 4–6 parallel lanes per `11-tests-finish-parallel.md` §3, but **L1 (smoke) and L3 (daemon product reds) are paused**:
  L3 needs product-code seams, so collect its proposals as a list for the owner instead.
- Keep every lane busy using §4's backlog. Long runs go in the background, and official timings only while holding `docs/test-migration/.measure.lock`.
- Each lane writes only its own files. The coordinator keeps `docs/test-migration/PARALLEL-STATUS.md` current.
- To exercise product code, import the **source** through the root vitest aliases. Never build.

## 4. Report (when done, or when blocked)
Per lane: the files changed (all must be in §1.5's allowed set), measured numbers (command, count, wall), the mutation checks,
anything blocked by rule 2/3/4 (with the exact product change you would need), and any product bug found (with evidence).
Plus a line saying whether you ran any git write command at any point in this whole task.
