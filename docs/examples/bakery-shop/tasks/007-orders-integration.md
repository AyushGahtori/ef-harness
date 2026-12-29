## Task 007 Connect ShopPage to OrderPage and POST /api/orders.

- Task ID & Wave: Task 007 / wave 1 (orders-integration)
- Level: Mid
- Depends On: [Task 004 (order-page)](004-order-page.md)
- Git Branch: task/007-orders-integration
- Owned Write Scope: `src/App.tsx`
- Shared Contracts Consumed / Produced: consumes none; produces none (orders-integration touches no contract)

#### Goal

Connect ShopPage to OrderPage and POST /api/orders.

#### Scope And Implementation Requirements

- [ ] **Write App.tsx** (`src/App.tsx`): Implement Connect ShopPage to OrderPage and POST /api/orders.. Keep everything this file exports inside src.
- [ ] **Export the orders-integration public surface** (`src/App.tsx`): Export only what later tasks import from src/App.tsx; keep helpers private.
- [ ] **Check orders-integration against its write scope** (`src/App.tsx`): Confirm every file this task changes is listed under Owned Write Scope (src/App.tsx) and nothing else.
- [ ] **Record the orders-integration handoff** (`src/App.tsx`): List the exported names and any open questions in the task handoff note so downstream tasks can rely on them.
- [ ] **Run the orders-integration checks locally** (`src/App.tsx`): Run the task's own tests and fix failures before committing.

#### Edge Cases And Failure Modes

- **orders-integration runs on an empty project or a second time in `orders-integration`**: It succeeds both times and leaves the same files and rows; nothing is created twice.
- **The request or input to orders-integration is malformed or missing a required field in `orders-integration`**: Answer 400 with the field name in the envelope details; no partial write reaches `storage`.
- **orders-integration is retried after a timeout and runs twice in `orders-integration`**: The second run must give the same result as the first: use the natural key or an idempotency key so no duplicate row appears.
- **orders-integration receives an id that does not exist**: Answer 404 with a stable error code; never create the missing record as a side effect.

#### Bug Prevention And Invariants

- **Feature root** (`arch:topology`): Every file orders-integration writes sits under src (or its test folder); nothing outside it changes.
- **Owned files only** (`arch:topology`): Only src/App.tsx change in orders-integration; another task owns every other file, so a needed change elsewhere goes in the handoff, not in this branch.

#### Interfaces And Handoffs

- Exports: none; orders-integration adds no name that later tasks import.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/007-orders-integration and record the handoff at .agent-handoffs/task-007.md.
- Handoff to [Task 010 (FI-APP)](010-fi-app.md): it builds on the files Connect ShopPage to OrderPage and POST /api/orders. adds under src.

#### Verification, Testing And Acceptance Criteria

- Run `pnpm exec tsc --noEmit`; it must pass with `src/App.tsx` in place.
- Acceptance (definition of done): Done when every step above is checked off, the owned files compile, and the behaviors named in Connect ShopPage to OrderPage and POST /api/orders. hold.

Index: [IMPLEMENTATION_TASKS.md](../IMPLEMENTATION_TASKS.md).
