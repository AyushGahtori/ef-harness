# 29 — Startup speed: findings and implementation plan

Written 2026-12-12. Carried out the same day; see **Results** first, because measuring changed several findings.

## Results

Three instrumented launches with nothing to rebuild (times from running `ef`):

| Moment | Launch 2 | Launch 3 |
|---|---|---|
| Window ready | 5.4 s | 4.6 s |
| Backend connected | 11.8 s | 10.7 s |
| Context panel, saved data | 22 s | 21 s |
| Context panel, live data | 25 s | 24 s |

The first launch, which did rebuild, reported the window at 20 s and the backend at 30 s.

| Step | Outcome |
|---|---|
| Saved panel drawn before the daemon answers | Done. Live data now follows about 3 s after saved. |
| Needless rebuild (F1) | Done: `dist/.ef-built` stamp. The plugin builds after the daemon is started. |
| Parallel status and questions reads | Done. |
| Plugin screen load (F8) | Done earlier: listed 1.5 s after page load, evaluated 0.7 s later. |
| Own start time (F4) | **Dropped.** Measured 0.25 s, not 1.4 s (profiling inflated it). |
| Database check (F5) | **Dropped.** Measured 0.1 s, not 1.2 s. |
| Lazy imports (F3) | **Dropped.** The graph is about 2,900 files and 5.5 s. Bundling and the compile cache gave no gain; the one isolated candidate (test tooling) is under 1 s. A real gain needs a large restructuring of `daemon-server`. |
| Snapshot warm-up (F7) | **Not done.** The panel does not call `snapshot.get`. |

**What is left:** about 8 s between the main window loading and the saved panel appearing, of which the plugin takes 2 s. The rest is OpenCode's own session view in dev mode. The next thing to try is running a built app instead of the Vite dev server; its gain has not been measured.

## Goal

| Moment | Now | Target |
|---|---|---|
| `ef` start → window process spawned | 4.5–11.4 s | ≤ 2 s |
| `ef` start → backend connected | 9.3–49.7 s | ≤ 8 s |
| Main window shown → Context panel with data | seconds, varies | ≤ 1 s (saved), ≤ 3 s (fresh) |

## Findings

Numbers are from this machine. "Measured" means timed; "read" means taken from the code.

| # | Finding | Evidence |
|---|---|---|
| F1 | **`ef` rebuilds the plugin on every launch.** Staleness compares sources against the *oldest* output. `dist/server/index.js` is only rewritten by `tsc` when it changes, so it stays old (12-11 22:00) and every later source edit looks newer forever. | Measured file times; `buildTimeMs` in `scripts/bin/ef.mjs`. Costs about 7 s, serially, before the daemon is spawned. |
| F2 | The daemon takes about 9 s from spawn to listening, running alone (16–23 s through `ef`, which includes F1). Bundling does not help: 8.6 s cold, 9.5 s warm, 9.5 s unbundled. | Measured. |
| F3 | Most of that is loading the module graph before any code runs. A CPU profile shows module wrapping 4.1 s, file opens 2.7 s, then stat, read and compile. The entry imports 20+ packages eagerly, including ones startup never uses (the dictation vocabulary alone is 0.4 s). | Measured with `--cpu-prof` (profiling inflates the total). |
| F4 | The daemon asks Windows for **its own** start time with a synchronous PowerShell call: 1.4 s. | Profile; `packages/db/src/state-db/process-identity.ts`. |
| F5 | `PRAGMA quick_check` on the 27 MB project database runs synchronously at open: 1.2 s. I earlier called it a full integrity check; it is the quick one. | Profile; `runStartupChecks`. |
| F6 | The plugin's `status()` runs up to five daemon calls one stage after another, each with a 3 s bound. On a cold daemon these add up. | Read; `rpc-handlers.ts`. |
| F7 | The first `snapshot.get` waits for startup probes and runs a sandbox probe: 4.2 s. | Measured once from the daemon log. |
| F8 | Window: the plugin screen imported 14 modules (13 s on a cold dev server). **Fixed**: only required modules load, common ones start at app boot, failures retry, the panel draws its saved data. | Measured before the fix. |
| F9 | In one launch, main listed the plugin screens 26 s after the loader mounted. **Cause not known.** Plugin `setup` returns in ~20 ms, so it is not waiting on the daemon there. | Measured once. |
| F10 | Timings swing widely with machine load. The last launch: window spawn 11.4 s, backend 49.7 s, and even the CLI hash took 1.2 s instead of 0.17 s. A code indexer and Claude processes were using CPU. | Measured. |

## Plan

### Step 0 — A trustworthy measurement (first)
- `ef --timing` also prints: daemon spawned, daemon listening, plugin screen ready, panel first data.
- The window writes the last two as one log line each, kept permanently.
- A script runs 5 launches and reports median and worst. Every later step is judged by it.
- Why: single launches swing by 40 s, so one number proves nothing.

### Step 1 — Stop the needless rebuild (F1)
- Decide staleness per build output (gui, server), or write a build stamp after a successful build and compare against that.
- Spawn the daemon **before** any plugin rebuild; they are independent.
- Expected: 7–11 s off most launches. Small and low risk. Test: the existing `ef` launcher tests plus one for "gui edited, server unchanged".

### Step 2 — Daemon boot (F2–F5)
1. **Own start time (F4).** A tiny entry file starts the query asynchronously, then imports the daemon, so it overlaps module loading. The value still comes from the same Windows query, so lock ownership checks are unchanged. Expected: ~1.4 s.
2. **Lazy imports (F3).** First add per-module load timing and list the slowest. Then load on first use whatever startup does not need (dictation, brownfield scan, ship/deploy, research, portability, investigations are candidates). Expected: 2–4 s, **an estimate until the timing is run**.
3. **Integrity check (F5).** Open and listen first, then run `quick_check` before the first write. Skipping it is not proposed: the corrupt-database healing depends on it. Expected: ~1.2 s off the wait. Highest risk here, so it goes last with its own tests.

### Step 3 — First requests (F6, F7)
- Run the independent parts of `status()` together instead of in stages.
- After listening, prepare the foreground project's snapshot and sandbox result in the background, and cache the sandbox probe.
- Expected: most of the 4–10 s cold first read.

### Step 4 — The unexplained 26 s (F9)
- Use the Step 0 log lines to time: service ready → plugin loaded → main lists screens.
- Fix only after the cause is seen.

### Step 5 — Housekeeping
- The fork changes (`module.ts`, `plugin-gui-machine.ts`, `plugins.tsx`, the removed Context tab) are uncommitted, and the fork's remote is upstream OpenCode. They need your own fork remote, or a patch file kept in `ef-harness`. Your decision.
- `feat/live-draft-files` and `ui/context-panel-redesign` are local only. Push when you say.

## Order and effort

| Order | Step | Gain | Risk | My time |
|---|---|---|---|---|
| 1 | Step 0 measurement | none, but makes the rest provable | low | 20–30 min |
| 2 | Step 1 rebuild fix | large | low | 15–20 min |
| 3 | Step 2.1 start time | ~1.4 s | low | 15 min |
| 4 | Step 3 first requests | large on cold start | medium | 30–45 min |
| 5 | Step 2.2 lazy imports | 2–4 s (estimate) | medium | 45–60 min |
| 6 | Step 4 investigation | unknown | low | 30 min |
| 7 | Step 2.3 integrity check | ~1.2 s | high | 30 min |

The times are rough and include waiting on launches.

## What this will not fix
- Running in dev mode: the dev server compiles on demand. A packaged build would remove that whole cost, and is a separate piece of work.
- Machine load. A busy CPU will still slow a launch.
