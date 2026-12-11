# DROPPED ledger review

Generated during task 10 (docs/handoff/10-final-test-lockin.md). Lists every migration ledger row whose status begins with DROPPED:, grouped by area, for owner approval or objection.

**NEEDS-OWNER** — drop reason looks weak: mentions `slow` or `flaky`, is empty, or gives no substantive justification.

Rows that cite coverage gaps, retired Electron shell behaviour, finished spikes, or aggregator-only files still need your review, but are not auto-flagged unless the reason itself is weak.

| Metric | Count |
|---|---:|
| DROPPED rows | 124 |
| NEEDS-OWNER (weak reason) | 0 |
| Areas with drops | 6 |

## AREA-APP (5)

| Old file | Test title | Reason | Flag |
|---|---|---|---|
| tests/e2e/full-lifecycle/journey-cli-and-api.test.ts | passes headless CLI purity and backend API concurrency contracts | headless CLI and backend API contracts; no smoke step and no planned journey covers them (coverage gap, Lane 8 to decide) |  |
| tests/e2e/full-lifecycle/journey-multi-project-broker.test.ts | runs Project A and Project B under one harnessd without port or quota clashes | two projects under one daemon; no smoke step and no planned journey covers it (coverage gap, Lane 8 to decide) |  |
| tests/e2e/tests/security-audit.test.ts | (no it/test titles parsed) | aggregator of the old full-lifecycle suite; it has no test of its own |  |
| tests/e2e/tests/security-audit.test.ts | (no it/test titles parsed) | aggregator file with no test of its own; it only imported release tests that the release project already collects |  |
| tests/e2e/tests/security-audit.test.ts | (no it/test titles parsed) | aggregator file with no test of its own; it only imported release tests that the release project already collects |  |

## AREA-BOOT (8)

| Old file | Test title | Reason | Flag |
|---|---|---|---|
| apps/daemon/tests/bootstrap/harnessd.test.ts | survives the parent process exiting | this behaviour needs a sim-task or detached-parent journey that daemon.system does not yet cover; gap recorded in the Lane 2 report |  |
| apps/daemon/tests/bootstrap/harnessd.test.ts | stops an active task once and replays the same op_id | this behaviour needs a sim-task or detached-parent journey that daemon.system does not yet cover; gap recorded in the Lane 2 report |  |
| apps/daemon/tests/bootstrap/harnessd.test.ts | keeps running after the viewer disconnects and replays the accepted commit | this behaviour needs a sim-task or detached-parent journey that daemon.system does not yet cover; gap recorded in the Lane 2 report |  |
| apps/daemon/tests/bootstrap/harnessd.test.ts | isolates two profiles and replaces a stale session token | this behaviour needs a sim-task or detached-parent journey that daemon.system does not yet cover; gap recorded in the Lane 2 report |  |
| apps/daemon/tests/bootstrap/harnessd.test.ts | replays outbox events in order and asks for a resync on an epoch mismatch | this behaviour needs a sim-task or detached-parent journey that daemon.system does not yet cover; gap recorded in the Lane 2 report |  |
| apps/daemon/tests/bootstrap/harnessd.test.ts | parks an active task on build.stop and returns the same result for the same op_id | this behaviour needs a sim-task or detached-parent journey that daemon.system does not yet cover; gap recorded in the Lane 2 report |  |
| apps/daemon/tests/bootstrap/harnessd.test.ts | stores a composer message and answers from the saved provider only when a key exists | this behaviour needs a sim-task or detached-parent journey that daemon.system does not yet cover; gap recorded in the Lane 2 report |  |
| apps/daemon/tests/bootstrap/harnessd.test.ts | accepts Stop and Pause when op_id is on the envelope | this behaviour needs a sim-task or detached-parent journey that daemon.system does not yet cover; gap recorded in the Lane 2 report |  |

## AREA-DESKTOP (57)

| Old file | Test title | Reason | Flag |
|---|---|---|---|
| apps/desktop/tests/lifecycle/optional-power-save-blocker.test.ts | stays off by default and only starts prevent-app-suspension while BUILDING | old Electron shell power-save blocker; the fused app has no such code path and no smoke step covers it |  |
| apps/desktop/tests/lifecycle/optional-power-save-blocker.test.ts | releases on DONE, PAUSED, STOPPED, WAITING_ON_USER, and low battery | old Electron shell power-save blocker; the fused app has no such code path and no smoke step covers it |  |
| apps/desktop/tests/lifecycle/optional-power-save-blocker.test.ts | does not arm for verification or merge queue, and the coordinator wires the build header toggle | old Electron shell power-save blocker; the fused app has no such code path and no smoke step covers it |  |
| apps/desktop/tests/lifecycle/power-monitor-sleep-reconciler.test.ts | pauses claiming and stuck clocks on suspend | not wired in the fused app. The daemon handler (apps/daemon/src/lifecycle/power-lifecycle-handler.ts) exists, but no fused-app code posts lifecycle.power (old sender: apps/desktop/src/main.ts notifyPower). The old 30-minute and repo-changed claim hold (apps/desktop/src/lifecycle/power-monitor-sleep-reconciler.ts) is not ported |  |
| apps/desktop/tests/lifecycle/power-monitor-sleep-reconciler.test.ts | compensates a 4 hour offline sleep without false stuck alarms or burned retries | not wired in the fused app. The daemon handler (apps/daemon/src/lifecycle/power-lifecycle-handler.ts) exists, but no fused-app code posts lifecycle.power (old sender: apps/desktop/src/main.ts notifyPower). The old 30-minute and repo-changed claim hold (apps/desktop/src/lifecycle/power-monitor-sleep-reconciler.ts) is not ported |  |
| apps/desktop/tests/lifecycle/power-monitor-sleep-reconciler.test.ts | does not count a 2 hour sleep toward stuck clocks | not wired in the fused app. The daemon handler (apps/daemon/src/lifecycle/power-lifecycle-handler.ts) exists, but no fused-app code posts lifecycle.power (old sender: apps/desktop/src/main.ts notifyPower). The old 30-minute and repo-changed claim hold (apps/desktop/src/lifecycle/power-monitor-sleep-reconciler.ts) is not ported |  |
| apps/desktop/tests/lifecycle/power-monitor-sleep-reconciler.test.ts | resumes a short healthy sleep and holds when sleep exceeds 30 minutes | not wired in the fused app. The daemon handler (apps/daemon/src/lifecycle/power-lifecycle-handler.ts) exists, but no fused-app code posts lifecycle.power (old sender: apps/desktop/src/main.ts notifyPower). The old 30-minute and repo-changed claim hold (apps/desktop/src/lifecycle/power-monitor-sleep-reconciler.ts) is not ported |  |
| apps/desktop/tests/lifecycle/power-monitor-sleep-reconciler.test.ts | holds when the repo changed even after a short sleep | not wired in the fused app. The daemon handler (apps/daemon/src/lifecycle/power-lifecycle-handler.ts) exists, but no fused-app code posts lifecycle.power (old sender: apps/desktop/src/main.ts notifyPower). The old 30-minute and repo-changed claim hold (apps/desktop/src/lifecycle/power-monitor-sleep-reconciler.ts) is not ported |  |
| apps/desktop/tests/lifecycle/power-monitor-sleep-reconciler.test.ts | flushes checkpoints, PASSIVE then TRUNCATE, and leaves zero orphaned processes on shutdown | not wired in the fused app. The daemon handler (apps/daemon/src/lifecycle/power-lifecycle-handler.ts) exists, but no fused-app code posts lifecycle.power (old sender: apps/desktop/src/main.ts notifyPower). The old 30-minute and repo-changed claim hold (apps/desktop/src/lifecycle/power-monitor-sleep-reconciler.ts) is not ported |  |
| apps/desktop/tests/lifecycle/power-monitor-sleep-reconciler.test.ts | records lock without pausing stuck clocks and emits eco battery telemetry | not wired in the fused app. The daemon handler (apps/daemon/src/lifecycle/power-lifecycle-handler.ts) exists, but no fused-app code posts lifecycle.power (old sender: apps/desktop/src/main.ts notifyPower). The old 30-minute and repo-changed claim hold (apps/desktop/src/lifecycle/power-monitor-sleep-reconciler.ts) is not ported |  |
| apps/desktop/tests/lifecycle/quit-while-building-dialog.test.ts | pauses safely, flushes within 10s, and quits both processes | partly covered by scripts/opencode-fork/quit-while-building.test.mjs (pause runs before quit, failure keeps the app open). Not covered: the 10 s flush and the daemon exit on quit; no smoke step covers them |  |
| apps/desktop/tests/lifecycle/quit-while-building-dialog.test.ts | quits immediately when nothing is building, verifying, or merging | partly covered by scripts/opencode-fork/quit-while-building.test.mjs (idle quit asks nothing). Not covered: the F11 tray counts only building projects and active workers, so verification and merge-queue work does not block quit |  |
| apps/desktop/tests/lifecycle/quit-while-building-dialog.test.ts | leaves harnessd running on idle quit when background sync is active | the F11 tray template has no background-sync quit gate; no smoke step covers it |  |
| apps/desktop/tests/lifecycle/quit-while-building-dialog.test.ts | treats verification and merge-queue work as active quit gates | the F11 tray counts only building projects and active workers; verification and merge-queue are not quit gates in the fused app |  |
| apps/desktop/tests/lifecycle/renderer-recovery.test.ts | keeps harnessd alive and resyncs the stream epoch in under a second | old Electron renderer recovery; the fused app renderer is OpenCode and no smoke step covers it (coverage gap, Lane 8 to decide) |  |
| apps/desktop/tests/lifecycle/renderer-recovery.test.ts | wires Electron power, quit, tray, and render-process-gone without importing electron | old Electron renderer recovery; the fused app renderer is OpenCode and no smoke step covers it (coverage gap, Lane 8 to decide) |  |
| apps/desktop/tests/lifecycle/single-instance-and-signin.test.ts | focuses the existing tray window and forwards the project path and deep link | old Electron single-instance and start-at-login; no fused-app code path and no smoke step covers it |  |
| apps/desktop/tests/lifecycle/single-instance-and-signin.test.ts | starts hidden when launched with --hidden-tray | old Electron single-instance and start-at-login; no fused-app code path and no smoke step covers it |  |
| apps/desktop/tests/lifecycle/single-instance-and-signin.test.ts | keeps start-at-sign-in off until the user opts in | old Electron single-instance and start-at-login; no fused-app code path and no smoke step covers it |  |
| apps/desktop/tests/lifecycle/tray-and-window-close.test.ts | shows the tray menu, badge, and restores the window on click while a build is active | old Electron tray and window close; the fused app has no tray and no smoke step covers it |  |
| apps/desktop/tests/lifecycle/tray-and-window-close.test.ts | minimizes a running build to the tray and never aborts it, remembering Don't ask again | old Electron tray and window close; the fused app has no tray and no smoke step covers it |  |
| apps/desktop/tests/lifecycle/tray-and-window-close.test.ts | quits from the window X when idle and notifies when a hidden build finishes or hits P0 | old Electron tray and window close; the fused app has no tray and no smoke step covers it |  |
| apps/desktop/tests/lifecycle/tray-and-window-close.test.ts | pauses and stops from the tray without quitting the shell | old Electron tray and window close; the fused app has no tray and no smoke step covers it |  |
| apps/desktop/tests/lifecycle/tray-and-window-close.test.ts | keeps an idle tray only when the setting is on | old Electron tray and window close; the fused app has no tray and no smoke step covers it |  |
| apps/desktop/tests/pipe-client.test.ts | delivers a coalesced hello and event to two windows without dropping or duplicating bytes | old window's pipe client; pipe transport is covered by AREA-IPC fast tests in packages/ipc (Lane 5) |  |
| apps/desktop/tests/smoke.test.ts | publishes a stable package identity | package identity of the old shell; branding is checked by the release branding scan |  |
| apps/desktop/tests/updater/branch-update.test.ts | accepts the checkout branch and refuses flags or path escapes | not ported. apps/desktop/src/updater/branch-update.ts has no counterpart in the fork, which updates through electron-updater (F20/F21) |  |
| apps/desktop/tests/updater/branch-update.test.ts | reports how many commits the checkout is behind its branch | not ported. apps/desktop/src/updater/branch-update.ts has no counterpart in the fork, which updates through electron-updater (F20/F21) |  |
| apps/desktop/tests/updater/branch-update.test.ts | stays quiet when the branch is already current or the network is down | not ported. apps/desktop/src/updater/branch-update.ts has no counterpart in the fork, which updates through electron-updater (F20/F21) |  |
| apps/desktop/tests/updater/branch-update.test.ts | does not fetch a branch name that is not a single safe ref | not ported. apps/desktop/src/updater/branch-update.ts has no counterpart in the fork, which updates through electron-updater (F20/F21) |  |
| apps/desktop/tests/updater/branch-update.test.ts | fast-forwards, builds, and asks for a restart | not ported. apps/desktop/src/updater/branch-update.ts has no counterpart in the fork, which updates through electron-updater (F20/F21) |  |
| apps/desktop/tests/updater/branch-update.test.ts | keeps the update available when the build fails, then finishes on retry | not ported. apps/desktop/src/updater/branch-update.ts has no counterpart in the fork, which updates through electron-updater (F20/F21) |  |
| apps/desktop/tests/updater/branch-update.test.ts | does not build or rewrite history when the fast-forward is refused | not ported. apps/desktop/src/updater/branch-update.ts has no counterpart in the fork, which updates through electron-updater (F20/F21) |  |
| apps/desktop/tests/updater/branch-update.test.ts | leaves a current checkout untouched | not ported. apps/desktop/src/updater/branch-update.ts has no counterpart in the fork, which updates through electron-updater (F20/F21) |  |
| apps/desktop/tests/updater/branch-update.test.ts | shows a behind status and restarts only after a successful update | not ported. apps/desktop/src/updater/branch-update.ts has no counterpart in the fork, which updates through electron-updater (F20/F21) |  |
| apps/desktop/tests/updater/branch-update.test.ts | does not relaunch when the branch cannot be fetched | not ported. apps/desktop/src/updater/branch-update.ts has no counterpart in the fork, which updates through electron-updater (F20/F21) |  |
| apps/desktop/tests/updater/branch-update.test.ts | fast-forwards a real local branch without running pnpm | not ported. apps/desktop/src/updater/branch-update.ts has no counterpart in the fork, which updates through electron-updater (F20/F21) |  |
| apps/desktop/tests/updater/branch-update.test.ts | keeps the page bridge on the port and the update channel | not ported. apps/desktop/src/updater/branch-update.ts has no counterpart in the fork, which updates through electron-updater (F20/F21) |  |
| apps/desktop/tests/updater/branch-update.test.ts | captures stdout from a local process | not ported. apps/desktop/src/updater/branch-update.ts has no counterpart in the fork, which updates through electron-updater (F20/F21) |  |
| apps/desktop/tests/windows/disconnected-monitor-bounds-guard.test.ts | centers a window saved on an unplugged 4K monitor onto the built-in display | old Electron window placement; no fused-app equivalent and no smoke step covers it |  |
| apps/desktop/tests/windows/disconnected-monitor-bounds-guard.test.ts | clamps a full external-monitor window so it still fits the built-in work area | old Electron window placement; no fused-app equivalent and no smoke step covers it |  |
| apps/desktop/tests/windows/disconnected-monitor-bounds-guard.test.ts | slides a DPI-changed window so the top-bar Stop button stays on screen | old Electron window placement; no fused-app equivalent and no smoke step covers it |  |
| apps/desktop/tests/windows/disconnected-monitor-bounds-guard.test.ts | leaves a window alone when it already intersects a connected work area | old Electron window placement; no fused-app equivalent and no smoke step covers it |  |
| apps/desktop/tests/windows/disconnected-monitor-bounds-guard.test.ts | rescues a window whose visible strip is under 120 by 80 | old Electron window placement; no fused-app equivalent and no smoke step covers it |  |
| apps/desktop/tests/windows/disconnected-monitor-bounds-guard.test.ts | pulls a clipped Stop button back inside the work area | old Electron window placement; no fused-app equivalent and no smoke step covers it |  |
| apps/desktop/tests/windows/pop-out-window-coordinator.test.ts | focuses the existing preview window instead of opening a second one | old Electron pop-out windows; the fused app has no pop-out window and no smoke step covers it |  |
| apps/desktop/tests/windows/pop-out-window-coordinator.test.ts | caps simultaneous pop-outs at three | old Electron pop-out windows; the fused app has no pop-out window and no smoke step covers it |  |
| apps/desktop/tests/windows/pop-out-window-coordinator.test.ts | re-docks a board closed from the operating system | old Electron pop-out windows; the fused app has no pop-out window and no smoke step covers it |  |
| apps/desktop/tests/windows/pop-out-window-coordinator.test.ts | docks a pop-out back from its own button | old Electron pop-out windows; the fused app has no pop-out window and no smoke step covers it |  |
| apps/desktop/tests/windows/pop-out-window-coordinator.test.ts | syncs theme and focus mode to every open pop-out | old Electron pop-out windows; the fused app has no pop-out window and no smoke step covers it |  |
| apps/desktop/tests/windows/pop-out-window-coordinator.test.ts | shares one harnessd stream and does not fork daemon events | old Electron pop-out windows; the fused app has no pop-out window and no smoke step covers it |  |
| apps/desktop/tests/windows/pop-out-window-coordinator.test.ts | routes a popped-out canvas click to the main composer and inspector | old Electron pop-out windows; the fused app has no pop-out window and no smoke step covers it |  |
| apps/desktop/tests/windows/pop-out-window-coordinator.test.ts | minimizes to the tray while building and closes pop-outs when idle | old Electron pop-out windows; the fused app has no pop-out window and no smoke step covers it |  |
| apps/desktop/tests/windows/pop-out-window-coordinator.test.ts | moves a live preview off an unplugged monitor without losing its window or stream | old Electron pop-out windows; the fused app has no pop-out window and no smoke step covers it |  |
| apps/desktop/tests/windows/pop-out-window-coordinator.test.ts | restores saved main and pop-out bounds onto the primary display at startup | old Electron pop-out windows; the fused app has no pop-out window and no smoke step covers it |  |
| apps/desktop/tests/windows/pop-out-window-coordinator.test.ts | reflows a pop-out when display metrics change so Stop stays visible | old Electron pop-out windows; the fused app has no pop-out window and no smoke step covers it |  |
| apps/desktop/tests/windows/pop-out-window-coordinator.test.ts | resets the ring when a new stream epoch restarts at seq 1 | old Electron pop-out windows; the fused app has no pop-out window and no smoke step covers it |  |

## AREA-RELEASE (1)

| Old file | Test title | Reason | Flag |
|---|---|---|---|
| tests/e2e/tests/m6-exit-gate.test.ts | (no it/test titles parsed) | aggregator file with no test of its own; it only imported release tests that the release project already collects |  |

## AREA-SPEC (1)

| Old file | Test title | Reason | Flag |
|---|---|---|---|
| tests/e2e/full-lifecycle/completeness.test.ts | rejects skip markers and certifies three cross-milestone journeys | meta-check of the old full-lifecycle suite (skip markers, report shape); lint-tests.mjs and coverage-map.mjs replace it |  |

## AREA-TOOLING (52)

| Old file | Test title | Reason | Flag |
|---|---|---|---|
| spikes/execution-capacity/template-app/src/format.test.ts | keeps thinking and execution labels distinct | spike finished; decision in product |  |
| spikes/execution-capacity/tests/execution-capacity.test.ts | passes only when UI p95 is under 50 ms and hard page reads are under the threshold | spike finished; decision in product |  |
| spikes/execution-capacity/tests/execution-capacity.test.ts | keeps the largest passing width below the first failure | spike finished; decision in product |  |
| spikes/execution-capacity/tests/execution-capacity.test.ts | does not collapse thinking width into executing width | spike finished; decision in product |  |
| spikes/execution-capacity/tests/execution-capacity.test.ts | repeats a seeded mixed schedule | spike finished; decision in product |  |
| spikes/execution-capacity/tests/execution-capacity.test.ts | serves verifiers before workers and rotates attempts | spike finished; decision in product |  |
| spikes/execution-capacity/tests/execution-capacity.test.ts | matches machine_profile and footprints columns | spike finished; decision in product |  |
| spikes/execution-capacity/tests/execution-capacity.test.ts | does not treat a 64 GB host as a 16 GB budget | spike finished; decision in product |  |
| spikes/execution-capacity/tests/execution-capacity.test.ts | commits and releases a synthetic block | spike finished; decision in product |  |
| spikes/execution-capacity/tests/execution-capacity.test.ts | names the seven collectors | spike finished; decision in product |  |
| spikes/execution-capacity/tests/execution-capacity.test.ts | does not mutate Defender or WSL configuration | spike finished; decision in product |  |
| spikes/execution-capacity/tests/execution-capacity.test.ts | kills a grandchild when the job handle closes | spike finished; decision in product |  |
| spikes/execution-capacity/tests/execution-capacity.test.ts | runs collectors, threshold output, and cleanup | spike finished; decision in product |  |
| spikes/execution-capacity/tests/execution-capacity.test.ts | cleans scratch and the sleeper after simulated SIGINT | spike finished; decision in product |  |
| spikes/foreign-runtimes/tests/foreign-runtimes.test.ts | decides writes and shell pipes with deterministic rules | spike finished; decision in product |  |
| spikes/foreign-runtimes/tests/foreign-runtimes.test.ts | applies ordered OpenCode rules with last match winning | spike finished; decision in product |  |
| spikes/foreign-runtimes/tests/foreign-runtimes.test.ts | refuses Claude launches without an explicit console API key | spike finished; decision in product |  |
| spikes/foreign-runtimes/tests/foreign-runtimes.test.ts | maps known wire messages and ignores unknown ones | spike finished; decision in product |  |
| spikes/foreign-runtimes/tests/foreign-runtimes.test.ts | reassembles split UTF-8, banners, malformed lines, and LSP frames | spike finished; decision in product |  |
| spikes/foreign-runtimes/tests/foreign-runtimes.test.ts | resolves executables without a shell string | spike finished; decision in product |  |
| spikes/foreign-runtimes/tests/foreign-runtimes.test.ts | kills a Windows process tree after the cancel timeout | spike finished; decision in product |  |
| spikes/foreign-runtimes/tests/foreign-runtimes.test.ts | round-trips the scratch MCP server over stdio and loopback | spike finished; decision in product |  |
| spikes/foreign-runtimes/tests/foreign-runtimes.test.ts | runs the %s fake conformance probe | spike finished; decision in product |  |
| spikes/foreign-runtimes/tests/foreign-runtimes.test.ts | runs the Claude stream-json fake only with a console API key | spike finished; decision in product |  |
| spikes/foreign-runtimes/tests/foreign-runtimes.test.ts | keeps the session moving through banners, bad lines, chunks, abrupt exits, and hangs | spike finished; decision in product |  |
| spikes/foreign-runtimes/tests/foreign-runtimes.test.ts | publishes a scheduling verdict of light or session-process | spike finished; decision in product |  |
| spikes/foreign-runtimes/tests/foreign-runtimes.test.ts | does not embed forbidden credential literals in the spike | spike finished; decision in product |  |
| spikes/node-sqlite-electron/node-sqlite-electron.test.ts | passes WAL, FTS5, VACUUM INTO, and the 67 schema scenarios on Node and ELECTRON_RUN_AS_NODE | spike finished; decision in product |  |
| spikes/test-services-windows/tests/job-object.test.ts | kills an assigned child when the last job handle closes | spike finished; decision in product |  |
| spikes/test-services-windows/tests/job-object.test.ts | leaves zero stand-in service processes after the orchestrator is hard-killed | spike finished; decision in product |  |
| spikes/test-services-windows/tests/localhost-cookies.test.ts | resolves env hosts to loopback and does not share cookies | spike finished; decision in product |  |
| spikes/test-services-windows/tests/oauth-mock.test.ts | exchanges a valid code and rejects bad state, expired codes, and the wrong role | spike finished; decision in product |  |
| spikes/test-services-windows/tests/service-wrappers.test.ts | reserves distinct loopback ports inside 41000-48999 and retries EADDRINUSE | spike finished; decision in product |  |
| spikes/test-services-windows/tests/service-wrappers.test.ts | refuses a non-loopback bind | spike finished; decision in product |  |
| spikes/test-services-windows/tests/service-wrappers.test.ts | returns captured logs when a readiness probe times out | spike finished; decision in product |  |
| spikes/test-services-windows/tests/service-wrappers.test.ts | clears a dead postmaster.pid and keeps a live one | spike finished; decision in product |  |
| spikes/test-services-windows/tests/service-wrappers.test.ts | builds template clone SQL that terminates backends and freezes the template | spike finished; decision in product |  |
| spikes/test-services-windows/tests/service-wrappers.test.ts | refuses an archive whose SHA-256 does not match the pin | spike finished; decision in product |  |
| spikes/test-services-windows/tests/service-wrappers.test.ts | isolates redis database indexes and mail recipients in the in-process fakes | spike finished; decision in product |  |
| spikes/tests/node-sqlite-electron.test.ts | (no it/test titles parsed) | spike finished; decision in product |  |
| spikes/tests/node-sqlite-electron.test.ts | (no it/test titles parsed) | spike finished; decision in product |  |
| spikes/tests/node-sqlite-electron.test.ts | (no it/test titles parsed) | spike finished; decision in product |  |
| spikes/tests/smoke.test.ts | publishes a stable package identity | spike finished; decision in product |  |
| spikes/tests/windows-sandbox.test.ts | passes all Windows sandbox unit and live spike tests | spike finished; decision in product |  |
| spikes/windows-sandbox/windows-sandbox.test.mjs | MXC build gate matches the 24H2 and 25H2 lines | spike finished; decision in product |  |
| spikes/windows-sandbox/windows-sandbox.test.mjs | Tier C capability descriptor stays advisory | spike finished; decision in product |  |
| spikes/windows-sandbox/windows-sandbox.test.mjs | UNC and FAT32 paths are not ACL tiers | spike finished; decision in product |  |
| spikes/windows-sandbox/windows-sandbox.test.mjs | environment scrub drops tokens and redirects home | spike finished; decision in product |  |
| spikes/windows-sandbox/windows-sandbox.test.mjs | command lines are quoted without a shell | spike finished; decision in product |  |
| spikes/windows-sandbox/windows-sandbox.test.mjs | absent tiers throw and do not claim a blocked probe | spike finished; decision in product |  |
| spikes/windows-sandbox/windows-sandbox.test.mjs | deny-read snapshot ignores files created after the scan | spike finished; decision in product |  |
| spikes/windows-sandbox/windows-sandbox.test.mjs | tier detection, job cleanup, and red-team probes | spike finished; decision in product |  |

