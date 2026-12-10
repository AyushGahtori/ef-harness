# 00 — START HERE (read this fully before any task file)

You are ONE worker agent in a team. Other workers may be editing other parts of this repo at the same time.
You will be given ONE task file (01 … 06). Do ONLY that task. Do not "improve" anything else.

---

## 1. What this product is (the exact flow we are building)

**EF Harness** is a Windows desktop app. A user describes software they want; the app plans it and runs many
AI coding agents in parallel, each in its own isolated git worktree, and shows them live.

The end-user flow, step by step (this is what the owner will test):

1. **Launch** — `pnpm fused:start` (dev) or `ef` / installed `EF Harness.exe`. The window is our fork of
   OpenCode (`C:\Users\Ayush\Desktop\ef harness\ef-harness-app`), branded "EF Harness". On start it launches
   our background service, the **daemon** (`harnessd`, code in `apps/daemon`), and loads our **plugin**
   (`apps/opencode-plugin`) into the window.
2. **Connect a model** — with no API key the app shows "Connect a model to start". The user saves a key
   (`connections.saveKey` RPC). Keys are NEVER written to disk in plain text by us.
3. **New project → Discovery** — a 5-prompt starter asks what to build. "Accept all" / "Autopilot" skip ahead.
   For an existing folder ("brownfield") the **X-Ray** scans the code and runs the existing tests once to record
   a baseline (`apps/daemon/src/brownfield/`).
4. **Plan** — the planner (`packages/planner`) splits the work into tasks. The user sees a plan preview and a
   "Start build?" approval.
5. **Build** — `build.start` creates ONE git worktree per task (`packages/planner/src/sequential-runner/git-workspace.ts`).
   Dependencies (node_modules) come from a pre-filled warm **pool** so checkout is fast (5–7 s).
   Each worktree is locked by the **sandbox** (`packages/sandbox`, "Tier C": a restricted Windows token + ACLs),
   so an agent can only write inside its own worktree.
6. **Agents run** — each task runs the patched OpenCode CLI `ef-cli.exe` (built from the fork with our patch kit
   `scripts/opencode-fork/patches.mjs`, patches F1–F22) through the adapter in `packages/runtime-adapters/src/opencode/`.
   A config generator writes permission rules (allow/ask/deny) for every agent.
7. **Permissions** — when an agent wants a risky command (`git push`, `rm` outside its folder, `curl` …) the
   daemon's PermissionRelay (`apps/daemon/src/execution/permission-relay.ts`) shows an **Allow once / Deny** card
   in the plugin. Unanswered after 120 s = denied.
8. **Watch** — the **Reef / Swarm** view (`apps/renderer/src/swarm/`, route `/reef`) shows all agents live:
   Board/Office switch, tabs Overview, Board, Members, Graph, Replay, Context.
9. **Finish** — commands `/undo`, `/fix-myself`, `/ship`; Canvas and Preview panes; welcome-back Resume on restart
   ("Restored from HH:MM").
10. **Install / update** — the Windows installer (`scripts/packaging/build-win-installer.ts`) bundles everything.
    Auto-update "parks" (waits) while a build is running (patches F20 + F21).

## 2. Where the work stands (the work flow)

- Plans being executed: `VISION-TO-PRODUCT-PLAN.md` (P0–P4), `docs/plans/WAVE-PLAN.md`,
  `docs/plans/WORKTREE-ISOLATION-PLAN.md`. Almost everything is implemented.
- All recent work is **UNCOMMITTED** in this checkout: `C:\Users\Ayush\Desktop\ef harness\ef-harness`,
  branch **`main`**. You edit files here, in place. **You do NOT create branches here and you do NOT commit here.**
  (Exception: task 06 works in a different place — read it.)
- Owner's test checklist (written by the last worker, partly verified): `docs/OWNER-TEST-CHECKLIST.md`.

Task files and the ORDER to run them:

| File | Task | Can start |
|---|---|---|
| 01-permissions-finish.md | Finish OpenCode permissions verification + fix the `pnpm build` type error | now |
| 02-sandbox-finish.md | Finish sandbox pool startup-sweep | now |
| 03-build-and-brownfield-fix.md | Fix the brownfield crash + daemon test failures | now |
| 04-usability-gate.md | Prove the whole app works for the owner | after 01, 02, 03 are DONE |
| 05-installer-final.md | Build the final installer | after 04 is DONE |
| 06-audit-merge.md | Verify + merge 6 bugfix worktrees (separate place) | now, independent |

01, 02, 03, 06 touch different files and may run in parallel by different workers.

## 3. RULES (break one = your work is rejected)

1. Edit ONLY the files listed in your task file under "Files you may edit". If you think another file must change,
   STOP and write it in your report under "NEEDS OTHER FILE" — do not edit it.
2. **No git commit, no git push, no new branch, no `git stash`, no `git checkout -- <file>`, no `git reset`**
   in `C:\Users\Ayush\Desktop\ef harness\ef-harness`. (Task 06 has its own git rules.)
3. Never publish, upload, sign, or release anything. No `npm publish`, no GitHub release, no uploading the installer.
4. Never download or run code from the internet. No `curl`, `iwr`, `npx <new-package>`, `pnpm add`, `npm install <pkg>`.
   Only use dependencies already in the lockfile. If you need something new: STOP and report.
5. Never change Windows security/permission settings, never run as admin, never trigger UAC, never reboot.
   `icacls` is allowed ONLY on scratch folders you created yourself.
6. Never write an API key to a file, a log, or the command line. If a step needs a real key, mark it
   "OWNER STEP" in your report and skip it.
7. Never kill a process you did not start. Especially never touch pid 12744.
8. Do not use the owner's real profile. Use a scratch profile: `$env:EF_HARNESS_PROFILE = "$env:TEMP\ef-worker-<task>"`.
   Delete it when done.
9. Keep fixes small. Every code fix needs a test that fails before and passes after.
10. Do NOT raise test timeouts or skip/delete tests to make things pass.
11. Quick checks while working: `pnpm typecheck`, then `pnpm test:file <paths you touched>` (fast or system tier by
    filename; each file should finish in ≤ 2 s fast / ≤ 15 s system). Use `pnpm test:changed` for a wider slice.
    Full `pnpm test` (fast + sharded system + tooling) and `pnpm gate:release` (release tier only) at the end, in the
    background on a quiet machine.
12. While a background run is going, do your other independent steps — don't sit idle. When it finishes, read the
    result and act on it.
13. Do not stop until EVERY item in your task's "PASS CRITERIA" is met, or you are truly blocked.
    "Blocked" means: you need the owner, a key, admin rights, or a file outside your list.
14. Do not say something passed unless you ran it and saw it pass. Paste the real numbers.
15. Delete scratch files you created. Leave nothing running (daemons, apps, watchers) when you finish.

## 4. Report format (paste this filled in, nothing else)

```
TASK: <file name>
STATUS: DONE | BLOCKED
PASS CRITERIA:
  1. <criterion> — PASS/FAIL — <evidence: command + result numbers>
  2. ...
FILES CHANGED: <list>
NEEDS OTHER FILE: <list or none>
OWNER STEPS: <list or none>
LEFT RUNNING: none
```

## 5. Useful facts

- Repo root (work here): `C:\Users\Ayush\Desktop\ef harness\ef-harness`
- Fork (OpenCode app source): `C:\Users\Ayush\Desktop\ef harness\ef-harness-app` — change it ONLY via the kit
  `scripts/opencode-fork/patches.mjs` (never hand-edit fork files).
- Final OpenCode CLI binary: `C:\efc\staging\resources\ef-cli.exe` (build "f22c", built from
  `C:\efc\dist\patched-f22c\cli-windows-x64\bin\ef-cli.exe`).
- Shell is Windows PowerShell 5.1: no `&&`. Use `;` or `if ($?) { ... }`.
- Package tests use vitest: from a package folder, `npx vitest run <path-to-test-file>`.
  Typecheck: `npm run typecheck` (or `npx tsc -p . --noEmit`) inside the package folder.
