# Example plan: Corner Bakery Pickup

This folder is a browsable plan exported directly by EF Harness's plan exporter (`packages/planner/src/views-export/gold-plans`) for a small bakery prompt:

> *"An app for my small bakery. Customers should see our breads and cakes with prices and order them for pickup. I want to see the orders and mark them as ready. They pay in the shop. No online payment. Customers do not need an account."*

## Browse the plan

- **[PRODUCT.md](PRODUCT.md)** — Plain-English product plan: what Version 1 includes, what waits under *Comes later*, what is ruled out under *Will not do*, who may do what, states, and assumptions, each traced back to the owner's words.
- **[DECISIONS.md](DECISIONS.md)** — Settled choices vs. defaults EF chose on the owner's behalf.
- **[ARCHITECTURE.md](ARCHITECTURE.md)** — System architecture, data ownership, and contracts.
- **[schema.sql](schema.sql)** — Generated SQLite database schema (`products`, `orders`).
- **[IMPLEMENTATION_TASKS.md](IMPLEMENTATION_TASKS.md)** — Complete task table and traceability map showing which tasks build each requirement and how journeys check them.
- **[tasks/](tasks/)** — Individual scoped task briefs (e.g., [002-products-api.md](tasks/002-products-api.md), [003-orders-api.md](tasks/003-orders-api.md), [005-owner-orders.md](tasks/005-owner-orders.md), [010-fi-app.md](tasks/010-fi-app.md)).
