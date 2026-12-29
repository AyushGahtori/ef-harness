## Task 009 Wire ShopPage to GET /api/products.

- Task ID & Wave: Task 009 / wave 1 (shop-integration)
- Level: Mid
- Depends On: [Task 006 (shop-page)](006-shop-page.md)
- Git Branch: task/009-shop-integration
- Owned Write Scope: `src/App.tsx`
- Shared Contracts Consumed / Produced: consumes none; produces none (shop-integration touches no contract)

#### Goal

Wire ShopPage to GET /api/products.

#### Scope And Implementation Requirements

- [ ] **Write App.tsx** (`src/App.tsx`): Implement Wire ShopPage to GET /api/products.. Keep everything this file exports inside src.
- [ ] **Export the shop-integration public surface** (`src/App.tsx`): Export only what later tasks import from src/App.tsx; keep helpers private.
- [ ] **Check shop-integration against its write scope** (`src/App.tsx`): Confirm every file this task changes is listed under Owned Write Scope (src/App.tsx) and nothing else.
- [ ] **Record the shop-integration handoff** (`src/App.tsx`): List the exported names and any open questions in the task handoff note so downstream tasks can rely on them.
- [ ] **Run the shop-integration checks locally** (`src/App.tsx`): Run the task's own tests and fix failures before committing.

#### Edge Cases And Failure Modes

- **shop-integration runs on an empty project or a second time in `shop-integration`**: It succeeds both times and leaves the same files and rows; nothing is created twice.
- **The request or input to shop-integration is malformed or missing a required field in `shop-integration`**: Answer 400 with the field name in the envelope details; no partial write reaches `storage`.
- **shop-integration is retried after a timeout and runs twice in `shop-integration`**: The second run must give the same result as the first: use the natural key or an idempotency key so no duplicate row appears.
- **shop-integration receives an id that does not exist**: Answer 404 with a stable error code; never create the missing record as a side effect.

#### Bug Prevention And Invariants

- **Feature root** (`arch:topology`): Every file shop-integration writes sits under src (or its test folder); nothing outside it changes.
- **Owned files only** (`arch:topology`): Only src/App.tsx change in shop-integration; another task owns every other file, so a needed change elsewhere goes in the handoff, not in this branch.

#### Interfaces And Handoffs

- Exports: none; shop-integration adds no name that later tasks import.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/009-shop-integration and record the handoff at .agent-handoffs/task-009.md.
- Handoff to [Task 010 (FI-APP)](010-fi-app.md): it builds on the files Wire ShopPage to GET /api/products. adds under src.

#### Verification, Testing And Acceptance Criteria

- Run `pnpm exec tsc --noEmit`; it must pass with `src/App.tsx` in place.
- Acceptance (definition of done): Done when every step above is checked off, the owned files compile, and the behaviors named in Wire ShopPage to GET /api/products. hold.

Index: [IMPLEMENTATION_TASKS.md](../IMPLEMENTATION_TASKS.md).
