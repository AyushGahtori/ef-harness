# System architecture

## Project overview

This blueprint is generated from the locked architecture. Related files: [schema.sql](schema.sql), [IMPLEMENTATION_TASKS.md](IMPLEMENTATION_TASKS.md), [DECISIONS.md](DECISIONS.md).

## Pinned tech stack

| Technology | Version | Boundary |
| --- | --- | --- |
| Next.js | 14 | App Router pages and route handlers in one node process |
| React | 18 | Client components for the swipe gesture and card carousel |
| TypeScript | 5 | All source, strict mode |
| SQLite | 3 | Local single-file database in WAL mode |
| better-sqlite3 | 11 | Synchronous driver, single process, exclusive file lock |
| Tailwind CSS | 3 | Responsive styling at 375/768/1440 px and reduced-motion variants |
| Zod | 3 | Request and response validation at every route boundary |
| Stripe Node SDK | 16 | Test-mode Checkout Sessions, webhook signature verification, partial refunds |
| Vitest | 2 | Unit and contract tests inside the node process |
| Playwright | 1 | End-to-end swipe, match, and checkout smoke tests |

## Repository topology

- `src/app`
- `src/core`
- `src/features/auth`
- `src/features/onboarding`
- `src/features/catalog`
- `src/features/deck`
- `src/features/matches`
- `src/features/checkout`
- `src/features/payments`
- `src/features/account`
- `src/ui`
- `db/migrations`
- `fixtures`
- `scripts`
- `e2e`

## Shared conventions

- Feature code lives under src/features/<feature>; cross-feature imports go through the published contract module only.
- JSON payload fields are camelCase; database columns are snake_case; ids are uuid v4 text except cities and tags which use stable slugs.
- Timestamps are ISO-8601 UTC text columns; display converts to the selected city timezone and never to server-local time.
- Every HTTP response carries X-Request-Id and the structured logger emits the same id.
- Success bodies are a single keyed object (for example { cards: [...] }); error bodies are exactly the error envelope.
- Money is integer cents named *Cents; formatting happens only in the presentation layer.
- Zod schemas live beside each route handler and their inferred types are the only shapes crossing a contract boundary.
- Soft delete is the default (deleted_at); only the purge worker performs hard deletes and it always writes an audit row.
- Swipe history is append-only; deck resets increment profiles.deck_epoch instead of deleting rows.
- Stripe interaction is limited to Checkout Sessions, the webhook handler, and server-side refunds in test mode; no card data touches this app.
- No raw Stripe payloads are stored; order_events keeps a sha256 payload_digest and the normalized outcome.
- All database access goes through the shared sqlite-store module so WAL, busy timeout, and the single-process lock are applied once.
- Background work (purge, token pruning) runs in-process on a timer guarded by an exclusive file lock; no second node worker owns the database.
- Route handlers validate input, resolve the session, and delegate to feature services; they never contain SQL.
- Seed fixtures are the only source of catalog truth in v1; any catalog change ships as a migration plus a seed upsert.

```ts
Every failure returns Content-Type application/json with body { error: { code: string, message: string, details?: object, requestId: string } } and header X-Request-Id. Codes and status: UNAUTHENTICATED 401 (all unauthenticated /api/* private calls), FORBIDDEN 403 (privileged action without authority), NOT_FOUND 404 (missing row or cross-owner access), VALIDATION_FAILED 400 (malformed body or query), DOMAIN_RULE_VIOLATION 422 (budget below minimum, shipping invalid, match not liked), CONFLICT 409 (already onboarded, already swiped, match already purchased), INVALID_TRANSITION 409 (forbidden state machine edge), RATE_LIMITED 429, INVALID_SIGNATURE 400 (Stripe webhook), TOKEN_EXPIRED 410, INVALID_TOKEN 400, INTERNAL 500 safe fallback. Messages are human-readable and PII-free; stack traces, SQL, provider payloads, and personal data are never serialized.
```

## Database schema

Executable DDL: [schema.sql](schema.sql).

### entity:AccountDeletionRequest (account_deletion_requests)

Owner: F-Account

| Column | Type | Nullable |
| --- | --- | --- |
| id | text | no |
| user_id | text | no |
| requested_at | text | no |
| purge_after | text | no |
| status | text | no |
| completed_at | text | yes |

### entity:AuditLog (audit_logs)

Owner: F-Platform

| Column | Type | Nullable |
| --- | --- | --- |
| id | text | no |
| actor_user_id | text | yes |
| action | text | no |
| entity_type | text | no |
| entity_id | text | no |
| request_id | text | no |
| metadata_json | text | no |
| created_at | text | no |

### entity:City (cities)

Owner: F-Catalog

| Column | Type | Nullable |
| --- | --- | --- |
| id | text | no |
| name | text | no |
| region | text | yes |
| is_active | boolean | no |
| sort_order | integer | no |

### entity:DeckReset (deck_resets)

Owner: F-Deck

| Column | Type | Nullable |
| --- | --- | --- |
| id | text | no |
| user_id | text | no |
| prior_epoch | integer | no |
| new_epoch | integer | no |
| reason | text | no |
| created_at | text | no |

### entity:MagicLinkToken (magic_link_tokens)

Owner: F-Auth

| Column | Type | Nullable |
| --- | --- | --- |
| id | text | no |
| user_id | text | yes |
| email_normalized | text | no |
| token_hash | text | no |
| expires_at | text | no |
| consumed_at | text | yes |
| requested_ip_hash | text | yes |
| created_at | text | no |

### entity:Match (matches)

Owner: F-Matches

| Column | Type | Nullable |
| --- | --- | --- |
| id | text | no |
| user_id | text | no |
| product_id | text | no |
| swipe_id | text | no |
| price_cents_at_match | integer | no |
| status | text | no |
| purchased_at | text | yes |
| created_at | text | no |
| updated_at | text | no |
| deleted_at | text | yes |

### entity:Order (orders)

Owner: F-Checkout

| Column | Type | Nullable |
| --- | --- | --- |
| id | text | no |
| user_id | text | no |
| match_id | text | no |
| product_id | text | no |
| quantity | integer | no |
| unit_price_cents | integer | no |
| total_cents | integer | no |
| refunded_cents | integer | no |
| currency | text | no |
| status | text | no |
| stripe_checkout_session_id | text | yes |
| stripe_payment_intent_id | text | yes |
| created_at | text | no |
| updated_at | text | no |
| paid_at | text | yes |

### entity:OrderEvent (order_events)

Owner: F-Payments

| Column | Type | Nullable |
| --- | --- | --- |
| id | text | no |
| order_id | text | yes |
| stripe_event_id | text | no |
| event_type | text | no |
| payload_digest | text | no |
| outcome | text | no |
| received_at | text | no |
| processed_at | text | yes |

### entity:Product (products)

Owner: F-Catalog

| Column | Type | Nullable |
| --- | --- | --- |
| id | text | no |
| slug | text | no |
| title | text | no |
| description | text | no |
| specs_json | text | no |
| price_cents | integer | no |
| currency | text | no |
| is_national | boolean | no |
| is_active | boolean | no |
| created_at | text | no |
| updated_at | text | no |
| deleted_at | text | yes |

### entity:ProductCity (product_cities)

Owner: F-Catalog

| Column | Type | Nullable |
| --- | --- | --- |
| product_id | text | no |
| city_id | text | no |

### entity:ProductImage (product_images)

Owner: F-Catalog

| Column | Type | Nullable |
| --- | --- | --- |
| id | text | no |
| product_id | text | no |
| position | integer | no |
| url | text | no |
| alt_text | text | no |
| created_at | text | no |

### entity:ProductTag (product_tags)

Owner: F-Catalog

| Column | Type | Nullable |
| --- | --- | --- |
| product_id | text | no |
| tag_id | text | no |

### entity:Profile (profiles)

Owner: F-Onboarding

| Column | Type | Nullable |
| --- | --- | --- |
| user_id | text | no |
| city_id | text | yes |
| max_budget_cents | integer | no |
| currency | text | no |
| deck_epoch | integer | no |
| onboarding_completed_at | text | yes |
| created_at | text | no |
| updated_at | text | no |

### entity:ProfileTag (profile_tags)

Owner: F-Onboarding

| Column | Type | Nullable |
| --- | --- | --- |
| user_id | text | no |
| tag_id | text | no |
| polarity | text | no |
| created_at | text | no |

### entity:Refund (refunds)

Owner: F-Payments

| Column | Type | Nullable |
| --- | --- | --- |
| id | text | no |
| order_id | text | no |
| amount_cents | integer | no |
| currency | text | no |
| stripe_refund_id | text | no |
| status | text | no |
| reason | text | yes |
| authorized_by | text | no |
| created_at | text | no |

### entity:Session (sessions)

Owner: F-Auth

| Column | Type | Nullable |
| --- | --- | --- |
| id | text | no |
| user_id | text | no |
| token_hash | text | no |
| created_at | text | no |
| last_seen_at | text | no |
| expires_at | text | no |
| revoked_at | text | yes |

### entity:ShippingAddress (shipping_addresses)

Owner: F-Checkout

| Column | Type | Nullable |
| --- | --- | --- |
| id | text | no |
| order_id | text | no |
| recipient_name | text | no |
| line1 | text | no |
| line2 | text | yes |
| city | text | no |
| region | text | yes |
| postal_code | text | no |
| country | text | no |
| created_at | text | no |

### entity:Swipe (swipes)

Owner: F-Deck

| Column | Type | Nullable |
| --- | --- | --- |
| id | text | no |
| user_id | text | no |
| product_id | text | no |
| direction | text | no |
| outcome | text | no |
| budget_snapshot_cents | integer | no |
| city_id | text | yes |
| deck_epoch | integer | no |
| created_at | text | no |

### entity:Tag (tags)

Owner: F-Catalog

| Column | Type | Nullable |
| --- | --- | --- |
| id | text | no |
| slug | text | no |
| label | text | no |
| kind | text | no |
| sort_order | integer | no |
| is_active | boolean | no |

### entity:User (users)

Owner: F-Auth

| Column | Type | Nullable |
| --- | --- | --- |
| id | text | no |
| email | text | no |
| email_normalized | text | no |
| display_name | text | yes |
| status | text | no |
| created_at | text | no |
| updated_at | text | no |
| deleted_at | text | yes |
| purge_after | text | yes |

## API contracts

### contract:account-profile

Producer: F-Account



```ts
GET /api/account/profile -> 200 ProfileDTO; PATCH /api/account/profile body { cityId?: string; maxBudgetCents?: number; likeTagIds?: string[]; dislikeTagIds?: string[] } -> 200 ProfileDTO; raising the budget never rewrites swipes or the deck epoch; switching city re-queries the deck while preserving swipe history; 400 VALIDATION_FAILED; 422 DOMAIN_RULE_VIOLATION; 404 NOT_FOUND for unknown city or tag.
```

### contract:audit-log

Producer: F-Platform



```ts
writeAudit({ actorUserId?: string; action: string; entityType: string; entityId: string; requestId: string; metadata: Record<string, string|number|boolean> }): void; metadata MUST be PII-free (no email, token, address, or raw Stripe payload); audit rows are retained separately from user rows and survive account purge.
```

### contract:auth-session

Producer: F-Auth



```ts
type SessionUser = { userId: string; email: string; status: 'active'|'pending_purge'; deckEpoch: number; onboarded: boolean }; type SessionCookie = { name: 'app_session'; httpOnly: true; sameSite: 'lax'; secure: boolean; maxAgeSeconds: 2592000 }; resolveSession(request): Promise<SessionUser|null>; GET /api/auth/session -> 200 { user: SessionUser } | 401 UNAUTHENTICATED; every /api/* private handler MUST receive a non-null SessionUser or short-circuit with 401.
```

### contract:catalog-public

Producer: F-Catalog



```ts
type CityDTO = { id: string; name: string; region: string | null }; type TagDTO = { id: string; slug: string; label: string; kind: 'category'|'feature' }; GET /api/catalog/cities -> 200 { cities: CityDTO[] } (active only, sort_order asc); GET /api/catalog/tags -> 200 { tags: TagDTO[] }; read-only, no price or inventory fields exposed.
```

### contract:checkout-order

Producer: F-Checkout



```ts
type CreateOrderRequest = { matchId: string; shipping: { recipientName: string; line1: string; line2?: string | null; city: string; region?: string | null; postalCode: string; country: string } }; type OrderDTO = { orderId: string; matchId: string; productId: string; status: 'pending'|'paid'|'failed'|'canceled'|'refunded'|'partially_refunded'; quantity: 1; unitPriceCents: number; totalCents: number; refundedCents: number; currency: string; checkoutUrl: string | null; paidAt: string | null }; POST /api/checkout/orders -> 201 OrderDTO (quantity fixed at 1, price copied from matches.price_cents_at_match); 401 UNAUTHENTICATED; 404 NOT_FOUND; 409 MATCH_ALREADY_PURCHASED; 422 SHIPPING_INVALID or MATCH_NOT_LIKED.
```

### contract:deck-cards

Producer: F-Deck



```ts
type DeckCardDTO = { productId: string; title: string; description: string; specs: Array<{ label: string; value: string }>; images: Array<{ url: string; alt: string; position: number }>; tags: Array<{ slug: string; label: string }>; cityScope: 'local'|'national' }; HARD INVARIANT: DeckCardDTO contains no price, currency, discount, or budget-comparison field; GET /api/deck?limit=10 -> 200 { cards: DeckCardDTO[]; remaining: number; exhausted: boolean; deckEpoch: number }; 401 UNAUTHENTICATED; 409 CONFLICT ONBOARDING_INCOMPLETE.
```

### contract:deck-reset

Producer: F-Deck



```ts
POST /api/deck/reset -> 200 { deckEpoch: number; previousEpoch: number; cardsAvailable: number }; increments profiles.deck_epoch and writes a deck_resets row so prior swipes are excluded from the new epoch while remaining historically persisted; 401 UNAUTHENTICATED; 429 RATE_LIMITED (max 3 resets per hour).
```

### contract:error-envelope

Producer: F-Platform



```ts
type ErrorEnvelope = { error: { code: ErrorCode; message: string; details?: Record<string, unknown>; requestId: string } }; ErrorCode = UNAUTHENTICATED|FORBIDDEN|NOT_FOUND|VALIDATION_FAILED|DOMAIN_RULE_VIOLATION|CONFLICT|INVALID_TRANSITION|ALREADY_SWIPED|RATE_LIMITED|INTERNAL|INVALID_SIGNATURE|TOKEN_EXPIRED|INVALID_TOKEN; every error response sets header X-Request-Id and Content-Type application/json; stack traces and PII never serialized.
```

### contract:magic-link

Producer: F-Auth



```ts
POST /api/auth/magic-link body { email: string } -> 202 { status: 'sent' } for every syntactically valid email (never reveals whether the account exists); token persisted only as sha256 hash with MAGIC_LINK_TTL_MINUTES expiry; GET /api/auth/callback?token=... -> 303 to /onboarding when profile incomplete else /deck, and 400 INVALID_TOKEN | 410 TOKEN_EXPIRED | 429 RATE_LIMITED; POST /api/auth/sign-out -> 204 and revokes the session row.
```

### contract:match-detail-price-reveal

Producer: F-Matches



```ts
type MatchDetail = MatchListItem & { description: string; specs: Array<{ label: string; value: string }>; images: Array<{ url: string; alt: string; position: number }>; orderStatus: 'none'|'pending'|'paid'|'refunded'|'partially_refunded' }; GET /api/matches/{matchId} -> 200 MatchDetail | 404 NOT_FOUND (any match not owned by the session user returns 404, never 403); DELETE /api/matches/{matchId} -> 204 soft delete of an unpurchased match.
```

### contract:matches-list

Producer: F-Matches



```ts
type MatchListItem = { matchId: string; productId: string; title: string; thumbnailUrl: string; priceCents: number; currency: string; status: 'liked'|'purchased'; matchedAt: string; canBuyNow: boolean }; GET /api/matches -> 200 { matches: MatchListItem[]; total: number } filtered by session userId and deleted_at IS NULL; this is the first place the price becomes visible; 401 UNAUTHENTICATED.
```

### contract:onboarding-profile

Producer: F-Onboarding



```ts
type OnboardingDraft = { cityId: string; likeTagIds: string[]; dislikeTagIds: string[]; maxBudgetCents: number }; POST /api/onboarding -> 201 { profile: ProfileDTO }; type ProfileDTO = { userId: string; city: CityDTO; likeTags: TagDTO[]; dislikeTags: TagDTO[]; maxBudgetCents: number; deckEpoch: number; completedAt: string }; 400 VALIDATION_FAILED on unknown ids or empty city; 422 DOMAIN_RULE_VIOLATION when maxBudgetCents < 100 or like/dislike intersect; 409 CONFLICT when onboarding already completed.
```

### contract:order-status

Producer: F-Checkout



```ts
GET /api/checkout/orders/{orderId} -> 200 { orderId: string; status: 'pending'|'paid'|'failed'|'canceled'|'refunded'|'partially_refunded'; paidAt: string | null; pollAfterMs: 2000 }; owner-scoped (404 for other users); the success page polls this endpoint and never treats the browser return or query params as payment proof.
```

### contract:payment-webhook

Producer: F-Payments



```ts
POST /api/payments/webhook receives the raw request body plus Stripe-Signature; verifies STRIPE_WEBHOOK_SECRET before parsing; persists order_events.stripe_event_id UNIQUE for idempotency; checkout.session.completed -> orders.status pending->paid and matches.status liked->purchased in one transaction; payment_intent.payment_failed -> status failed; charge.refunded -> refunded_cents reconciliation; responds 200 { received: true } for duplicates, 400 INVALID_SIGNATURE, 500 INTERNAL (Stripe retries).
```

### contract:privacy-data

Producer: F-Account



```ts
GET /api/account/export -> 200 application/json { user: { id, email, createdAt }, profile: ProfileDTO, matches: MatchListItem[], orders: OrderDTO[] } with no tokens, hashes, or Stripe secrets; DELETE /api/account -> 202 { status: 'pending_purge'; purgeAfter: string } which immediately hides the account and schedules personal-field purge 30 days later; 401 UNAUTHENTICATED.
```

### contract:refund-request

Producer: F-Payments



```ts
POST /api/payments/refunds header X-Service-Token (REFUND_SERVICE_TOKEN) body { orderId: string; amountCents: number; reason?: string } -> 201 { refundId: string; orderId: string; amountCents: number; status: 'pending'|'succeeded'|'failed'; refundedCents: number }; 401 UNAUTHENTICATED / 403 FORBIDDEN for bad service token; 404 NOT_FOUND; 409 CONFLICT REFUND_EXCEEDS_CAPTURED when amountCents > totalCents - refundedCents; 422 AMOUNT_INVALID when amountCents <= 0 or order not paid; no customer-facing UI exposes this endpoint.
```

### contract:swipe-submit

Producer: F-Deck



```ts
type SwipeRequest = { productId: string; direction: 'left'|'right' }; type SwipeResult = { outcome: 'skipped'; swipeId: string; card: DeckCardDTO } | { outcome: 'matched'; swipeId: string; match: { matchId: string; productId: string; priceCents: number; currency: string } } | { outcome: 'over_budget'; swipeId: string; productId: string; priceCents: number; currency: string; maxBudgetCents: number; raiseBudgetHref: string }; POST /api/deck/swipes -> 200 SwipeResult; 401 UNAUTHENTICATED; 404 NOT_FOUND (product not in user deck); 409 ALREADY_SWIPED; 409 INVALID_TRANSITION; 422 BUDGET_REQUIRED; price appears only in the matched and over_budget variants.
```

### contract:ui-state

Producer: F-WebShell



```ts
type UiState<T> = { kind: 'loading' } | { kind: 'empty'; missing: string; addHref: string; addLabel: string } | { kind: 'error'; message: string; cause?: string; retryLabel: string } | { kind: 'unauthorized' } | { kind: 'validation_error'; fields: Record<string, string> } | { kind: 'offline_slow'; retryLabel: string } | { kind: 'populated'; data: T }; loading skeletons appear after 300 ms without layout shift; every control has an accessible name and is keyboard operable; the exhausted deck state must render recovery actions (raise budget, switch city, reset deck) instead of a blank region; respects prefers-reduced-motion.
```

## Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| DATABASE_URL | yes | SQLite file URL, default file:./data/app.db; the file is owned by exactly one node process. |
| APP_BASE_URL | yes | Absolute base URL used in magic-link emails and Stripe success/cancel redirects, e.g. http://localhost:3000. |
| AUTH_SECRET | yes | Pepper for hashing magic-link and session tokens before storage. |
| SESSION_COOKIE_NAME | yes | Name of the httpOnly session cookie, default app_session. |
| MAGIC_LINK_TTL_MINUTES | yes | Magic-link expiry in minutes; links older than this return 410 TOKEN_EXPIRED. |
| MAIL_TRANSPORT | yes | Local mail transport; value file keeps the stack free and offline. |
| MAIL_OUTBOX_DIR | yes | Directory where the local maildrop writes magic-link emails for development pickup. |
| MAIL_FROM_ADDRESS | yes | From address used when composing magic-link emails. |
| STRIPE_SECRET_KEY | yes | Stripe test-mode secret key used to create Checkout Sessions and refunds. |
| STRIPE_WEBHOOK_SECRET | yes | Signing secret used to verify the Stripe-Signature header before any state change. |
| STRIPE_CURRENCY | yes | Three-letter ISO currency used for all orders and refunds, matching the seeded product currency. |
| REFUND_SERVICE_TOKEN | yes | Shared service token required by POST /api/payments/refunds; there is no refund UI in v1. |
| PURGE_GRACE_DAYS | yes | Days between soft delete and personal-field purge; fixed at 30 by policy. |
| SQLITE_BUSY_TIMEOUT_MS | no | Busy timeout for the single SQLite connection, default 5000. |
| RATE_LIMIT_WINDOW_SECONDS | no | Window for auth and deck-reset rate limits, default 3600. |
| LOG_LEVEL | no | Structured logger level; logs never include PII regardless of level. |
| SEED_PRODUCT_COUNT | no | Expected number of seeded products, default 20, asserted by the seed script. |

## Architecture decision records

### adr:city-availability City list plus product_cities join with national fallback

Onboarding picks from a fixed city list; the deck unions products served in that city with national items so sparse cities still render a usable deck, and city switching re-queries without clearing swipe history.

### adr:magic-link-auth Passwordless magic-link authentication with hashed single-use tokens

Issue a 15-minute single-use token stored only as a sha256 hash, always reply 202 without account enumeration, and exchange the token for an opaque session cookie.

### adr:money-minor-units Integer minor units for every monetary value

price_cents, total_cents, refunded_cents, and max_budget_cents are integers; formatting happens only in the UI and refund math never uses floats.

### adr:mvp-local-free MVP scope tuned to free local-only services

No paid infrastructure: local SQLite file, file-based magic-link outbox, and Stripe test mode only; catalog and refund operations stay script or service-token based rather than hosted tooling.

### adr:nextjs-web-app Next.js App Router with Tailwind and the Stripe Node SDK on a local machine

One browser-facing web application rendered by Next.js, styled with Tailwind, talking to SQLite directly and to Stripe test mode, runnable offline apart from Stripe.

### adr:over-budget-rejection Right swipe above budget is rejected and reveals the price with a raise-budget CTA

Persist the swipe with outcome over_budget, create no match, return price plus budget so the UI can explain the rejection and link to the budget editor.

### adr:owner-scoped-access Ownership-based authorization on every user-owned row

All queries filter by user_id = session.userId and cross-owner access returns 404 NOT_FOUND; there is no admin role in v1 and normal users cannot perform admin actions.

### adr:partial-refunds-server Server-side partial refunds capped at the captured total

A service-token authenticated endpoint refunds a minor-unit amount up to totalCents minus refundedCents and records each refund row; there is no customer-facing refund UI.

### adr:price-secrecy-dto Price secrecy enforced by separate DTOs rather than UI hiding

GET /api/deck serializes a DeckCardDTO with no price field; price is serialized only by match-scoped endpoints and the over-budget rejection payload.

### adr:seed-only-catalog Seed-only catalog with no admin surface

Products, images, specs, tags, and city coverage ship as idempotent fixtures covering 20 diverse products at varied prices; no seller or catalog-admin route exists.

### adr:single-item-buy-now Buy Now purchases exactly one matched item with quantity 1

Checkout accepts a matchId, captures a shipping address, creates one order with quantity 1 priced from the match snapshot, and marks the match purchased so it leaves the Liked tab.

### adr:soft-delete-purge Soft delete immediately, purge personal fields after 30 days, keep PII out of logs

Deletion revokes sessions and hides the account at once, the purge worker erases personal fields after PURGE_GRACE_DAYS=30, and logs carry ids and digests only.

### adr:sqlite-single-process SQLite in WAL mode owned by exactly one node process

Use better-sqlite3 with WAL, a busy timeout, and an exclusive file lock so migrations, seeding, and the purge worker never contend for the single writer.

### adr:stripe-webhook-fulfillment Orders are created pending and marked paid only by a verified idempotent webhook

Checkout creates a pending order and a Stripe Checkout Session; the webhook verifies the signature against the raw body, deduplicates by stripe_event_id, and flips the order to paid; the success page only polls status.

### adr:swipe-persistence-no-undo Append-only swipe history with deck epochs instead of undo

Every swipe is persisted once with the profile deck_epoch; exhaustion renders raise-budget, switch-city, and reset-deck actions, and reset increments the epoch rather than deleting history.

### adr:tag-taxonomy Fixed tag taxonomy where dislikes hard-exclude and likes boost

Products and profiles share a seeded tag table with a polarity column; disliked tags are excluded from the deck query and liked tags raise ranking weight.

## Production risks

| Risk | Mitigation |
| --- | --- |
| risk:webhook-forwarding-local | Stripe test webhooks must be forwarded to the local machine; if the forwarder is down orders stay pending and the success page polls forever without a paid state. |
| risk:duplicate-webhook-delivery | Stripe may deliver the same event multiple times or out of order; without the stripe_event_id unique constraint an order could be fulfilled twice or a refund double counted. |
| risk:price-leak-in-dto | A future field added to the deck payload or a joined product row could leak price into the swiping phase and break the reveal mechanic silently. |
| risk:over-budget-probing | Because a rejected right swipe reveals the price, a shopper can probe every price by swiping right; this is accepted but must not also create matches or inflate the liked list. |
| risk:sqlite-concurrency | SQLite allows a single writer; running the purge worker, seed script, and web server concurrently can cause SQLITE_BUSY errors without WAL and an exclusive lock. |
| risk:empty-deck-from-narrow-prefs | Dislikes are hard-excluded, so an aggressive dislike selection plus a low budget can empty the deck causing churn without the exhausted-deck recovery surface. |
| risk:magic-link-deliverability | Local file-based mail means users must read the outbox on the same machine; a production mailer swap is out of scope for v1 and would change the auth flow. |
| risk:soft-delete-leaks | A missed deleted_at filter could surface purged accounts in the deck, matches, or audit joins. |
| risk:purge-job-missed | If the in-process purge timer never fires (machine asleep), deleted accounts linger past the 30-day promise until the next process start. |
| risk:refund-without-admin-ui | Refunds exist only as a service-token endpoint with no operator UI; a lost REFUND_SERVICE_TOKEN blocks refunds entirely. |
| risk:seed-drift | Editing products only through the seed script means a non-idempotent change can duplicate products or break the 6-7 image and city-coverage invariants. |
| risk:free-tier-limits | No paid services means no hosted database, no managed email, and Stripe test mode only; any of these becoming required would invalidate the local-only constraint. |
| risk:checkout-browser-trust | Users can land on the success URL without paying; the page must poll order status and never infer payment from the redirect. |

## Diagrams

- [context](diagrams/context.mmd)
- [data-flow](diagrams/data-flow.mmd)
- [state-machine](diagrams/state-machine.mmd)
- [architecture-overview](diagrams/architecture-overview.mmd)
- [dependency-graph](diagrams/dependency-graph.mmd)
