# Prompt: project and database isolation — where to work, what went wrong, and a deep audit

Paste everything below the line into the agent.

---

You are working on **EF Harness** at `C:\Users\Ayush\Desktop\ef harness\ef-harness` (Windows 11; the path has a space, so always quote it). Read the whole prompt before touching anything. Your job has two parts:
- **Part A:** check the fixes already made.
- **Part B:** run a **deep audit** of how projects, chats and databases are kept apart. Then fix every real bug you find, so the system survives anything a normal user does.

## 1. Rules (strict)

- **No git writes.** No commit, checkout, restore, reset or stash.
- **Never write to `%LOCALAPPDATA%\EFHarness-dev`.** That is the owner's live profile.
  - To read a database there, copy `X.db` **together with** `X.db-wal` and `X.db-shm` into your scratch folder, and read the copy with `node:sqlite`.
  - Copying only `X.db` shows stale data.
  - For tests, make your own profile under `%TEMP%`: set `EF_HARNESS_PROFILE` and a unique `EF_HARNESS_PIPE`.
- **Don't launch, stop or click the owner's app.** Kill only processes you started, after checking their command line.
- **Edit only with the Edit tool.** Keep each file's line endings. Re-read `apps/daemon/src/bootstrap/daemon-server.ts` before each edit, because other sessions edit it.
- **No real model calls.** Use fake models.
- **Build at the end:**
  - `npx tsc -b` from the repo root, exit 0;
  - `pnpm --filter @ef-harness/opencode-plugin run build`.

## 2. What went wrong (facts, already proven — don't re-investigate)

**Incident 1. "Continue" opened a new, empty project.**
- The owner's real project is `proj-779bd7685ef0af59`, in folder `C:\Users\Ayush\Desktop`, with phase `stopped` and plan `rejected`.
- Reopening Desktop created a **new child project** instead: `proj-a831abb721ec23e1`, in `Desktop\ef-project`, and never registered it in `global.db`.
- The same happened for the home folder, which created `proj-f965e20b97c200c1` in `C:\Users\Ayush\ef-project`.
- Chat ran in the empty child, so Continue started discovery from scratch (readiness 5/57, the product-purpose question asked again).
- **Mistake:** `findProjectByPath` in `packages/db/src/auxiliary-dbs/global-broker-db.ts` compared paths with an exact SQL `=`. A row stored with different letter case was invisible to it, so `placeNewWorkspace` treated a registered project folder as new.
- **Fixed by agent A9:**
  - normalized comparison on both sides;
  - `openProject` opens by id when it matches;
  - `refuseSubfolderIn` blocks subfolders in the home folder and drive roots;
  - every placed child is registered in the same step;
  - leftover debug `fetch(127.0.0.1:7258)` calls removed.

**Incident 2. `global.db` was corrupted, and the backend refused to start.**
- The error: `GlobalDatabaseCorruptError: database disk image is malformed`.
- **Evidence of two writers:**
  - at about 01:00, the live `global.db` (read with its WAL) listed `proj-779`, `4c42` and `25b5`, but **not** `a831` and `f965`;
  - the daily backup `backups/global/daily-global-2026-12-11.db` listed `a831` and `f965`, but **not** `proj-779`;
  - so two processes were writing different versions of the same file.
- After a restart the file was malformed. **Likely mistake:** more than one harnessd, or another tool, opened the profile's `global.db` at the same time. Possible sources:
  - the plugin supervisor respawning while the old daemon was still alive;
  - `ef.mjs` pre-starting a daemon while the plugin started another;
  - a test or diagnostic run pointed at the real profile;
  - the daily backup copy being taken while the file was mid-write.
- At the last check, 5 processes had `harnessd` on their command line: one at 02:06:40, four at 02:07:36–37. It's unknown whether they were workers or duplicates.
- **Repaired by hand:** the corrupt file is kept as `global.db.corrupt-2026-12-11`. A new `global.db` was built from the backup, with the three real projects re-added and `a831`/`f965` marked `removed`.

## 3. Where to work

- **Project registry:** `packages/db/src/auxiliary-dbs/global-broker-db.ts`. Look at:
  - `findProjectByPath`, `listProjects` and registration;
  - `acquireBrokerLock`, the open path (`upgradeDatabaseOnOpen`, `openVerifiedGlobal`) and the daily-backup code;
  - `normalizeProjectPath`.
- **Project placement and opening:** `apps/daemon/src/project/project-runtime.ts` (`placeNewWorkspace`, `openProject`, `createProject`, `deriveProjectId`, `setPhase`, `readPhase`) and `apps/daemon/src/project/workspace-choice.ts`.
- **RPC entry points:** `apps/daemon/src/bootstrap/daemon-server.ts`. Covers `project.open`, `project.create`, `projects.setForeground`, `sendChatTurn` (with `chatModeFor` and the Continue resume branch) and `snapshot.get`.
- **Single-daemon guarantees:**
  - `apps/opencode-plugin/src/server/supervisor.ts` and `spawn-guard.ts`;
  - `scripts/bin/ef.mjs` (the daemon pre-start);
  - `harnessd-spawn.lock`, `daemon.lock`, `global.db.lock` and `harnessd.ready.json` in the profile;
  - workers such as `apps/daemon/src/bootstrap/l0-scan-worker.ts`. Do workers open any database?
- **Per-project state:** `projects/<id>/state.db` (meta keys `pipeline_phase`, `pipeline_plan_snapshot`, `pipeline_thread_id`, `discovery_chosen_folder`, `project_workspace_dir`; table `turns` with `thread_id`). The plan files go to `<workspace>\.ef-harness\plans\`.
- **Plugin:** which project each chat thread is bound to: `apps/opencode-plugin/src/server/` (grep `threadId`, `project.open`, `setForeground`).

## 4. Part A: check the fixes

Run, one file per run:
- `apps/daemon/tests/project/registered-folder-open.system.test.ts`
- `workspace-choice.system.test.ts`
- `chosen-folder.system.test.ts`
- `project-runtime.system.test.ts`
- the `packages/db` broker tests

Confirm that `grep 7258` across `apps/` and `packages/` `src` finds nothing.

## 5. Part B: deep audit — what the system must survive

**Expectations (the contract).** Write each one as a test, then fix anything that fails:

1. **One folder is exactly one project, forever.** Opening the same folder by any spelling must return the same project id and never create a second one:
   - letter case, `/` or `\`, a trailing slash;
   - a relative path, a short 8.3 path (`C:\Users\AYUSH~1\…`), a junction or symlink.
2. **Projects never share data.** Each project's answers, decisions, chat turns, plan snapshot, phase, checkpoints, costs, live events and plan files belong to that project only. Opening project B must never show, change or resume project A's state. Two windows can have two projects open at once.
3. **Chats inside one project stay separate where they should.** Each chat thread sees only its own discovery transcript. The project-level things are shared by design: decisions, plan, phase. A new chat in a folder that has a stopped plan must offer Continue/Retry for *that* plan.
4. **Continue, Retry and Resume always act on the project shown in the window**, and resume from the checkpoint. They never start discovery over when a plan exists, whatever the phase spelling and after any restart.
5. **Only one writer per profile.**
   - At most one harnessd may hold `global.db` and the project DBs.
   - A second daemon must fail fast with a clear message. It must never open the files.
   - Workers must not open the DBs directly.
   - Prove this with a test that starts two daemons on one temp profile.
6. **Crash safety.** Killing the daemon (`taskkill /F`) at any moment must not corrupt `global.db` or any `state.db`:
   - check WAL mode and `synchronous` settings;
   - take backups only with SQLite's backup API or `VACUUM INTO`, never a raw file copy of a live WAL database;
   - run the kill test in a loop (at least 20 kills during writes), with `integrity_check` after each.
7. **Self-healing.** If `global.db` is corrupt at startup, the daemon must not just refuse. It should:
   1. keep the bad file;
   2. restore the newest good backup that passes `integrity_check`;
   3. re-register every project found under `projects/*/state.db`, using `project_workspace_dir`;
   4. log what it did, and tell the user in one line.

   A project whose folder no longer exists is marked `offline`, not deleted.
8. **Registry and folders never drift.** Every `projects/<id>` folder is either registered, or explicitly reported as an orphan. A registered project whose `state.db` is missing is marked `needs_repair`, never silently re-created empty.
9. **No silent project creation.** A project is created only by an explicit open or create of a folder that has none. Never by a status call, a snapshot, a chat send or a background job.
10. **Home folder, drive roots and system folders are refused** as project subfolder parents. Opening the home folder itself as a project is the owner's choice; check what happens and report.

**Normal user flows to simulate end to end** (fake models, temp profile, real daemon code):
- Open an empty folder, plan, close the app, reopen, press Continue: it resumes, and the plan files are in that folder.
- Open folder A and folder B in two windows, and chat in both: no cross-talk in turns, phase or plan files.
- Two chats in the same folder: separate discovery transcripts, one shared plan, and Continue from either chat resumes the same plan.
- Planning fails mid-way, the app restarts, the user presses Continue: it resumes from the checkpoint and doesn't redo discovery.
- Open a crowded folder (Desktop-like), then reopen it 5 times: the same project every time.
- Kill the daemon during planning, then restart: no corruption; the state is either `stopped` or still resumable.
- Open the same folder with three different spellings: one project.
- Delete a project folder from disk, then start the app: the project shows `offline` and the app still starts.

**Look for other bugs of the same kind.** Also list anything else that could break the same way:
- any other exact-string path comparison (grep `path =`, `===` on paths, `.startsWith(` on paths);
- any other file written by more than one process;
- any raw `fs.copyFile` of a live database;
- any place where the "active project" is a single global variable that a second window could switch under the first.

## 6. Mistakes to avoid

- Don't match folders by basename. Don't lowercase only one side. Use `normalizeProjectPath` on **both** sides, everywhere.
- Don't break the A8 rules:
  - a crowded folder with no project gets a subfolder;
  - an empty folder is used directly;
  - opening a folder never scans its contents.
- Don't change the Continue resume branch in `sendChatTurn`; it is correct.
- Don't fix this in the plugin alone. The daemon must be correct whatever the plugin sends.
- Don't delete project data anywhere. Mark records `offline`, `removed` or `needs_repair` instead.
- Run one test file per run; the full suite is slow.

## 7. Report

- **Part A:** the pass counts.
- **Part B:** a table with one row per expectation (1–10) and per flow: pass or fail, the fix made (file:line), and the test that proves it.
- **The double-writer root cause:** what exactly wrote `global.db` twice, with evidence. If it isn't proven, say so.
- **Other risky places found**, ranked by how likely they are to break.
- **Build exit codes**, and anything not done.

Then stop. The owner tests the app.

## 8. Codebase insights

- **Processes:** the desktop app (OpenCode fork `ef-harness-app`) runs `ef-cli.exe serve`, which loads our plugin (`apps/opencode-plugin/dist/server/index.js`). The plugin supervises **harnessd** (`apps/daemon`), which serves JSON-RPC over the pipe `\\.\pipe\efharness-dev-<user>`, with a 4 MiB frame cap.
- **Project ids:** a project's id is the sha256 of its normalized path (`deriveProjectId`). The registry is `global.db` `projects` (id, path, display_name, status `ok|needs_migration|needs_repair|offline|removed`, last_opened_at). Each project's own data is in `projects/<id>/state.db`.
- **How a chat message is handled** (`chatModeFor`), by phase:
  - `discovering` → a discovery turn (the critic may add questions);
  - `building`, `verifying` or `paused` → steering;
  - anything else → chat.

  "Continue" or "Retry" with phase `stopped` or plan `rejected` → `plan.retry` from the checkpoints.
- **Logs:**
  - daemon: `harnessd.jsonl` (`pipeline.stage.*`, `rpc.slow`, `loop.stall`, `startup_failed`);
  - plugin: `plugin.jsonl`;
  - host: `~\.local\share\ef-harness\log\opencode-local.log`.

  Windows doesn't update a log's modified time while the file is open, so read the timestamps inside the log.
- **Builds:** packages build to `dist/` and import each other from there. Rebuild a package before type-checking anything that uses it.
- **The pattern behind this week's bugs:** correct code running against the **wrong target** (wrong project, wrong thread) or the **same file written by two processes**. Check those two first whenever a flow misbehaves.
