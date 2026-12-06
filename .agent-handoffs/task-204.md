---
task_id: "Task-204"
branch: "task/204-fix-planning-duplicate-ids"
base_commit: "5f3a05d110e544f5a72c43c9a8314502d03710b6"
owned_paths:
  - "apps/daemon/src/pipeline/planning-wave-architecture.ts"
  - "apps/daemon/tests/pipeline/wave-architecture-duplicate-ids.test.ts"
status: "ready_for_integration"
commit_only_never_merged: true
---

# Task 204 handoff

Investigate the `duplicate_id: Duplicate node id rule:M..` / `spec:WI-PROJECT:..` / `SI-..` planning failure that still showed in the app after PR 7.

## Exports Provided

None.

## Shared Wiring Needs (Root / Index Barrels)

None.

## Dependency Intents (New Packages Requested)

None.

## Contract Change Requests

None.

## Exact Verification Commands & Results

- Replayed the failing run's saved checkpoint (spec expansion + architecture) through `buildPlanningInputs` and `synthesizeSingleWaveArchitecture`: with PR 7's filter removed it yields 163 `duplicate_id` issues (the same family as the failure packet); with it present it is accepted with 0 issues.
- `pnpm --filter @ef-harness/daemon exec vitest run tests/pipeline/wave-architecture-duplicate-ids.test.ts`: 2 passed.

## Known Limitations / Follow-Ups

- Root cause of the failure still shown: the running app is a separate checkout (`ef-harness/` on commit 616b662) built before PR 7, so it never had the filter. Pull main there and restart.
- This change adds defence in depth: the requirement catalog and per-feature requirement list are de-duplicated by id before synthesis. It touches only the two files above, so it does not conflict with PR 8 (`pipeline-orchestrator.ts`).
