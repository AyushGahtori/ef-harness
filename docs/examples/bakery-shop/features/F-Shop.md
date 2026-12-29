# F-Shop F-Shop

## Purpose

F-Shop is delivered by 3 tasks, with no upstream feature.

## Owned endpoints

- `C-list-products` at `/api/products`

## Owned entities

- `products`: id, name, price_cents, available

## Tasks

| Task | Title | Wave | Level |
| --- | --- | --- | --- |
| Task 002 (products-api) | List active breads and cakes with euro prices from SQLite. | 1 | Mid |
| Task 006 (shop-page) | Display breads and cakes with prices and retry state on error. | 1 | Mid |
| Task 009 (shop-integration) | Wire ShopPage to GET /api/products. | 1 | Mid |

## Task scopes

### Task 002 List active breads and cakes with euro prices from SQLite.

- Type: leaf, wave 1, level Mid
- Write scope: `src/server/products.ts`, `tests/products.test.ts`
- Depends on: none
- Visible checks: none

### Task 006 Display breads and cakes with prices and retry state on error.

- Type: leaf, wave 1, level Mid
- Write scope: `src/pages/ShopPage.tsx`
- Depends on: Task 002
- Visible checks: none

### Task 009 Wire ShopPage to GET /api/products.

- Type: feature_integration, wave 1, level Mid
- Write scope: `src/App.tsx`
- Depends on: Task 006
- Visible checks: none

## Journey check

- none recorded

## Seams

Provided to other features:

- `C-list-products` consumed by F-Shop

Consumed from other features:

- `C-list-products` produced by F-Shop
