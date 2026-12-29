# F-Orders F-Orders

## Purpose

F-Orders is delivered by 3 tasks, with no upstream feature.

## Owned endpoints

- `C-create-order` at `/api/orders`

## Owned entities

- `orders`: id, order_number, customer_name, pickup_time, status, total_cents

## Tasks

| Task | Title | Wave | Level |
| --- | --- | --- | --- |
| Task 003 (orders-api) | Validate pickup items, compute euro total from current prices, and save order with a unique order number. | 1 | Mid |
| Task 004 (order-page) | Let customers pick items and a pickup time, keep choices on save failure, and display the order number. | 1 | Mid |
| Task 007 (orders-integration) | Connect ShopPage to OrderPage and POST /api/orders. | 1 | Mid |

## Task scopes

### Task 003 Validate pickup items, compute euro total from current prices, and save order with a unique order number.

- Type: leaf, wave 1, level Mid
- Write scope: `src/server/orders.ts`, `tests/orders.test.ts`
- Depends on: Task 002
- Visible checks: none

### Task 004 Let customers pick items and a pickup time, keep choices on save failure, and display the order number.

- Type: leaf, wave 1, level Mid
- Write scope: `src/pages/OrderPage.tsx`
- Depends on: Task 003
- Visible checks: none

### Task 007 Connect ShopPage to OrderPage and POST /api/orders.

- Type: feature_integration, wave 1, level Mid
- Write scope: `src/App.tsx`
- Depends on: Task 004
- Visible checks: none

## Journey check

- none recorded

## Seams

Provided to other features:

- `C-create-order` consumed by F-Orders

Consumed from other features:

- `C-create-order` produced by F-Orders
