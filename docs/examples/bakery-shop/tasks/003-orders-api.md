## Task 003 Validate pickup items, compute euro total from current prices, and save order with a unique order number.

- Task ID & Wave: Task 003 / wave 1 (orders-api)
- Level: Mid
- Depends On: [Task 002 (products-api)](002-products-api.md)
- Delivers: Order for pickup
- Git Branch: task/003-orders-api
- Owned Write Scope: `src/server/orders.ts`, `tests/orders.test.ts`
- Shared Contracts Consumed / Produced: consumes none; produces none (orders-api touches no contract)

#### Goal

Validate pickup items, compute euro total from current prices, and save order with a unique order number.

#### Scope And Implementation Requirements

- [ ] **Write orders.ts** (`src/server/orders.ts`): Implement Validate pickup items, compute euro total from current prices, and save order with a unique order number.. Keep everything this file exports inside src.
- [ ] **Test orders-api** (`tests/orders.test.ts`): One node:test test (with node:assert) for each edge case below, all in tests/orders.test.ts.
- [ ] **Export the orders-api public surface** (`src/server/orders.ts`): Export only what later tasks import from src/server/orders.ts; keep helpers private.
- [ ] **Check orders-api against its write scope** (`src/server/orders.ts`): Confirm every file this task changes is listed under Owned Write Scope (src/server/orders.ts) and nothing else.
- [ ] **Record the orders-api handoff** (`src/server/orders.ts`): List the exported names and any open questions in the task handoff note so downstream tasks can rely on them.

#### Edge Cases And Failure Modes

- **orders-api runs on an empty project or a second time in `orders-api`**: It succeeds both times and leaves the same files and rows; nothing is created twice.
- **The request or input to orders-api is malformed or missing a required field in `orders-api`**: Answer 400 with the field name in the envelope details; no partial write reaches `storage`.
- **orders-api is retried after a timeout and runs twice in `orders-api`**: The second run must give the same result as the first: use the natural key or an idempotency key so no duplicate row appears.
- **orders-api receives an id that does not exist**: Answer 404 with a stable error code; never create the missing record as a side effect.

#### Bug Prevention And Invariants

- **Feature root** (`arch:topology`): Every file orders-api writes sits under src (or its test folder); nothing outside it changes.
- **Owned files only** (`arch:topology`): Only src/server/orders.ts change in orders-api; another task owns every other file, so a needed change elsewhere goes in the handoff, not in this branch.

#### Interfaces And Handoffs

- Exports: none; orders-api adds no name that later tasks import.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/003-orders-api and record the handoff at .agent-handoffs/task-003.md.
- Handoff to [Task 004 (order-page)](004-order-page.md): it builds on the files Validate pickup items, compute euro total from current prices, and save order with a unique order number. adds under src.
- Handoff to [Task 005 (owner-orders)](005-owner-orders.md): it builds on the files Validate pickup items, compute euro total from current prices, and save order with a unique order number. adds under src.

#### Verification, Testing And Acceptance Criteria

- Run `node tests/ef-run.cjs tests/orders.test.ts` and `pnpm exec tsc --noEmit`; both must pass.
- Acceptance (definition of done): Done when every step above is checked off, the owned files compile, and the behaviors named in Validate pickup items, compute euro total from current prices, and save order with a unique order number. hold.

Index: [IMPLEMENTATION_TASKS.md](../IMPLEMENTATION_TASKS.md).
