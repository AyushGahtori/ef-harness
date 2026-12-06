# EF Harness improvement run
Plan: "EF Harness: Plan to reach gold-standard plan output" (Dec 6, 2026) · Integration branch: claude/project-thread-npakjj (stands in for improve/integration)

## Baseline (main @ 84e7e98, Linux cloud container, Node 22.23.5, pnpm 10.34.9)
- tsc: exit 0, 44 s · planner: 369/392 · worker-loop: 148/148 · discovery: 200/200 · daemon models+pipeline: 57/60
- Setup note: daemon pipeline tests need `node scripts/copy-build-assets.mjs` first (dictation gpt2.tiktoken in dist).
- Pre-existing failures (also on main, not caused by this run):
  - planner design-system.test.ts (4), phase0/controller.test.ts (5), phase0/gate0-verifier.test.ts (4), sequential-runner/* (7), specialists/high-risk-diff-reviewer (1): SandboxTierHoldError / Windows-only sandbox paths on Linux
  - planner plan-preview/interactive-plan-editor "30 ms budget" (timing, 36.8 ms on this box)
  - planner system-arch/repair-loop "stops after two passes" (FakeModelAdapter script exhausted)
  - daemon arch-and-plan "Horse Tinder end-to-end" (expects "Master Plan" in master-plan.md)
  - daemon offline-lifecycle "Workstream 3" (expects "## Wave 1 Compiled Tasks" in master-plan.md)
  - daemon live-activity-pipeline "emits started and complete" (outcome "rejected" instead of "plan_preview")

## Waves
- [ ] W1 (T01 done): T01, T02, T09, Q01, Q02b, P05
- [ ] W2: T03, T05, Q02a
- [ ] W3: T04, T08, Q02c, Q03
- [ ] W4: T06, T07, T10, T12
- [ ] W5: T11, Q04, Q07, P01
- [ ] W6: T13, Q05, Q10
- [ ] W7: Q06, Q09
- [ ] W8: Q08, P07
- [ ] W9: P02
- [ ] W10: P06
- [ ] W11: P04
- [ ] W12: P03

## Blockers and questions
- SwipeMatch fixture (WI-PROJECT.json + .ef-harness/plans/) not in the repo yet; asked Ayush to push it. Q01 waits on it.

## Evidence log (newest first)
