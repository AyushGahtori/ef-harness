# Plan 24: one command to start everything, and an app that survives anything

## Why this plan exists (incidents, 2026-12-10/11)

1. **Wrong data folder.**
   - Someone launched with a shell where `EF_HARNESS_PROFILE` pointed somewhere else.
   - The backend opened the default pipe `efharness-dev-Ayush` but **another profile's** `global.db`.
   - Desktop's `proj-779` "needed repair" there, although its 16 MB `state.db` was safe in `EFHarness-dev`.
2. **`global.db` corrupted** after force-kills, with two writers suspected. The backend then refused to start until it was repaired by hand.
3. **Crash-loop.** Several `harnessd-main` processes started and died ("pipe already in use"); one started without logging anything.
4. **Continue after a restart went to the wrong project, or into discovery.** Fixed (A9), but the chat still shows a stale "Working" after a stop, and a typo like "contniue" isn't understood as Continue.

**What works (keep it):** the startup recovery resumes an interrupted planning run from its checkpoints (`recovery.pipeline_resume`). Retry re-plans only the failed features.

## Goal

The owner types **one command anywhere**: `ef`, or `ef <folder>`. The app, the backend and the databases all come up together, on the right profile, every time. That holds after closing the window, a crash, a laptop restart, or two windows with two projects open. Any interrupted work offers **Continue / Retry**. Typing continue, retry, a typo like "contniue", or "go on" resumes with full context.

## Work split (two Haiku agents, one batch each)

### Agent A: launcher, single backend, database self-healing

Files:
- `scripts/bin/ef.mjs`
- `install.ps1`, at the repo's parent; check it
- `apps/opencode-plugin/src/server/supervisor.ts` and `spawn-guard.ts`
- `apps/daemon/src/bootstrap/daemon-server.ts`, the startup path
- `packages/db/src/auxiliary-dbs/global-broker-db.ts`

1. **One command.**
   - `ef` works from any folder and any terminal: a PATH shim installed by `install.ps1`; check what exists first.
   - `ef <folder>` opens that folder.
   - Add `ef stop` (graceful: ask the daemon to shut down, wait, then kill only the verified harnessd pid), `ef status` (profile, pid, pipe, projects) and `ef doctor` (runs the checks in point 3 and prints what it fixed).
2. **The right profile, always.**
   - If `EF_HARNESS_PROFILE` or `EF_HARNESS_PIPE` is set in the shell, refuse to start unless `--profile` is given explicitly, and print the one-line fix.
   - The daemon writes its profile into `harnessd.ready.json`. Every client (the launcher, the plugin) verifies that the daemon on the pipe reports the **same profile**, and otherwise refuses with a clear message. Never talk to a daemon from another profile.
   - The pipe name must include a short hash of the profile path, so two profiles can never share a pipe.
3. **One writer, crash-safe databases.**
   - At most one harnessd per profile: an exclusive lock held for its whole life. A second one exits at once with "already running, pid N", **before** opening any database.
   - `global.db` and `state.db`: WAL mode with `synchronous=NORMAL` or `FULL`. Backups only through SQLite's backup API or `VACUUM INTO`, never a raw file copy of a live database. Find the daily-backup code and fix it if it copies files.
   - A graceful shutdown on window close, `ef stop` and an idle stop: checkpoint the WAL, close every database, then exit.
   - **Self-heal at startup:** if `global.db` fails its integrity check,
     1. keep the bad file as `global.db.corrupt-<date>`;
     2. restore the newest backup that passes `integrity_check`;
     3. run `reconcileProjects()`, re-registering every `projects/*/state.db` from its `project_workspace_dir`;
     4. log `global.repaired` and tell the user one line.
   - Don't refuse to start.
   - `needs_repair` only when the `state.db` is really missing in **this** profile. Never create an empty database over a project.
4. **No crash-loop.**
   - If the daemon fails to start, the supervisor backs off (1 s, 2 s, 5 s, 10 s), shows the exact reason from `harnessd-last-fatal.json`, and stops after 5 tries with a Retry button.
   - The daemon must log `startup.begin` as its very first line, so a silent hang can't happen. If it is still busy, log progress every 5 s: migrations, recovery, reconcile.
5. **Tests**, in a temp profile with real daemon code:
   - kill the daemon 20 times during writes, and `integrity_check` stays ok every time;
   - start two daemons, and the second exits before opening any database;
   - a corrupt `global.db` is restored and reconciled;
   - a profile mismatch is refused;
   - `ef stop` then `ef` resumes the interrupted pipeline.

### Agent B: Continue / Retry everywhere, with context

Files:
- `apps/opencode-plugin/src/server/` (`turn.ts`, `forms.ts`, `rpc-handlers.ts`, `gui/`)
- `packages/discovery/src/core/existing-code.ts` (`isPlanningResumeText`)
- `apps/daemon/src/bootstrap/daemon-server.ts` `sendChatTurn` (the resume branch; keep its logic)

1. **Resume intent, typo-tolerant.**
   - `isPlanningResumeText` accepts:
     - continue, retry, resume, "go on", "keep going", "carry on", "pick up where you left off", "/retry";
     - typos within edit distance 2 of continue, retry or resume ("contniue", "contineu", "retyr");
     - the same words with punctuation, case or an extra "pls".
   - Only short messages (under 60 characters) count, so a real answer is never swallowed.
   - Add tests for each case and for false positives ("continue with stripe payments" is not a resume).
2. **Resume with context.**
   - When resume fires, the chat reply states what was running and what comes next. For example: "Resuming planning: 5 of 7 features done, re-planning Product catalog and Onboarding profile." Build it from the plan snapshot and the checkpoint store.
   - A resumed discovery turn gets the project's whole brief and its settled decisions. Never "invent new questions" after a restart.
3. **Buttons after any interruption.**
   - Whenever a run stops (failure, crash recovered at startup, an interrupted turn), the chat shows **Continue** and **Retry**. They call `plan.retry` for planning, or re-send the interrupted turn with the same `op_id` for chat.
   - After a recovered restart, post the card once per project; don't duplicate it.
4. **No stale "Working".** When the pipeline reports `stopped`, `failed` or `plan_preview`, clear the "Working" spinner and the "Thinking: Planning the tasks…" line.
5. **Missing key is explicit.** A planning or chat failure caused by "No enabled provider key" says: "Add your DeepSeek key in Connections, then press Retry". Not just "press Retry".
6. **Tests:**
   - typo matrix;
   - the resume reply text;
   - the card posted once after recovery;
   - the spinner cleared on stopped;
   - the missing-key message.

## Shared rules (both agents)

- **No git writes.**
- **Never write to `%LOCALAPPDATA%\EFHarness-dev`.** Use temp profiles; to read the live data, copy the db together with its `-wal` and `-shm`.
- **Don't launch, stop or click the owner's app.**
- Edit only with Edit. Keep line endings. Re-read `daemon-server.ts` before each edit: both agents touch it, A the startup path and B only `sendChatTurn`.
- No real model calls.
- Run one test file per run.
- End with `npx tsc -b` (exit 0) and the plugin build.
- **Report:** what changed (file:line), the tests with counts, and what isn't done. Then stop.

## Owner test afterwards

1. Close the window during planning, then run `ef`: you get a Continue card, and Continue resumes.
2. Reboot, run `ef`: the same.
3. Type "contniue": it resumes, with a one-line "what I'm doing" summary.
4. Two folders in two windows: no cross-talk. (The deep audit is `23-wrong-project-resume-prompt.md`.)
5. Run `ef doctor`: everything shows "ok".
