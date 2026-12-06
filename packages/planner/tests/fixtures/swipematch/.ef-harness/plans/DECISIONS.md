# Settled decisions

| Criterion | Choice | Basis | Evidence Quote |
| --- | --- | --- | --- |
| D-actors-roles | actors.roles | explicit | shoppers who swipe on products and make purchases |
| D-constraints-deadline_budget | Budget and external service limits | explicit | Free and local only (no paid services) |
| D-constraints-stack_preferences | constraints.stack_preferences | delegated | sqlite |
| D-corpus-auth-needed | Who must sign in, and how? | explicit | Magic link (The link expires, is stored hashed, and the reply does not reveal whether the account exists.) |
| D-corpus-auth-roles | What roles and permission boundaries exist? | explicit | Ownership (Checks follow the owner of the row.) |
| D-corpus-billing-fulfillment-authority | What authority marks an order paid? | explicit | Signed webhook fulfillment (Choosing Signed webhook fulfillment means The server verifies the Stripe signature and fulfills from that event, ignoring the browser return.) |
| D-corpus-billing-refunds | How are refunds, disputes, and partial refunds applied? | explicit | Server-side partial refunds: an authorized server call refunds a minor-unit amount up to the captured total |
| D-corpus-data-ownership | Who owns each record, and is delete soft, hard, or retained? | delegated | owner_soft_delete |
| D-corpus-delivery-platforms | Which devices and platforms must it run on? | explicit | A website in a browser (The first version is a browser app.) |
| D-corpus-privacy-activation | How do GDPR and CCPA export and erasure work? | explicit | Soft-delete with 30-day purge (account hidden immediately, personal fields purged after 30 days) |
| D-corpus-privacy-class | What privacy, compliance, or personal-data class applies? | explicit | Basic contact data (Those fields are treated as personal data and kept out of logs.) |
| D-data-entities | data.entities | explicit | users, products with images/title/description/specs/price, liked matches, orders |
| D-delivery-platform | delivery.platform | explicit | web application |
| D-deploy-target | deploy.target | delegated | local_machine |
| D-product-audience | First users | explicit | Anyone who shows up (Strangers need a way to arrive without a staff account.) |
| D-product-purpose | product.purpose | explicit | Full-stack Tinder-style shopping app with swipe-based product discovery and checkout |
| D-product-stage | Release quality level | derived | mvp |
| D-proj-buy-now-order-scope | What exactly does 'Buy Now' purchase? | explicit | Single matched item, quantity 1, shipping address at checkout, item marked purchased and removed from Liked |
| D-proj-catalog-supply-model | Who supplies and curates the product catalog? | explicit | Seed-only catalog (fixtures/seed script), no admin UI in v1 — No seller or admin surface to build; products are edited via seed data; fastest path to a working swipe/checkout loop  |
| D-proj-city-availability-scope | How does location gate product availability? | explicit | Fixed city list at onboarding; products list multiple served cities plus national items as fallback — Requires a city list and a product-city join; sparse cities still render a usa |
| D-proj-deck-lifecycle-and-undo | Deck consumption, undo and exhausted-deck behavior | explicit | Persist every swipe, no undo; exhausted deck shows CTA to raise budget/switch city plus a manual 'reset deck' — Clear one-way state machine; swipe history table needed for exclusio |
| D-proj-likes-dislikes-taxonomy | How are onboarding likes/dislikes modeled and applied? | explicit | Fixed tag/category multi-select; dislikes hard-excluded, likes boost ranking — Products need a tags/categories table and every seeded product must be tagged; narrow preferences can |
| D-proj-over-budget-swipe-rule | What happens on a right swipe above budget? | explicit | Reject, show price + 'Over budget' state with raise-budget CTA — Card is not saved to Liked; a rejection screen reveals the price so the user understands why; requires a post-swipe |
| D-proj-payment-integration-mode | Real gateway with webhooks or simulated payment? | explicit | Stripe test mode; order created as pending and marked paid only by an idempotent webhook — Requires API keys, webhook forwarding on the local machine, idempotency keys and a pendin |
| D-proj-price-secrecy-enforcement | Where is price hiding enforced: server or UI? | explicit | Deck endpoint omits price; price exposed only via a match-scoped endpoint — Requires separate DTOs and a matched-only price route (or a join on liked items); devtools inspection re |
| D-user-product-brief | Original user product brief | explicit | Build a full-stack Tinder-style shopping web application with user authentication and an onboarding profile flow that collects the user's location (for city-specific product availa |
| D-workflows-primary | workflows.primary | explicit | onboarding profile, swipe card deck, budget validation on right swipe, liked/matches tab, checkout with Buy Now and payment |
| adr:city-availability | City list plus product_cities join with national fallback | derived | Onboarding picks from a fixed city list; the deck unions products served in that city with national items so sparse cities still render a usable deck, and city switching re-queries |
| adr:magic-link-auth | Passwordless magic-link authentication with hashed single-use tokens | derived | Issue a 15-minute single-use token stored only as a sha256 hash, always reply 202 without account enumeration, and exchange the token for an opaque session cookie. |
| adr:money-minor-units | Integer minor units for every monetary value | derived | price_cents, total_cents, refunded_cents, and max_budget_cents are integers; formatting happens only in the UI and refund math never uses floats. |
| adr:mvp-local-free | MVP scope tuned to free local-only services | derived | No paid infrastructure: local SQLite file, file-based magic-link outbox, and Stripe test mode only; catalog and refund operations stay script or service-token based rather than hos |
| adr:nextjs-web-app | Next.js App Router with Tailwind and the Stripe Node SDK on a local machine | derived | One browser-facing web application rendered by Next.js, styled with Tailwind, talking to SQLite directly and to Stripe test mode, runnable offline apart from Stripe. |
| adr:over-budget-rejection | Right swipe above budget is rejected and reveals the price with a raise-budget CTA | derived | Persist the swipe with outcome over_budget, create no match, return price plus budget so the UI can explain the rejection and link to the budget editor. |
| adr:owner-scoped-access | Ownership-based authorization on every user-owned row | derived | All queries filter by user_id = session.userId and cross-owner access returns 404 NOT_FOUND; there is no admin role in v1 and normal users cannot perform admin actions. |
| adr:partial-refunds-server | Server-side partial refunds capped at the captured total | derived | A service-token authenticated endpoint refunds a minor-unit amount up to totalCents minus refundedCents and records each refund row; there is no customer-facing refund UI. |
| adr:price-secrecy-dto | Price secrecy enforced by separate DTOs rather than UI hiding | derived | GET /api/deck serializes a DeckCardDTO with no price field; price is serialized only by match-scoped endpoints and the over-budget rejection payload. |
| adr:seed-only-catalog | Seed-only catalog with no admin surface | derived | Products, images, specs, tags, and city coverage ship as idempotent fixtures covering 20 diverse products at varied prices; no seller or catalog-admin route exists. |
| adr:single-item-buy-now | Buy Now purchases exactly one matched item with quantity 1 | derived | Checkout accepts a matchId, captures a shipping address, creates one order with quantity 1 priced from the match snapshot, and marks the match purchased so it leaves the Liked tab. |
| adr:soft-delete-purge | Soft delete immediately, purge personal fields after 30 days, keep PII out of logs | derived | Deletion revokes sessions and hides the account at once, the purge worker erases personal fields after PURGE_GRACE_DAYS=30, and logs carry ids and digests only. |
| adr:sqlite-single-process | SQLite in WAL mode owned by exactly one node process | derived | Use better-sqlite3 with WAL, a busy timeout, and an exclusive file lock so migrations, seeding, and the purge worker never contend for the single writer. |
| adr:stripe-webhook-fulfillment | Orders are created pending and marked paid only by a verified idempotent webhook | derived | Checkout creates a pending order and a Stripe Checkout Session; the webhook verifies the signature against the raw body, deduplicates by stripe_event_id, and flips the order to pai |
| adr:swipe-persistence-no-undo | Append-only swipe history with deck epochs instead of undo | derived | Every swipe is persisted once with the profile deck_epoch; exhaustion renders raise-budget, switch-city, and reset-deck actions, and reset increments the epoch rather than deleting |
| adr:tag-taxonomy | Fixed tag taxonomy where dislikes hard-exclude and likes boost | derived | Products and profiles share a seeded tag table with a polarity column; disliked tags are excluded from the deck query and liked tags raise ranking weight. |
