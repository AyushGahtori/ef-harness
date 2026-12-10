# Handover from the previous reliability agent (Sonnet high, stopped on quota)

Notes since it was written: harnessd pid 39320 was STOPPED by the owner's approval. The new live daemon is **pid 11584**, started from the CURRENT
apps/daemon/dist. Planning was resumed via `ef-plan-retry.mjs` and is running. The plugin dist and planner dist are still NOT rebuilt.

## Traps
- **The stamp** = mtime+size of `apps/daemon/dist/bootstrap/paths.js` (`buildStamp`, paths.ts:85; the plugin's `stampForEntry`, config.ts:76; ef.mjs `daemonStamp`).
  If it changes, the plugin/ef retire the running daemon. The daemon dist was rebuilt into a staging folder (SP\dist-next) and copied in, with paths.js's mtime restored. A plain tsc rebuild changes the stamp.
- Backups in %TEMP%: ef-daemon-dist-backup-before-gatefix, ef-daemon-dist-backup-231953, ef-daemon-src-before-231953, ef-untracked-daemon-231953,
  ef-uncommitted-231953-before.patch (the "after" patch is stale; re-take it).
- A rebuilt plugin dist hot-reloads into the live service. A daemon dist file can be lazy-loaded by the live daemon.
- An admin PowerShell gets "unauthorized" from the daemon; run non-admin.
- F29 is STAGED only (patches.mjs + templates/f29-*.txt); apply it after the owner closes the app.
- Tests: per file, `npx vitest run -c "<SP>\vitest.scratch.config.ts" --root . <path>`. SP = C:\Users\Ayush\AppData\Local\Temp\claude\a5f846c8bc877353\8998487d-83d3-4803-a59f-244af194c525\scratchpad (also sweep3.cjs: the src-vs-dist token diff).
- The plugin tsc has 2 pre-existing "Cannot find module @ef-harness/ipc/transport/named-pipe-client.js" errors.

## Done (in source; daemon parts also in dist)
- **P1** The lost daemon source was restored from dist by a token diff; src and dist are identical. What reverted it is unknown (git merges ~22:16).
- **P2** Q&A mismatch: answers from the opening message are now marked `source` ("asked" vs from-message), and the panel shows "From your message" (discovery-qa.ts, context-panel-view.ts). Test: discovery-qa-attribution.test.ts.
- **P3** Architecture input budget guard (architecture-input-budget.ts, 200k chars, env EF_HARNESS_ARCH_INPUT_CHARS, 5 tiers). Architecture in parts is NOT done.
- **P4** False stall: model-gateway `onCallProgress`; stage-watchdog `follow()/onStall`; planning `cancel()`. Test: stage-watchdog-follow.
- **P5** Retry: `plan.retry` resumes from checkpoints (verified). `scripts/bin/ef-plan-retry.mjs`. In the plugin source (not built): the `/retry` command, the offerRetry fallback + log `form.retry_offer_failed`, the "Planning stopped" line with "/retry" and the failure/log paths. Test: retry-planning.test.ts. Why the button didn't render is not confirmed.
- **P6** The traceability gate: (a) a leaf's responsibility = its goal (planning-master-plan.ts ~289); (b) orphan tasks inherit requirement links (planning-gate-repair.ts, `repairRequirementLinks`); (c) a bounded 2-attempt gate repair re-plans only the offending features (pipeline-orchestrator-execute.ts, log `planning.gate_repair`); (d) the network retry 2/6/12 s for the task author (network-retry.ts). Tests: planning-gate-repair, network-retry.
  Open: a `repairNote` with the gate findings for the re-plan; `LEAFGROUP-nnn` leaking into task titles and write scopes (planning-leaf-tasks.ts group allocator) causes task-author fallbacks; the header shows "Discovering" after a failure (setPhaseSafe("discovering") ~589; fix the label in the plugin from the latest pipeline.failed, not the phase).
- **P7** Per-task persistence: planner `onAuthored` (source only; the planner dist isn't rebuilt) + the daemon `authorTaskDetails` commits each task. Test: author-incremental. Open: a daemon-level test. Note: resume.status `completedTaskCount` = BUILD tasks, not authored ones.
- **P8** Limits: watchdog `softMs`/heartbeat 5 s; `pipeline.stage` events `slow`/`running`/`retrying`; planning auto-restarts once on a stall, keeping the completed features. The plugin renders `slow`/`retrying`. docs/time-limits.md. Tests: stage-watchdog-limits.
  Open: the GUI live timer from the `running` heartbeat, token/cost ticks, streamed reasoning in Updates, and a stall retry for architecture.
- **P9** Logs: plugin.jsonl (the plugin isn't built), the harnessd fatal handler, ef-launch.log, failureDetails in progress.ts.
- **P10** Launch reliability: thought-gate, bounded connect, supervisor limits, startup-failure logging, ipc close fix, ef.mjs one-window/profile-pipe. Warm-launch timing ×3 not run.

## Open items (priority)
1. An orchestrator-level test for the gate-repair loop + the stall auto-retry (a fake PlanningStage that rejects once).
2. A daemon test that each authored task persists on completion.
3. The GUI live timer/tokens/cost/reasoning from the heartbeat events.
4. `repairNote` to the feature planner on re-plan.
5. Fix the LEAFGROUP leak in titles and write scopes.
6. The "Planning stopped" header label.
7. Architecture in parts + an architecture stall retry.
8. Warm-launch timing; admin "unauthorized"; committing (owner decision).
