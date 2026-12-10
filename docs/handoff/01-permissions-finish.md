# 01 — Finish OpenCode permissions verification

Read `00-START-HERE.md` first. You are the **permissions worker**. Work in
`C:\Users\Ayush\Desktop\ef harness\ef-harness`, branch `main`, NO commits.

## Background (what this is)

Every AI agent runs `ef-cli.exe` (our patched OpenCode). Our config generator gives it permission rules:
- allowed: normal shell commands, edits inside its own worktree
- ASK (shows Allow once / Deny card): `git push`, `rm`/`Remove-Item` outside the worktree, publish commands,
  `curl`/`wget`/`iwr`/`irm`/`iex`
- DENY: `git config --global`, reading credential files like `.env`, edits outside the worktree

## ALREADY DONE by the previous worker (do NOT redo, do NOT change unless a test below fails)

1. Bug fixed: generator used key `permission` instead of `permissions` → rules now enforced
   (`packages/runtime-adapters/src/opencode/config-generator.ts`).
2. Allow once / Deny card in the plugin: `apps/opencode-plugin/src/gui/index.tsx` (PermissionCardStrip),
   `apps/opencode-plugin/src/server/permission-cards.ts`, `server/index.ts`, `server/rpc-handlers.ts`, `rpc.ts`,
   `gui/permission-cards.ts`. Plugin tests: 353 pass, 9 skipped.
3. Daemon RPC `build.permissionAnswer`: test `apps/daemon/tests/bootstrap/permission-answer-rpc.test.ts` 5/5 pass,
   including: not-logged-in caller is refused.
4. Fork patch **F22** in `scripts/opencode-fork/patches.mjs`: on Windows use Git Bash first (so `rm -rf` works);
   without Git Bash, translate `rm -rf x` to `Remove-Item -Recurse -Force x`. Kit tests 17/17.
5. Binary f22c built and staged at `C:\efc\staging\resources\ef-cli.exe`.
6. Live adapter suite on f22c: **10/10 pass** (`C:\efc\p31-final6.log`).
7. Production probes on f22c: **8/8 pass** (`C:\efc\prod-f22c.log`).

## LEFT TO DO

A. **Full conformance on f22c.** A run was started earlier; log `C:\efc\conf-f22c.log`. When last checked it had
   38 PASS, 0 FAIL, and no `CONF_EXIT` line yet — it may have been killed when workers were stopped.
   - Check: `Select-String -Path C:\efc\conf-f22c.log -Pattern "CONF_EXIT"`.
   - If there is NO `CONF_EXIT=0` line, re-run it in the background (find the exact command at the top of
     `scripts/opencode-fork/conformance/` README or the `conformance` script's `--help`; use
     `--binary C:\efc\staging\resources\ef-cli.exe --out C:\efc\conf-f22d`) and write output to `C:\efc\conf-f22d.log`.
   - Need: all rows PASS (expect 71), 0 FAIL.
   - If a row FAILS: compare with the earlier f22 run (71 PASS, 0 FAIL). Fix only inside the files listed below.
B. **Fix the gitbash lookup gap** in F22: `gitbash()` returns early when `git` is not on PATH, so the standard
   install `%ProgramFiles%\Git\bin\bash.exe` is only found when git IS on PATH. Make it also check
   `%ProgramFiles%\Git\bin\bash.exe` when git is not on PATH. Add a kit unit test. This changes the fork patch, so
   after it: run kit self-check, `verify-patches`, rebuild the binary (same way f22c was built — see
   `C:\efc\build-patched-f22c.log` top lines for the command), stage it, re-run production probes (8/8) and the
   live suite (10/10). If rebuild takes too long or fails, revert B and report BLOCKED on B only.
C. **Fix a type error your config change caused elsewhere:** `pnpm build` fails at
   `packages/meta-lab/src/red-team/documents.ts(173,62)`: `effective.permission` does not exist on
   `OpenCodeConfigDocument` (it is now `permissions`, an array — see `config-generator.ts` line ~35).
   Update `documents.ts` to read the new shape correctly (look at what that code is checking and keep the same
   meaning). Run `npx tsc -p packages/meta-lab --noEmit` → 0 errors, and meta-lab's tests for red-team.
D. Delete `C:\efc\staging\resources\ef-cli.f21.bak.exe` (old backup) AFTER A passes.

## Files you may edit

- `scripts/opencode-fork/patches.mjs` (F22 entry only) and the kit's own test file(s) in `scripts/opencode-fork/`
- `scripts/opencode-fork/conformance/*` (only to fix a broken test harness, not to weaken a check)
- `packages/runtime-adapters/src/opencode/*`
- `packages/meta-lab/src/red-team/documents.ts` (+ its test)
- files under `C:\efc\` that you create

## PASS CRITERIA (all must be true)

1. Conformance on the final binary: 0 FAIL, all rows PASS, `CONF_EXIT=0` in the log.
2. Production probes on the final binary: 8/8 PASS, including `rm-inside` removed=true with no prompt.
3. Live adapter suite on the final binary: 10/10, `leftover ef-cli pids: 0`.
4. F22 gitbash fallback finds `%ProgramFiles%\Git\bin\bash.exe` without git on PATH (unit test passes) — or B
   cleanly reverted and reported.
5. `npx tsc -p packages/meta-lab --noEmit` → 0 errors.
6. Kit self-check ok, `verify-patches` ok, kit tests all pass.
7. Runtime-adapters typecheck 0 errors; plugin typecheck 0 errors.
8. Backup `ef-cli.f21.bak.exe` deleted; final binary path written in report.
