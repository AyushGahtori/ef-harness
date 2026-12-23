# Release proof progress

Last update: files 1–12 completed; file 13 is running.

## Done

1. PASS — apps/daemon/tests/bootstrap/harnessd.release.test.ts (97.4s)
2. PASS — apps/daemon/tests/bootstrap/permission-answer-rpc.release.test.ts (18.8s)
3. PASS — apps/daemon/tests/brownfield/brownfield.release.test.ts (484.8s)
4. PASS — apps/daemon/tests/connections/usage-and-keys.release.test.ts (28.5s)
5. PASS — apps/daemon/tests/diagnostics/record-ef-center-run.release.test.ts (24.2s)
6. PASS — apps/daemon/tests/discovery/discovery-controls.release.test.ts (34.0s)
7. PASS — apps/daemon/tests/discovery/discovery.release.test.ts (64.6s)
8. PASS — apps/daemon/tests/durable/durable.mid-reply.release.test.ts (34.7s)
9. PASS — apps/daemon/tests/durable/durable.release.test.ts (235.3s)
10. PASS — apps/daemon/tests/execution/app-boot-port.release.test.ts (24.1s)
11. PASS — apps/daemon/tests/execution/attempt-toolbox.release.test.ts (20.4s)
12. PASS — apps/daemon/tests/execution/baseline-secret-scan.release.test.ts (40.4s)

## Failure groups so far

- A product bug: 0
- B out of date: 0
- C missing service, tool, or account: 0
- D time limit only: 0
- Not run: 140 of 152 included files (3 of 155 source files excluded as requested)

## Current work

File 13, `apps/daemon/tests/execution/build-engine-flow.release.test.ts`, is running. No release test has failed so far. The brownfield suite's 484.8-second pass is recorded as a slow pass, not a timeout.

## Questions for the lead

None. Continue with the existing exclusions and temporary test profile rules.
