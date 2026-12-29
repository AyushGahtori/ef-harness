# What the first version is, and why

## Decided for you, and you will see it

- Any pickup time in opening hours is possible

## The problem

Customers cannot see what the bakery sells or order ahead.

Version 1 is good when: A customer orders bread for pickup and the owner marks it ready.

## Who can reach it

To use it, run "npm run start" in the app's folder. Anyone on the same Wi-Fi as that computer can open it, at the address printed as Network; only the built pages and /api are sent to them. From the internet nobody can: for that it has to be put on a hosting service. EF's Preview shows it on this computer only.

## Who it is for

- **customer** (no account): to order bread and pick it up
- **owner** (signs in): to see the orders and get them ready

## Version 1

### See breads and cakes

Customers see breads and cakes with their prices. (customer, must)

- From your answer: An app for my small bakery. Customers should see our breads and cakes with prices and...

Why: Nothing can be ordered without it

It is done when:
- Given the shop has products, when a customer opens the app, then each bread and cake is shown with its price in euros
- Given a product was removed, when a customer opens the app, then it is no longer shown

When something goes wrong:
- the products cannot be loaded: a message and a button to try again

### Order for pickup

A customer picks products and a pickup time and gets an order number. (customer, must)

- From your answer: An app for my small bakery. Customers should see our breads and cakes with prices and...

Why: The point of the app

It is done when:
- Given bread is offered, when a customer orders two loaves for Friday, then they see an order number
- Given nothing is picked, when they press order, then they see that they must pick something

When something goes wrong:
- the order cannot be saved: their choices are still there and a message says to try again

### Mark orders ready

The owner sees the orders and marks one as ready. (owner, must)

- From your answer: An app for my small bakery. Customers should see our breads and cakes with prices and...

Why: The owner asked for it

It is done when:
- Given an order arrived, when the owner opens the orders page, then they see the order with its number and pickup time
- Given the order is baked, when the owner marks it ready, then it is shown as ready

When something goes wrong:
- the order was already cancelled: that it cannot be marked ready


## Comes later

- **Look up older orders**: Today's orders are enough to start; worth it when customers ask about an old one
  - Proposed by EF

## Will not do

- **Pay in the app**: They pay in the shop
  - From your answer: An app for my small bakery. Customers should see our breads and cakes with prices and...

## Who may do what

| Who | Action | On | Allowed |
| --- | --- | --- | --- |
| customer | see | products and prices | yes |
| customer | place | an order | yes |
| customer | change | products | no |
| owner | see and mark | orders | yes |

## States

- **order**: received, ready, collected. received to ready (owner); ready to collected (owner)

## Rules

- There is no online payment in the app.
  - From your answer: An app for my small bakery. Customers should see our breads and cakes with prices and...

## Assumptions

- Any pickup time in opening hours is possible
  - Why: No limit was named
  - If this is wrong: Times need slots with a maximum

## What apps of this kind need

- Show an order number after ordering (now): The customer says the number at the counter Usual mistake: No proof that the order arrived (general knowledge, not checked against a source)

## Sources

No source was looked up, so what this says about apps of this kind is general knowledge.
