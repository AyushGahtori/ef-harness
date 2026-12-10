# 14 — EF Harness app reliability: full history + the CURRENT failure (one brief)

You are taking over the job of making the EF Harness dev app **launch, connect and run a project end-to-end reliably**.
Read all of this first. Then fix the CURRENT FAILURE (§3), then the open items (§4). Report in simple language.

## 0. Setup and hard rules
- Repo `C:\Users\Ayush\Desktop\ef harness\ef-harness`, branch `main`, **all work uncommitted**. Fork `C:\Users\Ayush\Desktop\ef harness\ef-harness-app`,
  changed ONLY through `scripts/opencode-fork/patches.mjs` + `node scripts/opencode-fork/apply-patches.mjs --target ../ef-harness-app`
  (`verify-patches.mjs --target ../ef-harness-app` must stay ok: it's 29 patches now, F1–F29).
- Windows 11, PowerShell 5.1. **Always use a normal, non-admin shell**: the daemon rejects elevated clients ("unauthorized").
- **No git writes** (no checkout/restore/reset/stash/merge/commit/branch). A git merge on 2026-12-09 ~22:16 already erased uncommitted fixes once.
  Before you start, back up: `git diff > %TEMP%\ef-uncommitted-<time>.patch` + `git ls-files --others --exclude-standard > %TEMP%\ef-untracked-<time>.txt`.
- No downloads or new deps, no real API keys, never print `service-local.json` or vault contents. Stop/kill ONLY EF dev processes
  (harnessd `harnessd-main.js`, `bun … ef-cli-dev`/`electron-vite dev`, EF Harness electron `com.efharness.desktop.dev`), by pid, after
  checking the command line. Never touch Cursor agents, MCP servers or other processes.
- Tests in NEW files where possible (another agent migrates the existing tests). Run per file: `npx vitest run <file>` from the repo root
  (the root config works per file; some package configs fail on the `@ef-harness/ipc` export).

## 1. Architecture (what talks to what)
`ef <folder>` (`scripts/bin/ef.mjs`, on PATH via `scripts/bin/ef.cmd`):
- builds or reuses a prebuilt CLI (`ef-harness-app/packages/desktop/resources/ef-cli-dev.exe`, keyed by a source hash; patch F26 `OPENCODE_DESKTOP_PREBUILT_CLI=1`);
- pre-spawns **harnessd** (`apps/daemon/dist/bootstrap/harnessd-main.js`, profile `%LOCALAPPDATA%\EFHarness-dev`, pipe `\\.\pipe\efharness-dev-<user>`);
- launches `bun run dev` in `ef-harness-app/packages/desktop` (Electron + electron-vite; the folder goes in env `OPENCODE_DESKTOP_OPEN_FOLDER`, patch F28), watches 10 s, and logs to `<profile>\logs\ef-launch.log`.

Electron → the OpenCode CLI "v2 background service" (registration `%APPDATA%\com.efharness.desktop.dev\ef-harness\service-local.json`,
log `~\.local\share\ef-harness\log\opencode-local.log`) → loads the **EF plugin** from `apps/opencode-plugin/dist` (hot-reloads when the dist changes).
Plugin supervisor (`src/server/harnessd/{supervisor,launch,spawn-guard,client}.ts`) → probes, spawns and connects to harnessd over the pipe with the token `<profile>\session.token`.

**Version stamp:** `0.0.0+<mtime36>.<size36>` of `apps/daemon/dist/bootstrap/paths.js` (daemon `buildStamp` paths.ts; plugin `stampForEntry` config.ts; ef.mjs `daemonStamp`).
A mismatch makes the plugin and ef retire the running daemon.

**Logs, all in `%LOCALAPPDATA%\EFHarness-dev\logs\`:** harnessd.jsonl, plugin.jsonl, ef-launch.log, harnessd-fatal.log, failures\*.json;
also `<profile>\harnessd-fatal.log` (root) and `<profile>\harnessd-last-fatal.json`.

## 2. What happened before, and how each was fixed (in source unless noted)
1. **4 commands to launch, 2 min to open.** → the `ef` one-command launcher + `install-ef.ps1` (user PATH), a prebuilt CLI cache (24 s build once, then 1 s hash check),
   a harnessd pre-spawn, and a calm "Starting EF Harness…" instead of "Trying N of M". The measured warm launch is now ~38 s to backend-connected (target ≤ 30 s; the plugin load is ~16 s of it).
2. **`ef <folder>` opened nothing** (the folder became the electron-vite root). → F28 passes the folder by env; ef watches the first 10 s and reports the error + log. The CLI build gets a 180 s timeout.
3. **"Desktop IPC … reading 'includes'" crash** on a bad registration file. → F23/F24/F25 guards, plus robust registration writes.
4. **Extra windows / killed window** from the test agent's smoke test using the same app identity. → test rules (own identity/profile, kill only own pid tree).
5. **Backend failed to start / "Starting…" forever.** Causes: a stale harnessd (an older stamp) held the pipe and park didn't make it exit;
   replacements died with "pipe in use"; the plugin's failed state was sticky; connects had no time limits; the fatal reason was only in a root file.
   → retireStaleDaemon (park, wait, then terminate only that pid via ready.json pid+version), ef reuses only on a version match,
   supervisor re-probe every 2 s, bounded connects (120 s/attempt), the spawn lock `harnessd-spawn.lock` (single spawner, stale after 60 s or a dead pid),
   pipe-in-use respawn after 1/2/4 s, startup failures in harnessd.jsonl + `harnessd-last-fatal.json` + the banner with the reason and the log path,
   and "run from a non-admin PowerShell" for "unauthorized".
6. **Key save showed `[object Object]`.** → `gui/error-text.ts`. (Keys live in the profile's vault; VaultSvc must be running.)
7. **Thinking showed only canned statuses, then raw JSON.** → the plugin passes ephemeral `model.thinking.delta` events (the client no longer drops them);
   `thinking.ts` ThinkingStream; `thought-gate.ts` blocks JSON/structured output; the daemon sends `outputDelta` for plain-text drafts.
8. **Stage chip stuck on "loading"; unclear stage picker; red "Dictation failed".** → "Stage: MVP (default)" plus explained options (stage-picker.ts); neutral "Dictation off".
9. **Pipeline silently stopped after discovery.** Causes: no provider header deadline (a hang); silent `.catch`; the architecture step really took ~4 min at max reasoning, with no progress shown.
   → fetchWithHeaderDeadline, the stage watchdog (10 min), surfaceRunFailure, stage start/complete/fail events in harnessd.jsonl,
   the architecture input budget guard (architecture-input-budget.ts).
10. **False "Planning is taking longer than expected"** (planning was working: $0.24→$1.80). The watchdog was never touched by task-author calls,
    and a stall didn't cancel the run. → model-gateway `onCallProgress` touches the watchdog, planning `cancel()`, soft limit ("taking longer than usual…"),
    a 5 s heartbeat, one auto-restart of planning on a stall that keeps the completed features (docs/time-limits.md).
11. **Planning failed at the traceability gate** ("Tasks lack a requirement…; leaf declares 5 responsibilities"). Causes: the compiler turned every behaviour into a responsibility
    (planning-master-plan.ts); tasks with `requirements: []`; gate failures were fatal. → a leaf's responsibility = its goal; `repairRequirementLinks`
    (orphans inherit links); a bounded 2-attempt gate repair re-plans only the named features (`planning.gate_repair`); task-author network retry
    2/6/12 s including undici "terminated"/"other side closed"/ECONNRESET/UND_ERR_SOCKET/"fetch failed".
12. **Retry wasn't visible.** → `/retry`, the offerRetry fallback chat line + log `form.retry_offer_failed`, a "Planning stopped" header label, and
    `scripts/bin/ef-plan-retry.mjs` (resume from the CLI: `resume.status` + `plan.retry`). Resume reuses the spec/research/architecture/feature checkpoints.
13. **Per-task checkpointing** (planner `onAuthored` + the daemon commits each authored task), so a retry doesn't redo paid work.
14. **Live progress:** `live-progress.ts` + `planning-follow.ts` open an Updates turn when planning runs, with a timer about every 15 s, model calls, tokens/cost,
    "Planning resumed from where it stopped".
15. **Q&A panel showed answers under the wrong questions.** → answers from the opening message are marked "From your message" (discovery-qa.ts `source`).
16. **EF Context panel** (F27 `session.panel.top` slot + the plugin `context-panel.tsx`): stage/phase, cost, context fill, Q&A with "Change answer".
17. **Lost daemon source** (the git merge at ~22:16) was restored by a token diff against dist. Later all dists were rebuilt (2026-12-10 ~10:40):
    planner + daemon (`pnpm --filter … build`), the plugin (after adding the `"./transport/*"` export to `packages/ipc/package.json`), and F29 applied
    (an open-project link focuses the existing tab).

Project state: "Default Project" (`C:\Users\Ayush\Documents\Default Project`, projectId `proj-4c425a26763e13b9`): discovery 80/80,
spec/research/architecture/**planning complete (9 features, 70 tasks, 2026-12-10 ~10:2x)**, next stage **plan_preview** (resume.status said interrupted, nextStage plan_preview).

## 3. CURRENT FAILURE (fix this first)
After the rebuild, the owner launched with `ef C:\Users\Ayush\ef-test-1` at 10:41. ef reported backend-connected at 38 s (its own probe).
**In the window, 2–3 minutes later:**
- the header and bottom bar still say **"Starting EF Harness…"**;
- there's **no Retry / no plan preview**; the Updates still show the OLD lines ("planning failed…", "Tasks lack a requirement…"), although planning has since completed;
- the **Context tab shows the stock OpenCode panel** (Session, Messages, Provider, Total Tokens 0…), with **no EF section** at the top (F27/context-panel not showing);
- the owner has **4 tabs** (3 "EF Harness project" + "Default Project").

Evidence (`%LOCALAPPDATA%\EFHarness-dev`):
- **harnessd pid 57100** (spawned by ef at 10:41:27) is alive, `harnessd.ready.json` = `{pid:57100, daemonVersion:"0.0.0+mxhd7o9a.2ma", readers:2}`, "harnessd listening" logged.
- **plugin.jsonl:** a loop of `launch.join_spawner` → `supervisor.failed {attempt:4, code:"timeout", autoRetry:true}` → `launch.pipe_in_use_retry` →
  `supervisor.attempt 5` → `launch.spawn` (7 spawns so far). So **the plugin can't complete a connection to the live daemon 57100 and keeps spawning new daemons**.
- **harnessd.jsonl:** each new spawn dies with `startup_failed PipeInUseError: named pipe is already in use` (correct, since 57100 holds it).
Questions to answer, from logs + code (not guesses):
- Why does the plugin's probe/connect to 57100 time out? (Is 57100's event loop blocked? Startup rehydrate/resume of plan_preview, the sandbox probe ~10 s, a sync DB scan?
  A token mismatch? ef spawned it with env `EF_HARNESS_DAEMON_VERSION` — does the plugin compute the SAME stamp from the rebuilt paths.js? A pipe-reader limit (`readers:2`)?
  Does the plugin's hello/handshake time out below the daemon's response time?)
- Why does a probe timeout lead to SPAWNING when a live daemon with a ready file holds the pipe? (It should wait for or connect to the holder, never spawn a doomed replacement.)
- Why the Context panel lacks the EF section (is the plugin GUI loaded? is F27's slot in the served app? does the panel render only once the backend is connected?).
- Why old Updates lines persist and no plan preview or Retry appears after reconnecting (the follow turn/progress replay), and why the tabs multiply.
Fix the root causes in source with tests; **verify live yourself** (the owner allows it now): close the EF app processes you find, run
`node scripts/bin/ef.mjs --timing C:\Users\Ayush\ef-test-1` (non-admin), and confirm in the window: the header reaches "EF · ready" ≤ 30–40 s, the Context tab shows the EF section,
the Default Project shows the plan preview (or a working Retry), and there's one tab per project. Leave the working app open for the owner at the end.

## 4. Open items after that (priority order)
1. Warm launch ≤ 30 s (plugin load ~16 s: profile and trim it). Measure 3 launches.
2. A live timer that updates in place (the Thinking block is append-only today), plus streamed reasoning in Updates.
3. Orchestrator-level tests: the gate-repair loop and the planning stall auto-retry (a fake PlanningStage that rejects once). A daemon test that each authored task persists.
4. `repairNote` with the gate findings for the re-plan; stop `LEAFGROUP-nnn` leaking into task titles and write scopes (planning-leaf-tasks.ts).
5. Architecture stall retry (needs ArchitectureStage cancel) and architecture-in-parts.
6. The admin "unauthorized" root cause.

## 5. Report (simple language)
Per issue: the cause (with the log line), the fix (files), the tests, live proof. The final launch timings. What the owner should do. What's still open.
