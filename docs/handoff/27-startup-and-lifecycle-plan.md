# Plan 27: one app that starts together, stops together, and opens a project in under 2 seconds

Written 2026-12-11 after the live restart test. Nothing here is coded yet. Every item gives **evidence, cause, fix, test**.
Evidence comes from `harnessd.jsonl`, `plugin.jsonl`, `ef-launch.log`, and the code at the cited lines.

---

## 0. Corrections to what I said earlier

1. **The 21-second freeze was not the event replay.** The log order is:
   - `rpc.slow_sync budget.status 21592 ms` and `loop.stall max_ms=21609` at 20:26:00,
   - `swarm.rehydrated applied 3136` a second *after* the freeze ended,
   - `projects.setForeground` took 412 ms in total, so replaying 3,136 events costs well under half a second.

   So I blamed the wrong thing. The freeze was inside the **synchronous part of `budget.status`** (`daemon-server.ts:1644`). The exact line is not proven yet (see 2.1).
2. **A daemon that has the new code but the same version stamp is treated as current.** Four different daemons today all reported `0.0.0+mxiwekny.38v`. The stamp is the mtime and size of **one file** (`stampForEntry` in `apps/opencode-plugin/src/server/config.ts:106`, `daemonStamp` in `scripts/bin/ef.mjs:580`). `tsc -b` does not rewrite that entry file when only other files change. This is the likely reason "fixes don't show up": the launcher and plugin believe an old daemon is the right one.

---

## 1. Why the app showed "Starting EF Harness…" for a minute (what is proven)

| # | Evidence | Cause |
|---|---|---|
| 1.1 | `plugin.jsonl`: 80 times `launch.reused` → `supervisor.failed code:"unknown"` within 1 to 5 ms, then `supervisor.recovered`, forever | An **old plugin** was still loaded in `ef-cli.exe serve` (started 13:52, never restarted by my relaunches). Why it failed against the new daemon is not yet known (see 3.5) |
| 1.2 | `harnessd.jsonl`: `listening` at 20:25:36, then `budget.status` blocked the loop for 21.6 s | Unknown line inside `budget.status` (2.1). Every request meanwhile (`models.roles.get`, `resume.status`, `snapshot.get`) timed out at 3 s |
| 1.3 | `ef --timing`: electron window 9 to 11 s, cli-service 13 to 15 s, **plugin 22 to 32 s**, backend-connected right after | The three parts start one after another and each waits on the one before |

---

## 2. Opening a project fast and never freezing

### 2.1 Find the real 21-second line first (half a day, no guessing)

`budget.status` does four things synchronously: `routingSummary()` (reads the connection list from `global.db` through a **new** `ApiKeyGlobalDbConnections` each call, and reads the usage ledger), `spentMicroUsd()` (again), and `checkGlobalDailySpendCap()` (scans **every** usage receipt row). Candidates, in the order I would check:

1. The ledger and receipt scans: they read all rows on every call and the call happens at least twice per request.
2. `detectActiveProvider()` opening `global.db` anew on every call (several times per request).
3. A wait on a database lock: the profile has custom `.lock` and `.lock-journal` files, and an old daemon had just been stopped.
4. The machine itself: the launch started Electron, two `bun` processes and a Vite build at the same moment, and antivirus scanning a 130 MB project folder on first read.

**Step:** add timing marks around each of those four calls (one log line when any takes over 100 ms). Reproduce on a **copy** of the profile (copy with `-wal` and `-shm`, never write to `EFHarness-dev`). Fix what the numbers show. Do not skip this step.

### 2.2 Rules that make a freeze impossible to notice (daemon side)

1. **No handler may do unbounded work on the main thread.** Add a test that fails a handler whose synchronous part is over 50 ms on a project with 100,000 events and 100,000 usage rows (the fixtures can be generated).
2. **Status numbers come from memory, not from scans.** Keep spend, reserved, cap and daily spend as running totals, updated when a usage row is written (the write path already exists). `budget.status` becomes a read of four numbers. This also removes the 2 to 3 repeated reads.
3. **Cache the connection list** (provider and enabled flag). Invalidate when a connection is saved.
4. **Heavy reads go off the main thread** if they cannot be made incremental: a `worker_threads` worker for the ledger rebuild, and for the project opening scan. If that is too large, chunk the loop with `setImmediate` every 20 ms.
5. **Warm-up is explicit.** After `listening`, the daemon reports `status.phase = "warming"` with named steps (`ledger`, `project`, `swarm`). Status calls never wait on warm-up: they answer at once with the last known values and `stale: true`.
6. A watchdog already logs `loop.stall` at 2 s. Lower it to 250 ms for the log, and keep a counter in `daemon.status` so the app can show "slow" instead of "starting".

### 2.3 Answers about event replay

- **Why did Swipe Shop open?** The window restores the last open tab. That tab calls `project.open` and `projects.setForeground`, which opens the project and builds its swarm state.
- **What is replay for?** The swarm (Reef) board is not stored as a table. It is rebuilt by playing the saved event log through a reducer (`SwarmEventEmitter.rehydrate`, `swarm-event-emitter.ts:180`): which workers exist, their status, what they did. The plan, the spend and your files do not depend on it.
- **Is it all needed?** For the **current** board, only the state at the end is needed. Old events are only needed to scroll back in history.
- **Make it fast and bounded:**
  1. Write a **snapshot** of the reduced state every N events (for example 500) and on clean shutdown, in the same database, with the `seq` it covers.
  2. At open: load the latest snapshot, replay only events after its `seq`. Cost becomes proportional to events since the last snapshot, never to the project's age.
  3. Older events are loaded in pages when the user scrolls back (the page size already exists: `REPLAY_PAGE`).
  4. A corrupt or version-mismatched snapshot is **ignored** and a full replay runs (with the existing `skipped` counter). A corrupt event row is skipped and counted (already done), never thrown.
  5. A time budget: if replay would take over 1 s, serve the snapshot state at once and finish in the background.
- **Never crash on reading:** wrap decode per row (done), add a checksum to the snapshot, run `PRAGMA quick_check` on open only after an unclean shutdown, and keep the existing self-heal.

### 2.4 What "under 2 seconds" can honestly mean

- **Project open to first usable screen: under 2 s**, for a project with 100,000 events. Achievable with 2.2 and 2.3. Test it with a generated project.
- **Whole app cold start: not 2 s.** The daemon alone takes 2.3 s to listen (20:25:34 to 20:25:36), and Electron takes 9 to 11 s. The target for the whole launch is **under 10 s** on a warm cache, by starting the parts in parallel (section 3). I would not promise 2 s for this.

### 2.5 The app side (stops "Starting" from lying)

1. A status call that times out does not mean "starting". The plugin keeps the last known value and shows a small "Loading project…" with the daemon's warm-up step.
2. `supervisor.failed code:"unknown"` becomes a named reason with the text from the error (today `unknown` hides the cause, which is why 1.1 took a log dive).

---

## 3. One app: start together, stop together

### 3.1 Today (from the code)

- Three processes: the Electron window, `ef-cli.exe serve` (hosts OpenCode and the plugin), and `harnessd`.
- `ef` starts the daemon first, then opens the window. The window's service and plugin start later, so the UI appears while EF is still starting.
- The daemon is started **detached on purpose** ("closing OpenCode never stops a build", `launch.ts:239`). `ef stop` stops only the daemon. Nothing stops `ef-cli.exe` when the window closes. It survived 7 hours and several of my restarts.

### 3.2 Target behaviour

**Start:** one command or one icon. The window shows one splash "Starting EF Harness" with four named steps: `service`, `daemon`, `plugin`, `project`. All steps run in parallel where they can. The chat input enables only when all four are done. There is no state where OpenCode is usable and EF is "still starting".

**Stop:** closing the window ends everything, safely:
1. Tell the daemon `daemon.shutdown`. It stops accepting new work, writes the swarm snapshot and the checkpoints, pauses running builds at a task boundary (the existing `park` and resume path), and exits.
2. If a model call is in flight, wait up to 10 s for it to finish (its cost is already paid), then cancel.
3. Then the service process ends, then the window.
4. Next open resumes exactly where it stopped ("Resuming planning: 7 of 7 features done" already works).

### 3.3 How, concretely

1. **One owner.** The Electron main process owns the other two. It starts both, holds a Windows **Job Object** with kill-on-close around `ef-cli.exe` (and the daemon in "with the app" mode), so a crash or Task Manager kill of the window cannot leave `ef-cli.exe` behind.
2. **Version identity for all three.** Replace the one-file stamp with a **content hash of the daemon bundle plus the plugin bundle** (the launcher already hashes 3,831 files for the CLI in about 1 s). The same stamp is checked for `ef-cli.exe`. A mismatch means replace, never reuse. This also kills the "fixes don't show up" trap for good.
3. **Ready barrier.** `ready.json` for the daemon (exists), a health endpoint for the service, `supervisor.ready` for the plugin. The splash reads them. `ef` and the window use the same function, not two copies.
4. **Safe stop handshake.** `before-quit` in the Electron main calls `daemon.shutdown` and waits for `harnessd.shutdown.json` (a file the daemon already writes). It uses a timeout (30 s) and then kills only the verified pid.
5. **Orphan sweep at start.** `ef` reads the pid files, and any `ef-cli.exe` or daemon from a dead or older session is replaced after a verified stop (same safety rule `stopDaemon` uses: pid plus command line plus ready file).
6. **Idle exit as a backstop.** If no window has been connected for 10 minutes and no build is running, the daemon exits by itself.
7. **`ef stop` stops all three** and says what it stopped.

### 3.4 Decision for you: a running build when you close

The daemon was built to keep building after the window closes. "Close together" removes that. Options:
- **A. Ask on close (my recommendation):** "A build is running. Keep it running in the background / Pause and close / Cancel." A background daemon then exits by itself when the build finishes.
- **B. Always pause and close:** simplest and predictable. Long builds stop whenever you close the window.
- **C. Always keep running:** today's behaviour.

### 3.5 The old plugin failure (1.1) still needs a cause

Hypothesis: the new daemon speaks something the old plugin could not (the batched event frames and the `events.resync` marker added in Plan 25). The reuse check passed (same stamp), then the first frame broke the old client. Reproduce by running the previous plugin build against the current daemon. If confirmed, add a **protocol version** to the handshake so a mismatch is a clear "update needed" and a restart of the service, not a retry loop.

---

## 4. Tests

- Daemon: handler over 50 ms on a large fixture fails; `budget.status` reads memory only; snapshot plus tail replay equals full replay (property test on random event logs); corrupt snapshot falls back; a replay over 1 s serves the snapshot first.
- Startup: with a stalled warm-up step, `status` still answers in under 100 ms with `stale: true`.
- Lifecycle (fake processes): window close sends shutdown, waits, then ends the service; kill of the window ends `ef-cli.exe` through the job object; a stale `ef-cli.exe` from an older stamp is replaced; `ef stop` stops three.
- Stamp: changing any file in the daemon bundle changes the stamp.
- Manual: the owner's checklist: close the window with a build running (each option in 3.4); open Swipe Shop; kill the window from Task Manager and confirm no `ef-cli.exe` is left; time the launch.

## 5. Acceptance

1. No `loop.stall` over 250 ms during startup of the Swipe Shop profile.
2. `budget.status` p99 under 20 ms.
3. Project open to usable under 2 s on a 100,000-event fixture; the Swipe Shop project under 1 s.
4. After the window closes, no `ef-cli.exe`, no Electron and no `harnessd` is left (unless you chose to keep a build running).
5. A new build of the daemon is always picked up by a plain `ef`, with no manual stop.
6. The UI never shows "Starting EF Harness" while the chat is usable, and never shows it for more than the real warm-up time.

## 6. Order of work

1. 2.1 measure (the fix may be tiny).
2. 3.3(2) the content-hash stamp. Smallest change, biggest payoff for "fixes don't show up".
3. 2.2 status from memory and cached connections.
4. 2.3 snapshot and tail replay.
5. 3.3 (1, 3, 4, 5, 7) the lifecycle owner, job object, ready barrier, safe stop.
6. 3.5 protocol version, 2.5 plugin messages.
7. 3.3(6) idle exit.

Parts 1 to 3 are the daemon and launcher in this repo. Part 5 changes the separate fork (`ef-harness-app`, Electron main) and the `ef` launcher, so it needs its own build and relaunch.

## 7. Risks

- Stopping a build cleanly depends on the existing park path being reliable. It needs a test with a real running build, not only fakes.
- Snapshots add a new stored format: version it and always keep the full-replay fallback.
- The job object is Windows only. macOS and Linux need the equivalent (process group and signal handlers).
- Changing the fork needs the user to rebuild the app. The plan includes that step explicitly.
