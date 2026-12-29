# Master Plan

Read first: [PRODUCT.md](PRODUCT.md) says what version 1 does and why.

- Features: 3
- Tasks: 10
- Entities: 2
- Contracts: 3

## Waves

| Wave | Features | Tasks | Task range |
| --- | --- | --- | --- |
| 1 | F-Owner, F-Shop, F-Orders | 9 | Task 001-009 |
| 2 (completion) | phase0-foundation | 1 | Task 010-010 |

## Wave 1 Compiled Tasks

- Task 001 (owner-auth) [F-Owner] (Mid): Owner password setup and cookie session for order management.
- Task 002 (products-api) [F-Shop] (Mid): List active breads and cakes with euro prices from SQLite.
- Task 003 (orders-api) [F-Orders] (Mid): Validate pickup items, compute euro total from current prices, and save order with a unique order number.
- Task 004 (order-page) [F-Orders] (Mid): Let customers pick items and a pickup time, keep choices on save failure, and display the order number.
- Task 005 (owner-orders) [F-Owner] (Mid): Owner order board with Mark Ready and Collected transitions.
- Task 006 (shop-page) [F-Shop] (Mid): Display breads and cakes with prices and retry state on error.
- Task 007 (orders-integration) [F-Orders] (Mid): Connect ShopPage to OrderPage and POST /api/orders.
- Task 008 (owner-integration) [F-Owner] (Mid): Protect /owner routes and link from the header.
- Task 009 (shop-integration) [F-Shop] (Mid): Wire ShopPage to GET /api/products.

## Completion Wave Compiled Tasks

- Task 010 (FI-APP) [phase0-foundation] (Senior): Full-application wiring, seed verification, and end-to-end journey

## Crew per wave

| Wave | Crew (tasks by level) |
| --- | --- |
| 1 | 9 Mid |
| 2 | 1 Senior |

## Cost and wall clock

- Not available: the master plan carries no allocation.

## Critical path

1. Task 002 (products-api) List active breads and cakes with euro prices from SQLite.
2. Task 003 (orders-api) Validate pickup items, compute euro total from current prices, and save order with a unique order number.
3. Task 004 (order-page) Let customers pick items and a pickup time, keep choices on save failure, and display the order number.
4. Task 007 (orders-integration) Connect ShopPage to OrderPage and POST /api/orders.
5. Task 010 (FI-APP) Full-application wiring, seed verification, and end-to-end journey

## Phase 0 and completion

- Phase 0: none
- Completion: Task 010 (FI-APP), wave 2
