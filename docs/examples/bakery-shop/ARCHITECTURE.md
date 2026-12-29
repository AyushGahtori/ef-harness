# System architecture

Read first: [PRODUCT.md](PRODUCT.md) says what version 1 does and why.

## Overview

3 features: F-Shop, F-Orders, F-Owner.

Related files: [schema.sql](schema.sql), [IMPLEMENTATION_TASKS.md](IMPLEMENTATION_TASKS.md) with one file per task in [tasks/](tasks/), [DECISIONS.md](DECISIONS.md), [master-plan.md](master-plan.md).

The product is built as 3 features: F-Shop, F-Orders, F-Owner.

Full topic file: [docs/overview.md](docs/overview.md)

## Not in scope

Not in scope: not decided yet — see open questions.

## Quality targets

Not decided yet — see open questions.

## System picture

- [context](diagrams/context.mmd)
- [data-flow](diagrams/data-flow.mmd)
- [architecture-overview](diagrams/architecture-overview.mmd)
- [dependency-graph](diagrams/dependency-graph.mmd)

## Screens

Not decided yet — see open questions.

## API

| Method | Route | Called by | Sign-in |
| --- | --- | --- | --- |
| GET | /api/products | F-Shop | anyone |
| POST | /api/orders | F-Orders | anyone |
| POST | /api/orders/:id/ready | F-Owner | signed in |

Per-contract details (producer, callers, request and response types, statuses, schema): [docs/api.md](docs/api.md).

## Data

Executable DDL: [schema.sql](schema.sql). Per-entity columns, indexes and state machines: [docs/data-model.md](docs/data-model.md).

| Owner | Tables |
| --- | --- |
| F-Shop | products (4 columns) |
| F-Orders | orders (6 columns) |

## Operations

Not decided yet — see open questions.

## Risks

| Id | Risk | Impact | Mitigation | Owner |
| --- | --- | --- | --- | --- |
| risk:open-C-create-order | Anyone who can open the app can send POST /api/orders, also with made-up data or again and again. |  | Accepted for this version: the design plans nothing against it. | F-Orders |
| risk:details-orders | The app keeps the name of people (orders). Whoever gets the data file or a copy can read them. |  | The owner's own step: keep the computer and every copy of the data file to yourself. | F-Orders |

## Open questions

- What problem does the product solve, who uses it, and what is out of scope? Default: Not decided yet
- Which measurable quality targets apply, and how is each one proved? Default: Not decided yet
- Which screens does a user see, and which contracts does each screen call? Default: Not decided yet
- Where does the product run, and how is it deployed, logged, backed up and rolled back? Default: Not decided yet

## Stack and conventions

### Pinned tech stack

| Technology | Version | Boundary |
| --- | --- | --- |

### Repository topology


### Shared conventions




## Features

- [F-Shop](features/F-Shop.md): F-Shop
- [F-Orders](features/F-Orders.md): F-Orders
- [F-Owner](features/F-Owner.md): F-Owner

## Sources

- `F-Orders`
- `F-Owner`
- `F-Shop`
