# Release proof progress

Last update: files 1–20 completed; file 21 is running.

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
13. PASS — apps/daemon/tests/execution/build-engine-flow.release.test.ts (270.4s)
14. PASS — apps/daemon/tests/execution/continuous-scheduling.release.test.ts (133.2s)
15. FAIL — apps/daemon/tests/execution/execution.release.test.ts (267.0s, 3 passed/1 failed)
16. FAIL — apps/daemon/tests/execution/final-audit.release.test.ts (60.9s, 1 failed)
17. PASS — apps/daemon/tests/execution/landing-rpc.release.test.ts (94.6s)
18. PASS — apps/daemon/tests/execution/layer-b-browser-audit.release.test.ts (57.2s)
19. PASS — apps/daemon/tests/execution/m4-worker-loop-adapters-pacing.release.test.ts (148.6s)
20. PASS — apps/daemon/tests/execution/m6-investigations-sandbox.release.test.ts (75.7s)

## Failure groups so far

- A product bug: 0 confirmed
- B out of date: 0 confirmed
- C missing service, tool, or account: 0
- D time limit only: 0
- Pending solo reruns: 2 files, both failed because the fake OpenCode ACP fixture rejected `openai/gpt-6-sol` as unknown. Commit `1fb7ad25` added that model to the product catalog; the fixture still lists only older models. Rerun each file alone after the sequential sweep, then update and verify the shared fixture if confirmed.
- Not run: 132 of 152 included files (3 of 155 source files excluded as requested)

## Current work

File 21, `apps/daemon/tests/execution/merge-agent.release.test.ts`, is running. The 484.8-second brownfield pass and 270.4-second build-flow pass are slow passes, not timeouts. `VaultSvc` was running when the Windows service check in file 15 executed.

## Questions for the lead

None. Continue the existing exclusions and use temporary test profiles.
