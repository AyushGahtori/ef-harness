# EF Harness + OpenCode: forensic bug review and fix plan

Date: 2026-12-10. This was a read-only review: no source file was changed. The only file written is this one.
Scope: `ef-harness/` (daemon `apps/daemon`, plugin `apps/opencode-plugin`, renderer, packages), and the OpenCode fork `ef-harness-app/` as it relates to EF. Evidence comes from:

- the 20 owner screenshots
- the two debug zips (`opencode-debug-20261209T193456/193508`)
- the live dev profile `%LOCALAPPDATA%\EFHarness-dev`: `logs/harnessd.jsonl`, `logs/plugin.jsonl`, `logs/ef-launch.log`, `logs/failures/*.json`, `harnessd-fatal.log`, `harnessd.ready.json`
- the code in the working tree as it is now

**Read this first: the code is a moving target.** `ef-harness` has **817 modified, 393 deleted and 601 untracked files**, none committed (`git diff --stat`: 1,210 files, +14,170 / −82,978). That breaks down as follows:

- Several of the planning failures in the screenshots (Dec 9, 23:07 to 00:02) were fixed **only in the uncommitted working tree** between 00:10 and 00:20 on Dec 10.
- The daemon runs from `apps/daemon/dist` (built at 10:39 on Dec 10).
- A run at 09:44 to 09:52 completed planning (70 tasks, 482 s).

Each finding below says whether it is **OPEN** or **FIXED-IN-TREE (uncommitted)**.

Confidence tags:

- **CONFIRMED**: code or logs prove it unambiguously.
- **LIKELY**: strong static evidence.
- **SUSPECTED**: plausible, needs a reproduction.

---

## 1. Executive summary

### Top root causes by impact

| # | Root cause | Symptoms | Status |
|---|---|---|---|
| 1 | **The daemon cold-starts in 8 to 27 s, and the plugin's 30 s budget and spawn lock assume it is fast.** It loads about 200 unbundled ESM files plus 23 workspace packages before it reaches `acquireLock`. When the spawner times out it releases the spawn lock while that daemon is still importing. The next retry or tab then spawns another daemon. On "pipe in use" the spawn guard **spawns yet another one** (BUG-001, 002, 003). | backend-connect, slow-connect, crash (PipeInUse exits) | OPEN |
| 2 | **A single missed 15 s heartbeat ping destroys the pipe connection.** This fails every in-flight RPC, and the UI flips from "EF · ready" back to "Starting EF Harness…" (BUG-004). | slow-connect, plan-stall | OPEN |
| 3 | **Planning false stall.** The Dec 9 watchdog did not count task-author model calls as progress, so planning failed after 34 min while paid calls were still completing (BUG-010). | plan-stall | FIXED-IN-TREE |
| 4 | **Traceability gate hard-failed on leaf tasks without requirement ids and on multi-responsibility leaves.** There was no repair loop (BUG-011). | plan-stall | FIXED-IN-TREE |
| 5 | **The architecture is never delivered to the chat.** The only thing shown is the text milestone "architecture complete". The real view is the Canvas side panel, which nothing opens. There is no Mermaid renderer anywhere. In dev, all 8 narrative sections fall back to templates because a cache-stability guard throws on an epoch number in the prompt snapshot (BUG-020, 021, 022). | arch-not-showing | OPEN |
| 6 | **Every OpenCode session in a folder shares one EF project and one discovery transcript.** Discovery in the Tinder-app session quoted a different conversation ("Read docs/handoff/11-tests-finish-parallel.md…", "7 parallel lane agents") (BUG-030). | wrong answers, wrong plan | OPEN |
| 7 | **The steering preview gate runs on every message and fails closed.** When the backend is down, a first prompt or a "continue" is dropped with "I couldn't check what that change would do to the build…". The refusal is also cached per message id (BUG-031, 032). | backend-connect (user-visible), lost input | OPEN |
| 8 | **Failed LLM calls (network, unreadable provider key) silently become template plans, and the checkpoint saves them as "completed".** Retry never re-asks the model for those features. The DPAPI key bridge times out after 20 s under load and can stay failed (BUG-012, 013). | low-quality plan, plan-stall | OPEN |
| 9 | **Reporting surfaces are broken:** - raw model JSON in "Thinking" (BUG-033) - Q&A panel pairs questions with the wrong answers (BUG-034) - "Context N% full" fails because one page of swarm events is 5.8 MB against a 4 MiB frame cap (BUG-040) - OpenCode's Context tab always shows 0 tokens and $0 (BUG-041) - 208 `budget.updated` events rejected (BUG-042) | other | OPEN |
| 10 | **Process risk.** 1,210 uncommitted files, including 393 deletions. The fixes for the planning failures exist only there. A merge at 22:16 already overwrote fixes once (handoff 12). | everything | OPEN |

### Plain-English answers

**Why is the backend slow or not connecting?**

1. The backend process (harnessd) takes 8 to 27 s just to load its code, because it is about 200 separate files loaded one by one with nothing bundled.
2. The plugin gives it 30 s, then gives up and starts **another** copy. With four tabs open, several copies start at once.
3. They fight over the same pipe, all but one crash with "named pipe is already in use", and each copy slows the others down.
4. Even after it connects, one slow heartbeat reply (15 s) makes the plugin drop the connection, so the header falls back to "Starting EF Harness…".
5. On a cold machine the Electron app's own OpenCode background service also took **115 s** to come up (`main.log` 20:10:54 to 20:12:49).

**Why is the plan not completing?**

1. On Dec 9 the planning watchdog only counted feature-planner activity as "progress", so it killed planning after 34 minutes while the task author was still working. That cost $0.24 → $1.80.
2. Retry then hit a validation gate that rejected the plan because the model left five auth tasks with no requirement link and made many tasks "too broad", with no automatic repair.
3. Both are fixed in the uncommitted working tree, and a run this morning completed planning in 8 min.
4. What remains is weaker:
   - planning can still silently swap in template plans when the network or key fails
   - a stalled run is not truly cancelled
   - a failure resets the header to "Discovering"
   - spec and research have no watchdog at all

**Why is the architecture not showing?**

It is computed and saved, but nothing shows it. The chat prints a one-line "architecture complete" and never opens the Canvas panel. You have to type `/canvas`. Diagrams are stored as raw Mermaid text, and no part of the product can draw Mermaid. In dev builds, the prose architecture write-up is always replaced by a template because a "no timestamps in cached prompts" check throws.

**Why is it crashing?**

1. Most "crashes" are duplicate harnessd processes exiting with `PipeInUseError`: 26 entries in `harnessd-fatal.log`.
2. Earlier, the Electron main process failed with `TypeError: Cannot read properties of undefined (reading 'includes')` in `connectableURL` (`main.log` 19:35:25). That was a stale `out/` build. The source is already fixed (`packages/client/src/service-probe.ts:51-55`).
3. The GPU, audio and renderer processes at 20:33:58 exited with `reason: 'killed'`. They were killed from outside (process tree killed), not a crash.
4. An oversized RPC reply (5.8 MB) can also tear the pipe socket down (BUG-040).

---

## 2. Intended system vs actual system

### Intended (from the docs)

- `docs/handoff/00-START-HERE.md`, `14`
- `desktop-app.md`, `kernel-schema-and-protocol.md`, `interactive-architecture.md`, `planning-and-crew.md`, `stops-undo-and-reentry.md`, `docs/time-limits.md`

**Components.**

- A Windows desktop app.
- The OpenCode v2.4.5 fork (Electron, "EF Harness"). It is changed only through `scripts/opencode-fork/patches.mjs` (F1 to F29).
- The Electron app starts the OpenCode CLI "v2 background service", which loads the EF plugin (`apps/opencode-plugin/dist`).
- The plugin supervises **harnessd** (`apps/daemon`). harnessd is a detached, single-instance-per-user process that talks JSON-RPC over the named pipe `\\.\pipe\efharness[-dev]-<user>`. The session token is in `<profile>/session.token`. Events are numbered and come from `events.subscribe` plus `events.batch`.

**Startup.** `ef <folder>` (`scripts/bin/ef.mjs`) does this:

1. Pre-spawns harnessd.
2. Launches Electron.
3. The plugin probes, joins or spawns harnessd, then connects.
4. The header goes from "Starting EF Harness…" to "EF · ready".

The owner's target is to be connected in 30 s or less.

**Flow.**

1. Discovery interview.
2. Then spec_expansion, research, architecture, planning and plan_preview.
3. "Start build".
4. Workers run in per-task worktrees.

**Time limits** (`docs/time-limits.md`):

| Step | Soft | Hard | At the hard limit |
|---|---|---|---|
| Architecture | 2 min silent | 10 min silent | Retry |
| Planning | 2 min | 10 min | Auto-restart once, then Retry |
| Gate rejects the plan | | 2 repairs | Visible error with Retry |
| Backend start | | 30 s per attempt | Banner |
| Pipe in use | | Respawn at 1, 2, 4 s | Banner |

**Architecture view.** An interactive React Flow canvas sits **beside the chat**. It is the default for Discover and "fills in live during planning" (`interactive-architecture.md:13-31`, `planning-and-crew.md` ~52-60).

### Actual (from the code)

- **Transport and spawn.** As designed: a named pipe, plus the plugin supervisor in `apps/opencode-plugin/src/server/harnessd/{supervisor,launch,spawn-guard,client}.ts`.
- **How the daemon is spawned.** A temporary `.ps1` runs `Start-Process node <dist/bootstrap/harnessd-main.js>`, which escapes OpenCode's job object. The daemon is **not bundled**.
- **Timeouts.** `launchTimeoutMs = 30_000` (`config.ts:112`) is applied separately to the busy-wait, the spawn deadline and the connect. The supervisor wraps each attempt in `attemptTimeoutMs = 120_000` (`supervisor.ts:118`). There are at most 4 auto attempts, then the "Press Retry" banner.
- **Architecture.** Persisted to state.db and published into the meta key `canvas_architecture_revision` (`daemon/src/canvas/session.ts:315-317`). It is pull-only, through the RPC `canvas.architecture.snapshot`, and only the renderer's Canvas embed reads it. That embed opens only through `/canvas` or the panel menu.

### Doc vs code contradictions

These come from the docs agent. Spot checks are marked ✓.

1. **The 30 s startup limit is not the enforced limit.** The banner says "30 s", but the supervisor attempt is 120 s ✓, and a warm launch measures about 38 s (handoff 14 §2.1). The doc presents a target as if it were a limit.
2. **The architecture canvas is described as beside the chat, the default view and live-filling.** In code it is a side panel that has to be opened by hand, has no live push, and is pull-only ✓.
3. **`[Cancel planning]` button.** There is no `plan.cancel` RPC.
4. **RPC names in `kernel-schema-and-protocol.md:89-100` are missing from the daemon:** `question.answer`, `batch.accept`, `graph.view`, `impact.preview`, `inbox.*`, `artifact.open`, `diag.export`. The code has `discovery.answer`, `discovery.acceptRecommended`, `canvas.intent.impact` and `diagnostics.bundle` instead.
5. **Transport.** `kernel-schema-and-protocol.md:73` describes Renderer ⇄ MessagePort ⇄ Electron utility-process client. In reality the plugin server inside the CLI service talks to the pipe directly. `desktop-app.md` describes the superseded `apps/desktop` shell, which is still in the repo and still started by `pnpm start`.
6. **Fork patch count.** The fork patch README documents F1 to F18; the code has F1 to F29. Handoff 00 says F1 to F22.
7. **Stale status statements.**
   - `README.md:5` still says "design phase, no code yet".
   - `VISION-TO-PRODUCT-PLAN.md` says the fused app does not exist.
   - `OWNER-TEST-CHECKLIST.md` marks the launch "VERIFIED" although 3 of 4 launches hit the time limit.
8. **Not every long step has a watchdog.** `time-limits.md` says "every long step has two limits", but spec_expansion and research have no watchdog ✓ (see BUG-016).
9. **Stale and conflicting process docs.**
   - `OFFICE-AND-COORDINATION.md` (236 KB) is a stale concatenation of about 20 docs.
   - `AGY-RECIPE.md` ("mandatory") contradicts `WAVE-PLAN.md` ("agy offload dropped").
10. **The root `plan.md` (Dec 9) is the marketing-website plan, not a system plan.**

---

## 3. Screenshot analysis

| # | What it shows | Visible error or state | Maps to |
|---|---|---|---|
| 1 | OpenCode's own **Context** tab for session "EF Harness project". Provider: EF Harness; model: EF Brain. | Total tokens **0**, cost **$0.00**, 12 messages | BUG-041 |
| 2 | Same tab, scrolled down. | Raw message list includes roles **`idle`** and **`synthetic`** | BUG-041 (SUSPECTED: the plugin injects non-standard parts) |
| 3 | Claude Code background tasks (the owner's agents A and D). | "cold prepare run…" running for 19m 22s | BUG-001 context (cold launch cost); not an app screen |
| 4 | Tinder-app prompt. | The reply: "I couldn't check what that change would do to the build, so nothing was applied." The header reads "EF · backend failed to start". The banner reads "The backend did not answer within 30 s…" | BUG-031, BUG-001/002 |
| 5 | A discovery session that reached "Readiness 41/41 … Generating architecture and plan…". The user then typed "continue". | Same "couldn't check" refusal; backend failed | BUG-031, BUG-032, BUG-001 |
| 6 | Settings → EF Harness → API key (deepseek). | "Last save: not saved: **[object Object]**" | BUG-043 (source already uses `errorText`, so a stale bundle was loaded) and BUG-013 |
| 7 | A fourth tab, same prompt. | "Working", and "Starting EF Harness..." in both the header and the footer | BUG-001/002 |
| 8 | A math formula, f(x)=x²(log\|x\|−1). | Unrelated to EF | — |
| 9 | "EF · ready". **Thinking** shows raw JSON rubric claims quoting turn-0001 = "Read docs/handoff/11-tests-finish-parallel.md…" and "Lanes L1–L7". | Cross-session transcript, and JSON leaking into Thinking | BUG-030, BUG-033 |
| 10 | Default Project with the EF Context panel: "Discovering · $0.02 of $10.00, Context 68% full". | Answers come from another conversation ("Coordinator plus 7 parallel lane agents…"). "Free and local?" is paired with "Throughput constraint…" | BUG-030, BUG-034 |
| 11 | "I wanna use next js…". Thinking 17 s shows raw `{"rubrics":…}`. | JSON in Thinking | BUG-033 |
| 12 | Thinking 23 s shows raw `{"proposals":…}` with `"question_text":null`. | JSON in Thinking; prompt and schema drift | BUG-033, BUG-035 |
| 13 | Question flow, "Readiness 68/80". | Works as intended | — |
| 14 | "Architecture · $0.05"; Updates: spec expansion and research complete; "Context **98%** full". | The context meter value is not trustworthy | BUG-040 |
| 15 | "Planning · $0.24"; "architecture complete". | **No architecture view anywhere** | BUG-020/021/022 |
| 16 | "planning failed" and "Planning stopped at planning: Planning is taking longer than expected" ($1.80). | False stall at 34 min | BUG-010, BUG-014 |
| 17 | Header has **regressed to "Discovering · $1.95"**. "Planning stopped at planning: Tasks lack a requirement: auth-session-cookie…". | Gate failure; phase regression | BUG-011, BUG-015 |
| 18 | Zoom of screenshot 17. | Same | BUG-011 |
| 19 | The owner's Sonnet agent prompt ("fix all launch/connect issues") and a listing of `electron-vite dev` PIDs. | Context only | BUG-001 |
| 20 | Default Project split with the Context tab; the header is back to "**Starting EF Harness…**" after it had been ready. | Connection dropped mid-session | BUG-004, BUG-040 |

---

## 4. User-flow trace (the steps marked ❌ are failing)

| Step | Files and functions | Should happen | What actually happens (evidence) |
|---|---|---|---|
| ❌ 1. Launch to backend ready | `scripts/bin/ef.mjs` `startHarnessd` (~833); `opencode-plugin/src/server/harnessd/supervisor.ts`, `launch.ts`, `spawn-guard.ts`; `daemon/src/bootstrap/harnessd-main.ts`, `daemon-server.ts startUnguarded` | One daemon, ready in 30 s or less | Import alone takes 8 to 27 s (process start 1796897040361 to lock step at …067410). The spawn guard times out, releases the lock, and respawns. Eight `PipeInUseError` fatals. `supervisor.failed attempt:5 autoRetry:false` leads to the banner (BUG-001 to 003) |
| ❌ 1b. Electron starts the OpenCode service | fork `packages/desktop` main, `packages/client/src/service-probe.ts` | Service ready in seconds | Took **115 s** (`main.log` 20:10:54 to 20:12:49). The earlier run crashed in `connectableURL` (stale build) (BUG-005) |
| ❌ 2. Plugin to daemon connection | `packages/ipc/src/transport/named-pipe-client.ts:349-358` | Survives brief load spikes | One `session.ping` timeout (15 s) destroys the socket. `brain.turn_failed "connection closed"` and the header reads "Starting…" (BUG-004) |
| ❌ 3. User prompt to EF | `opencode-plugin/src/server/brain-model.ts`, `turn.ts:160-171`, `steering-preview-flow.ts:72-85` | Message reaches `chat.send` for this session's project | The steering gate runs first, before `ensureOpen`. If the daemon is down, the message is dropped and the refusal is cached (BUG-031/032). The project is keyed per folder, so all sessions share the transcript (BUG-030) |
| ⚠️ 4. Discovery | `daemon/src/discovery/*`, `opencode-plugin/src/server/thought-gate.ts` | Clean questions | Raw JSON in Thinking (BUG-033); Q&A mismatch (BUG-034); schema drift rejections (BUG-035) |
| ✅ 5. Spec, research, architecture | `pipeline-orchestrator-execute.ts` | Completes | Completed: spec 15 s, research 29 s, architecture 279 s (logs). The narrative fell back to templates (BUG-022) |
| ❌ 6. Architecture to UI | `architecture-stage.ts:364-388` → `canvas/session.ts:315` → `opencode-plugin/src/server/progress.ts:27-29` | Architecture visible | Only the text "architecture complete" appears. Canvas is never opened; no Mermaid rendering (BUG-020/021) |
| ❌ 7. Planning | `pipeline-orchestrator-execute.ts:498-600`, `planning-stage-run.ts`, `planning-feature-model.ts`, `packages/planner/.../traceability-sql-gate.ts` | Plan within the limits | Dec 9: false stall at 34 min, then gate failure. Dec 10 (working tree): completed in 482 s (BUG-010 to 016) |
| ⚠️ 8. Failure and Retry | `pipeline-orchestrator-reopen.ts:176`, `opencode-plugin/src/server/rpc-handlers.ts:45` | Shows "Planning stopped", resumes from checkpoints | Phase is set to `discovering`, so the header shows "Discovering". Checkpoints are reused (Retry cost about $0.15) (BUG-015) |
| ⚠️ 9. Reload / reconnect | `supervisor.ensureReady`, swarm rehydrate | Fast resume | Rehydrates 2,215 events on open. The context-fill page exceeds the frame cap (BUG-040) |

---

## 5. Bug register

Paths are relative to `ef-harness/` unless they start with `ef-harness-app/`.

### A. Launch, connect, crash

### BUG-001: The spawn lock is released while the spawned daemon is still importing, so every retry or tab spawns another daemon
**Severity:** Blocker
**Confidence:** CONFIRMED
**Symptoms:** backend-connect, slow-connect, crash

**Location:** `apps/opencode-plugin/src/server/harnessd/spawn-guard.ts:128-158`; `config.ts:112`

**Evidence:**
```ts
    const fatal = deps.readFatal(spawnedAt - 2_000);
    throw new Error(`harnessd did not become ready within ${deps.launchTimeoutMs} ms...`);
  } finally {
    lock?.release();
  }
```
The logs back this up:
- `plugin.jsonl` shows `launch.spawn` four times within about 160 s (…798950, …860768, …861593, …923508).
- `harnessd.jsonl` has 8 `startup_failed PipeInUseError` entries, each with `readyPidAlive:true, lockPid:57100`.

**Root cause:** The deadline is 30 s, but the daemon needs 8 to 27 s just to import (BUG-003). On timeout the `finally` releases the lock, even though the spawned pid is alive and booting. The supervisor retries 2 s later, or another tab takes the lock, finds nothing answering, and spawns again. Each extra node process uses about 340 MB RSS and the same disk, which slows the first one even more.

**Impact:**
- The "did not answer within 30 s" banner.
- Crash-loop entries.
- Several node processes running at once.

**Fix:** In `startAndAwaitDaemon`:
1. Record the spawned pid and spawn time in the lock body.
2. On deadline, do **not** release the lock while that pid is alive and less than 90 s old. Keep waiting, or hand the lock to the pid the way `ef.mjs` already does.
3. Split the timeouts: a new `EF_PLUGIN_BOOT_TIMEOUT_MS` (default `90_000`) for boot, and keep `launchTimeoutMs = 30_000` for connect only.
```ts
// before
} finally { lock?.release(); }
// after
} finally {
  if (!(spawnedPid && isAlive(spawnedPid) && deps.now() - spawnedAt < BOOT_GRACE_MS)) lock?.release();
  else lock?.handTo(spawnedPid, spawnedAt); // same shape ef.mjs writes
}
```

**How to verify:** Cold daemon, then open 4 tabs. `plugin.jsonl` should show exactly one `launch.spawn`, and `harnessd-fatal.log` should show no PipeInUse lines.

**Depends on / blocks:** blocks BUG-002 and BUG-006.

### BUG-002: On "pipe in use", the guard spawns another daemon, and a busy pipe counts as free
**Severity:** Blocker
**Confidence:** CONFIRMED for the respawn; LIKELY for the busy-pipe case
**Symptoms:** backend-connect, crash

**Location:** `spawn-guard.ts:136-147`; `launch.ts:40-57` (`pipeAccepts`)

**Evidence:**
```ts
if (isPipeInUse(fatal.message) && attempt < delays.length) { ... await deps.sleep(delay);
  const again = await ready(); if (again) return again;
  spawnedAt = deps.now(); await deps.spawn(); continue; }
```
```ts
socket.once("error", () => done(false));   // any error, including EBUSY/ERROR_PIPE_BUSY, means "free"
```

**Root cause:** A PipeInUse fatal proves a live owner holds the pipe, yet the response is to spawn again. `pipeAccepts` also maps every connect error to "not taken". On Windows, a pipe whose holder has no free instance returns `ERROR_PIPE_BUSY` (libuv `EBUSY`), so a busy live daemon looks like "no daemon".

**Impact:** The PipeInUse crash loop in `harnessd-fatal.log` (26 lines).

**Fix:**
1. On PipeInUse, never call `deps.spawn()`. Switch to *join* mode and poll `ready()` until the boot deadline.
2. In `pipeAccepts`, treat `err.code` in `["EBUSY","EPIPE","EACCES"]` as `done(true)`. Only `ENOENT` means free.
3. Before any spawn, check that the pids in `daemon.lock` and `harnessd.ready.json` are alive.

**How to verify:** A unit test where a fatal with PipeInUse yields zero extra spawns. A manual run with a daemon held busy shows no new `launch.spawn`.

**Depends on / blocks:** goes with BUG-001.

### BUG-003: The daemon is unbundled, so the cold import (8 to 27 s) uses up the start budget
**Severity:** High
**Confidence:** CONFIRMED
**Symptoms:** slow-connect

**Location:** `opencode-plugin/src/server/harnessd/launch.ts` (spawns `node apps/daemon/dist/bootstrap/harnessd-main.js`); `daemon-server.ts startUnguarded`

**Evidence:**
- The `uptime` at the first statement after import (`acquireLock`) in PipeInUse fatals is 7.8 to 20.8 s.
- `daemon.lock` processStartTime 1796897040361, and "removed ready file" (right after `acquireLock`) at …067410. That is 27 s. `harnessd listening` follows 1.45 s later.

**Root cause:** About 200 daemon `dist` files plus 23 `@ef-harness/*` packages load as separate ESM modules from a path with spaces, under Defender scanning, while Electron, bun and other daemons compete for disk.

**Fix:**
1. Bundle `harnessd-main` into one file (esbuild: `--bundle --platform=node --format=esm --external:better-sqlite3 --external:node:*`), and point `DAEMON_ENTRY_REL` / `findDaemonEntry` at it.
2. As an interim step, set `NODE_COMPILE_CACHE=<profile>/cache/v8` in the daemon env, in both `launch.ts` and `ef.mjs childEnv`.

**How to verify:** Time from process start to "harnessd listening" drops below 5 s.

### BUG-004: A single missed heartbeat tears down the connection and fails all in-flight RPCs
**Severity:** High
**Confidence:** CONFIRMED
**Symptoms:** slow-connect, plan-stall (UI goes from "ready" to "Starting EF Harness…")

**Location:** `packages/ipc/src/transport/named-pipe-client.ts:349-358`; `opencode-plugin/src/server/harnessd/client.ts:66-70` (`requestTimeoutMs: 15_000`)

**Evidence:**
```ts
this.heartbeat = setInterval(() => {
  this.request("session.ping", {}).then(() => undefined).catch(() => { this.socket?.destroy(); });
}, this.heartbeatMs);
```
In the log, `supervisor.ready` was at …723485. The first ping (30 s) plus the 15 s timeout gives …768485. `supervisor.attempt 2` is at …768489, and `brain.turn_failed "connection closed"` at …768493. That is a 4 ms match.

**Root cause:** The daemon event loop is blocked for more than 15 s by synchronous work (BUG-007). One ping miss then destroys the socket.

**Fix:** Count consecutive misses (`heartbeatMisses` default 3, `heartbeatTimeoutMs` default 20 000). Destroy only after N misses, and never reject unrelated in-flight requests because of a ping timeout.

**How to verify:** A test hook blocks the daemon loop for 20 s. The header stays "EF · ready".

### BUG-005: The Electron OpenCode service took 115 s to start, and an older build crashed in `connectableURL`
**Severity:** Medium
**Confidence:** CONFIRMED (logs); crash FIXED-IN-SOURCE
**Symptoms:** slow-connect, crash

**Location:**
- `ef-harness-app/packages/client/src/service-probe.ts:51-55`
- the desktop main process (`out/main/service-*.js`)

**Evidence:**
- `main.log`: `v2 CLI background service starting {reason:'missing'}` at 20:10:54.727, then `…ready` at 20:12:49.703.
- Earlier, at 19:35:25: `TypeError: Cannot read properties of undefined (reading 'includes') at connectableURL`.
- The source now has the guard `if (typeof raw !== "string") return ""` (F23).

**Root cause:** The first-run service registration was missing, so a cold CLI service start happened (the owner's agents are already looking at this). The crash came from a stale `out/` build that ran without the F23 guard.

**Fix:**
1. Make `ef` refuse to launch when `packages/desktop/out` is older than its sources. Compare mtimes, or reuse the source-hash cache `planPrebuiltCli` already uses.
2. Investigate the 115 s cold start separately (needs profiling).

**How to verify:** `main.log` shows "service ready" less than 10 s after "starting" on a warm run.

### BUG-006: The auto-retry cap (4 attempts) hands control to the user even though a daemon is alive and booting
**Severity:** Medium
**Confidence:** CONFIRMED
**Symptoms:** backend-connect

**Location:** `supervisor.ts` (`maxAutoAttempts`, `failures < maxAutoAttempts`)

**Evidence:** `supervisor.failed attempt:5 code:timeout autoRetry:false` at …089502, followed by the banner.

**Fix:** While the pid in `daemon.lock` or `harnessd.ready.json` is alive, keep retrying with backoff and do not cap. Cap only when it is dead. Raise the default to 8.

**Depends on / blocks:** depends on BUG-001.

### BUG-007: Synchronous child processes on the daemon event loop block heartbeats and RPCs
**Severity:** High
**Confidence:** CONFIRMED that the code blocks; LIKELY that it causes the wedge
**Symptoms:** slow-connect, plan-stall

**Location:**
- `apps/daemon/src/pipeline/planning-master-plan.ts:456-459`: `spawnSync("git", ["rev-parse","HEAD"], { cwd, encoding })` with **no timeout**.
- `bootstrap/daemon-server.ts:2709`: `spawnSync git diff`.
- `brownfield/brownfield-gate-input.ts:84`
- `execution/build-coordinator-final-audit.ts:147,157,253,353`

There are 49 `*Sync` child-process calls in daemon `src`.

**Evidence:**
- `rpc.models_failed "request connections.list timed out"` at …735483.
- The ping miss at …768 s, and no `harnessd stopped` entry for pid 57100.

**Fix:**
1. Replace calls on request or pipeline paths with `await execFileAsync(..., { timeout: 10_000 })`.
2. Add `perf_hooks.monitorEventLoopDelay` and log `loop.stall` when the delay exceeds 2 s.

**How to verify:** No `loop.stall` entries above 2 s during a planning run.

### BUG-008: `EF_HARNESS_PIPE` arrived with a missing backslash (`\.\pipe\efharness-dev-Ayush`)
**Severity:** Low
**Confidence:** SUSPECTED (the caller is unknown)
**Symptoms:** backend-connect

**Location:** The validator at `apps/daemon/src/bootstrap/paths.ts:33-38` correctly rejected it (`harnessd-fatal.log`).

**Root cause:** A caller passed the pipe through a shell layer that collapsed `\\` to `\`. This is likely a test or agent script, not `ef.mjs`, which builds the path with `\\\\.\\pipe\\`.

**Fix:** In `defaultPipePath`, normalise a single leading `\.\pipe\` to `\\.\pipe\` and log a warning. That is cheaper than a crash.

### B. Planning

### BUG-010: The planning watchdog did not see task-author progress, so it stalled falsely after 34 min
**Severity:** Blocker
**Confidence:** CONFIRMED
**Status:** FIXED-IN-TREE (uncommitted)
**Symptoms:** plan-stall

**Location:**
- `apps/daemon/src/pipeline/stage-watchdog.ts:9,16`
- `pipeline-orchestrator-execute.ts:503-526`

**Evidence:**
- Failure packet `failures/1796856068034-planning-planning-c6d11b.json`: `StageStalledError … stage-watchdog.js:63`.
- `pipeline.stage.failed planning durationMs 2036160`.
- `model call usage recorded` (taskAuthor) lines kept arriving until 23:41:07.

**Root cause:** Back then, only `onActivity` touched the watchdog. Task-author calls never did.

**Current code:**
```ts
watch.follow((listener) => self.modelGateway.onCallProgress?.(listener) ?? (() => undefined));
```
There is also one automatic `planning.stall_auto_retry`.

**Fix:** Already in the tree. **Commit it**, and add an orchestrator-level test (see the test plan).

**How to verify:** Run planning. The log shows no "taking longer" message while usage lines keep arriving.

### BUG-011: The traceability gate rejects leaf tasks with no requirement ids and multi-responsibility leaves, with no repair
**Severity:** Blocker
**Confidence:** CONFIRMED
**Status:** FIXED-IN-TREE (uncommitted)
**Symptoms:** plan-stall

**Location:**
- `packages/planner/src/graph-compiler/traceability-sql-gate.ts` (~134)
- `packages/planner/src/feature-plan/validate-plan.ts`
- `apps/daemon/src/pipeline/planning-gate-repair.ts:5,20`
- `planning-stage-run.ts:499-506`
- `pipeline-orchestrator-execute.ts:589`

**Evidence:** Failure packet `1796857343596-…json`: "Tasks lack a requirement: auth-session-cookie, auth-session-route, auth-signout-all-route, auth-user-repository, auth-verify-route. Leaf task auth-firebase-admin declares 5 responsibilities…".

**Root cause:** `validateFeaturePlan` only requires that every requirement has *some* owner. It never requires every leaf to have one or more requirement ids, so the LLM's wiring leaves came through with `requirement_ids: []`.

**Current fixes:**
- `repairRequirementLinks`
- `leafResponsibilities`
- `MAX_GATE_REPAIR_ATTEMPTS = 2`

The log shows `planning.requirement_links.repaired` at 09:44, and planning then completed.

**Remaining gap:** The repair links all 5 orphans to the same group, which over-claims coverage. Add the rule to the validator so the model fixes it in its own repair turn:
```ts
if (leaf.requirementIds.length === 0) throw new FeaturePlanError("invalid_model_output", `Leaf ${leaf.id} implements no requirement`);
```

### BUG-012: Failed feature-planner and oracle-author calls silently become template plans, and the checkpoint saves them as completed
**Severity:** High
**Confidence:** CONFIRMED
**Status:** OPEN
**Symptoms:** plan-stall (quality), hidden failures

**Location:**
- `apps/daemon/src/pipeline/planning-feature-model.ts:197, 229, 270, 275` (`recordFallback`)
- checkpointing via `input.onFeatureCompleted` in `planning-stage-run.ts` (~443)

**Evidence:**
- Failure packets `…-planning-oracle-author-1-0b00ff.json`: `errorCode:"schema_fallback"`, "Could not read your saved provider key: Windows DPAPI bridge did not start."
- `…-bfaa0e.json`: `"fetch failed"`.
- The code path is `} catch (error) { return recordFallback(formatFeaturePlanError(error), ...`.

**Root cause:** Any thrown error (a credential failure, a network drop, an abort) becomes a deterministic template plan. Unlike the task author (`withNetworkRetry`), these two roles have no network retry. Because the result is checkpointed, Retry never asks the model again.

**Fix (step by step):**
1. In `planning-feature-model.ts`, add a classifier at the top of every `catch` that currently calls `recordFallback`:
   ```ts
   function mustRethrow(error: unknown, signal?: AbortSignal): boolean {
     if (signal?.aborted) return true;                          // stall / cancel: let the run die, don't template it
     if (error instanceof SavedProviderKeyUnavailableError) return true; // credential problem: user must fix
     return isTransientNetworkError(error);                     // "fetch failed", "terminated", ECONNRESET…
   }
   // in each catch:
   } catch (error) {
     if (mustRethrow(error, self.planningAbort?.signal)) throw error;
     return recordFallback(formatFeaturePlanError(error), …);
   }
   ```
2. Wrap the feature-planner and oracle-author `session.ask(...)` calls in the same `withNetworkRetry(fn, { signal })` the task author uses (delays `[2000, 6000, 12000]` from `network-retry.ts`).
3. Track fallback per feature: `recordFallback` sets `featureFallback.add(featureId)`. In `planning-stage-run.ts`, skip `input.onFeatureCompleted(featureId, data)` when `featureFallback.has(featureId)`, so Retry re-plans that feature.
4. Add config `planning.allowDeterministicFallback` (default `true` for schema errors only, never for credential, network or abort errors).

**How to verify:**
- A unit test stubs the transport to throw `fetch failed` once. The feature succeeds on the retry and the checkpoint has no fallback plan.
- A second test throws `SavedProviderKeyUnavailableError`. The stage fails visibly with "Add/repair your key".

**Depends on / blocks:** BUG-013.

### BUG-013: The DPAPI key bridge (PowerShell) times out after 20 s under load, and the failure can stick
**Severity:** High
**Confidence:** CONFIRMED (timeout and log); LIKELY (sticky)
**Status:** OPEN
**Symptoms:** plan-stall, settings key save fails

**Location:** `packages/governor/src/vault/dpapi-store.ts:356` (`if (this.ready) return this.ready;`), `:401-404` (20 s timer rejects); the reset only happens at `:313-314`

**Evidence:**
- `failures/1796854509518-…json`: `SavedProviderKeyUnavailableError … Windows DPAPI bridge did not start`.
- Under load, several node daemons, Electron and bun are all running, and a `powershell.exe` cold start can take more than 20 s.

**Root cause:**
- The bridge is a long-lived `powershell.exe` child that must print `{"ready":true}` within 20 s.
- On timeout the rejected promise stays in `this.ready`. As long as the child has not exited (it is still booting), every later call returns the same rejected promise, so every key read fails.

**Fix:**
```ts
// dpapi-store.ts, in the ready timer
const timer = setTimeout(() => {
  const err = new VaultError("dpapi_bridge", "Windows DPAPI bridge did not start.");
  this.ready = null;                 // NEW: allow a fresh attempt next call
  this.child?.kill();                // NEW: don't keep a half-started bridge
  this.child = null;
  reject(err);
}, BRIDGE_START_MS);                 // NEW const, default 45_000 (was 20_000)
```
- Also start the bridge **once at daemon boot**, after `listen` and off the critical path, so the first planning call does not pay the PowerShell cold start.
- Retry one key read once after a bridge restart before surfacing `SavedProviderKeyUnavailableError`.

**How to verify:** Simulate a slow bridge (a test seam that delays "ready" by 25 s). The first call fails, and the second call succeeds after restart.

### BUG-014: A stalled planning run is not really cancelled, so a zombie run keeps spending money and writing
**Severity:** Medium
**Confidence:** CONFIRMED (log shows activity after the failure); LIKELY (mechanism)
**Status:** partly addressed in the tree
**Symptoms:** cost growth, possible checkpoint corruption

**Location:**
- `planning-stage.ts` (`planningAbort`, `cancel()`)
- `planning-stage-run.ts:389-390` (`self.planningAbort = batchAbort` per batch)
- `planning-feature-model.ts:542,558` (the signal is read at call time)
- `pipeline-orchestrator-execute.ts:515-526` (auto-retry runs `planOnce()` again on the same `PlanningStage`)

**Evidence:**
- `planning.task_author.fallback` at …076606 (23:41:16) and …325939 (23:45:25), both **after** `pipeline.stage.failed` at …068041 (23:41:08).
- The stage-watchdog comment says outright: "The stage's own promise is not cancelled".

**Root cause:** There is one mutable controller field, replaced per batch. After a stall plus a retry, the old run's later calls pick up the *new* signal and are never aborted. Both runs then write the same checkpoint file (read-modify-write in `checkpoint-store.ts patchStage`).

**Fix:**
1. Give each `run()` its own controller and pass it down explicitly instead of reading `self.planningAbort` at call time:
   ```ts
   async run(input) {
     const abort = new AbortController();
     this.planningAbort = abort;            // only for cancel()
     const signal = abort.signal;           // capture; pass `signal` into every model port / authorTaskDetails
     ...
     if (signal.aborted) return abortedResult();   // before gate, persist, exportPlanViews
   }
   ```
2. In `guardPlanning` (`pipeline-orchestrator-execute.ts`), after a `StageStalledError`, call `cancelPlanning()`, **await** the abandoned `planOnce()` promise with a short cap (`Promise.race([old, sleep(5_000)])`), and only then start the retry.
3. Serialise checkpoint writes per work item with an in-process mutex in `checkpoint-store.ts`.

**How to verify:** A test stalls run 1 and starts run 2. Run 1 must make zero model calls after cancel, and the checkpoint must contain only run 2 data.

### BUG-015: A planning failure sets the phase back to `discovering`, so the header shows "Discovering"
**Severity:** Medium
**Confidence:** CONFIRMED
**Status:** OPEN
**Symptoms:** user confusion (screenshot 17)

**Location:**
- `apps/daemon/src/pipeline/pipeline-orchestrator-reopen.ts:176` (`self.setPhaseSafe("discovering")` in `failPipeline`)
- the gate checks in `pipeline-orchestrator.ts:206, 255` (auto-trigger and `runIfReady` accept only `discovering` or `spec_expansion`)
- the plugin's in-memory override at `opencode-plugin/src/server/rpc-handlers.ts:45-46` is lost on restart

**Root cause:** The phase doubles as the "may the pipeline run again" flag. A timeout is not a discovery gap, and `stops-undo-and-reentry.md` says limits pause rather than fail.

**Fix:**
1. Add a phase `"stopped"` (or `"planning_failed"`) to the phase union in `project/project-runtime.ts`.
2. In `failPipeline`, use `self.setPhaseSafe(isReopen ? "discovering" : "stopped")`.
3. Accept `"stopped"` in the two gate checks (`pipeline-orchestrator.ts:206, 255`) so Retry and `runIfReady` still work.
4. In the plugin, derive "Planning stopped" from `plan.snapshot.status === "rejected"` (persisted) instead of only live `pipeline.failed` events.

**How to verify:** Fail planning, restart the plugin. The header still says "Planning stopped · Retry".

### BUG-016: There is no watchdog on spec_expansion and research
**Severity:** Medium
**Confidence:** CONFIRMED
**Status:** OPEN
**Symptoms:** plan-stall (possible permanent hang)

**Location:** `pipeline-orchestrator-execute.ts:~109-121` (`specStage.run` awaited bare), `~190-213` (`researchStage.run`). Only architecture (`:292`) and planning (`:503`) are guarded.

**Fix:** Mirror the architecture guard:
```ts
const specWatch = new StageWatchdog({ stage: "spec_expansion", stallMs: self.stageStallMs, ...stageLimitHooks(self, projectId, workItemId, "spec_expansion") });
specWatch.follow((l) => self.modelGateway.onCallProgress?.(l) ?? (() => undefined));
const specResult = await specWatch.guard(specStage.run(...));
```
Do the same for research.

**How to verify:** A stub stage that never resolves fails after `stageStallMs` with Retry.

### BUG-017: Planning cost and time come from a 4-wide, high-reasoning task author with stacked retries
**Severity:** Medium
**Confidence:** CONFIRMED (design)
**Status:** OPEN
**Symptoms:** slow planning ($1.56 in run 1, about 70 task-author calls)

**Location:**
- `planning-stage-run.ts:510-515` (parallelism `min(providerSlots, hardwareSlots)` = 4)
- `planning-stage-support.ts:91` (`DEFAULT_PLANNING_DEADLINE_MS = 1_800_000`)
- the gateway retries `[2000, 5000]` multiplied by `withNetworkRetry` `[2s, 6s, 12s]`

**Fix:**
- Raise task-author parallelism to the provider limit (config `planningParallelism.providerSlots`, default 6).
- Set `reasoningEffort: "low"` for the taskAuthor role in the role-model defaults.
- Cap combined retries per call at 3.
- Make the planning deadline adaptive: `max(30 min, tasks × 45 s)`.

**How to verify:** The 70-task project plans in less than 6 min and for less than $1.

### BUG-018: The checkpoint hash includes every user chat turn, so any message after a failure wipes completed planning
**Severity:** Medium
**Confidence:** LIKELY
**Status:** OPEN
**Symptoms:** cost (Retry repays everything)

**Location:**
- `pipeline-orchestrator.ts:562-572` (`computeDecisionsHash(..., listTurns().filter(role==="user"))`, then `clearCheckpoint(...)`)
- `resume/checkpoint-store.ts:112-133`

**Fix:** Hash only settled decision nodes (criterion id, value, status), not raw turns. Or, once discovery is complete, ignore turns that do not change a decision.

**How to verify:** Fail planning, type "hello", press Retry. The log shows `planning.feature.resumed_from_checkpoint` for every feature.

### C. Architecture not showing

### BUG-020: The architecture is never surfaced: the chat milestone is text only and the Canvas panel is never opened
**Severity:** Blocker (for the owner's expectation)
**Confidence:** CONFIRMED
**Status:** OPEN
**Symptoms:** arch-not-showing

**Location:**
- `apps/opencode-plugin/src/server/progress.ts:27-29`
- `opencode-plugin/src/server/live-progress.ts:86-89`
- `apps/daemon/src/pipeline/architecture-stage.ts:364-388`
- `apps/daemon/src/canvas/session.ts:315-317`

**Evidence:**
```ts
if (payload.status === "complete" && stage !== "discovery") {
  return { key: `stage:${stage}:complete`, type, text: `${label(stage)} complete` };
}
```
`publishArchitectureRevision` only does `this.state.setMeta(META_CANVAS_ARCH_REVISION, JSON.stringify(revision))`. It emits no event. `emitOpenPanel` is only called from `/canvas` and the `openPanel` RPC.

**Root cause:** No delivery path exists from "architecture accepted" to anything visible. The docs promise a canvas beside the chat that fills in live.

**Fix (in this order):**
1. **Milestone text.** In `progress.ts` `milestoneFor`, special-case the architecture stage:
   ```ts
   if (payload.status === "complete" && stage === "architecture") {
     const n = typeof payload.nodeCount === "number" ? ` (${payload.nodeCount} components)` : "";
     return { key: "stage:architecture:complete", type, text: `Architecture ready${n}. Opening it in the Canvas panel — or type /canvas.` };
   }
   ```
2. **Event payload.** In `pipeline-orchestrator-execute.ts`, where `pipeline.stage {stage:"architecture", status:"complete"}` is emitted, add `revisionId`, `nodeCount`, `edgeCount` from the `ArchitectureStage` result.
3. **Auto-open once per run.** In the plugin server where events are consumed (the ProgressFeed in `progress.ts` ~109, or `server/index.ts`), add:
   ```ts
   if (e.type === "pipeline.stage" && p.stage === "architecture" && p.status === "complete" && !openedFor.has(p.workItemId)) {
     openedFor.add(p.workItemId); void ports.emitOpenPanel("canvas");
   }
   ```
4. **Push refresh.** After `publishArchitectureRevision` in `architecture-stage.ts:365`, emit `{ type: "canvas.architecture.published", payload: { projectId, revisionId } }`. In the renderer (`apps/renderer/src/app/live-surfaces.ts:113`), re-dispatch `canvas.architecture.snapshot` on that event and on `pipeline.stage` architecture complete (this also fixes BUG-023).

**How to verify:** Run to architecture complete. The Canvas panel opens by itself and shows nodes and edges, and the chat line names `/canvas`.

### BUG-021: No Mermaid renderer exists, so diagrams are stored as raw text nodes
**Severity:** High
**Confidence:** CONFIRMED
**Status:** OPEN
**Symptoms:** arch-not-showing

**Location:**
- No `mermaid` dependency in any `apps/*/package.json` or `packages/*/package.json`. There is only a vendored *parser*, `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`.
- `packages/planner/src/system-arch/persist-skeleton.ts:252-258` stores `diagram.source` as node text with `arch_role: "diagram"`.
- `apps/renderer/src/app/plan-surface.ts:106` lists `.mmd` file names only.

**Fix:**
1. `pnpm -C apps/renderer add mermaid dompurify`.
2. New component `apps/renderer/src/canvas/MermaidView.tsx`:
   ```tsx
   import mermaid from "mermaid"; import DOMPurify from "dompurify";
   mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "dark" });
   export function MermaidView({ id, source }: { id: string; source: string }) {
     const [svg, setSvg] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null);
     useEffect(() => { let live = true;
       mermaid.render(`m-${id.replace(/[^\w-]/g, "_")}-${Date.now()}`, source)
         .then(({ svg }) => live && setSvg(DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true } })))
         .catch((e) => live && setErr(String(e?.message ?? e)));
       return () => { live = false; }; }, [id, source]);
     if (err) return <pre className="mermaid-fallback">{source}</pre>;   // never crash the canvas
     return svg ? <div dangerouslySetInnerHTML={{ __html: svg }} /> : <div>Rendering…</div>;
   }
   ```
3. In the canvas node renderer, when `node.fields.arch_role === "diagram"`, render `<MermaidView id={node.id} source={node.text} />` in the node detail pane or a "Diagrams" tab instead of raw text.

**How to verify:**
- The context and data-flow diagrams appear as SVG.
- Bad source shows the fallback `<pre>` with no console exception.
- A label `<img src=x onerror=alert(1)>` does not execute.

### BUG-022: In dev, every architecture narrative section falls back to a template because the volatile-text guard throws on an epoch number
**Severity:** High
**Confidence:** CONFIRMED
**Status:** OPEN
**Symptoms:** arch-not-showing (empty or boilerplate architecture prose); dev and prod behave differently

**Location:**
- `apps/daemon/src/models/prompt-layout.ts:180-186` (`assertStable`, skipped only when `NODE_ENV === "production"`)
- `prompt-serialize.ts:16-31` (pattern `(?<!\d)\d{13}(?!\d)`)
- `architecture-stage.ts:457-458` (`snapshot: shared`)
- the fallback log at `:501`

**Evidence:** `harnessd.jsonl` 1796854030918 to …948 has 8 lines of `architecture.narrative.fallback`, covering overview, 3 flows, auth-security, data-model, api and payments. Each has `reason: "Volatile text (13-digit epoch number) in stable prompt part: snapshot"`.

**Root cause:**
- The narrative "facts" snapshot contains a millisecond timestamp, a 13-digit number (for example a `publishedAt` or `createdAt` field in node `fields`).
- In non-production builds, `layoutToTurn` throws before any model call, and `writeNarrative` catches it and writes a template.
- Production skips the check, so this behaviour only appears in dev, where the owner tests.

**Fix:**
1. Strip time fields before building the snapshot. In `planNarrativeFacts` input (`architecture-stage.ts` ~434-446), map `fields` through:
   ```ts
   const STABLE_DROP = /(^|_)(at|ts|time|timestamp|created|updated|published)(_|$)|At$/i;
   const stableFields = (f: Record<string, unknown>) =>
     Object.fromEntries(Object.entries(f).filter(([k, v]) => !(STABLE_DROP.test(k) && typeof v === "number")));
   ```
2. Make `assertStable` behave the same in every environment: in dev, **log** `prompt.volatile_text` (warn) and move the offending part to the volatile zone instead of throwing. A cache-hit optimisation must never block a feature.
3. Add a regression test: a narrative with a node field `createdAt: 1796854030918` still calls the model (stub) and produces non-template text.

**How to verify:** No `architecture.narrative.fallback` lines after an architecture run in dev, and `doc:*` nodes contain model prose.

### BUG-023: The Canvas does not refresh when a revision is published (pull-only)
**Severity:** Medium
**Confidence:** SUSPECTED

**Location:** `apps/renderer/src/app/live-surfaces.ts:113` (snapshot fetched on mount only)

**Fix:** Covered by BUG-020 step 4.

### BUG-024: Mermaid label quoting covers only `[...]` labels that contain parentheses
**Severity:** Low
**Confidence:** CONFIRMED

**Location:** `packages/planner/src/system-arch/mermaid-syntax.ts:30-35`

**Root cause:** Labels with `;`, `#`, `{}`, `<>`, `|…|` edge text, and unsanitised LLM node ids can fail the strict parse, which leads to repair loops or `synthesis_schema_invalid`.

**Fix:**
- Quote every `[...]`, `(...)` and `{...}` label as `id["…"]`, escaping `"` as `#quot;`.
- Replace `<` and `>` with `#lt;` and `#gt;`.
- Sanitise node ids to `/[A-Za-z][\w-]*/`.

**How to verify:** Unit tests in `packages/planner/tests/system-arch/mermaid-syntax.system.test.ts` for `A[Foo; Bar]`, `B[x {y}]` and `C[a <b>]`.

### D. Chat, discovery and data correctness

### BUG-030: All OpenCode sessions in one folder share one EF project and one discovery transcript, so data leaks across sessions
**Severity:** Blocker
**Confidence:** CONFIRMED (mechanism, and screenshots 9 and 10 show text from another conversation)
**Status:** OPEN
**Symptoms:** wrong answers, wrong plan

**Location:**
- `apps/opencode-plugin/src/server/project-map.ts:29-36`, whose doc comment says "One OpenCode project directory is one EF project"
- `project-map.ts:119-131, 185-205`
- daemon: `discovery-controller-batch-flow.ts:45, 296` (`runtime.discovery.repo.listTurns()` with no session filter)
- `discovery-controller-actions.ts:138` (`turn-NNNN` numbered per project)

**Evidence:**
- The Tinder-app session's Thinking quoted turn-0001 "Read docs/handoff/11-tests-finish-parallel.md…".
- The Q&A panel shows "Coordinator plus 7 parallel lane agents (L1–L7)".
- All sessions were in OpenCode's "Default Project" folder.

**Root cause:**
- The EF project key is the workspace folder.
- The `turns` table has no session or thread column.
- `workItemFor(sessionID)` is never populated by any caller.

As a result, every new chat in the same folder appends to, and is reviewed against, the whole history of every earlier chat.

**Fix:** Two options; option (b) is recommended.
- **(a) Quick, isolating.** Key `ProjectMap` by `sessionID`. In `open()`, use a per-session workspace `<dir>/.ef/sessions/<sessionID>`, because the daemon keys projects by `workspaceDir`. Cheap, but it fragments one real project across chats.
- **(b) Proper.**
  1. Add `thread_id TEXT` to the discovery `turns` table (migration in `packages/db`).
  2. Write it from the OpenCode `sessionID` (the plugin already sends it in `chat.send`).
  3. Filter `listTurns({ threadId })` in opening review, rubric and batch flows.
  4. When a session starts a **new** opening prompt in a folder whose project already finished discovery, ask: "Continue the existing project, or start a new one?". That is a new project row with the same folder in a subdirectory.

**How to verify:** Two sessions in one folder with different first prompts. The second session's Thinking quotes only its own prompt, and its first turn is `turn-0001`.

### BUG-031: The steering-preview gate runs on every message and fails closed, so first prompts are dropped when the backend is down
**Severity:** High
**Confidence:** CONFIRMED
**Status:** OPEN
**Symptoms:** backend-connect (user-visible), lost input (screenshots 4 and 5)

**Location:**
- `apps/opencode-plugin/src/server/steering-preview-flow.ts:72-85`
- `turn.ts:164-171` (the gate runs before `projects.ensureOpen`)

**Evidence:**
```ts
// Fail closed: when the preview cannot say what the change would do … nothing is sent to the build.
if (!preview) return { text: CANNOT_CHECK_TEXT };
```

**Root cause:** The gate exists to protect a running **build** from unreviewed steering. It runs for every text message, including a first prompt and "continue", when no build exists. Any preview failure, including "daemon unreachable", drops the message.

**Fix:**
```ts
// steering-preview-flow.ts gate()
const status = await this.host.client.call("build.status", {}, { timeoutMs: 3_000 }).catch(() => null);
if (!status || status.running !== true) return null;          // no build → nothing to protect → let chat.send handle it
let preview = null;
try { preview = readSteeringPreview(await this.host.client.call("chat.preview", { text: trimmed }, { timeoutMs: 15_000 })); }
catch (e) { this.host.log("steering.preview_failed", { message: String(e) }); }
if (!preview) return { text: CANNOT_CHECK_TEXT, transient: true };   // fail closed ONLY while a build runs
```
If no `build.status` RPC exists, use the phase from `snapshot.get` (`phase === "building"`). Also move `await this.projects.ensureOpen(sessionID, workItemId)` **above** the gate in `turn.ts`, so `chat.preview` is project-scoped (see BUG-033b).

**How to verify:** Stop harnessd and send a first prompt. You should see a connection error from `chat.send` with Retry, not "couldn't check". With a build running, the gate still works.

### BUG-032: A gate refusal is cached by opId, so OpenCode's retry of the same message gets the same refusal
**Severity:** Medium
**Confidence:** CONFIRMED (mechanism)
**Status:** OPEN

**Location:**
- `apps/opencode-plugin/src/server/turn.ts:124-140` (`once()` caches every outcome)
- `brain-model.ts:71-73` (opId = hash(sessionID, messageCount, text))

**Fix:** In `once()`, skip `this.cache.set(key, outcome)` when `outcome.transient === true`. Mark the gate-failure and connection-failure outcomes as transient.

**How to verify:** A unit test fails the gate first, then recovers the daemon. The same opId reaches `chat.send`.

### BUG-033: Raw model JSON leaks into the "Thinking" block
**Severity:** High
**Confidence:** CONFIRMED (gate code; the daemon never sets the flag); LIKELY (exact leak path)
**Status:** OPEN
**Symptoms:** screenshots 9, 11, 12

**Location:**
- `apps/opencode-plugin/src/server/thought-gate.ts:27-43`
- daemon emitter `apps/daemon/src/models/model-gateway.ts` (~1307-1326, 1459-1464)
- status prefixes in `discovery-controller.ts` ("Reviewing your requirements", "Checking related")

**Evidence:**
```ts
if (delta.kind === "reasoning") return true;                       // reasoning bypasses the gate entirely
if (payload.structured === true || payload.json === true) { … }    // the daemon never sets either flag (grep: none)
verdict = startsStructured(first) ? "structured" : "plain";        // first-chunk sniff, cached per callId
```

**Root cause:** The plugin guesses from the first chunk. A prose preface such as "Reviewing your requirements" makes the guess "plain". A retry that reuses the `callId` inherits the verdict. Reasoning deltas are never checked.

**Fix:**
1. Daemon, in both `model.thinking.delta` emit sites in `model-gateway.ts`:
   ```ts
   payload: { …, callId, attempt, structured: input.expectJson === true || input.jsonSchema !== undefined }
   ```
   For structured calls, **do not emit output-text deltas at all**. Emit only the activity header.
2. Plugin `thought-gate.ts`: key verdicts by `${callId}:${attempt}`. Trust `payload.structured` before sniffing. Also sniff `reasoning` deltas whose trimmed text starts with `{"` or `[{`.
3. Move the "Reviewing your requirements / Checking related" headers to `discovery.activity` status lines (not Thinking text).

**How to verify:** Run the opening review. Thinking shows only the header lines. Add a gate unit test with two attempts under one callId.

### BUG-033b: `chat.preview` runs before the project is opened, so it can hit another folder's project
**Severity:** Medium
**Confidence:** CONFIRMED (ordering)

**Location:**
- `turn.ts:164-171`
- `harnessd/client.ts:22-26` (adds `projectId` only when known)
- `daemon-server.ts` ~1096-1120 (`resolveCallProject` falls back to the foreground project)

**Fix:** Covered by BUG-031: call `ensureOpen` before the gate. Also, `project-map.ts:127` `ensureKnown` calls `setForeground` on every call, so two plugin instances fight over the foreground. Only set foreground on user typing, not on every `ensureKnown`.

### BUG-034: The Q&A context panel pairs a catalog question with a value read from the opening message
**Severity:** High
**Confidence:** CONFIRMED (logic); LIKELY (that it produced the screenshot pairs)
**Status:** OPEN
**Symptoms:** screenshot 10

**Location:**
- `apps/daemon/src/discovery/discovery-qa.ts:64-67, 88-92`
- writer: `discovery-controller-batch-flow.ts:116-131, 603-612` (a batch binds `question_id` onto every decision on the card; a later opening-review credit overwrites `value` but keeps `question_id`)

**Evidence:**
```ts
function readFromMessage(fields) {
  if (fields.question_id !== undefined) return false;          // a question_id makes it "asked", even when the value came from the message
  return (fields.evidence ?? []).some((span) => typeof span.rubricId === "string" && span.rubricId.length > 0);
}
```

**Fix:**
```ts
function readFromMessage(fields: { question_id?: string; selectedOptionId?: string; evidence?: readonly { rubricId?: string }[] }): boolean {
  const fromRubric = (fields.evidence ?? []).some((s) => typeof s.rubricId === "string" && s.rubricId.length > 0);
  return fromRubric && fields.selectedOptionId === undefined;  // answered by an option → asked; credited from text → message
}
```
Also, in `batch-flow.ts:116-131`, when an opening-review credit settles a decision, **delete** `question_id` (or store `answered_via: "message"`) so the row is self-describing.

**How to verify:** A unit test where a decision has `question_id` plus rubric evidence and no `selectedOptionId` gives source `"message"` with the criterion topic as the label.

### BUG-035: Discovery prompt and schema drift (`batch-resolve@1` `question_text`, `clarify@1` "invents digit run")
**Severity:** Medium
**Confidence:** CONFIRMED (log)
**Status:** OPEN

**Evidence (harnessd.jsonl):**
- `discovery prompt schema validation failed promptId:"batch-resolve@1" samplePaths:["proposals[0].question_text: unknown key rejected by closed schema", …]`
- Screenshot 12 shows the model emitting `"question_text":null`.
- `clarify@1 … "text: question invents digit run 30"` (×3).

**Root cause:**
- The prompt or examples for `batch-resolve@1` show a `question_text` field that the closed Zod schema does not allow.
- The clarify validator rejects any number not present in the source (for example "30 days"), which costs a retry each time.

**Fix:**
- Either add `question_text: z.string().nullable().optional()` to the batch-resolve proposal schema, or remove it from the prompt template and examples. Pick one source of truth.
- Generate prompt examples from the Zod schema in a test (snapshot) so they cannot drift.
- Relax the clarify digit rule to allow numbers that appear in the transcript or in the option set.

**How to verify:** No `discovery prompt schema validation failed` lines in a full discovery run.

### E. Reporting, telemetry and settings

### BUG-040: "Context N% full" fails: one page of swarm events (5.8 MB) exceeds the 4 MiB frame cap
**Severity:** Medium
**Confidence:** CONFIRMED
**Status:** OPEN
**Symptoms:** wrong or stale context meter (screenshot 14 shows 98%); possible disconnect

**Location:**
- `apps/opencode-plugin/src/server/context-panel.ts:55-80` (pages `swarm.events.since` with `limit: SWARM_PAGE_LIMIT`, counted in events)
- `packages/ipc/src/protocol/constants.ts:8` (`CHANNEL0_MAX_FRAME_BYTES = 4_194_304`)
- `rpc-handlers.ts:281-289`

**Evidence:** `plugin.jsonl`: `rpc.context_fill_failed "frame payload 5800221 exceeds 4194304"` (×4).

**Root cause:** The page size is a count, not a byte budget, and some swarm events carry large payloads. Reading a fill percentage pulls whole event pages.

**Fix:**
1. Add a daemon RPC `context.fill` (`{ projectId } → { percent, updatedAt }`) computed from the latest context event server-side. Replace the paging loop with that single call.
2. Server side, make `swarm.events.since` stop adding events once the encoded size passes `CHANNEL0_MAX_FRAME_BYTES * 0.75`, and return `hasMore: true`.
3. In `named-pipe-client.ts onData`, an oversized frame must reject only the matching request id, not `socket.destroy()`.

**How to verify:** The context panel shows a value with no `context_fill_failed` lines on a 2,000+ event project.

### BUG-041: OpenCode's Context tab always shows 0 tokens and $0: the EF Brain provider reports a constant zero usage
**Severity:** Low
**Confidence:** CONFIRMED
**Status:** OPEN
**Symptoms:** screenshots 1 and 20

**Location:** `apps/opencode-plugin/src/server/brain-model.ts:29-32, 180-182`

**Evidence:**
```ts
const USAGE = { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } };
controller.enqueue({ type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: USAGE });
```

**Fix:**
- Have `chat.send` return the turn's usage (the daemon already records `model call usage recorded` with input, output, reasoning and cached tokens, plus `costMicroUsd`), summed per turn.
- Emit it in the `finish` part.
- If summing per turn is too costly, at least omit the usage object so OpenCode shows "n/a" instead of a false 0.

**How to verify:** The Context tab totals match the EF header cost within rounding.

### BUG-042: 208 `budget.updated` swarm events were rejected as "invalid", and the reason is not logged
**Severity:** Low (UI), Medium (observability)
**Confidence:** CONFIRMED (log + code); LIKELY (cause)
**Status:** OPEN

**Location:**
- `packages/shared-contracts/src/swarm-events.ts:143` (`count = z.number().int().nonnegative().max(1_000_000)`), `:252-258`
- `apps/daemon/src/swarm/bus-mapper.ts:398, 429` (`tokens: ctx.state.observedTokens`, a lifetime counter)
- `apps/daemon/src/swarm/swarm-event-emitter.ts:97-106, 269-273` (logs `reason` only; drops `message`)

**Root cause:**
- **Likely:** `observedTokens` is cumulative across the project (rehydrated) and goes past the 1,000,000 cap. The logged usage total for this project is 1.69 M output and reasoning tokens.
- **Confirmed:** the zod issue text is thrown away, so the cause cannot be proven from the logs.

**Fix:**
```ts
// swarm-events.ts
const bigCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
"budget.updated": z.object({ …, tokens: bigCount }),
// swarm-event-emitter.ts
private rejected(event: SwarmEvent, reason: string, message?: string): void {
  this.log("warn", "swarm.event_rejected", { t: …, reason, message: message?.slice(0, 300) });
}
// call sites: this.rejected(event, first.reason, "message" in first ? first.message : undefined)
```

**How to verify:** No `swarm.event_rejected` for `budget.updated` on a project with more than 1 M tokens.

### BUG-043: Settings key save shows "not saved: [object Object]"
**Severity:** Medium
**Confidence:** CONFIRMED (screenshot); the source is fixed
**Status:** FIXED-IN-SOURCE (stale bundle loaded)

**Location:**
- `apps/opencode-plugin/src/gui/index.tsx:426` (now ``setKeyOutcome(`not saved: ${errorText(cause)}`)``), `:455`
- `rpc-handlers.ts:314-326` (sends `projectId: ports.projects.projectId ?? "m1"`, a fake id)

**Root cause:** The running app loaded an older GUI bundle. The underlying save failure is likely the DPAPI bridge (BUG-013), or the daemon dispatch at `daemon-server.ts` ~1205 throwing a ZodError with no try/catch.

**Fix:**
1. Make `ef` rebuild or verify `apps/opencode-plugin/dist/gui-experimental.cjs` against source (same staleness guard as BUG-005).
2. Drop the `?? "m1"` fallback. `connections.*` is user-scoped and needs no project id.
3. Wrap the `connections.saveKey` handler in try/catch and return `{ outcome: "failed", message }`.

**How to verify:** Save a key with the daemon down, then up. The row shows a readable message or "saved".

### BUG-044: The fork UI creates Solid memos outside a root on every hover or open-change, which leaks computations
**Severity:** Low
**Confidence:** CONFIRMED (log)
**Status:** OPEN

**Location:** `ef-harness-app/packages/app/src/session/route.tsx` (modified in the working tree): `get onOpenChange` and `get active` / `get dragging` create `memo()` inside event-time getters.

**Evidence:** `ef-launch.log`: repeated "computations created outside a `createRoot` or `render` will never be disposed", with stacks through `route.tsx … onOpenChange`.

**Fix:** Hoist those `createMemo` calls into the component body. Or, if they are only read in handlers, compute them inline without `memo()`. Add these changes through `patches.mjs`, the only allowed path.

**How to verify:** No such warnings in `ef-launch.log` after 5 minutes of use.

### BUG-045: The dev launch runs Node with an attached inspector (port 9229)
**Severity:** Low
**Confidence:** LIKELY

**Evidence:** `ef-launch.log`: "Debugger listening on ws://127.0.0.1:9229/…", "Debugger attached".

**Fix:** Only pass `--inspect` when `EF_DEBUG=1`. Leaving it open slows startup and exposes a local debugger.

### F. Process

### BUG-050: 1,210 uncommitted files (393 deletions), and the planning fixes exist only there
**Severity:** Blocker (risk)
**Confidence:** CONFIRMED

**Evidence:** `git -C ef-harness status --short` shows 817 M, 393 D and 601 ??. `planning.stall_auto_retry` and `repairRequirementLinks` are absent from `HEAD` (`git grep` on HEAD: no hits). Handoff 12 records a 22:16 merge that already overwrote fixes once.

**Fix:**
1. Snapshot now without touching the checkout: `git -C ef-harness stash create` then `git update-ref refs/backup/wip-2026-12-10 <sha>`, or `git diff > ../wip-2026-12-10.patch` plus a zip of untracked files.
2. Review the 393 deletions. Many may be accidental: the docs mention an earlier "source wipe".
3. Commit in themed chunks (planning fixes, launch fixes, …).

The handoff "no git commit" rule is the owner's call; see the open questions.

---

## 6. Future-risk register (what breaks as the product grows)

| ID | Breaks when… | Where | Cheapest change now |
|---|---|---|---|
| FR-01 | A second real project is opened in the same folder, or several chats run in parallel | `project-map.ts` keyed by folder; `turns` table has no thread column | BUG-030 option (b): `thread_id` on turns |
| FR-02 | Two folders or windows are open: they fight over the daemon's single "foreground" project | `project-map.ts:127` calls `setForeground` on every `ensureKnown`; `resolveCallProject` falls back to the foreground | Every project-scoped RPC must carry `projectId`; reject unscoped calls instead of defaulting |
| FR-03 | Event history grows (2,215 events already; rehydrated on every open) | swarm rehydrate, `swarm.events.since` | Snapshot plus tail compaction for the swarm log; byte-bounded pages (BUG-040) |
| FR-04 | Any RPC reply grows past 4 MiB (plans, architecture, failure packets) | `CHANNEL0_MAX_FRAME_BYTES` | Byte-budget paging on every list RPC; reject per request, not per socket |
| FR-05 | Projects pass 1 M tokens, or schema-bounded counters overflow | `count` max 1,000,000 in `swarm-events.ts` | Use `Number.MAX_SAFE_INTEGER` for lifetime counters |
| FR-06 | The daemon grows more modules: cold start already eats the budget | unbundled `dist` | Bundle the daemon (BUG-003) and add a CI budget test ("listening < 5 s") |
| FR-07 | OpenCode upstream changes (v2.4.5 → next) | 29 regex/marker patches in `scripts/opencode-fork/patches.mjs` | Pin versions and run `verify-patches` in CI; move EF UI into plugin slots wherever possible |
| FR-08 | More LLM roles or providers are added | silent deterministic fallbacks (BUG-012); prompt/schema drift (BUG-035) | One `RoleContract` per role: Zod schema → prompt example snapshot test; fallback policy per role |
| FR-09 | Dev and prod behaviour diverge (`NODE_ENV` gates) | `assertStable` dev-only throw (BUG-022) | Never make a dev-only check fatal; log the same in all environments |
| FR-10 | Longer synchronous work lands on the daemon loop | 49 `*Sync` child-process calls | Lint rule banning `spawnSync`/`execSync` in `apps/daemon/src` outside `bootstrap/startup-probe-job.ts` (worker thread) |
| FR-11 | More panels or surfaces need live data | pull-only canvas (BUG-020/023) | One generic `surface.invalidated {surface, projectId}` event that the renderer re-fetches on |
| FR-12 | Several plugin instances or windows start at once | spawn lock semantics (BUG-001/002) | A single owner: `ef.mjs` (or the Electron main) owns harnessd lifecycle, and plugins only ever *join* |
| FR-13 | Docs keep describing a superseded design | `kernel-schema-and-protocol.md`, `desktop-app.md`, `README.md`, `OFFICE-AND-COORDINATION.md` | Mark superseded docs at the top; generate the RPC list from `daemon/src/server.ts` into the docs |
| FR-14 | The working tree diverges further from `HEAD` | BUG-050 | Commit small and often; run CI on every commit |
| FR-15 | The `"m1"` fallback project id is used against real multi-project state | `rpc-handlers.ts:323` | Remove magic ids; type `projectId` as `ProjectId \| null` and handle null |

---

## 7. Fix plan (ordered and dependency-aware)

### Wave 0: protect the work (S effort, no risk). Do this first.

1. **BUG-050:** snapshot the working tree (`git stash create` plus `update-ref`, or a patch file) **before anything else**. Then decide whether and how to commit (open question 1).

### Wave 1: unblock testing (connect → plan → architecture visible)

Do these in this order.

| Step | Bug | Effort | Risk | What exactly |
|---|---|---|---|---|
| 1 | BUG-001 + BUG-002 | M | Medium | `spawn-guard.ts`: keep or hand over the lock while the spawned pid lives; never respawn on PipeInUse (switch to join); `pipeAccepts`: busy means taken; pre-spawn live-pid check of `daemon.lock` / `harnessd.ready.json`. Add `EF_PLUGIN_BOOT_TIMEOUT_MS=90000`. |
| 2 | BUG-004 | S | Low | `named-pipe-client.ts`: 3 consecutive ping misses, 20 s timeout, no rejection of in-flight requests on a ping miss. |
| 3 | BUG-003 (interim) | S | Low | Add `NODE_COMPILE_CACHE` to the daemon env in `launch.ts` and `ef.mjs`. The full bundle comes in Wave 2. |
| 4 | BUG-031 + BUG-032 | S | Low | Gate only while a build runs; `ensureOpen` before the gate; transient outcomes are not cached. |
| 5 | BUG-020 (steps 1 to 3) | S | Low | Milestone text with `/canvas`; event payload counts; auto-open the Canvas once per run. |
| 6 | BUG-022 | S | Low | Strip numeric time fields from narrative facts; `assertStable` warns instead of throwing. |
| 7 | BUG-010, BUG-011 | — | — | Already in the tree: **commit**, then add the tests from §8. |
| 8 | BUG-013 | S | Low | DPAPI bridge: reset on timeout, 45 s start timeout, warm start at boot. |

**Re-test after Wave 1:** run the manual smoke script in §8, steps 1 to 7.

### Wave 2: stability and correctness

| Order | Bug | Effort | Notes |
|---|---|---|---|
| 1 | BUG-030 (option b) | L | Migration plus thread filter. Highest correctness impact; needs owner sign-off on UX (open question 3). |
| 2 | BUG-012 | M | Rethrow credential, network and abort errors; network retry for feature planner and oracle author; do not checkpoint fallbacks. |
| 3 | BUG-014 | M | Per-run abort controller passed explicitly; await the abandoned run; checkpoint mutex. |
| 4 | BUG-007 | M | Async `execFile` with timeouts on request and pipeline paths; event-loop-delay monitor. |
| 5 | BUG-003 (full) | M | esbuild bundle for `harnessd-main`; entry switch; CI start-time budget. |
| 6 | BUG-033 | M | Daemon flags structured calls; gate keyed by `callId:attempt`; no output deltas for JSON calls. |
| 7 | BUG-034, BUG-035 | S | `readFromMessage` fix plus clearing `question_id`; one schema source for `batch-resolve@1`. |
| 8 | BUG-040, BUG-042 | S | `context.fill` RPC; byte-bounded pages; big counters; log zod messages. |
| 9 | BUG-015, BUG-016 | S | A `stopped` phase; watchdogs on spec and research. |
| 10 | BUG-021, BUG-023 | M | Mermaid view (strict plus DOMPurify); push refresh for the canvas. |
| 11 | BUG-006, BUG-005, BUG-043 | S | Retry policy tied to a live pid; stale-build guard for `out/` and plugin `dist/`; key save errors. |

**Re-test after Wave 2:** the full smoke script, plus 4 tabs cold-started at once, plus two sessions in one folder.

### Wave 3: hardening and expansion-proofing

- BUG-017: parallelism and effort tuning; an adaptive deadline.
- BUG-018: hash decisions, not turns.
- BUG-024: Mermaid quoting.
- BUG-041: real usage reporting.
- BUG-044: Solid memos.
- BUG-045: no inspector by default.
- All FR-xx items, in this order: FR-12 (single lifecycle owner), FR-04/FR-05 (protocol bounds), FR-10 (sync-spawn lint), FR-07 (patch CI), FR-08 (role contracts), FR-13 (docs).

### Quick wins (under 30 min each, low risk)

- BUG-004: heartbeat misses.
- BUG-022: strip epoch fields, or warn instead of throw.
- BUG-020: milestone text plus auto-open.
- BUG-031: gate only while building.
- BUG-032: don't cache transient outcomes.
- BUG-042: log the zod message and widen the counter.
- BUG-013: reset `ready` on timeout.
- BUG-008: normalise the pipe prefix.
- BUG-045: no inspector by default.

---

## 8. Test plan

### Automated tests to add (one per bug, so each stays fixed)

| Bug | Test (location) | Asserts |
|---|---|---|
| BUG-001/002 | `apps/opencode-plugin/test/spawn-guard.lock-handover.test.ts` | A slow spawn (35 s fake clock) yields one `spawn()` and no lock release while the pid lives; a PipeInUse fatal yields 0 extra spawns |
| BUG-002 | `launch.pipe-accepts.test.ts` | `EBUSY` → true; `ENOENT` → false |
| BUG-004 | `packages/ipc/test/heartbeat-misses.test.ts` | 1 or 2 missed pings keep the socket; 3 destroy it; in-flight requests are unaffected by a ping miss |
| BUG-003 | `apps/daemon/tests/bootstrap/start-budget.system.test.ts` | Spawn the bundled entry; "harnessd listening" in under 5 s (CI machine) |
| BUG-010 | `apps/daemon/tests/pipeline/planning-watchdog.orchestrator.test.ts` | Task-author calls only (no `onActivity`) for 15 fake minutes give no stall |
| BUG-011 | `packages/planner/tests/feature-plan/leaf-requires-requirement.test.ts` | An empty-`requirementIds` leaf leads to a repair turn or `requirement_links.repaired`, then the gate passes |
| BUG-012 | `planning-feature-model.fallback-policy.test.ts` | `fetch failed` once leads to a retry, not a template; `SavedProviderKeyUnavailableError` leads to a visible failure; fallback features are not checkpointed |
| BUG-013 | `packages/governor/tests/vault/dpapi-bridge-restart.test.ts` | A ready timeout is followed by a successful next call |
| BUG-014 | `planning-stall-cancel.test.ts` | A stalled run 1 makes 0 calls after cancel |
| BUG-015 | `pipeline-failure-phase.test.ts` | A failure sets phase `stopped`; Retry is accepted |
| BUG-020 | `apps/opencode-plugin/test/architecture-milestone.test.ts` | Architecture complete gives text mentioning `/canvas` and one `emitOpenPanel("canvas")` |
| BUG-021 | `apps/renderer/test/mermaid-view.test.tsx` | Valid source renders an SVG; invalid source shows the fallback `<pre>`; an `onerror` payload is stripped |
| BUG-022 | `apps/daemon/tests/pipeline/narrative-volatile.test.ts` | Facts with `createdAt: 13 digits` still reach the model stub |
| BUG-030 | `apps/daemon/tests/discovery/thread-isolation.test.ts` | Two threads in one project: the opening review sees only its own turns |
| BUG-031/032 | `apps/opencode-plugin/test/steering-gate-no-build.test.ts` | No build plus daemon down leads to `chat.send` being attempted; the outcome is not cached |
| BUG-033 | `thought-gate.structured.test.ts` | `structured:true` blocks output; two attempts under one callId are re-evaluated |
| BUG-034 | `apps/daemon/tests/discovery/discovery-qa-source.test.ts` | `question_id` plus rubric evidence and no option gives source `"message"` |
| BUG-040 | `context-fill.rpc.test.ts` | A project with 3,000 large events gives `context.fill` under 1 KB with no frame error |
| BUG-042 | `shared-contracts/tests/swarm-budget-bounds.test.ts` | `tokens: 2_000_000` is accepted |

### Manual smoke test (full user flow, about 20 min)

1. Kill all `node`/`electron` processes, then delete `%LOCALAPPDATA%\EFHarness-dev\harnessd.ready.json`. Leave the dbs alone.
2. Run `ef "C:\Users\Ayush\Documents\Default Project"`. **Expect** "EF · ready" in 30 s or less. `plugin.jsonl` has exactly **one** `launch.spawn`. `harnessd-fatal.log` gets no new lines.
3. Open 3 more tabs. **Expect** `launch.reused` in each, and no new spawn.
4. Wait 5 min idle with the chat open. **Expect** the header to stay "EF · ready" (no flip to "Starting…").
5. New session: paste the Tinder-app prompt. **Expect** discovery questions; Thinking shows header lines only (no `{"rubrics"`); turn ids start at `turn-0001`; no text from other sessions.
6. Open the EF Context panel. **Expect** the Q&A answers to match their questions, and "Context N% full" to appear with no `context_fill_failed` in `plugin.jsonl`.
7. Accept recommended answers until "Discovery complete". **Expect** spec, research and architecture to complete; **the Canvas panel opens by itself** with nodes; diagrams render as SVG; no `architecture.narrative.fallback` in `harnessd.jsonl`.
8. Planning. **Expect** completion in under 10 min, no "taking longer" while usage lines flow, and "Plan ready (N tasks)" plus the Start build form.
9. Stop harnessd during planning (Task Manager), then press Retry. **Expect** a resume from checkpoint (`planning.feature.resumed_from_checkpoint`), and the header to say "Planning stopped", not "Discovering".
10. Settings → EF Harness → save a key. **Expect** "saved" or a readable error (never `[object Object]`).
11. Stop harnessd and type "continue". **Expect** a connection error with Retry, not "couldn't check what that change would do".

---

## 9. Coverage statement

**Read in full**, by me or by verifying agents:

- Plugin: `harnessd/supervisor.ts`, `launch.ts`, `spawn-guard.ts`, `bounded.ts`, `client.ts`; `steering-preview-flow.ts`, `project-map.ts`, `thought-gate.ts`, `thinking.ts`, `live-progress.ts`, `gui/embed-registry.ts`, `gui/contract.ts`, `gui/error-text.ts`.
- Daemon: `bootstrap/harnessd-main.ts`, `process-lock.ts`, `paths.ts`, `index.ts`; `pipeline/stage-watchdog.ts`, `pipeline-orchestrator.ts`, `pipeline-orchestrator-execute.ts`, `pipeline-orchestrator-reopen.ts`, `planning-stage.ts`, `planning-stage-run.ts`, `planning-feature-model.ts`, `planning-gate-repair.ts`, `planning-leaf-tasks.ts`, `feature-plan-guard.ts`, `architecture-stage.ts`; `discovery/discovery-qa.ts`; `models/prompt-serialize.ts`.
- Docs: `docs/time-limits.md`, `desktop-app.md`/`.mmd`, `harness-architecture.mmd`, `architecture.md`, `interactive-architecture.md`, `kernel-schema-and-protocol.md`, `stops-undo-and-reentry.md`, the fork-patches README, handoffs 00/13/14, `OWNER-TEST-CHECKLIST.md`, `WAVE-PLAN.md`, `WORKTREE-ISOLATION-PLAN.md`, `AGY-RECIPE.md`.

**Read partially** (relevant ranges): `daemon-server.ts`, `databases.ts`, `model-gateway.ts`, `prompt-layout.ts`, `canvas/session.ts`, `swarm/*`, `shared-contracts/swarm-events.ts`, `planning-master-plan.ts`, `planning-stage-support.ts`, `checkpoint-store.ts`, `recovery.ts`, discovery controllers, plugin `progress.ts`, `turn.ts`, `brain-model.ts`, `rpc-handlers.ts`, `index.ts`, `context-panel.ts`, `gui/index.tsx`, `view-model.ts`, `ipc/named-pipe-client.ts`, `governor/vault/dpapi-store.ts`, `ef.mjs`, `planner` mermaid-syntax, persist-skeleton and traceability gate, renderer live-surfaces, plan-surface and surfaces, fork `client/service-probe.ts`.

**Not read:**

- most of `packages/*` outside the paths above
- `apps/renderer` canvas internals (React Flow nodes)
- `apps/desktop` (superseded)
- `ef-harness-app` beyond `service-probe.ts` and log stacks
- `scripts/opencode-fork/patches.mjs` in detail
- `m5-wiring.ts`, `task-run.ts`
- `IMPLEMENTATION_TASKS.md` (2 MB), `OFFICE-AND-COORDINATION.md`, `plan.md` (headings only), most `research/` and `.agent-handoffs/`

**Commands run:**

- `tsc --noEmit` on `apps/opencode-plugin`: exit 0, no errors.
- `tsc --noEmit` on `apps/daemon`: exit 0, no errors.
- git status/diff/grep, log analysis of `EFHarness-dev/logs/*`, and the debug zips.

**Not run:** the unit test suites; launching the app or daemon. Your own background agents (A and D) were using the app and profile at the time, so starting another instance would have contaminated their runs and the evidence. Every runtime claim therefore rests on existing logs.

**Static-only findings:** BUG-007 (wedge cause), BUG-014 (zombie mechanism), BUG-018, BUG-023, BUG-033 (exact leak path), BUG-042 (exact zod issue), and BUG-008 (which caller).

---

## 10. Open questions (only you can answer)

1. **Committing:** `docs/handoff/00-START-HERE.md` says "no git commit" in this checkout. Can the 1,210-file working tree be snapshotted and committed now (BUG-050)? Who owns the 393 deletions?
2. **Were all chats in "Default Project" meant to be one product?** That decides between BUG-030 option (a), one project per chat, and option (b), threads inside one project with a "continue or new?" prompt.
3. **Should the Canvas open automatically** when architecture completes, or should the chat only show a "Open architecture" button?
4. **Which build was running for screenshot 6** (`[object Object]`)? Did you start the app with `ef`, or with `bun run dev` directly? The answer tells us whether the stale-bundle guard needs to live in `ef.mjs` or in the fork's dev script.
5. **Was anything killing processes at 20:33:58** (`main.log`: GPU, audio and renderer `reason: 'killed'`)? For example one of your agents running a "kill all node/electron" step.
