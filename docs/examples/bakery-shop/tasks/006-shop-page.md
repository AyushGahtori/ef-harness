## Task 006 Display breads and cakes with prices and retry state on error.

- Task ID & Wave: Task 006 / wave 1 (shop-page)
- Level: Mid
- Depends On: [Task 002 (products-api)](002-products-api.md)
- Delivers: See breads and cakes
- Git Branch: task/006-shop-page
- Owned Write Scope: `src/pages/ShopPage.tsx`
- Shared Contracts Consumed / Produced: consumes none; produces none (shop-page touches no contract)

#### Goal

Display breads and cakes with prices and retry state on error.

#### Scope And Implementation Requirements

- [ ] **Write ShopPage.tsx** (`src/pages/ShopPage.tsx`): Implement Display breads and cakes with prices and retry state on error.. Keep everything this file exports inside src.
- [ ] **Export the shop-page public surface** (`src/pages/ShopPage.tsx`): Export only what later tasks import from src/pages/ShopPage.tsx; keep helpers private.
- [ ] **Check shop-page against its write scope** (`src/pages/ShopPage.tsx`): Confirm every file this task changes is listed under Owned Write Scope (src/pages/ShopPage.tsx) and nothing else.
- [ ] **Record the shop-page handoff** (`src/pages/ShopPage.tsx`): List the exported names and any open questions in the task handoff note so downstream tasks can rely on them.
- [ ] **Run the shop-page checks locally** (`src/pages/ShopPage.tsx`): Run the task's own tests and fix failures before committing.

#### Edge Cases And Failure Modes

- **shop-page runs on an empty project or a second time in `shop-page`**: It succeeds both times and leaves the same files and rows; nothing is created twice.
- **The request or input to shop-page is malformed or missing a required field in `shop-page`**: Answer 400 with the field name in the envelope details; no partial write reaches `storage`.
- **shop-page is retried after a timeout and runs twice in `shop-page`**: The second run must give the same result as the first: use the natural key or an idempotency key so no duplicate row appears.
- **shop-page receives an id that does not exist**: Answer 404 with a stable error code; never create the missing record as a side effect.

#### Bug Prevention And Invariants

- **Feature root** (`arch:topology`): Every file shop-page writes sits under src (or its test folder); nothing outside it changes.
- **Owned files only** (`arch:topology`): Only src/pages/ShopPage.tsx change in shop-page; another task owns every other file, so a needed change elsewhere goes in the handoff, not in this branch.

#### Interfaces And Handoffs

- Exports: none; shop-page adds no name that later tasks import.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/006-shop-page and record the handoff at .agent-handoffs/task-006.md.
- Handoff to [Task 009 (shop-integration)](009-shop-integration.md): it builds on the files Display breads and cakes with prices and retry state on error. adds under src.

#### Verification, Testing And Acceptance Criteria

- Run `pnpm exec tsc --noEmit`; it must pass with `src/pages/ShopPage.tsx` in place.
- Acceptance (definition of done): Done when every step above is checked off, the owned files compile, and the behaviors named in Display breads and cakes with prices and retry state on error. hold.

Index: [IMPLEMENTATION_TASKS.md](../IMPLEMENTATION_TASKS.md).
