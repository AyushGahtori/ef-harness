# Time limits and live status

Every long step has two limits. The soft limit only tells you it is slow. The hard limit acts.

| Step | Normal | Soft limit (says "taking longer than usual…") | Hard limit (silence) | What happens at the hard limit |
| --- | --- | --- | --- | --- |
| Architecture | under 10 min | 2 min with no sign of life | 10 min with no sign of life | Fails with Retry. Spec and research are kept. |
| Planning (feature plans, task author, gate) | a few min | 2 min with no sign of life | 10 min with no sign of life | The stuck run is cancelled and restarted once, keeping every feature already planned. A second stall fails with Retry, and the finished features are kept. |
| Traceability gate rejects the plan | seconds | not applicable | 2 automatic repairs | Only the features the gate names are planned again. After that: a visible error with Retry. |
| One task-author model call, network error | one call | not applicable | 3 retries (2 s, 6 s, 12 s) | After that the template author writes the task, and the log shows `planning.task_author.fallback`. |
| Startup of the backend (`ef`) | under 30 s | see the launcher | 30 s per attempt | The launch fails with a banner, a log path, and Retry. |

"Sign of life" means any model call starting or finishing, any streamed output, or a finished feature. A call that keeps streaming is never cut off.

| Backend start: the pipe is still held ("already in use") | seconds | not applicable | 3 respawns after 1 s, 2 s, 4 s | The banner shows the real reason from `logs/harnessd.jsonl` and Retry. One spawner at a time (`harnessd-spawn.lock` in the profile). |
| Provider drops the stream ("terminated", "other side closed", ECONNRESET, UND_ERR_SOCKET, "fetch failed") | one call | not applicable | same 2/6/12 s retries as above | Then the template author, logged as `planning.task_author.fallback`. |

## Live status

- When planning runs with no chat turn waiting on it (approval, a retry from outside, a daemon restart), the chat opens one live "Updates" turn: the step, each model call (started / finished with tokens and cost), a timer line about every 15 s, the slow notice, and the end with its duration or the failure reason and `/retry`.

- Every 5 seconds an open step reports its elapsed time (`pipeline.stage` with `status: "running"`). The chat window can show this as a timer. It is not written into the transcript.
- Planning as a whole has no fixed end. Its limit of 30 minutes (or 45 s per requirement, when that is more) counts from the last finished feature, so only a plan that finishes nothing for that long is stopped. What is planned is kept, and Retry goes on from there.
- At the soft limit the transcript gets one line: "Planning is taking longer than usual… (3 min so far, still working)".
- When the stuck part is restarted: "Planning stalled. Restarting only the stuck part; finished work is kept."
- When a step stops for good: the line names the step, says `/retry`, and shows the failure packet path and the log path.

## Logs

All components write to `%LOCALAPPDATA%\EFHarness-dev\logs\`:

- `harnessd.jsonl` is the backend (stage events, `pipeline.stage.slow`, `planning.gate_repair`, `planning.requirement_links.repaired`, `planning.stall_auto_retry`, `planning.task_author.network_retry`).
- `plugin.jsonl` is the plugin (including `form.retry_offer_failed`).
- `ef-launch.log` is the launcher.
- `failures\*.json` are the failure packets.

## Where the numbers live

- Hard limit: `DEFAULT_STAGE_STALL_MS` in `apps/daemon/src/pipeline/stage-watchdog.ts`. The soft limit is a fifth of it (`stageLimitHooks`).
- Gate repairs: `MAX_GATE_REPAIR_ATTEMPTS` in `apps/daemon/src/pipeline/planning-gate-repair.ts`.
- Network retries: `NETWORK_RETRY_DELAYS_MS` in `apps/daemon/src/pipeline/network-retry.ts`.
