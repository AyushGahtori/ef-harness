---
task_id: "Task-205"
branch: "task/205-planning-checkpoint-dupes"
base_commit: "4ce4e5c"
owned_paths:
  - "apps/daemon/tests/pipeline/wave-architecture-duplicate-ids.test.ts"
  - "apps/daemon/tests/pipeline/fixtures/checkpoint-requirement-ids.json"
status: "ready_for_integration"
commit_only_never_merged: true
---

# Task 205 handoff

Replayed the saved WI-PROJECT checkpoint (spec expansion + architecture) through `buildPlanningInputs` and `synthesizeSingleWaveArchitecture` on current main: 8 features, 164 requirements, no repeated requirement ids, 0 `duplicate_id` issues, wave accepted. No product code change is needed; the app that still failed runs a checkout at 616b662 whose dist predates PR 7/8/9.

Adds a regression test using the 256 real rule/spec/SI ids from the checkpoint, each passed twice to model a stale checkpoint.

## Verification

- `pnpm --filter @ef-harness/daemon exec vitest run tests/pipeline/wave-architecture-duplicate-ids.test.ts`: 3 passed.
