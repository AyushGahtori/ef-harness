---
task_id: "Task-270"
branch: "task/270-brownfield-b1-connect"
base_commit: "9320954a1359c7370acaa8e77d90ff8059094be2"
owned_paths:
  - "packages/db/src/migrations/**"
  - "packages/db/tests/migrations/**"
  - "packages/db/tests/state-db/project-state-db.test.ts"
  - "packages/brownfield/**"
  - "apps/daemon/src/brownfield/**"
  - "apps/daemon/src/bootstrap/m5-wiring.ts"
  - "apps/daemon/tests/brownfield/**"
status: "in_progress"
commit_only_never_merged: true
---

# Task 270 handoff (Brownfield B1, work in progress)

Branch is based on the local, not-yet-pushed B0 commit 9320954 (task/210-brownfield-b0-repo-profile).

## Exports Provided

None yet.

## Shared Wiring Needs (Root / Index Barrels)

None yet.

## Dependency Intents (New Packages Requested)

None.

## Contract Change Requests

None.

## Exact Verification Commands & Results

- Not yet run. The migration tests failed to start only because workspace packages are not built (shared-contracts entry unresolved); build first (`pnpm build` or `pnpm --filter @ef-harness/shared-contracts build`) then run `pnpm --filter @ef-harness/db exec vitest run tests/migrations tests/state-db/project-state-db.test.ts`.

## Known Limitations / Follow-Ups

Done: state migration v5 (`baseline_debt` table, plan section 5.2) plus updated version assertions and a v5 test.
Not started: apps/daemon/src/brownfield/brownfield-service.ts (L1 index into code-index.db, seed `names` via bindNameRegistry.publishNode with feature "shared", assets in meta, baseline debt scan via StaticAuditAstEngine over all files with fingerprint sha256(rule|path|normalized snippet), L2 cards behind the pre-spend gate, baseline test health with git-engine WorktreeSlotPool + HarnessRunEngine, incremental rescan on HEAD/dirty-hash change, RequestDrivenFocusSelector replacing inferFocusPaths, brownfield.* events), the semi-built-vibe-app fixture builder, and tests. Hook a call after maybeRunBrownfieldOnOpen in daemon-server.ts.
Risk: another thread may also add migration v5; renumber on merge.
