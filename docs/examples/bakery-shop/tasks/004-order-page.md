## Task 004 Let customers pick items and a pickup time, keep choices on save failure, and display the order number.

- Task ID & Wave: Task 004 / wave 1 (order-page)
- Level: Mid
- Depends On: [Task 003 (orders-api)](003-orders-api.md)
- Delivers: Order for pickup
- Git Branch: task/004-order-page
- Owned Write Scope: `src/pages/OrderPage.tsx`
- Shared Contracts Consumed / Produced: consumes none; produces none (order-page touches no contract)

#### Goal

Let customers pick items and a pickup time, keep choices on save failure, and display the order number.

#### Scope And Implementation Requirements

- [ ] **Write OrderPage.tsx** (`src/pages/OrderPage.tsx`): Implement Let customers pick items and a pickup time, keep choices on save failure, and display the order number.. Keep everything this file exports inside src.
- [ ] **Export the order-page public surface** (`src/pages/OrderPage.tsx`): Export only what later tasks import from src/pages/OrderPage.tsx; keep helpers private.
- [ ] **Check order-page against its write scope** (`src/pages/OrderPage.tsx`): Confirm every file this task changes is listed under Owned Write Scope (src/pages/OrderPage.tsx) and nothing else.
- [ ] **Record the order-page handoff** (`src/pages/OrderPage.tsx`): List the exported names and any open questions in the task handoff note so downstream tasks can rely on them.
- [ ] **Run the order-page checks locally** (`src/pages/OrderPage.tsx`): Run the task's own tests and fix failures before committing.

#### Edge Cases And Failure Modes

- **order-page runs on an empty project or a second time in `order-page`**: It succeeds both times and leaves the same files and rows; nothing is created twice.
- **The request or input to order-page is malformed or missing a required field in `order-page`**: Answer 400 with the field name in the envelope details; no partial write reaches `storage`.
- **order-page is retried after a timeout and runs twice in `order-page`**: The second run must give the same result as the first: use the natural key or an idempotency key so no duplicate row appears.
- **order-page receives an id that does not exist**: Answer 404 with a stable error code; never create the missing record as a side effect.

#### Bug Prevention And Invariants

- **Feature root** (`arch:topology`): Every file order-page writes sits under src (or its test folder); nothing outside it changes.
- **Owned files only** (`arch:topology`): Only src/pages/OrderPage.tsx change in order-page; another task owns every other file, so a needed change elsewhere goes in the handoff, not in this branch.

#### Interfaces And Handoffs

- Exports: none; order-page adds no name that later tasks import.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/004-order-page and record the handoff at .agent-handoffs/task-004.md.
- Handoff to [Task 007 (orders-integration)](007-orders-integration.md): it builds on the files Let customers pick items and a pickup time, keep choices on save failure, and display the order number. adds under src.

#### Verification, Testing And Acceptance Criteria

- Run `pnpm exec tsc --noEmit`; it must pass with `src/pages/OrderPage.tsx` in place.
- Acceptance (definition of done): Done when every step above is checked off, the owned files compile, and the behaviors named in Let customers pick items and a pickup time, keep choices on save failure, and display the order number. hold.

Index: [IMPLEMENTATION_TASKS.md](../IMPLEMENTATION_TASKS.md).
