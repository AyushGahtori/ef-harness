# L3 seam proposals

Lane L3 is paused for code. This note describes the current seam only. No product edit, no preview-test edit, no vault-release-test edit, and no service start is proposed from here.

Read on 2026-12-10 from:

- `apps/daemon/src/preview/live-preview-daemon-runner.ts`
- `apps/daemon/tests/connections/usage-and-keys.release.test.ts`
- `apps/daemon/tests/execution/execution.release.test.ts`
- `apps/daemon/tests/execution/final-audit.release.test.ts`
- `apps/daemon/tests/execution/m4-worker-loop-adapters-pacing.release.test.ts`

## 1. Preview first-boot probe floor

`firstBootProbeFloorMs` already exists. No further product edit is needed.

What the runner does now:

- `setFirstBootProbeFloorMsForTests(ms)` stores a module-level override. `firstBootProbeFloorMs()` returns that override, or `HEALTH_PROBE_FAIL_MS` when the override is unset. The source comment states that production default remains `HEALTH_PROBE_FAIL_MS` (20s). `apps/daemon/src/preview/timings.ts` sets `HEALTH_PROBE_FAIL_MS` to `20_000`. Production code does not call the setter, so the floor stays 20s.
- On a fallback boot, and on a first boot when no last-good snapshot exists, the health deadline is `Math.max(this.deps.timings.healthProbeFailMs, firstBootProbeFloorMs())`. A system test proves a shorter hang only by setting both the override and `timings.healthProbeFailMs` below 10s. The max of the two is the wait. Default timings are also 20s, so an unset override cannot shrink production.
- On a non-fallback boot that already has a last-good snapshot, the floor is not applied. The deadline is `this.deps.timings.healthProbeFailMs` alone.
- `waitForHealth` polls the child. A process exit returns immediately through `exitProbe` (`startup_crash` when elapsed is within `healthyBootWindowMs`, otherwise `exit_nonzero`). A process that stays up and never returns HTTP 200 with the expected sha waits until the deadline and returns `health_timeout`.

A system test can already prove detection under 10s without another product change: call `setFirstBootProbeFloorMsForTests` with a value under `10_000`, pass the same budget as `timings.healthProbeFailMs` (the effective first-boot wait is the max of the two), and assert elapsed time is below `CRASH_DETECT_MS` (`10_000`). Restore the override to `undefined` afterward so the next read of `firstBootProbeFloorMs()` is `20_000`.

`apps/daemon/tests/preview/preview.system.test.ts` already does this. It sets the floor and `healthProbeFailMs` to `1_000`, checks that clearing the override returns `20_000`, expects crash detection under `CRASH_DETECT_MS`, and for a first-boot hang sets the floor to `2_500` with timings of `500` so the wait is the floor and still under 10s. That file was not edited for this note.

## 2. VaultSvc precondition

The required failure message, already present in all four release files, is:

```text
VaultSvc is stopped: owner runs `Start-Service VaultSvc` as admin
```

Each file defines `assertWindowsVaultSvcRunning`. On non-Windows it returns. On `win32` it runs `powershell -NoProfile -Command "(Get-Service VaultSvc).Status"`. If the trimmed status is not `Running`, it throws that message. It does not skip and it does not mock the vault.

| File | Throw | Call |
|---|---|---|
| `apps/daemon/tests/connections/usage-and-keys.release.test.ts` | line 29 | line 35, `uses the Windows vault for a console key` |
| `apps/daemon/tests/execution/execution.release.test.ts` | line 50 | line 414, worker-loop fallback / isolated worktree / Completeness Gate test |
| `apps/daemon/tests/execution/final-audit.release.test.ts` | line 55 | line 172, `plans and audits shards via ShardedFinalProjectAuditor...` |
| `apps/daemon/tests/execution/m4-worker-loop-adapters-pacing.release.test.ts` | line 46 | line 264, `runs NativeWorkerLoop in worker-loop mode...` |

The owner must run `Start-Service VaultSvc` as admin before a green re-run of these four files. This note does not start the service. Until VaultSvc is Running, a Windows re-run fails with the message above.

## Recheck 2026-12-10

No drift. No test run. Service not started. No product edit from this lane.

Unset `firstBootProbeFloorMs()` still returns `HEALTH_PROBE_FAIL_MS` (`timings.ts` line 8, `20_000`) via `live-preview-daemon-runner.ts` lines 39-40. `preview.system.test.ts` still sets the floor and `healthProbeFailMs` to `1_000` (lines 27-29) and asserts detection under `CRASH_DETECT_MS` (`10_000`, line 159); the first-boot hang still uses floor `2_500` and timings `500` (lines 179-194). That test was not changed. `assertWindowsVaultSvcRunning` still throws `VaultSvc is stopped: owner runs `Start-Service VaultSvc` as admin` when status is not `Running`: usage-and-keys throw 29 call 35; execution.release throw 50 call 414; final-audit throw 55 call 172; m4 throw 46 call 264. No skip, no vault mock. Owner action remains `Start-Service VaultSvc` as admin.
