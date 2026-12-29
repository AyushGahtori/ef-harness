## Task 002 List active breads and cakes with euro prices from SQLite.

- Task ID & Wave: Task 002 / wave 1 (products-api)
- Level: Mid
- Depends On: none
- Delivers: See breads and cakes
- Git Branch: task/002-products-api
- Owned Write Scope: `src/server/products.ts`, `tests/products.test.ts`
- Shared Contracts Consumed / Produced: consumes none; produces none (products-api touches no contract)

#### Goal

List active breads and cakes with euro prices from SQLite.

#### Scope And Implementation Requirements

- [ ] **Write products.ts** (`src/server/products.ts`): Implement List active breads and cakes with euro prices from SQLite.. Keep everything this file exports inside src.
- [ ] **Test products-api** (`tests/products.test.ts`): One node:test test (with node:assert) for each edge case below, all in tests/products.test.ts.
- [ ] **Export the products-api public surface** (`src/server/products.ts`): Export only what later tasks import from src/server/products.ts; keep helpers private.
- [ ] **Check products-api against its write scope** (`src/server/products.ts`): Confirm every file this task changes is listed under Owned Write Scope (src/server/products.ts) and nothing else.
- [ ] **Record the products-api handoff** (`src/server/products.ts`): List the exported names and any open questions in the task handoff note so downstream tasks can rely on them.

#### Edge Cases And Failure Modes

- **products-api runs on an empty project or a second time in `products-api`**: It succeeds both times and leaves the same files and rows; nothing is created twice.
- **The request or input to products-api is malformed or missing a required field in `products-api`**: Answer 400 with the field name in the envelope details; no partial write reaches `storage`.
- **products-api is retried after a timeout and runs twice in `products-api`**: The second run must give the same result as the first: use the natural key or an idempotency key so no duplicate row appears.
- **products-api receives an id that does not exist**: Answer 404 with a stable error code; never create the missing record as a side effect.

#### Bug Prevention And Invariants

- **Feature root** (`arch:topology`): Every file products-api writes sits under src (or its test folder); nothing outside it changes.
- **Owned files only** (`arch:topology`): Only src/server/products.ts change in products-api; another task owns every other file, so a needed change elsewhere goes in the handoff, not in this branch.

#### Interfaces And Handoffs

- Exports: none; products-api adds no name that later tasks import.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/002-products-api and record the handoff at .agent-handoffs/task-002.md.
- Handoff to [Task 003 (orders-api)](003-orders-api.md): it builds on the files List active breads and cakes with euro prices from SQLite. adds under src.
- Handoff to [Task 006 (shop-page)](006-shop-page.md): it builds on the files List active breads and cakes with euro prices from SQLite. adds under src.

#### Verification, Testing And Acceptance Criteria

- Run `node tests/ef-run.cjs tests/products.test.ts` and `pnpm exec tsc --noEmit`; both must pass.
- Acceptance (definition of done): Done when every step above is checked off, the owned files compile, and the behaviors named in List active breads and cakes with euro prices from SQLite. hold.

Index: [IMPLEMENTATION_TASKS.md](../IMPLEMENTATION_TASKS.md).
