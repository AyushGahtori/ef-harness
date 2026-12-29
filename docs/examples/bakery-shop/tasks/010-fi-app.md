## Task 010 Full-application wiring, seed verification, and end-to-end journey

- Task ID & Wave: Task 010 / wave 2 (FI-APP)
- Level: Senior
- Depends On: [Task 009 (shop-integration)](009-shop-integration.md), [Task 007 (orders-integration)](007-orders-integration.md), [Task 008 (owner-integration)](008-owner-integration.md)
- Git Branch: task/010-fi-app
- Owned Write Scope: `e2e/**`
- Shared Contracts Consumed / Produced: consumes none; produces none (FI-APP touches no contract)

#### Goal

Wire every feature route into the app entry, apply db/schema.sql, seed fixtures, and run the end-to-end journey.

#### Scope And Implementation Requirements

- [ ] **Write fi-app.ts** (`e2e/fi-app.ts`): Implement Wire every feature route into the app entry, apply db/schema.sql, seed fixtures, and run the end-to-end journey.. Keep everything this file exports inside src/phase0-foundation.
- [ ] **Make CHK-E2E pass** (`e2e/fi-app.ts`): ui check CHK-E2E calls e2e/journey.spec.ts with walk the whole journey, ending with: open / and expects "Sourdough".
- [ ] **Export the FI-APP public surface** (`e2e/fi-app.ts`): Export only what the feature entry needs from e2e/fi-app.ts; keep helpers private.
- [ ] **Check FI-APP against its write scope** (`e2e/fi-app.ts`): Confirm every file this task changes is listed under Owned Write Scope (e2e/fi-app.ts) and nothing else.
- [ ] **Record the FI-APP handoff** (`e2e/fi-app.ts`): List the exported names and any open questions in the task handoff note so the reviewer can rely on them.

#### Edge Cases And Failure Modes

- **FI-APP runs on an empty project or a second time in `FI-APP`**: It succeeds both times and leaves the same files and rows; nothing is created twice.
- **The request or input to FI-APP is malformed or missing a required field in `FI-APP`**: Answer 400 with the field name in the envelope details; no partial write reaches `storage`.
- **FI-APP is retried after a timeout and runs twice in `FI-APP`**: The second run must give the same result as the first: use the natural key or an idempotency key so no duplicate row appears.
- **FI-APP receives an id that does not exist**: Answer 404 with a stable error code; never create the missing record as a side effect.

#### Bug Prevention And Invariants

- **Feature root** (`arch:topology`): Every file FI-APP writes sits under src/phase0-foundation (or its test folder); nothing outside it changes.
- **Owned files only** (`arch:topology`): Only e2e/fi-app.ts change in FI-APP; another task owns every other file, so a needed change elsewhere goes in the handoff, not in this branch.

#### Interfaces And Handoffs

- Exports: none; FI-APP adds no name that later tasks import.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/010-fi-app and record the handoff at .agent-handoffs/task-010.md.
- Handoff: none. No task depends on Task 010, because it closes its feature or the whole build.

#### Verification, Testing And Acceptance Criteria

- CHK-E2E (ui) `e2e/journey.spec.ts`  input: walk the whole journey, ending with: open / expected: "Sourdough" `await expect(page.getByText("Sourdough").first()).toBeVisible()`
- Run `pnpm exec tsc --noEmit`; it must pass with `e2e/**` in place.
- Acceptance (definition of done): Done when CHK-E2E pass: "Sourdough", and every owned file compiles under src/phase0-foundation.

Index: [IMPLEMENTATION_TASKS.md](../IMPLEMENTATION_TASKS.md).
