# Data model

Part of [ARCHITECTURE.md](../ARCHITECTURE.md).

Table products, owned by F-Shop, holds id (TEXT), name (TEXT), price_cents (INTEGER), available (INTEGER). Table orders, owned by F-Orders, holds id (TEXT), order_number (TEXT), customer_name (TEXT), pickup_time (TEXT), status (TEXT), total_cents (INTEGER).

Sources: `E-products`, `E-orders`

Executable DDL: [schema.sql](../schema.sql).

## Owner F-Shop

### products

Owner: F-Shop

| Column | Type | Nullable | Constraints |
| --- | --- | --- | --- |
| id | TEXT | yes |  |
| name | TEXT | yes |  |
| price_cents | INTEGER | yes |  |
| available | INTEGER | yes | default 1 |


## Owner F-Orders

### orders

Owner: F-Orders

| Column | Type | Nullable | Constraints |
| --- | --- | --- | --- |
| id | TEXT | yes |  |
| order_number | TEXT | yes | unique |
| customer_name | TEXT | yes |  |
| pickup_time | TEXT | yes |  |
| status | TEXT | yes | default 'received' |
| total_cents | INTEGER | yes |  |

