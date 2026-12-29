## Task 005 Owner order board with Mark Ready and Collected transitions.

- Task ID & Wave: Task 005 / wave 1 (owner-orders)
- Level: Mid
- Depends On: [Task 001 (owner-auth)](001-owner-auth.md), [Task 003 (orders-api)](003-orders-api.md)
- Delivers: Mark orders ready
- Git Branch: task/005-owner-orders
- Owned Write Scope: `src/pages/OwnerOrdersPage.tsx`, `src/server/owner-orders.ts`
- Shared Contracts Consumed / Produced: consumes none; produces none (owner-orders touches no contract)

#### Goal

Owner order board with Mark Ready and Collected transitions.

#### Scope And Implementation Requirements

- [ ] **Write OwnerOrdersPage.tsx** (`src/pages/OwnerOrdersPage.tsx`): Implement Owner order board with Mark Ready and Collected transitions.. Keep everything this file exports inside src.
- [ ] **Write owner-orders.ts** (`src/server/owner-orders.ts`): Implement Owner order board with Mark Ready and Collected transitions.. Keep everything this file exports inside src.
- [ ] **Export the owner-orders public surface** (`src/pages/OwnerOrdersPage.tsx`): Export only what later tasks import from src/pages/OwnerOrdersPage.tsx; keep helpers private.
- [ ] **Check owner-orders against its write scope** (`src/server/owner-orders.ts`): Confirm every file this task changes is listed under Owned Write Scope (src/pages/OwnerOrdersPage.tsx, src/server/owner-orders.ts) and nothing else.
- [ ] **Record the owner-orders handoff** (`src/pages/OwnerOrdersPage.tsx`): List the exported names and any open questions in the task handoff note so downstream tasks can rely on them.

#### Edge Cases And Failure Modes

- **owner-orders runs on an empty project or a second time in `owner-orders`**: It succeeds both times and leaves the same files and rows; nothing is created twice.
- **The request or input to owner-orders is malformed or missing a required field in `owner-orders`**: Answer 400 with the field name in the envelope details; no partial write reaches `storage`.
- **owner-orders is retried after a timeout and runs twice in `owner-orders`**: The second run must give the same result as the first: use the natural key or an idempotency key so no duplicate row appears.
- **owner-orders receives an id that does not exist**: Answer 404 with a stable error code; never create the missing record as a side effect.

#### Bug Prevention And Invariants

- **Feature root** (`arch:topology`): Every file owner-orders writes sits under src (or its test folder); nothing outside it changes.
- **Owned files only** (`arch:topology`): Only src/pages/OwnerOrdersPage.tsx, src/server/owner-orders.ts change in owner-orders; another task owns every other file, so a needed change elsewhere goes in the handoff, not in this branch.

#### Interfaces And Handoffs

- Exports: none; owner-orders adds no name that later tasks import.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/005-owner-orders and record the handoff at .agent-handoffs/task-005.md.
- Handoff to [Task 008 (owner-integration)](008-owner-integration.md): it builds on the files Owner order board with Mark Ready and Collected transitions. adds under src.

#### Verification, Testing And Acceptance Criteria

- Run `pnpm exec tsc --noEmit`; it must pass with `src/pages/OwnerOrdersPage.tsx`, `src/server/owner-orders.ts` in place.
- Acceptance (definition of done): Done when every step above is checked off, the owned files compile, and the behaviors named in Owner order board with Mark Ready and Collected transitions. hold.

Index: [IMPLEMENTATION_TASKS.md](../IMPLEMENTATION_TASKS.md).
