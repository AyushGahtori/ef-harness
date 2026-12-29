## Task 001 Owner password setup and cookie session for order management.

- Task ID & Wave: Task 001 / wave 1 (owner-auth)
- Level: Mid
- Depends On: none
- Delivers: Mark orders ready
- Git Branch: task/001-owner-auth
- Owned Write Scope: `src/server/auth.ts`, `tests/auth.test.ts`
- Shared Contracts Consumed / Produced: consumes none; produces none (owner-auth touches no contract)

#### Goal

Owner password setup and cookie session for order management.

#### Scope And Implementation Requirements

- [ ] **Write auth.ts** (`src/server/auth.ts`): Implement Owner password setup and cookie session for order management.. Keep everything this file exports inside src.
- [ ] **Test owner-auth** (`tests/auth.test.ts`): One node:test test (with node:assert) for each edge case below, all in tests/auth.test.ts.
- [ ] **Export the owner-auth public surface** (`src/server/auth.ts`): Export only what later tasks import from src/server/auth.ts; keep helpers private.
- [ ] **Check owner-auth against its write scope** (`src/server/auth.ts`): Confirm every file this task changes is listed under Owned Write Scope (src/server/auth.ts) and nothing else.
- [ ] **Record the owner-auth handoff** (`src/server/auth.ts`): List the exported names and any open questions in the task handoff note so downstream tasks can rely on them.

#### Edge Cases And Failure Modes

- **owner-auth runs on an empty project or a second time in `owner-auth`**: It succeeds both times and leaves the same files and rows; nothing is created twice.
- **The request or input to owner-auth is malformed or missing a required field in `owner-auth`**: Answer 400 with the field name in the envelope details; no partial write reaches `storage`.
- **owner-auth is retried after a timeout and runs twice in `owner-auth`**: The second run must give the same result as the first: use the natural key or an idempotency key so no duplicate row appears.
- **owner-auth receives an id that does not exist**: Answer 404 with a stable error code; never create the missing record as a side effect.

#### Bug Prevention And Invariants

- **Feature root** (`arch:topology`): Every file owner-auth writes sits under src (or its test folder); nothing outside it changes.
- **Owned files only** (`arch:topology`): Only src/server/auth.ts change in owner-auth; another task owns every other file, so a needed change elsewhere goes in the handoff, not in this branch.

#### Interfaces And Handoffs

- Exports: none; owner-auth adds no name that later tasks import.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/001-owner-auth and record the handoff at .agent-handoffs/task-001.md.
- Handoff to [Task 005 (owner-orders)](005-owner-orders.md): it builds on the files Owner password setup and cookie session for order management. adds under src.

#### Verification, Testing And Acceptance Criteria

- Run `node tests/ef-run.cjs tests/auth.test.ts` and `pnpm exec tsc --noEmit`; both must pass.
- Acceptance (definition of done): Done when every step above is checked off, the owned files compile, and the behaviors named in Owner password setup and cookie session for order management. hold.

Index: [IMPLEMENTATION_TASKS.md](../IMPLEMENTATION_TASKS.md).
