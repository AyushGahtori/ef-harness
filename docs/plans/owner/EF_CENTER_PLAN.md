# EF Center: problems, solutions and build plan

Written 2026-12-22 from the code in `ef-harness` (branch `feat/coding-engine`) and your 10 screenshots.

**The main point:** EF Center looks wrong mostly because the screen ignores, misreads or invents data. The backend already knows most of what you want to see. So the order is: make the data true, make it live, then improve the look and add controls.

> ## Read together with `EF_BACKEND_PLAN.md`
>
> - The backend plan has 50 situations a user can be in. For each one it says what EF Center must show, which buttons it needs, and how to check it (its section 11).
> - Its section 20 adds one true status from the backend, 16 shared screen parts (U1 to U16), and the order in which the items of this plan are done.
> - **The order of work in that section 20 replaces section 12 below.** The items, causes and solutions in this file stay valid.
> - The backend plan writes the items of this file as UI-A1, UI-C4 and so on.
>
> **Name, logo and colours** are in `EF_BRAND_PLAN.md`. It mostly touches the desktop app, so it can run next to this plan. New screens use its colours and words from the start.

## Contents

1. [How to read this file](#1-how-to-read-this-file)
2. [How data reaches the screen](#2-how-data-reaches-the-screen)
3. [All problems at a glance](#3-all-problems-at-a-glance)
4. [Phase 0: stable base](#4-phase-0-stable-base)
5. [Phase 1: true and live data](#5-phase-1-true-and-live-data)
6. [Phase 2: remove invented and misleading information](#6-phase-2-remove-invented-and-misleading-information)
7. [Phase 3: the Now page and the activity feed](#7-phase-3-the-now-page-and-the-activity-feed)
8. [Phase 4: controls](#8-phase-4-controls)
9. [Phase 5: simpler UI](#9-phase-5-simpler-ui)
10. [Every tab: what changes](#10-every-tab-what-changes)
11. [Phase 6: tests and release](#11-phase-6-tests-and-release)
12. [Work order and file ownership](#12-work-order-and-file-ownership)
13. [Decisions for you](#13-decisions-for-you)
14. [What was not checked](#14-what-was-not-checked)

---

## 1. How to read this file

- All paths start inside `ef-harness/`. Line numbers were read on 2026-12-22 around 00:40. Another agent was editing the same files, so search for the quoted name if a line has moved.
- Every problem has an ID such as **A3**. The same ID is used in the work order and tests.
- **Priority:** P0 = the screen lies or freezes. P1 = important information or control is missing. P2 = polish.
- **Size:** S = one small change. M = a few files. L = a new part.
- Nothing here has been built yet. The findings come from reading code. The app was not run, so anything about timing or flicker still needs a live check.

---

## 2. How data reaches the screen

```text
Backend (harnessd)                       apps/daemon/src/bootstrap/daemon-server.ts
  │  A. full snapshot   snapshot()            ~line 2087
  │  B. live events     publishBusEvents()    ~line 3525
  ▼
Bridge in the OpenCode window            apps/opencode-plugin/src/gui/embed-bridge.ts
  ▼
Page connection                          apps/renderer/src/app/live-port.ts
  ▼
Order and gap checks                     apps/renderer/src/shell/ports.ts
  ▼
Store (one big "view" object)            apps/renderer/src/shell/daemon-store.ts
  │  A. applySections()   line 541    ← full snapshot
  │  B. apply()           line 721    ← live events
  ▼
Repaint, at most every 120 ms            apps/renderer/src/app/live-surfaces.ts
  ▼
Tabs                                     apps/renderer/src/dashboard/*.tsx
```

**The root design problem:** paths A and B are written separately. A knows about some sections and B about others, so they disagree. The page asks for a full snapshot only at start and after a gap in the events. Anything B does not handle therefore stays old until you reload.

---

## 3. All problems at a glance

### A. Live data problems

| ID | Problem | Priority | Size |
|---|---|---|---|
| A1 | Live updates and full snapshots use different code and disagree | P0 | L |
| A2 | Board does not move during a build | P0 | S |
| A3 | Board reads field names the backend does not send | P0 | M |
| A4 | After a lost connection the page freezes but looks healthy | P0 | M |
| A5 | Computer load, workers and inbox are never filled in | P0 | M |
| A6 | Failed, paused and finished states are shown as something else | P0 | M |
| A7 | Live step text is thrown away during planning and architecture | P0 | M |
| A8 | A retried stage stays "failed" or keeps its old timer | P1 | S |
| A9 | Canvas does not refresh task states during a build | P1 | S |
| A10 | Replies can go to the wrong request | P1 | S |
| A11 | Every update rebuilds everything, causing flicker and extra work | P1 | M |
| A12 | The worker feed may count some events twice | P1 | S |

### B. Invented or misleading information

| ID | Problem | Priority | Size |
|---|---|---|---|
| B1 | Finished steps are invented when there is no data | P0 | M |
| B2 | Reef shows invented tokens and fill levels, and resets on every update | P0 | L |
| B3 | Board progress (45/75/90%) is invented | P0 | S |
| B4 | Ship shows green "Verified" for an engine that cannot be used | P0 | S |
| B5 | Ship shows "Provider default" for every model | P0 | S |
| B6 | "Git Branch" shows the phase | P0 | S |
| B7 | Ship and Connections disagree about OpenCode | P0 | M |
| B8 | Diagnostics "ACTIVE", logs, success rate and export are not real checks | P1 | M |
| B9 | Connections says "none" while it is still checking | P1 | M |
| B10 | Connections reports success after a failure | P0 | S |
| B11 | Projects shows "Discovery" and "$0.00" when nothing is known | P1 | S |
| B12 | X-Ray shows UNKNOWN health for code that does not exist | P2 | S |
| B13 | Spec & Plan guesses tasks and says "all checks pass" with no checks | P0 | S |

### C. Missing information

| ID | Problem | Priority | Size |
|---|---|---|---|
| C1 | No single place says what is happening now | P1 | M |
| C2 | No complete activity feed, and nothing survives a restart | P1 | L |
| C3 | 12 identical "completed" rows hide rejected answers | P1 | M |
| C4 | Errors are raw technical text and get cut off | P1 | M |
| C5 | Task detail (attempts, checks, failures, changes) is not shown | P1 | L |

### D. Missing or broken controls

| ID | Problem | Priority | Size |
|---|---|---|---|
| D1 | Pause Build, Start Audit and Export Handoff do nothing | P0 | S |
| D2 | The result of a button press is never shown | P0 | M |
| D3 | Many working backend commands have no control here | P1 | L |

### E. Layout

| ID | Problem | Priority | Size |
|---|---|---|---|
| E1 | 12 tabs of equal weight | P1 | M |
| E2 | Technical words | P2 | S |
| E3 | Colours and narrow layout are inconsistent | P2 | M |
| E4 | Keyboard, screen reader and motion settings | P2 | M |

---

## 4. Phase 0: stable base

1. Let the other agent finish its Canvas, Reef and architecture work.
2. Commit that work, with your OK. A large amount is uncommitted, so a bad edit now would be hard to undo.
3. Confirm the fix for `skeleton.ok is not allowed`. The other agent reported it fixed. That has not been checked here.
4. Confirm the fix for the Phase 0 bug that deleted the `todo2` workspace files (`removeRegisteredWorktrees`). Do not run a real build on a project you care about before this.
5. Record one real run (plan plus a small build) as a test file: every event in order, plus a full snapshot after each stage.
   - Save to `apps/renderer/tests/fixtures/ef-center-run.json`.
   - Remove keys, tokens and personal paths first.

**Done when:** the work is committed, type checking passes, and the recording can be replayed in a test.

---

## 5. Phase 1: true and live data

### A1. One live update path for everything

**Problem.** A section can be right after a reload and wrong 10 seconds later.

**Cause.** `snapshot()` builds about 18 sections. `apply()` separately tries to rebuild the same information from about 15 event types. Events with no handler are ignored, including `task.state`, `sweep.*`, `brownfield.*`, `recovery.*`, `planning.gap`, `connections.updated` and `project.continued`.

**Files**

| File | Change |
|---|---|
| `packages/shared-contracts/src/packets/state-patch.ts` | New: the message format |
| `packages/shared-contracts/src/packets/index.ts`, `src/index.ts` | Export it |
| `apps/daemon/src/bootstrap/snapshot-sections.ts` | New: section builders moved out of `snapshot()` |
| `apps/daemon/src/bootstrap/section-publisher.ts` | New: sends changed sections |
| `apps/daemon/src/bootstrap/daemon-server.ts` (2087-2150, 3525-3700) | Use both |
| `apps/renderer/src/shell/daemon-store.ts` (541, 721) | Handle `state.patch` with `applySections()` |

**Solution**

1. Add one message:

   ```ts
   // broadcast only, never stored
   type StatePatch = {
     projectId: string;
     section: "board" | "workers" | "governor" | "inbox" | "models" | "budget"
            | "runtime" | "project" | "plan" | "planPreview" | "steering"
            | "combination" | "git" | "liveActivity";
     rev: number;      // goes up by one per section
     value: unknown;   // exactly the same shape as in the full snapshot
   };
   ```

2. Move each section's code from `snapshot()` into a named builder. Both the snapshot and the patch call that same builder. This is what stops them drifting apart again.
3. When an event arrives, mark the affected sections as changed:

   | Event | Sections to refresh |
   |---|---|
   | `build.*`, `task.state` | board, workers, governor, inbox, runtime |
   | `pipeline.*`, `planning.*` | project, plan, planPreview |
   | spend and budget changes | models, budget |
   | `runtime.probed` | runtime |
   | `combination.*` | combination |
   | `steering.*` | steering, inbox |
   | `build.landed`, commits | git |

4. Every 250 ms at most, rebuild the marked sections, compare with the last sent value, and send only real changes.
5. Build inside `runInProject(projectId, …)` so a background project never reads the front project's data.
6. Put each section's `rev` in the full snapshot too. The page ignores a patch that is older than the snapshot it holds.
7. Do not patch `architecture`. It is large and already has its own refresh (A9).
8. Keep `board.snapshot` until every reader has moved. Check the plugin before removing it.

**Done when**
- Reloading the page never changes what it shows.
- A state change appears within 1 second.
- An idle project sends no patches.

**Tests:** replay the recording. After every step, the live view must equal a fresh snapshot.

---

### A2. Board does not move during a build

**Problem.** Cards stay in their old column until a reload.

**Cause.** `daemon-store.ts:767` puts the live board into a private `boardState`, used by the old board. The new Board, Office, Reef and header read `view.board`. `applySections()` has no `board` branch.

**Files:** `apps/renderer/src/shell/daemon-store.ts` (329, 349, 379-389, 541, 767)

**Solution**
1. Add a `board` branch to `applySections()` that sets `view.board`.
2. In the `board.snapshot` branch, set `view.board` as well as `boardState`.
3. When the old board is no longer used, remove `boardState` and `boardView()`.

This can ship before A1 and gives a live Board immediately.

**Done when:** a task moving from working to verifying changes column within 1 second without a reload.

**Tests:** extend `apps/renderer/tests/cockpit-board/daemon-store-bind.test.ts`.

---

### A3. Board reads the wrong field names

**Problem.** Holds, models, cost and worker counts are missing. Task IDs show as 0, 1, 2.

**Cause.** `BoardPanel.tsx:59-94` and `apps/daemon/src/cockpit/board-projection.ts:20-86` were written with different names. Both sides treat the data as untyped, so nothing warns about it.

| Screen reads | Backend sends | Fix |
|---|---|---|
| `id`, `taskId` | `task` | Use `task` |
| `featureTitle`, `featureId` | `feature` | Use `feature`, with its title from the plan |
| `lane` | `state`, `effective_state` | Map from `effective_state` |
| `hold.summary` | `holds[]` | Show every hold |
| nothing | `inbox_need`, `inbox_subject` | Show "Waiting for you" |
| nothing | `blocked_by[]` | Show "Waiting for task X" |
| `writeScope` | not sent | Join from `plan.tasks` by task ID |
| `model` | `provider_id`, `connection_label`; no model | Add `model` from the attempt |
| `spendMicroUsd` | `spend_label` is always null | Add the real spend per task |
| `workersLeased`, `workersMax` | `thinkingUsed`, `thinkingCapacity` | Rename |
| `runSlotsMax` | `runSlotsCapacity` | Rename |

**The backend also leaves fields empty.** `board-projection.ts:225-244` always sends null for `reviewer`, `run_slot`, `queue_position`, `queue_blocker`, `running_command`, `elapsed_seconds`, `verify_flow`, `retry`, `retry_max`, `hint` and `spend_label`. Capacity is fixed at 12 and 2, instead of the real limits.

**Files**
- `packages/shared-contracts/src/packets/board.ts` (new shared type)
- `apps/daemon/src/cockpit/board-projection.ts`
- `apps/renderer/src/dashboard/BoardPanel.tsx`
- `apps/renderer/src/dashboard/OfficePanel.tsx`, `DashboardShell.tsx` (99-105), which also read board tasks

**Solution**
1. Move `BoardProjection` into `shared-contracts` with a validator. Use it on both sides.
2. Fill `elapsed_seconds`, `retry`, `retry_max` and `model` from the attempt records.
3. Fill `running_command` and `pool_phase` from the running session.
4. Take capacity from the live scheduler. `build.wave_scheduled` already carries `executionCap` and `thinkingCap`.
5. If a value is unknown, send null and show "—". Never show 0 for unknown.

**Done when:** a held task shows its reason, a running task shows model, attempt and elapsed time, and a renamed field fails type checking.

---

### A4. The page freezes after a lost connection

**Problem.** If the backend restarts, the page stops updating but still looks live.

**Cause**
1. The bridge sends `status: "reconnecting"` (`embed-bridge.ts:180`).
2. `live-port.ts:226-229` only stores a true/false flag. It never tells the rest of the page.
3. `ports.ts:141` already handles a `"disconnected"` message, but only the test port ever sends one.
4. After reconnecting, the backend sees a new client that has not subscribed. The page never subscribes again, so no events arrive, and no gap is noticed.
5. `ports.ts:185` (`resync`) asks for a snapshot but does not subscribe again. If the backend refused the subscription, live events never restart.

**Files**
- `apps/renderer/src/app/live-port.ts` (190-230, 285-300)
- `apps/renderer/src/shell/ports.ts` (103-200)
- `apps/renderer/src/app/live-surfaces.ts` (214)
- `apps/renderer/src/dashboard/DashboardShell.tsx`

**Solution**
1. On `reconnecting`, emit `disconnected` and fail all waiting requests at once with "Connection lost". Today they wait 60 seconds.
2. On `connected`, if this is not the first connection: subscribe, then request a fresh snapshot.
3. On `resync_required`: request the snapshot, then subscribe again from its sequence number.
4. Do not resend commands that change something, such as start, stop or merge. Tell the user instead.
5. Show a header strip: "Reconnecting… last update 12 seconds ago". Dim the old data but keep it readable.
6. Disable buttons that change something while disconnected.

**Done when:** stopping and starting the backend during a run brings the page back to the correct live state within 5 seconds, with no reload and no repeated command.

**Tests:** new `apps/renderer/tests/app/live-port-reconnect.test.ts`: drop during idle, during a run, during a request, and a backend that comes back with a new event history.

---

### A5. Computer load, workers and inbox are never filled in

**Problem.** The screen always shows "GREEN / Normal", 0 workers and nothing waiting for you.

**Cause.** `daemon-store.ts:736-766` waits for `run.state`, `inbox.updated` and `governor.updated`. A search of the backend found nothing that sends them. The top-level `worker.status` event is not sent either. The default at line 283 is GREEN, so missing data looks healthy.

**Solution**

| Section | Source that already exists |
|---|---|
| `workers` | `runtime.activeSessions` from `build-coordinator-runtime.ts` (task, attempt, mode, status, process) |
| `governor` | The live build limits: `pressure`, `executionCap`, `thinkingCap` |
| `inbox` | `ownerQuestions(stateDb)`, already used by `inbox.list`, plus open permission requests and plan warnings |
| `git` | Real branch, changed file count, last commit |
| `budget` | `budget.status` |
| `combination` | `combination.run.status` |

1. Add each section to the A1 builders and to the full snapshot.
2. Change the default from GREEN to "unknown". Outside a build, show "Idle".
3. Read git status in the background with a short cache. Never block the snapshot on it.
4. Remove the handlers for events that nobody sends.

**Files:** `apps/daemon/src/bootstrap/snapshot-sections.ts`, `daemon-store.ts`, `apps/renderer/src/shell/types.ts`, `apps/renderer/src/app/live-port.ts` (317)

**Done when:** a running build shows the correct worker count, a question for you raises the badge within 1 second, and answering it clears the badge.

---

### A6. States are shown as something else

**Problem**
- Failed planning turns into "discovering".
- Paused, stopped or disconnected projects can say "Up to date".
- A paused or failed build can count as running.

**Cause**
- `daemon-store.ts:1151-1190` sets the phase to `discovering` after `pipeline.failed`.
- `readBuildActivity()` (1072) treats every event as "running" unless it is on a short list. `build.paused`, `build.task_failed`, `build.landed` and `build.permission_requested` are not on that list.
- `DashboardShell.tsx:128` uses "Up to date" for everything that is neither running nor rejected.

**Files:** `apps/renderer/src/shell/daemon-store.ts`, `apps/renderer/src/shell/run-status.ts` (new), `apps/renderer/src/dashboard/DashboardShell.tsx`, `ProjectsPanel.tsx`

**Solution**

1. Write one function, `runStatus(view)`, used by every tab. The first matching row wins:

   | State | When | Words | Colour |
   |---|---|---|---|
   | Offline | No connection | Reconnecting | grey |
   | Needs you | Open question or permission request | Waiting for you | amber |
   | Failed | Last run failed | Planning failed / Build failed | red |
   | Paused | Paused by you | Paused | amber |
   | Running | Work is active | Planning / Building / Checking | blue |
   | Stopped | Stopped by you | Stopped | grey |
   | Plan ready | Waiting for approval | Plan ready to review | amber |
   | Complete | All tasks accepted | Build complete | green |
   | Not started | None of the above | Not started | grey |

   If something waits for you while other work continues, show both: "Building · 1 waiting for you".

2. Decide "running" from the real backend state (`build.isRunning`, pipeline running), never from the name of the last event.
3. On failure, keep the stage that failed. Store the failure separately.
4. Remove "Up to date". It does not describe any real state.

**Done when:** the header, Projects, Diagnostics and Spec & Plan always show the same state for the same project.

**Tests:** one test per row, plus `project-phase-stopped.test.ts` extended with failure and pause.

---

### A7. Live step text is thrown away

**Problem.** During architecture and planning, EF Center looks frozen while the chat shows real progress.

**Cause.** The backend sends `pipeline.activity` with a clear sentence in `text`, plus `kind`, `status`, `path`, `index` and `total` (`apps/daemon/src/pipeline/pipeline-activity.ts`). `readBuildActivity()` reads `message`, not `text`, so the sentence is lost and the label becomes the word "activity". The chat uses it correctly in `apps/opencode-plugin/src/server/live-progress.ts`.

These events are also broadcast only, so a page opened later cannot see them. C2 fixes that part.

**Files:** `apps/renderer/src/shell/daemon-store.ts`, `apps/renderer/src/shell/live-activity-state.ts`, `packages/shared-contracts/src/activity-text.ts` (new)

**Solution**
1. Handle `pipeline.activity` before the general `pipeline.*` branch.
2. Keep the latest item as `view.currentStep`, and add every item to the feed.
3. Move the wording functions (`activityLine`, `stepName`, `failureHint`, `formatElapsed`) into `shared-contracts`. Chat and EF Center then always say the same thing.
4. Also handle `planning.repair.*`, `planning.gap`, `planning.files_changed`, and the `slow` and `retrying` stage states.

**Done when:** every progress line in chat also appears in EF Center within 1 second.

---

### A8. A retried stage stays failed

**Cause**
- Backend: `apps/daemon/src/diagnostics/live-activity.ts:369` accepts "started" only when the stage is pending or has no start time. A failed or completed stage that runs again is ignored.
- Screen: `live-activity-state.ts:123` restarts the stage but keeps the old start time, so the timer is too long.

**Solution**
1. In both files: if the stage is not running and "started" arrives, begin a new attempt with a new start time, no end time, and attempt + 1.
2. Do this for `started` only. A `running` heartbeat must not restart a finished stage.
3. Keep earlier attempts so the user can see "Attempt 2 of 3".

**Tests:** fail then retry; complete then run again; a late heartbeat after completion.

---

### A9. Canvas does not refresh during a build

**Cause.** `apps/renderer/src/app/architecture-refresh.ts:29-32` listens for `task.state_changed`, `task.updated`, `build.progress` and `build.completed`. The backend sends only the last one.

**Solution**
1. Listen for `task.state`, `build.task_started`, `build.task_verified`, `build.task_accepted`, `build.task_failed`, `build.task_held` and `build.task_blocked`.
2. Update only the status colour of the affected node. Do not reload the whole graph.
3. Reload the graph only when the architecture itself changes.
4. Keep zoom, position and selection.

**Tests:** extend `apps/renderer/tests/app/architecture-refresh.test.ts`.

---

### A10. Replies can go to the wrong request

**Cause.** `live-surfaces.ts:214` keeps one waiting list per command name. If two requests of the same type run together, or one times out, a reply can go to the wrong one. Example: testing two connections at once.

**Solution**
1. Make `dispatchCanvasRpc` return the request ID.
2. Match replies by that ID. `live-port.ts` already passes it (`tap(method, body, message.id)`).
3. Ignore a reply that arrives after its request timed out.
4. Use time limits that fit: 10 seconds for reads, 60 seconds for connection tests.

**Tests:** two requests answered in reverse order; a late reply after a timeout.

---

### A11. Every update rebuilds everything

**Cause.** `daemon-store.ts:345` returns a full copy of all data on each read. React then thinks everything changed, so `memo` and `useMemo` never help. It is also why Reef restarts (B2).

**Solution**
1. Return the same object while nothing has changed.
2. Replace only the section that changed.
3. Freeze the data in development builds so accidental edits are caught.
4. Give each tab only the sections it needs.
5. Do not send streaming model text through the main view. Keep it in its own small store.

**Done when:** a heartbeat does not redraw Board, Ship or Connections. Check with the React profiler and a render-count test.

---

### A12. The worker feed may count events twice

**What the code shows.** `publishBusEvents()` (`daemon-server.ts:3525`) calls `publishDiscoveryEvents()`, which calls `swarm.observeBus(events)`. Then `publishBusEvents()` calls `swarm.observeBus(events)` again. Many event types have a guard against repeats, so the visible effect is **not confirmed**.

**Solution**
1. First write a test: publish one completed model call and count the worker events, tokens and cost.
2. If anything doubles, observe only once, in `publishDiscoveryEvents()`.

Do this before B2, because Reef will start showing these numbers.

---

## 6. Phase 2: remove invented and misleading information

**One rule for every tab:** if the value is unknown, show "—" or "Not checked yet". Never show a guess, a zero, or green.

### B1. Invented finished steps

**Problem.** Office showed "Planning 4/4" while Diagnostics said planning had not started.

**Cause.** `apps/renderer/src/dashboard/replay-engine.ts` adds completed steps when there is no real activity: "Verified stack contracts & library APIs" (176) and "Captured N product decisions" (159). It also uses "deepseek-chat" as a fallback model (63), invents times from the current clock (59), and gives workers a rank and mood.

**Solution**
1. Delete the invented steps, times, model and mood.
2. Build Office from the real worker feed (B2) and the saved activity feed (C2).
3. With no data, show: "No activity recorded for this project yet."
4. When Reef and Office no longer use this file, delete it.

**Files:** `replay-engine.ts`, `OfficePanel.tsx` (65), `ReefPanel.tsx` (220)

---

### B2. Reef invents numbers and resets

**Problem.** "Bottle 91%" and "94%" at the same moment. The view flickers and loses the selection.

**Cause**
- `ReefPanel.tsx:141` invents context tokens: `800 + (idx % 5) * 400`.
- Line 147 invents the fill level: `0.22 + progress × 0.72`.
- Line 186 invents total tokens: `timeline.length × 4200`.
- Line 236 uses a $16 limit when the real one is unknown.
- Lines 304-309 reset the store and replay everything whenever the data object changes, which is every update (A11).

**A real feed already exists:**
- Backend: `apps/daemon/src/swarm/*`, sent as `swarm.event`, with history from `swarm.events.since`.
- Screen: `apps/renderer/src/swarm/liveSwarmTransport.ts`, `swarmSource.ts`, `swarmRuntime.ts` and `store/*`.

**Solution**
1. Delete `buildSwarmEnvelopes()`.
2. Load history once with `swarm.events.since`, then add live `swarm.event` items.
3. Reset only when the project changes.
4. Keep the selected worker, zoom and replay position.
5. Use one calculation for the bottle and show it in one place. If the limit is unknown, show no percentage.
6. With no workers, show an empty scene and "Workers appear here when a build starts."
7. Label past playback clearly: "Replay" or "Live".

**Files:** `ReefPanel.tsx`, `ReefStage2D.tsx`, `swarm/*`

**Done when:** 5 minutes of a live build cause no reset, and each number matches the backend.

---

### B3. Invented Board progress

**Cause.** `BoardPanel.tsx:86` sets Working = 45%, Verifying = 75%, Integrating = 90%.

**Solution.** Replace the bar with real steps:

```text
Write code ✓ → Tests ● → Review ○ → Merge ○       attempt 2 · 3m 10s
```

---

### B4. Green "Verified" for an unusable engine

**Cause.** `ShipPanel.tsx:50-59` checks only `probe.installed`. An engine that is too old, or whose trust is `disabled`, still gets a green card.

**Solution**

| Situation | Show |
|---|---|
| Installed, ACP supported, trust `conformance_verified` | Green: "Ready" |
| Installed but too old | Amber: "Installed 1.19.6, needs 2.4.5 or newer" |
| Installed but blocked for another reason | Red, with the backend's `message` |
| Not installed | Grey: "Not installed" + Install help |
| Not checked | Grey: "Not checked yet" + Check now |
| Fallback in use | Amber: "Using EF's built-in worker because…" |

Also fix `runtimeSnapshotSection()` in `apps/daemon/src/execution/build-coordinator-runtime.ts`. It reports every runtime except OpenCode as "worker-loop", so a build running through another tool would be named wrongly. This needs the allowed values in `RuntimeSnapshotSectionSchema` extended.

---

### B5. Every model shows "Provider default"

**Cause.** `ShipPanel.tsx:17-27` reads `activeModel`, `discoveryModel`, `architectModel` and so on. The backend sends `roles`.

| Row on screen | Correct field |
|---|---|
| Discovery & Q&A | `models.roles.discoveryPrimary` |
| Discovery reviewer | `models.roles.discoveryStrongerReviewer` |
| Architect | `models.roles.architect` |
| Feature planner | `models.roles.featurePlanner` |
| Task author | `models.roles.taskAuthor` |
| Workers | `models.roles.worker` |
| Narrative writer | `models.roles.narrativeWriter` |

**Solution**
1. Use the shared `ModelRoutingSnapshotSection` type instead of an untyped object.
2. Add `activeBackend` to the section. If Connections has one exclusive backend active, show that model, because it is the one used.
3. Show spent, reserved and limit together: "$0.12 spent · $0.03 reserved · $5.00 limit".
4. Remove the "Integrators" row unless the backend has such a role.

---

### B6. Git Branch shows the phase

**Cause.** `daemon-store.ts` writes the phase into `project.branch` (for example lines 1169 and 1187).

**Solution**
1. Stop writing the phase there.
2. Use the new `git` section: branch, changed files, last commit.
3. Show "No git repository" when there is none, with a **Set up git** button (`workspace.setupGit`).

---

### B7. Ship and Connections disagree about OpenCode

**Cause.** Two separate rules:

| Used by | File | Minimum |
|---|---|---|
| Build engine | `packages/runtime-adapters/src/opencode/types.ts:5` | 2.4.5 (up to 2.99.99) |
| Connections | `packages/providers/src/policy/bundled-payload.ts:136` | 0.5.0 |

You have 1.19.6. Connections accepts it and the build engine refuses it, so builds use the built-in fallback worker.

**Solution**
1. Decide the correct minimum by testing 1.19.6 with the existing engine checks. See [Decisions](#13-decisions-for-you).
2. Keep the number in one place and import it in both packages.
3. If the two uses really differ, say so: "Ready for chat · Too old for builds".

---

### B8. Diagnostics does not show real checks

**Cause (`DiagnosticsPanel.tsx`)**
- "ACTIVE" is fixed text (117).
- **Run Health Check** only checks the coding tool, and the result appears on Ship (92).
- The log lines are made from screen state, not from the log file.
- The success rate uses only the last 50 calls and is always green.
- Average time includes calls that have not finished.
- The export says it includes daemon logs, but it does not. If it fails, it says "Diagnostics snapshot captured." (74).

**Real services already exist** in `apps/daemon/src/diagnostics/`: `self-check.ts`, `log-reader.ts`, `metrics-aggregator.ts`, `bundle-exporter.ts`, `crash-dump-indexer.ts`. `diagnostics.metrics` and `diagnostics.bundle` are served by `apps/daemon/src/server.ts:78-83`.

**Solution**
1. Show the real connection state, process start time and last event time.
2. Add a `diagnostics.selfCheck` command around `self-check.ts`. Show each check on this tab with pass or fail and a fix.
3. Add a `diagnostics.logTail` command around `log-reader.ts`, with secrets removed. Allow filter by level and search.
4. Calculate success rate from finished calls only, and include rejected answers as failures (C3).
5. Export through `diagnostics.bundle`. Show the saved file path. Show the real error if it fails.

---

### B9. Connections says "none" while checking

**Cause.** `getConnectionsCatalogRpc` (`apps/daemon/src/connections/connections-hub-rpc.ts:289`) waits for every tool check, local model server and live model list. Until then the page falls through to "No AI backend active yet" (`ConnectionsPanel.tsx:638`).

**Solution**
1. Split the answer:
   - **At once:** active backend, saved keys, routing, last known tool results with their age.
   - **Later:** each tool sends its own result as it finishes, through `connections.updated`.
2. Each card has its own state: Checking, Ready, Needs sign-in, Not installed, Too old, Check failed.
3. Give each check its own time limit. One slow tool must not hold the others.
4. Header while loading: "Checking your connections…".

**Done when:** the active backend and saved keys appear within 1 second.

---

### B10. Success shown after a failure

**Cause.** `ConnectionsPanel.tsx` hides errors with `.catch(() => undefined)` in four places:

| Line | Action | Effect today |
|---|---|---|
| 456 | Cancel sign-in | Failure hidden |
| 602 | Turn a connection on or off | Failure hidden |
| 607-609 | Remove a connection | Says "Connection removed" even if it was not |
| 613 | Gemini permission | Failure hidden |

**Solution:** show success only after the backend confirms it. Otherwise show the error and keep the old state. Removing a key is a security matter, so this one is P0. Ask before removing.

---

### B11. Projects shows guesses

**Cause.** `ProjectsPanel.tsx:58` and the summary handler turn a missing phase into "Discovery" and missing spend into 0. Raw words such as `discovering` and `stopped` are mixed in. Errors from `projects.summary` are ignored.

**Solution**
1. Use `runStatus()` words (A6). Show "Not started" for no phase and "—" for unknown spend.
2. Show the reason behind "1 pending" as text, with an **Answer** button.
3. Show **Resume** only when the project can really be resumed.
4. If the list cannot be loaded, keep the old list and show "Could not refresh" with a Retry button.
5. In the timeline view, mark a stage done only when the backend says so. Today it marks every earlier stage as done.

---

### B12. X-Ray for new projects

**Solution:** when there is no scan, hide the health counters. Show "This project has not been scanned. These are the planned parts." List the planned parts without health labels. Hide rows with 0 files and 0 tasks. Add **Scan now** (`brownfield.rescan`) once code exists.

---

### B13. Spec & Plan guesses

**Cause (`SpecPlanPanel.tsx`)**
- Lines 15-26 create tasks from architecture parts, with band "wave1" and level "Mid".
- Line 407 says "All active unit checks pass" whenever the list of bad checks is empty, even if no check has run.

**Solution**
1. Remove the guessed tasks. Show: "No plan yet. The architecture has 9 parts", plus an Open Canvas button.
2. Checks have three states: Not run, Passed (n), Problems (n).
3. While planning runs, show the live step (A7) instead of "Generating architecture…".

---

## 7. Phase 3: the Now page and the activity feed

### C1. One page that says what is happening

**Files:** `apps/renderer/src/dashboard/NowPanel.tsx` (new), `DashboardShell.tsx`, `dashboard/types.ts`

It answers three questions: what is happening, is it going well, and do I need to do anything?

```text
┌──────────────────────────────────────────────────────────────┐
│ todo2 · Architecture · attempt 2 of 3 · 1m 42s         ● Live │
│ Checking the design for missing parts (step 4 of 7)          │
│ Copilot gpt-4o · $0.12 of $5.00            [Pause]  [Stop]   │
├──────────────────────────────────────────────────────────────┤
│ Questions ✓ → Spec ✓ → Research ✓ → Architecture ● → Plan ○  │
│           → Build ○ → Check ○ → Ready ○                      │
├──────────────────────────────────────────────────────────────┤
│ NEEDS YOU (1)                                                │
│ The build wants to run: npm install      [Allow once] [Deny] │
├──────────────────────────────────────────────────────────────┤
│ WORKING NOW                                                  │
│ Worker 1 · Add login form · running tests · 3m 10s           │
├──────────────────────────────────────────────────────────────┤
│ ACTIVITY   [All] [Problems] [Files] [Checks] [Models]        │
│ 00:14:09 ✗ Design rejected: 20 problems           [Details]  │
│ 00:13:51 ✓ Model replied in 18s                              │
└──────────────────────────────────────────────────────────────┘
```

The values above are examples.

**Rules**
1. The headline is always a sentence, never an event name.
2. No update for 30 seconds: "Still working. No update for 30s." After 2 minutes, add **View details** and **Stop**.
3. Show time left only after at least 3 tasks have finished, and call it an estimate.
4. When idle, show the next useful step, for example "Your plan is ready. Review it."

---

### C2. One saved activity feed

**Problem.** Information is split between thinking blocks (max 50), files (max 200) and one "last event". Pipeline stages and live steps are not saved, so a restart loses them.

**Files**

| File | Change |
|---|---|
| `packages/shared-contracts/src/packets/activity.ts` | New: item format |
| `packages/shared-contracts/src/activity-text.ts` | New: event to sentence, shared with chat |
| `apps/daemon/src/diagnostics/activity-feed.ts` | New: store and read items |
| `apps/daemon/src/bootstrap/daemon-server.ts` | Add `activity.since`; feed all events in |
| `apps/renderer/src/shell/activity-store.ts` | New: list on the screen |
| `apps/renderer/src/dashboard/ActivityFeed.tsx` | New: shared list component |
| `apps/opencode-plugin/src/server/live-progress.ts`, `progress.ts` | Use the shared text |

**Item format**

```ts
type ActivityItem = {
  id: number;              // goes up by one per project
  at: number;
  stage: "discovery" | "spec" | "research" | "architecture" | "planning"
       | "coding" | "checking" | "merging" | "audit" | "setup" | "system";
  kind: "step" | "model" | "file" | "task" | "check" | "merge" | "permission" | "problem";
  status: "started" | "done" | "failed" | "rejected" | "waiting" | "info";
  text: string;            // one plain sentence
  reason?: string;         // why it failed, in plain words
  taskId?: string;
  attempt?: number;
  step?: { index: number; total: number };
  path?: string;
  model?: string;
  durationMs?: number;
  costMicroUsd?: number;
  detail?: string;         // technical text, hidden by default
};
```

**Storage**
1. Save beside the project database in the EF profile folder, not in the workspace. The workspace was deleted once already.
2. Keep the last 2,000 items on disk and 500 on the screen.
3. Do not save heartbeats.
4. Remove keys and tokens before saving.
5. A failed write must never stop a build.

**Events to include**

| Event | Sentence |
|---|---|
| `pipeline.activity` | The backend's own text |
| `pipeline.stage` | "Architecture started" / "finished in 2m" / "is taking longer than usual" |
| `pipeline.failed` | "Planning failed: …" |
| `planning.repair.pass` | "Fixing the plan, pass 2" |
| `planning.gap` | "Missing from the plan: …" |
| `build.wave_scheduled` | "Starting 3 tasks" |
| `build.task_started` | "Started: Add login form (attempt 1)" |
| `build.task_blocked` | "Waiting for: Create database" |
| `build.task_held` | "On hold: …" |
| `build.task_red_before_green` | "New tests fail as expected before the code is written" |
| `build.check_executed` | "Check passed: login works" / "Check failed: …" |
| `build.task_audit` | "Code review found 2 problems" |
| `build.task_verified`, `build.task_accepted` | "Verified" / "Accepted: Add login form" |
| `build.task_failed` | "Failed: Add login form. Reason: …" |
| `build.permission_requested` | "Waiting for you: allow npm install?" |
| `build.install_needs_permission`, `build.install_failed` | "Packages need your permission" / "Install failed" |
| `build.typecheck_failed` | "Type check failed in 3 files" |
| `build.wiring_*` | "Connecting the parts" / "Parts connected" |
| `build.merge_started`, `_resolved`, `_rejected` | "Merging" / "Conflict solved" / "Merge rejected in 2 files" |
| `build.feature_landed`, `build.landed` | "Feature added" / "Merged into your branch" |
| `build.runtime_degraded` | "Limited process control on this computer" |
| `build.baseline_excluded` | "4 files were left out" |
| `build.paused`, `build.stopped`, `build.completed` | "Paused" / "Stopped" / "Build complete" |
| `sweep.*`, `brownfield.*`, `recovery.*`, `combination.*` | A sentence for each |

An unknown event is saved as a hidden technical item, and a test reports it, so new events are not silently lost.

**Done when:** restarting the backend and the page keeps the full recent history.

---

### C3. Say whether an answer was accepted

**Problem.** The `todo2` timeline has 12 architecture calls, all "completed", with the same label. The result was in fact rejected with 20 problems.

**Files:** `apps/daemon/src/models/model-gateway.ts` (1551, 1844, 2116, 2313), `apps/daemon/src/pipeline/architecture-stage.ts`, `planning-stage.ts`, `apps/daemon/src/diagnostics/live-activity.ts`

**Solution**
1. Give every call a purpose: "Outline", "Part 2 of 5: data model", "Fix 20 problems".
2. Add `attempt` and `partIndex` / `partTotal`.
3. After checking the answer, send `model.answer.checked {callId, accepted, problemCount, firstProblems[]}`.
4. Show the two results separately: "Replied in 18s", then "Rejected: 20 problems" or "Accepted".
5. Group repeats: "Architecture · 12 calls · 4 attempts", which opens for the details.

---

### C4. Errors people can understand

**Problem.** The footer shows text such as `skeleton.ok is not allowed`, cut off on the left.

**Files:** `packages/shared-contracts/src/activity-text.ts` (`failureHint` moves here), `apps/renderer/src/dashboard/ErrorCard.tsx` (new)

**Solution.** One error card, used everywhere:

```text
✗ The design was rejected
  The model's answer did not match the required format (20 problems).
  What to do: try again, or use a stronger model for Architecture.
  [Try again]  [Change model]  [Technical details ▾]  [Copy]
```

| Problem type | Plain words | Main button |
|---|---|---|
| Wrong answer format | The model's answer did not match the required format | Try again / Change model |
| No key or signed out | EF has no working AI connection | Open Connections |
| Quota used up | Your plan limit is reached | Switch connection |
| Budget reached | The project reached its spending limit | Raise the limit |
| Timeout | The model did not answer in time | Try again |
| Tests failed | The code did not pass its tests | View the failing test |
| Merge conflict | Two tasks changed the same file | View files |
| Unknown | Something unexpected went wrong | Copy details |

Long text wraps. Cut only at the end, never at the start, and the full text can always be opened.

---

### C5. Task drawer

Clicking a task anywhere opens the same drawer.

**Files:** `apps/renderer/src/dashboard/TaskDrawer.tsx` (new). Review the existing, unused parts in `apps/renderer/src/cockpit/inspector`, `inbox`, `stop-card` and `health` before writing new ones.

| Part | Content | Source |
|---|---|---|
| Goal | Title, requirement, files it may change | `plan.tasks` |
| Status | Step, attempt, elapsed time, model, cost | board section |
| Why it waits | Hold, blocker, question | board section |
| Attempts | Result and reason of each | board and activity feed |
| Checks | Name, passed or failed, failure text | `build.check_executed` |
| Changes | Files and diff | `diff.get`, `fetchDiffRange` |
| Log | Output in parts | `fetchLogChunk` |

---

## 8. Phase 4: controls

### D1. Buttons that do nothing

| Button | Sends | Fix |
|---|---|---|
| Pause Build (`BoardPanel.tsx:262`) | `pause-build` | `build.pauseProject {projectId}` |
| Pause Run (`OfficePanel.tsx:390`) | `pause-build` | Same |
| Start / Resume (`BoardPanel.tsx:265`) | `plan-approve-start`, even when paused | Split: **Start** = approve and start, **Resume** = `build.resume` |
| Start Combination Audit (`CombinationPanel.tsx:44`) | `combination:start` | `combination.audit.start` |
| Export Cloud Handoff (`CombinationPanel.tsx:47`) | `combination:export-handoff` | `combination.handoff.export` |

`shell.ts` currently accepts unknown commands without any message. Change it to show "This action is not available" and record it in Diagnostics.

Replace command text with a typed list, `apps/renderer/src/shell/commands.ts`. A misspelled command then fails type checking.

---

### D2. Results are never shown

**Cause**
- `shell.ts:831` turns replies into `planMessage`. No file in `dashboard/` displays it.
- `bind-page.tsx:230-272` ignores replies for `resume.*`, `dev.*`, `diagnostics.*`, `run.pause`, `projects.setForeground` and `preview.*`.
- `shell.ts:400` sets the state to "paused" before the backend agrees.

**Files:** `apps/renderer/src/shell/action-tracker.ts` (new), `shell.ts`, `bind-page.tsx`, `live-port.ts` (43)

**Solution**
1. Track each action by request ID: working, done, failed.
2. While working, the button shows progress and cannot be pressed twice.
3. On success, show a short message. On failure, show an error card near the button.
4. Do not change the state on screen until the backend confirms it. Show "Pausing…" until then.
5. Add every new command to `FORWARDED_RPC_METHODS` in `live-port.ts`. Replies to commands missing from that list are dropped.

---

### D3. Controls to add

All of these backend commands exist today, and some already work from chat. "Ask first" means a confirmation that states exactly what will happen.

| Control | Command | Place | Ask first |
|---|---|---|---|
| Pause this project | `build.pauseProject` | Header | No |
| Resume | `build.resume` | Header | No |
| Stop | `build.stop` | Header | Yes |
| Allow or deny a request | `build.permissionAnswer {attemptId, requestId, decision}` | Now | It is the question |
| Answer a question | `inbox.resolve {id, resolution, answer}` | Now | No |
| Model for each role | `models.roles.get`, `models.roles.set` | Models & Budget | No |
| Thinking effort | `planning.effort.get`, `planning.effort.set` | Models & Budget | No |
| Worker crew | `crew.get`, `crew.set` | Plan | No |
| Project spending limit | `budget.setCap {capMicroUsd}` | Models & Budget | When raising |
| Daily spending limit | `budget.setDailyCap` | Models & Budget | When raising |
| Restart from a stage | `resume.status`, `resume.run` | Stage bar | Yes: says what is redone |
| Accept plan warnings | `plan.acceptWarnings` | Plan | Yes: lists the warnings |
| Undo | `undo.list`, `undo.preview`, `undo.execute` | Activity | Yes: shows the preview |
| Fix it myself | `humanFix.start` | Task drawer | No |
| Check release readiness | `ship.readiness` | Ship | No |
| Merge to your branch | `landing.preflight`, `landing.execute`, `landing.undo` | Ship | Yes: branch and files |
| Audit controls | `combination.wave.start`, `wave.pause`, `blocker.resolve` | Combination | No |
| Scan existing code | `brownfield.rescan`, `brownfield.cancel` | X-Ray | No |
| Archive or restore a project | `project.archive`, `project.unarchive` | Projects | No |
| Delete a project | `project.delete` | Projects | Yes: type the name |
| Start the preview | `preview.start` | Preview | No |

**Rules**
1. Disable a control that cannot work now, and say why: "Pause is available while a build runs."
2. Changing a model or effort applies to the **next** model call. Say so next to the control.
3. Keep planning effort at `high` by default.
4. Use `build.pauseProject`, not `build.pauseAll`, for one project.
5. "Delete project" must say whether your files on disk are deleted.
6. Reuse the wording in `apps/opencode-plugin/src/gui/permission-cards.ts`, so the chat and EF Center cards match. Answering in one place must close the card in the other.

**Later, needs new backend work:** edit a task, skip a task, change task order, retry only one task, change the model for one task.

---

## 9. Phase 5: simpler UI

### E1. From 12 tabs to 5 groups

| Group | Contains | Old tab IDs |
|---|---|---|
| **Now** | Status, needs you, activity | new: `now` |
| **Plan** | Spec & Plan, Canvas, X-Ray | `spec-plan`, `canvas`, `xray` |
| **Build** | Board, Team (Office or Reef view) | `board`, `office`, `swarm` |
| **Result** | Preview, Ship, Combination | `preview`, `ship`, `combination` |
| **System** | Connections, Models & Budget, Diagnostics | `connections`, `diagnostics`, new: `models` |

1. All Projects becomes a project switcher in the header, with a "See all" page (`projects`).
2. Keep all old tab IDs working. The plugin opens tabs with `tab=<id>`.
3. Remember the last open tab for each project.
4. Badges: Now shows items waiting for you. Build shows failed tasks.

**Files:** `apps/renderer/src/dashboard/types.ts` (46), `DashboardShell.tsx`, `apps/renderer/src/app/embed.ts`

### E2. Simple words

| Now | New |
|---|---|
| Governor GREEN | Computer load: normal |
| Traceability passed | Every requirement has a task and a check |
| Paperwork cap | Planning share of the cost |
| Wall clock | Estimated time |
| Probe coding runtime | Check coding tool |
| Unsandboxed opt-in | Run on this computer without isolation |
| Brownfield / greenfield | Existing code / new project |
| Integrating | Merging |
| Hold | On hold |
| harnessd | EF backend |

Keep the technical word in the details, where it helps with support.

### E3. Colours and layout

1. Each colour has one meaning:

   | Meaning | Colour today | Always with |
   |---|---|---|
   | Working | `#22d3ee` | moving dot + word |
   | Verified, done | `#34d399` | ✓ + word |
   | Needs you, warning | `#fbbf24` | ! + word |
   | Failed | `#f43f5e` | ✗ + word |
   | Not started, unknown | grey | ○ + word |

2. Move the colours written inside the `.tsx` files into variables in `dashboard.css`, with light and dark values. Many panels use fixed white text (`#fff`), which will not suit light mode.
3. Design for a 400 px panel first, then 800 and 1280. Use container queries, because the panel width matters, not the window width. Today `dashboard.css` uses 5 window-width rules between 820 and 1050 px.
4. Below 600 px: tables become cards, two columns become one, tabs become a menu.
5. Use glow only for something that needs attention.
6. Use the same height for loading and loaded states, so the page does not jump.

### E4. Easy to use for everyone

1. Every control works with the keyboard and shows focus.
2. X-Ray rows and Board cards become real buttons.
3. New items in "Needs you" are announced to screen readers. The activity feed is not, because it would be too noisy.
4. Follow the system's reduced-motion setting everywhere. The Reef files (`swarm.css`, `reefViews.css`) already do. `dashboard.css`, which styles Office and the live dots, does not.
5. Smallest text size 12 px, with readable contrast.

---

## 10. Every tab: what changes

| Tab | Remove | Add | Problem IDs |
|---|---|---|---|
| **Now** (new) | — | Status, stages, needs you, workers, activity | C1, C2 |
| **Canvas** | Full reload during a build | Live task colours, "updated 5s ago", keeps your position | A9 |
| **Spec & Plan** | Guessed tasks, false "checks pass" | Live step, warnings with Accept, crew choice, restart from a stage | B13, D3 |
| **Board** | Fake percentages, dead Pause | Real steps, hold reasons, blockers, attempt, model, cost, drawer | A2, A3, B3, D1 |
| **Office** | Invented steps, ranks and moods | Real workers and what each is doing | B1, D1 |
| **Reef** | Invented tokens and fill, resets | Real feed, stable selection, Live or Replay label | A12, B2 |
| **Preview** | "Start Build" as the only choice | Start preview, server status, start error, open in browser | D3 |
| **Ship** | False green, wrong branch, wrong models | Readiness list, real branch, merge check, merge, undo | B4-B7, D3 |
| **Diagnostics** | Fixed "ACTIVE", made-up log | Real checks, real log, correct rates, real export | B8 |
| **All Projects** | Fake phase and $0.00 | Reason for "pending", archive, delete, open folder | B11, D3 |
| **X-Ray** | UNKNOWN labels on new projects | Scan now, scan progress, cancel | B12, D3 |
| **Combination** | Dead buttons | Live progress, findings, blockers, start and pause, handoff path | D1, D3 |
| **Connections** | False "none", hidden failures | Saved data at once, state per tool, confirm before removal | A10, B9, B10 |
| **Models & Budget** (new) | — | Model and effort per role, limits, spend by stage | B5, D3 |

**Combination detail.** `CombinationPanel.tsx` says "Not run yet" because the snapshot has no `combination` section. `apps/renderer/src/app/combination-surface.ts` already has a reader for that data, so use it.

**Preview detail.** Preview is separate web content. Never give it access to EF Center commands.

---

## 11. Phase 6: tests and release

### Tests that stop these bugs coming back

| Test | Stops |
|---|---|
| Replay the recording: live view = fresh snapshot after each event | A1, A2, A5 |
| Every event the screen listens for is sent by the backend | A5, A9 |
| Every event the backend sends is handled or on an "ignored on purpose" list | A7, C2 |
| Every button command has a handler | D1 |
| Every command used has its reply forwarded | D2 |
| Shared types used on both sides | A3, B5 |
| Drop and restore the connection | A4 |
| Empty project: no tab shows a guess, a zero or green | B1-B13 |
| 100 heartbeats do not reset Reef or redraw Board | A11, B2 |
| Failed command never shows success | B10, D2 |

### Situations to try in a throwaway copy

This list is the minimum. The full list is the 50 situations in `EF_BACKEND_PLAN.md`, section 11, with the way to check them in its section 20.

1. New project: questions, spec, research, architecture, plan.
2. Architecture rejected, then retried successfully.
3. Build with one failed task, one retry and one permission request.
4. Pause, resume and stop.
5. Backend restart during planning, and again during a build.
6. Two projects working at the same time.
7. Spending limit reached.
8. No AI connection at all.
9. Every tab at 400, 800 and 1280 px, light and dark.

### Commands

```powershell
npx tsc -b
```
```powershell
pnpm test:file apps/renderer/tests/app/live-port-reconnect.test.ts
```
```powershell
pnpm test:changed
```

- Run tests in small groups, because this laptop has crashed under heavy load.
- Do not start the EF app or backend from an AI agent's shell. Files created there may not be visible to the real app.

### Release

1. Build the backend, the page and the plugin.
2. Update the installed copy. The desktop shortcut runs that copy, so it keeps showing the old screen until this is done.
3. Restart, then check that Diagnostics shows the new version.
4. Commit, push and release only after your OK.

---

## 12. Work order and file ownership

> The leading order is now in `EF_BACKEND_PLAN.md`, section 20. It keeps the dependencies of the table below.

| Step | Items | Why now | Depends on |
|---|---|---|---|
| 1 | Phase 0 | Protect current work | — |
| 2 | A2, D1, B4, B5, B6, B10, B13 | Small fixes that remove the worst false information | 1 |
| 3 | A4, A6, A8, A10 | Correct state and recovery | 1 |
| 4 | A1, A3, A5, A11 | The main data repair | 3 |
| 5 | A7, A9, C2, C3 | Live planning and architecture | 4 |
| 6 | C1, C4, D2 | The Now page, clear errors, button results | 5 |
| 7 | A12, B1, B2, B3 | Real Reef, Office and Board | 4 |
| 8 | B7, B8, B9, B11, B12 | Honest system tabs | 4 |
| 9 | C5, D3 | Task drawer and all controls | 6 |
| 10 | E1-E4 | Final layout | 6, 9 |
| 11 | Remaining Phase 6 checks, release | Confirm everything together | all |

Tests for each item are written with that item, not at the end.

**Files only one agent may edit at a time**

| File | Used by steps |
|---|---|
| `apps/renderer/src/shell/daemon-store.ts` | 2, 3, 4, 5 |
| `apps/daemon/src/bootstrap/daemon-server.ts` | 4, 5, 8 |
| `apps/renderer/src/shell/shell.ts` | 2, 6, 9 |
| `apps/renderer/src/app/live-port.ts` | 3, 4, 6, 9 |
| `apps/renderer/src/dashboard/DashboardShell.tsx` | 3, 6, 10 |

**Can run side by side after step 4:** step 7 (Reef and Office files) and step 8 (Connections, Diagnostics, Projects and X-Ray files). They share `daemon-server.ts`, so step 8's backend changes go first.

**For every item given to an agent, include:** the problem text, the cause, the file list, the numbered solution, the "done when" line, and the test. The agent must not mark an item done without the test result.

---

## 13. Decisions for you

| # | Question | Recommendation |
|---|---|---|
| 1 | Which OpenCode version should builds require? | Test 1.19.6 with the engine checks first. If it passes, lower the minimum. If not, keep 2.4.5 and explain it clearly on screen. |
| 2 | 5 groups instead of 12 tabs? | Yes. Old links keep working. |
| 3 | Keep both Office and Reef? | Keep both as two views of one Team page, using the same real data. |
| 4 | Should Now be the first page? | Yes. Canvas can open by itself when the architecture is ready. |
| 5 | How long to keep activity? | Last 2,000 items for each project. |

---

## 14. What was not checked

- The app was not run. The reconnect freeze (A4), Reef resets (B2) and timing claims come from reading code.
- A12 (double counting) is a suspicion from the code, not a confirmed bug.
- `ConnectionsPanel.tsx`, `ReefStage2D.tsx`, `dashboard.css` and the Canvas code were only partly read. More small issues are likely there.
- The existing tests were listed, not run. It was not checked which of these problems they already cover.
- The other agent's reported fixes were not verified.
- The exact inputs of some commands in D3 must be read from their handlers before connecting them. Inputs are shown only where they were confirmed.

**Correction to the earlier chat summary:** it said a background project's build could publish the wrong project's board. That is wrong for builds and planning: those events already run inside their own project's scope (`daemon-server.ts:915-996`, `project/project-scope.ts`). The two-project test in Phase 6 stays as protection.
