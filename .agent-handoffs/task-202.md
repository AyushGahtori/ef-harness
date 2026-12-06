---
task_id: "Task-202"
branch: "task/202-fix-duplicate-node-ids"
base_commit: "616b6620f30132877add6ef1544f9e90082cdd06"
owned_paths:
  - "apps/daemon/src/pipeline/planning-wave-architecture.ts"
  - "apps/daemon/tests/pipeline/wave-architecture-duplicate-ids.test.ts"
status: "ready_for_integration"
commit_only_never_merged: true
---

# Task 202 handoff

Fix the `duplicate_id: Duplicate node id ...` errors reported for `rule:M01`..`rule:M12` and `spec:WI-PROJECT:*` nodes when planning the SwipeMatch project.

## Exports Provided

None.

## Shared Wiring Needs (Root / Index Barrels)

None.

## Dependency Intents (New Packages Requested)

None.

## Contract Change Requests

None.

## Exact Verification Commands & Results

- `pnpm --filter @ef-harness/daemon exec vitest run tests/pipeline/wave-architecture-duplicate-ids.test.ts`: passes with the fix; without it the test reproduces the `duplicate_id` issues for `rule:`, `spec:` and `SI-` requirement ids.
- `eslint` and `prettier --check` on the two changed files: clean.

## Known Limitations / Follow-Ups

- Root cause: `specItemId` passes `SI-`, `rule:` and `spec:` ids through unchanged, so `synthesizeSingleWaveArchitecture` emitted each such requirement once as a catalog node and again as a feature spec item. Spec items that equal their requirement id are now skipped, which also removes the duplicate `implements` edge.
- `tests/pipeline/arch-and-plan.test.ts` has one failing assertion that expects `Master Plan` but the exported file says `# Master plan`. It is in the plan export heading, not in anything this change touches; I did not check whether it also fails on main.
