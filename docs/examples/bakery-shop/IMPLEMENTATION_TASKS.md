# Implementation tasks

## Purpose And Scope

Tasks 001 through 010, one file each under [tasks/](tasks/). 3 active features.

## Shared Rules

Every task follows these rules. The task files do not repeat them.

### Architectural Ground Truth And Non-Negotiable Invariants

- Use the shared error envelope.

### Multi-Agent Git Worktree, Branch And Harmony Protocol

Each task uses branch `task/NNN-<slug>`, commits only on that branch, and writes `.agent-handoffs/task-NNN.md`.
Run the task's own tests and `pnpm exec tsc --noEmit` before handing off.

### Target Code Map

- F-Shop
- F-Orders
- F-Owner

### Complete Traceability Matrix

- products owned by F-Shop
- orders owned by F-Orders

## Tasks

| Task | Title | Wave | Level | Depends on | File |
| --- | --- | --- | --- | --- | --- |
| 001 | Owner password setup and cookie session for order management. | 1 | Mid | none | [001-owner-auth.md](tasks/001-owner-auth.md) |
| 002 | List active breads and cakes with euro prices from SQLite. | 1 | Mid | none | [002-products-api.md](tasks/002-products-api.md) |
| 003 | Validate pickup items, compute euro total from current prices, and save order with a unique order number. | 1 | Mid | 002 | [003-orders-api.md](tasks/003-orders-api.md) |
| 004 | Let customers pick items and a pickup time, keep choices on save failure, and display the order number. | 1 | Mid | 003 | [004-order-page.md](tasks/004-order-page.md) |
| 005 | Owner order board with Mark Ready and Collected transitions. | 1 | Mid | 001, 003 | [005-owner-orders.md](tasks/005-owner-orders.md) |
| 006 | Display breads and cakes with prices and retry state on error. | 1 | Mid | 002 | [006-shop-page.md](tasks/006-shop-page.md) |
| 007 | Connect ShopPage to OrderPage and POST /api/orders. | 1 | Mid | 004 | [007-orders-integration.md](tasks/007-orders-integration.md) |
| 008 | Protect /owner routes and link from the header. | 1 | Mid | 005 | [008-owner-integration.md](tasks/008-owner-integration.md) |
| 009 | Wire ShopPage to GET /api/products. | 1 | Mid | 006 | [009-shop-integration.md](tasks/009-shop-integration.md) |
| 010 | Full-application wiring, seed verification, and end-to-end journey | 2 | Senior | 009, 007, 008 | [010-fi-app.md](tasks/010-fi-app.md) |

## What you asked for and which tasks build it

| What you asked for | Built by task | Cases the journey shows |
| --- | --- | --- |
| See breads and cakes | [002](tasks/002-products-api.md), [006](tasks/006-shop-page.md) | 1 of 2 |
| Order for pickup | [003](tasks/003-orders-api.md), [004](tasks/004-order-page.md) | 2 of 2 |
| Mark orders ready | [001](tasks/001-owner-auth.md), [005](tasks/005-owner-orders.md) | 2 of 2 |
| There is no online payment in the app. | nothing to build: it holds because this is left out (no separate check) |  |
