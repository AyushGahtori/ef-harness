## Task 008 Protect /owner routes and link from the header.

- Task ID & Wave: Task 008 / wave 1 (owner-integration)
- Level: Mid
- Depends On: [Task 005 (owner-orders)](005-owner-orders.md)
- Git Branch: task/008-owner-integration
- Owned Write Scope: `src/App.tsx`
- Shared Contracts Consumed / Produced: consumes none; produces none (owner-integration touches no contract)

#### Goal

Protect /owner routes and link from the header.

#### Scope And Implementation Requirements

- [ ] **Write App.tsx** (`src/App.tsx`): Implement Protect /owner routes and link from the header.. Keep everything this file exports inside src.
- [ ] **Export the owner-integration public surface** (`src/App.tsx`): Export only what later tasks import from src/App.tsx; keep helpers private.
- [ ] **Check owner-integration against its write scope** (`src/App.tsx`): Confirm every file this task changes is listed under Owned Write Scope (src/App.tsx) and nothing else.
- [ ] **Record the owner-integration handoff** (`src/App.tsx`): List the exported names and any open questions in the task handoff note so downstream tasks can rely on them.
- [ ] **Run the owner-integration checks locally** (`src/App.tsx`): Run the task's own tests and fix failures before committing.

#### Edge Cases And Failure Modes

- **owner-integration runs on an empty project or a second time in `owner-integration`**: It succeeds both times and leaves the same files and rows; nothing is created twice.
- **The request or input to owner-integration is malformed or missing a required field in `owner-integration`**: Answer 400 with the field name in the envelope details; no partial write reaches `storage`.
- **owner-integration is retried after a timeout and runs twice in `owner-integration`**: The second run must give the same result as the first: use the natural key or an idempotency key so no duplicate row appears.
- **owner-integration receives an id that does not exist**: Answer 404 with a stable error code; never create the missing record as a side effect.

#### Bug Prevention And Invariants

- **Feature root** (`arch:topology`): Every file owner-integration writes sits under src (or its test folder); nothing outside it changes.
- **Owned files only** (`arch:topology`): Only src/App.tsx change in owner-integration; another task owns every other file, so a needed change elsewhere goes in the handoff, not in this branch.

#### Interfaces And Handoffs

- Exports: none; owner-integration adds no name that later tasks import.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/008-owner-integration and record the handoff at .agent-handoffs/task-008.md.
- Handoff to [Task 010 (FI-APP)](010-fi-app.md): it builds on the files Protect /owner routes and link from the header. adds under src.

#### Verification, Testing And Acceptance Criteria

- Run `pnpm exec tsc --noEmit`; it must pass with `src/App.tsx` in place.
- Acceptance (definition of done): Done when every step above is checked off, the owned files compile, and the behaviors named in Protect /owner routes and link from the header. hold.

Index: [IMPLEMENTATION_TASKS.md](../IMPLEMENTATION_TASKS.md).
