---
task_id: "Task-201"
branch: "task/201-swipematch-calibration"
base_commit: "cc93ffe863ab95ccd0e2575cf9a3255586374ba8"
owned_paths:
  - "packages/planner/tests/fixtures/swipematch/**"
  - "packages/planner/tests/plan-quality/**"
  - "packages/planner/tests/views-export/render-schema-sql.test.ts"
status: "ready_for_integration"
commit_only_never_merged: true
---

# Task 201 handoff

Work order Q01 (gold-standard plan output): calibrate the plan-quality rubric and contradiction checker against the real SwipeMatch plan.

## Exports Provided

None. Test-only change plus a committed fixture.

## Shared Wiring Needs (Root / Index Barrels)

None.

## Dependency Intents (New Packages Requested)

None.

## Contract Change Requests

None.

## Exact Verification Commands & Results

- `pnpm --filter @ef-harness/planner exec vitest run tests/plan-quality tests/views-export/render-schema-sql.test.ts`: 4 files, 31 tests passed.
- `eslint` on the changed test files: clean.

## Known Limitations / Follow-Ups

- The fixture is frozen: the calibration numbers (72 tasks, mean 2.49, 39 invented routes, one append-only violation) are exact for this snapshot. Re-record the fixture only together with the expected numbers.
- `tests/views-export/gold-plans.test.ts` still reads the live app-data checkpoint by an absolute path; pointing it at this fixture is a separate change.
