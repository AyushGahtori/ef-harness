# Release proof progress

Last update: files 1–90 completed; file 91 is running.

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
21. PASS — apps/daemon/tests/execution/merge-agent.release.test.ts (264.6s)
22. FAIL — apps/daemon/tests/execution/new-dependency-mid-task.release.test.ts (125.0s, 1 passed/1 failed)
23. PASS — apps/daemon/tests/execution/preview-from-project-yaml.release.test.ts (55.8s)
24. PASS — apps/daemon/tests/execution/project-setup.release.test.ts (113.5s)
25. PASS — apps/daemon/tests/execution/sandbox-network-guard.release.test.ts (75.6s)
26. PASS — apps/daemon/tests/execution/subscription-build.release.test.ts (79.3s)
27. PASS — apps/daemon/tests/execution/wiring-agent.release.test.ts (46.5s)
28. PASS — apps/daemon/tests/execution/worktree-isolation-host.release.test.ts (21.5s)
29. PASS — apps/daemon/tests/host/host-bridge-and-gateway.release.test.ts (12.8s)
30. PASS — apps/daemon/tests/pipeline/arch-and-plan.release.test.ts (39.9s)
31. PASS — apps/daemon/tests/pipeline/architecture-stage-deferred-scope.release.test.ts (13.2s)
32. PASS — apps/daemon/tests/pipeline/feature-sessions.release.test.ts (20.0s)
33. PASS — apps/daemon/tests/pipeline/full-lifecycle-poisoned-plan.release.test.ts (22.6s)
34. PASS — apps/daemon/tests/pipeline/full-lifecycle-q04-root.release.test.ts (21.6s)
35. PASS — apps/daemon/tests/pipeline/live-activity-pipeline.release.test.ts (31.1s)
36. PASS — apps/daemon/tests/pipeline/narrative-stage.release.test.ts (13.2s)
37. PASS — apps/daemon/tests/pipeline/offline-lifecycle.release.test.ts (25.7s)
38. PASS — apps/daemon/tests/pipeline/offline-stream-retry.release.test.ts (15.9s)
39. PASS — apps/daemon/tests/pipeline/pipeline-activity.release.test.ts (31.4s)
40. PASS — apps/daemon/tests/pipeline/plan-only.release.test.ts (32.8s)
41. PASS — apps/daemon/tests/pipeline/planning-activity.release.test.ts (21.9s)
42. PASS — apps/daemon/tests/pipeline/planning-feature-model.fallback-policy.release.test.ts (27.7s)
43. PASS — apps/daemon/tests/pipeline/planning-gate-repair.release.test.ts (27.4s)
44. PASS — apps/daemon/tests/pipeline/planning-stall-cancel.release.test.ts (19.8s)
45. PASS — apps/daemon/tests/pipeline/planning-wave-architecture.release.test.ts (20.7s)
46. PASS — apps/daemon/tests/pipeline/spec-and-research.release.test.ts (25.0s)
47. FAIL — apps/daemon/tests/pipeline/task-author-sessions.release.test.ts (24.0s, 2 passed/3 failed)
48. PASS — apps/daemon/tests/pipeline/wave-architecture-duplicate-ids.release.test.ts (15.3s)
49. PASS — apps/daemon/tests/preview/preview.release.test.ts (126.4s)
50. PASS — apps/daemon/tests/rpc/combination-handlers.release.test.ts (10.1s)
51. PASS — apps/daemon/tests/rpc/human-fix-rpc-pass.release.test.ts (16.2s)
52. PASS — apps/daemon/tests/rpc/human-fix-rpc.release.test.ts (20.5s)
53. PASS — apps/daemon/tests/rpc/offer-claims.release.test.ts (12.8s)
54. PASS — apps/daemon/tests/rpc/sandbox-status.release.test.ts (22.0s)
55. PASS — apps/daemon/tests/ship/m6-ship-portability-rpc.release.test.ts (24.0s)
56. FAIL — apps/opencode-plugin/test/bridge.release.test.ts (3.6s)
57. FAIL — apps/opencode-plugin/test/commands.release.test.ts (3.4s)
58. FAIL — apps/opencode-plugin/test/continuity.release.test.ts (5.1s)
59. FAIL — apps/opencode-plugin/test/discovery.release.test.ts (5.0s)
60. FAIL — apps/opencode-plugin/test/project-place.release.test.ts (3.3s)
61. PASS — apps/renderer/tests/canvas-graph/interactive-canvas-layout.release.test.ts (6.6s)
62. PASS — apps/renderer/tests/canvas-graph/mermaid-csp.release.test.ts (7.3s)
63. PASS — apps/renderer/tests/cockpit-board/virtualization-benchmark.release.test.ts (4.1s)
64. FAIL — apps/renderer/tests/connections/analytics-paging.release.test.ts (5.6s; measured 58.6 ms vs 50 ms limit)
65. PASS — apps/renderer/tests/swarm/reef/reefRecord.release.test.ts (33.9s)
66. PASS — benchmarks/tests/semi-built-vibe-app.release.test.ts (25.8s)
67. PASS — benchmarks/tests/smoke.release.test.ts (3.5s)
68. PASS — corpus/tests/catalog.release.test.ts (4.8s)
69. PASS — corpus/tests/smoke.release.test.ts (3.8s)
70. PASS — packages/db/tests/ledger/conservation.property.release.test.ts (21.9s)
71. PASS — packages/db/tests/recovery/corruption-drill.release.test.ts (12.5s)
72. PASS — packages/git-engine/tests/refs/ref-lease-manager.release.test.ts (36.8s)
73. PASS — packages/git-engine/tests/runner/inspect-folder.release.test.ts (21.2s)
74. PASS — packages/git-engine/tests/snapshots/snapshots.release.test.ts (88.6s)
75. PASS — packages/git-engine/tests/worktrees/slot-pool.release.test.ts (42.3s)
76. PASS — packages/governor/tests/human-steps/playwright-external-installer.release.test.ts (7.0s)
77. PASS — packages/governor/tests/vault/dpapi-file-fallback.release.test.ts (7.2s)
78. PASS — packages/integrator/tests/feature-branches/branch-lifecycle.release.test.ts (52.5s)
79. PASS — packages/integrator/tests/feature-branches/dependency-freshness.release.test.ts (66.6s)
80. PASS — packages/integrator/tests/feature-branches/parallel-wave.release.test.ts (50.0s)
81. PASS — packages/integrator/tests/feature-integrator/engine.release.test.ts (53.2s)
82. PASS — packages/integrator/tests/landing/landing-matrix.release.test.ts (56.4s)
83. FAIL — packages/integrator/tests/merge-queue/merge-queue.release.test.ts (539.7s, 14 passed/1 failed; Windows EPERM during temp cleanup)
84. PASS — packages/integrator/tests/stage0/tier0-queue.release.test.ts (200.0s)
85. PASS — packages/integrator/tests/ui-checks/adversarial.release.test.ts (17.3s)
86. PASS — packages/integrator/tests/ui-checks/cli-and-flake.release.test.ts (18.8s)
87. PASS — packages/integrator/tests/ui-checks/pipeline.release.test.ts (16.8s)
88. FAIL — packages/integrator/tests/undo/undo-engine.release.test.ts (156.2s, 2 failed: one 30s test timeout, one 2.09s vs 2s limit)
89. PASS — packages/meta-lab/tests/fault-sim/chaos-sweep.release.test.ts (65.7s)
90. PASS — packages/planner/tests/design-system/design-system.release.test.ts (15.8s)

## Failure groups so far

- A product bug: 0 confirmed
- B out of date: 0 confirmed
- C missing service, tool, or account: 0
- D time limit only: 0
- Pending solo reruns: 12 files. Files 15 and 16 failed because the fake OpenCode ACP fixture rejected `openai/gpt-6-sol` as unknown. Commit `1fb7ad25` added that model to the product catalog; the fixture still lists only older models. File 22 failed on the existing-manifest variant with `Cannot find package 'greet'` in the verification worktree; the new-project variant passed. File 47 failed three assertions about task-author model output and caching. Files 56–60 require `OPENCODE_V245_EXE`, which is not set. File 64 measured 58.6 ms against a 50 ms threshold. File 83 had 14 passes and one failure in Windows temp cleanup. File 88 had a 30s timeout and a cancellation duration of 2.09s vs 2s. Rerun each file alone after the sequential sweep before classification.
- Counts through 90: 78 pass, 12 fail, 0 not run so far.
- Not run: 62 of 152 included files (3 of 155 source files excluded as requested)

## Current work

File 91, `packages/planner/tests/graph-compiler/stress.release.test.ts`, is running. The 539.7-second merge queue run, 484.8-second brownfield pass, 270.4-second build-flow pass, and 126.4-second preview pass are slow; the merge queue file failed during cleanup. `VaultSvc` was running when the Windows service check in file 15 executed.

## Questions for the lead

None. Continue the existing exclusions and use temporary test profiles.
