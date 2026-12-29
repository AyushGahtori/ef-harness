# API

Part of [ARCHITECTURE.md](../ARCHITECTURE.md).

GET /api/products (C-list-products) is produced by F-Shop and returns { products: { id: string; name: string; priceCents: number }[] }; it answers 200, 500. POST /api/orders (C-create-order) is produced by F-Orders and returns { id: string; orderNumber: string; totalCents: number }; it answers 201, 400, 500. POST /api/orders/:id/ready (C-mark-ready) is produced by F-Owner and returns { id: string; status: 'ready' }; it answers 200, 401, 404.

Sources: `C-list-products`, `C-create-order`, `C-mark-ready`

## Producer F-Shop

### GET /api/products

Producer: F-Shop

Consumers: F-Shop

Route: `GET /api/products`

Sign-in: anyone

Request:

```ts
void
```

Response:

```ts
{ products: { id: string; name: string; priceCents: number }[] }
```

| Status | Error code | When |
| --- | --- | --- |
| 200 |  |  |
| 500 |  |  |

```ts
List available breads and cakes.
```


## Producer F-Orders

### POST /api/orders

Producer: F-Orders

Consumers: F-Orders

Route: `POST /api/orders`

Sign-in: anyone

Request:

```ts
{ customerName: string; pickupTime: string; items: { productId: string; quantity: number }[] }
```

Response:

```ts
{ id: string; orderNumber: string; totalCents: number }
```

| Status | Error code | When |
| --- | --- | --- |
| 201 |  |  |
| 400 |  |  |
| 500 |  |  |

```ts
Place a pickup order and return its order number.
```


## Producer F-Owner

### POST /api/orders/:id/ready

Producer: F-Owner

Consumers: F-Owner

Route: `POST /api/orders/:id/ready`

Sign-in: signed in

Request:

```ts
void
```

Response:

```ts
{ id: string; status: 'ready' }
```

| Status | Error code | When |
| --- | --- | --- |
| 200 |  |  |
| 401 |  |  |
| 404 |  |  |

```ts
Owner marks an order ready for pickup.
```

