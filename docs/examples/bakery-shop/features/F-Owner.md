# F-Owner F-Owner

## Purpose

F-Owner is delivered by 3 tasks, with no upstream feature.

## Owned endpoints

- `C-mark-ready` at `/api/orders/:id/ready`

## Owned entities

- none

## Tasks

| Task | Title | Wave | Level |
| --- | --- | --- | --- |
| Task 001 (owner-auth) | Owner password setup and cookie session for order management. | 1 | Mid |
| Task 005 (owner-orders) | Owner order board with Mark Ready and Collected transitions. | 1 | Mid |
| Task 008 (owner-integration) | Protect /owner routes and link from the header. | 1 | Mid |

## Task scopes

### Task 001 Owner password setup and cookie session for order management.

- Type: leaf, wave 1, level Mid
- Write scope: `src/server/auth.ts`, `tests/auth.test.ts`
- Depends on: none
- Visible checks: none

### Task 005 Owner order board with Mark Ready and Collected transitions.

- Type: leaf, wave 1, level Mid
- Write scope: `src/pages/OwnerOrdersPage.tsx`, `src/server/owner-orders.ts`
- Depends on: Task 001, Task 003
- Visible checks: none

### Task 008 Protect /owner routes and link from the header.

- Type: feature_integration, wave 1, level Mid
- Write scope: `src/App.tsx`
- Depends on: Task 005
- Visible checks: none

## Journey check

- none recorded

## Seams

Provided to other features:

- `C-mark-ready` consumed by F-Owner

Consumed from other features:

- `C-mark-ready` produced by F-Owner
