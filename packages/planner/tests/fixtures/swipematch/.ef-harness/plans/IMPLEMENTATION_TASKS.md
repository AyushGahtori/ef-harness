# Implementation tasks

## Purpose And Scope

Tasks Task 001 through Task 074. 10 active features.

## Architectural Ground Truth And Non-Negotiable Invariants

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
- Error envelope: Every failure returns Content-Type application/json with body { error: { code: string, message: string, details?: object, requestId: string } } and header X-Request-Id. Codes and status: UNAUTHENTICATED 401 (all unauthenticated /api/* private calls), FORBIDDEN 403 (privileged action without authority), NOT_FOUND 404 (missing row or cross-owner access), VALIDATION_FAILED 400 (malformed body or query), DOMAIN_RULE_VIOLATION 422 (budget below minimum, shipping invalid, match not liked), CONFLICT 409 (already onboarded, already swiped, match already purchased), INVALID_TRANSITION 409 (forbidden state machine edge), RATE_LIMITED 429, INVALID_SIGNATURE 400 (Stripe webhook), TOKEN_EXPIRED 410, INVALID_TOKEN 400, INTERNAL 500 safe fallback. Messages are human-readable and PII-free; stack traces, SQL, provider payloads, and personal data are never serialized.

## Multi-Agent Git Worktree, Branch And Harmony Protocol

Each task uses branch `task/NNN-<slug>`, commits only on that branch, and writes `.agent-handoffs/task-NNN.md`.

## Target Code Map

- F-Account
- F-Auth
- F-Catalog
- F-Checkout
- F-Deck
- F-Matches
- F-Onboarding
- F-Payments
- F-Platform
- F-WebShell

## Complete Traceability Matrix

- account_deletion_requests owned by F-Account
- audit_logs owned by F-Platform
- cities owned by F-Catalog
- deck_resets owned by F-Deck
- magic_link_tokens owned by F-Auth
- matches owned by F-Matches
- orders owned by F-Checkout
- order_events owned by F-Payments
- products owned by F-Catalog
- product_cities owned by F-Catalog
- product_images owned by F-Catalog
- product_tags owned by F-Catalog
- profiles owned by F-Onboarding
- profile_tags owned by F-Onboarding
- refunds owned by F-Payments
- sessions owned by F-Auth
- shipping_addresses owned by F-Checkout
- swipes owned by F-Deck
- tags owned by F-Catalog
- users owned by F-Auth

## Tasks

## Task 001 Project scaffold and lockfile

- Task ID & Wave: Task 001 / wave 0 (P0.1)
- Level: Junior
- Depends On: none
- Git Branch: task/001-p0-1
- Owned Write Scope: package.json

#### Scope And Implementation Requirements

- [ ] Project scaffold and lockfile

#### Edge Cases And Failure Modes

- Reject invalid input before any write.

#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/001-p0-1 and record the handoff at .agent-handoffs/task-001.md.

#### Verification, Testing And Acceptance Criteria


## Task 002 Database schema and migration runner

- Task ID & Wave: Task 002 / wave 0 (P0.2)
- Level: Junior
- Depends On: P0.1
- Git Branch: task/002-p0-2
- Owned Write Scope: db/schema.sql, db/migrations/**

#### Scope And Implementation Requirements

- [ ] Database schema and migration runner

#### Edge Cases And Failure Modes

- Reject invalid input before any write.

#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/002-p0-2 and record the handoff at .agent-handoffs/task-002.md.

#### Verification, Testing And Acceptance Criteria


## Task 003 Auth skeleton

- Task ID & Wave: Task 003 / wave 0 (P0.3)
- Level: Junior
- Depends On: P0.1
- Git Branch: task/003-p0-3
- Owned Write Scope: package.json

#### Scope And Implementation Requirements

- [ ] Auth skeleton

#### Edge Cases And Failure Modes

- Reject invalid input before any write.

#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/003-p0-3 and record the handoff at .agent-handoffs/task-003.md.

#### Verification, Testing And Acceptance Criteria


## Task 004 Design system and styleguide route

- Task ID & Wave: Task 004 / wave 0 (P0.4)
- Level: Junior
- Depends On: P0.1
- Git Branch: task/004-p0-4
- Owned Write Scope: package.json

#### Scope And Implementation Requirements

- [ ] Design system and styleguide route

#### Edge Cases And Failure Modes

- Reject invalid input before any write.

#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/004-p0-4 and record the handoff at .agent-handoffs/task-004.md.

#### Verification, Testing And Acceptance Criteria


## Task 005 Shared types

- Task ID & Wave: Task 005 / wave 0 (P0.5)
- Level: Junior
- Depends On: P0.1
- Git Branch: task/005-p0-5
- Owned Write Scope: package.json

#### Scope And Implementation Requirements

- [ ] Shared types

#### Edge Cases And Failure Modes

- Reject invalid input before any write.

#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/005-p0-5 and record the handoff at .agent-handoffs/task-005.md.

#### Verification, Testing And Acceptance Criteria


## Task 006 Smoke harness

- Task ID & Wave: Task 006 / wave 0 (P0.6)
- Level: Junior
- Depends On: P0.1
- Git Branch: task/006-p0-6
- Owned Write Scope: package.json

#### Scope And Implementation Requirements

- [ ] Smoke harness

#### Edge Cases And Failure Modes

- Reject invalid input before any write.

#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/006-p0-6 and record the handoff at .agent-handoffs/task-006.md.

#### Verification, Testing And Acceptance Criteria


## Task 007 Health and clock

- Task ID & Wave: Task 007 / wave 0 (P0.7)
- Level: Junior
- Depends On: P0.1
- Git Branch: task/007-p0-7
- Owned Write Scope: package.json

#### Scope And Implementation Requirements

- [ ] Health and clock

#### Edge Cases And Failure Modes

- Reject invalid input before any write.

#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/007-p0-7 and record the handoff at .agent-handoffs/task-007.md.

#### Verification, Testing And Acceptance Criteria


## Task 008 Preview entry

- Task ID & Wave: Task 008 / wave 0 (P0.8)
- Level: Junior
- Depends On: P0.1
- Git Branch: task/008-p0-8
- Owned Write Scope: package.json

#### Scope And Implementation Requirements

- [ ] Preview entry

#### Edge Cases And Failure Modes

- Reject invalid input before any write.

#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/008-p0-8 and record the handoff at .agent-handoffs/task-008.md.

#### Verification, Testing And Acceptance Criteria


## Task 009 Integrate profile settings, privacy export, and 30-day soft-delete so the account lifecycle UI and APIs work together.

- Task ID & Wave: Task 009 / wave 1 (account-feature-integration)
- Level: Senior
- Depends On: account-profile-settings, account-privacy-export, account-soft-delete, account-routes-wiring
- Git Branch: task/009-account-feature-integration
- Owned Write Scope: src/account/feature-integration.ts, src/account/feature-integration.test.ts

#### Scope And Implementation Requirements

- [ ] Integrate profile settings, privacy export, and 30-day soft-delete so the account lifecycle UI and APIs work together.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/009-account-feature-integration and record the handoff at .agent-handoffs/task-009.md.

#### Verification, Testing And Acceptance Criteria

- journey-account-privacy-lifecycle (ui) `getByRole('main', { name: 'account' })` AccountPrivacyLifecycle input: user updates profile settings, exports privacy data, and requests account deletion expected: profile confirmation, export job id, and Account deletion scheduled status `expect(screen.getByRole('status').textContent).toBe('Account deletion scheduled')`
- check-account-integration-delete-api (api) `POST /api/account-profile/delete` AccountLifecycleApi input: POST /api/account-profile/delete with {"userId":"u_42"} expected: HTTP 202 Accepted with purgeAfterDays 30 `expect(res.status).toBe(202); expect(res.body.purgeAfterDays).toBe(30)`

## Task 010 Add privacy export UI and API that produce a redacted plain export with job confirmation.

- Task ID & Wave: Task 010 / wave 1 (account-privacy-export)
- Level: Mid
- Depends On: none
- Git Branch: task/010-account-privacy-export
- Owned Write Scope: src/account/privacy-export.tsx, src/account/privacy-export.test.tsx

#### Scope And Implementation Requirements

- [ ] Add privacy export UI and API that produce a redacted plain export with job confirmation.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/010-account-privacy-export and record the handoff at .agent-handoffs/task-010.md.

#### Verification, Testing And Acceptance Criteria

- check-account-privacy-export-api (api) `POST /api/privacy-data/export` handlePrivacyExport input: POST /api/privacy-data/export with {"userId":"u_42","format":"json"} expected: HTTP 202 Accepted with a job id `expect(res.status).toBe(202); expect(res.body.jobId).toBe('job_42')`
- check-account-privacy-export-ui (ui) `getByRole('button', { name: 'Export my data' })` PrivacyExportPanel input: user clicks the Export my data button expected: status text Export ready with job id `expect(screen.getByRole('status').textContent).toContain('Export ready')`

## Task 011 Add profile settings UI for email, budget, and city updates with confirmation status.

- Task ID & Wave: Task 011 / wave 1 (account-profile-settings)
- Level: Mid
- Depends On: none
- Git Branch: task/011-account-profile-settings
- Owned Write Scope: src/account/profile-settings.tsx, src/account/profile-settings.test.tsx

#### Scope And Implementation Requirements

- [ ] Add profile settings UI for email, budget, and city updates with confirmation status.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/011-account-profile-settings and record the handoff at .agent-handoffs/task-011.md.

#### Verification, Testing And Acceptance Criteria

- check-account-profile-ui (ui) `getByRole('main', { name: 'account' })` ProfileSettings input: user edits budget to 2500 and city to Lisbon and submits the profile settings form expected: the profile settings page shows email, budget, city fields and a Profile updated confirmation `expect(screen.getByRole('status').textContent).toBe('Profile updated')`

## Task 012 Wire account profile, privacy export, and deletion endpoints into the authenticated account router.

- Task ID & Wave: Task 012 / wave 1 (account-routes-wiring)
- Level: Senior
- Depends On: account-profile-settings, account-privacy-export, account-soft-delete
- Git Branch: task/012-account-routes-wiring
- Owned Write Scope: src/account/routes.ts, src/account/routes.test.ts

#### Scope And Implementation Requirements

- [ ] Wire account profile, privacy export, and deletion endpoints into the authenticated account router.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/012-account-routes-wiring and record the handoff at .agent-handoffs/task-012.md.

#### Verification, Testing And Acceptance Criteria

- check-account-routes-profile-api (api) `GET /api/account-profile` accountProfileRoute input: GET /api/account-profile for authenticated user u_42 expected: HTTP 200 with the user's profile `expect(res.status).toBe(200); expect(res.body.profile.userId).toBe('u_42')`
- check-account-routes-privacy-api (api) `POST /api/privacy-data/export` privacyExportRoute input: POST /api/privacy-data/export with authenticated user u_42 expected: HTTP 202 Accepted with export job id `expect(res.status).toBe(202); expect(res.body.jobId).toBe('job_42')`

## Task 013 Implement soft delete that hides the account immediately and schedules personal-field purge after 30 days.

- Task ID & Wave: Task 013 / wave 1 (account-soft-delete)
- Level: Mid
- Depends On: none
- Git Branch: task/013-account-soft-delete
- Owned Write Scope: src/account/soft-delete.ts, src/account/soft-delete.test.ts

#### Scope And Implementation Requirements

- [ ] Implement soft delete that hides the account immediately and schedules personal-field purge after 30 days.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/013-account-soft-delete and record the handoff at .agent-handoffs/task-013.md.

#### Verification, Testing And Acceptance Criteria

- check-account-soft-delete-api (api) `POST /api/account-profile/delete` handleAccountDeletion input: POST /api/account-profile/delete with {"userId":"u_42","reason":"privacy"} expected: HTTP 202 Accepted with purgeAfterDays 30 `expect(res.status).toBe(202); expect(res.body.purgeAfterDays).toBe(30)`
- check-account-soft-delete-unit (unit) `softDeleteAccount()` softDeleteAccount input: softDeleteAccount({ userId: 'u_42' }) expected: account visibility hidden and purgeAfterDays 30 `expect(result.visibility).toBe('hidden'); expect(result.purgeAfterDays).toBe(30)`

## Task 014 Prove end-to-end magic-link sign-in, generic response, session-cookie issuance, and retryable mailer failure UI.

- Task ID & Wave: Task 014 / wave 2 (auth-feature-integration)
- Level: Senior
- Depends On: auth-leaf-001, auth-leaf-002
- Git Branch: task/014-auth-feature-integration
- Owned Write Scope: src/auth/feature-integration.ts

#### Scope And Implementation Requirements

- [ ] Prove end-to-end magic-link sign-in, generic response, session-cookie issuance, and retryable mailer failure UI.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/014-auth-feature-integration and record the handoff at .agent-handoffs/task-014.md.

#### Verification, Testing And Acceptance Criteria

- journey-auth-magic-link (api) `/api/magic-link` authJourney input: POST /api/magic-link with email shopper@example.com, then GET /api/auth-session with the returned token expected: HTTP 200 request and HTTP 200 session with Set-Cookie `expect(requestRes.status).toBe(200); expect(sessionRes.status).toBe(200); expect(sessionRes.headers['set-cookie']).toContain('session=');`
- auth-integration-ui-mailer-retry (ui) `getByRole('main', { name: 'auth' })` AuthJourney input: User submits email during a mailer 5xx outage expected: Visible error banner with an enabled retry button `expect(screen.getByRole('alert')).toHaveTextContent('Could not send link'); expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();`

## Task 015 Implement magic-link request creation with normalized email validation, hashed token persistence, and non-disclosing responses.

- Task ID & Wave: Task 015 / wave 2 (auth-leaf-001)
- Level: Mid
- Depends On: none
- Git Branch: task/015-auth-leaf-001
- Owned Write Scope: src/auth/request-magic-link.ts

#### Scope And Implementation Requirements

- [ ] Implement magic-link request creation with normalized email validation, hashed token persistence, and non-disclosing responses.

#### Edge Cases And Failure Modes

- POST /api/magic-link with blank email


#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/015-auth-leaf-001 and record the handoff at .agent-handoffs/task-015.md.

#### Verification, Testing And Acceptance Criteria

- auth-leaf-001-api-generic-response (api) `/api/magic-link` handleRequestMagicLink input: POST /api/magic-link with email shopper@example.com expected: HTTP 200 with a generic message and no account-existence disclosure `expect(res.status).toBe(200); expect(res.body.message).toBe('Check your email'); expect(res.body).not.toHaveProperty('exists');`
- auth-leaf-001-api-invalid-email (api) `/api/magic-link` handleRequestMagicLink input: POST /api/magic-link with blank email expected: HTTP 400 invalid email response `expect(res.status).toBe(400); expect(res.body.error).toBe('invalid_email');`

## Task 016 Implement magic-link consumption, session-cookie issuance, authz matrix enforcement, and resilient mailer failure UI.

- Task ID & Wave: Task 016 / wave 2 (auth-leaf-002)
- Level: Senior
- Depends On: auth-leaf-001
- Git Branch: task/016-auth-leaf-002
- Owned Write Scope: src/auth/consume-magic-link.ts, src/auth/session-cookie.ts

#### Scope And Implementation Requirements

- [ ] Implement magic-link consumption, session-cookie issuance, authz matrix enforcement, and resilient mailer failure UI.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/016-auth-leaf-002 and record the handoff at .agent-handoffs/task-016.md.

#### Verification, Testing And Acceptance Criteria

- auth-leaf-002-api-session (api) `/api/auth-session` handleSessionFromMagicLink input: GET /api/auth-session with a valid magic-link token and no session cookie expected: HTTP 200 and a session cookie set `expect(res.status).toBe(200); expect(res.headers['set-cookie']).toContain('session='); expect(res.body.user.email).toBe('shopper@example.com');`
- auth-leaf-002-ui-mailer-retry (ui) `getByRole('main', { name: 'auth' })` MagicLinkForm input: User submits email while the magic-link mailer returns a timeout expected: Visible error banner and retry control without crashing `expect(screen.getByRole('alert')).toHaveTextContent('Could not send link'); expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();`
- auth-leaf-002-unit-authz (unit) `authorizeEntityAction` authorizeEntityAction input: actor role guest, authenticated false, action read on entity match expected: deny_unauthenticated `expect(authorizeEntityAction({ authenticated: false, role: 'guest', action: 'read', entity: 'match' })).toBe('deny_unauthenticated');`

## Task 017 Wire auth HTTP routes to request and consume handlers, session-cookie middleware, and the mailer adapter retry behavior.

- Task ID & Wave: Task 017 / wave 2 (auth-wiring-001)
- Level: Mid
- Depends On: auth-leaf-001, auth-leaf-002
- Git Branch: task/017-auth-wiring-001
- Owned Write Scope: src/auth/routes.ts

#### Scope And Implementation Requirements

- [ ] Wire auth HTTP routes to request and consume handlers, session-cookie middleware, and the mailer adapter retry behavior.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/017-auth-wiring-001 and record the handoff at .agent-handoffs/task-017.md.

#### Verification, Testing And Acceptance Criteria

- auth-wiring-001-api-unauthenticated (api) `/api/auth-session` createAuthRouter input: GET /api/auth-session without a session cookie expected: HTTP 401 unauthenticated `expect(res.status).toBe(401); expect(res.body.error).toBe('unauthenticated');`

## Task 018 Integrate seed fixtures, city query fallback, public API route, and catalog UI into the seed-only catalog public journey.

- Task ID & Wave: Task 018 / wave 3 (fi-catalog-public)
- Level: Senior
- Depends On: leaf-catalog-seed, leaf-catalog-query, leaf-catalog-route, leaf-catalog-ui
- Git Branch: task/018-fi-catalog-public
- Owned Write Scope: src/catalog/public-catalog.ts

#### Scope And Implementation Requirements

- [ ] Integrate seed fixtures, city query fallback, public API route, and catalog UI into the seed-only catalog public journey.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/018-fi-catalog-public and record the handoff at .agent-handoffs/task-018.md.

#### Verification, Testing And Acceptance Criteria

- journey-catalog-public (api) `GET /api/catalog-public?city=Springfield` getPublicCatalog input: GET /api/catalog-public?city=Springfield expected: HTTP 200 with products that include 6-7 images, specs, tags, served cities, and national fallback when the requested city has no local catalog. `expect(res.status).toBe(200); expect(res.body.products[0].images.length).toBeGreaterThanOrEqual(6); expect(res.body.products[0].images.length).toBeLessThanOrEqual(7); expect(Array.isArray(res.body.products[0].tags)).toBe(true); const fallback = await request('/api/catalog-public?city=Unknown%20City'); expect(fallback.status).toBe(200); expect(fallback.body.nationalFallback).toBe(true);`

## Task 019 Implement catalog query resolution for a requested city, including served-city filtering and national fallback when no local catalog exists.

- Task ID & Wave: Task 019 / wave 3 (leaf-catalog-query)
- Level: Mid
- Depends On: leaf-catalog-seed
- Git Branch: task/019-leaf-catalog-query
- Owned Write Scope: src/catalog/catalog-query.ts

#### Scope And Implementation Requirements

- [ ] Implement catalog query resolution for a requested city, including served-city filtering and national fallback when no local catalog exists.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/019-leaf-catalog-query and record the handoff at .agent-handoffs/task-019.md.

#### Verification, Testing And Acceptance Criteria

- check-catalog-query (unit) `resolveCatalogForCity` resolveCatalogForCity input: resolveCatalogForCity('Springfield') expected: Products served to Springfield are returned, and an unknown city receives the national fallback catalog. `const local = resolveCatalogForCity('Springfield'); expect(local.products.some((product) => product.cities.includes('Springfield'))).toBe(true); const fallback = resolveCatalogForCity('Unknown City'); expect(fallback.products.length).toBeGreaterThan(0); expect(fallback.nationalFallback).toBe(true);`

## Task 020 Expose the seed-only public catalog through GET /api/catalog-public with products, image galleries, specs, tags, served cities, and national fallback.

- Task ID & Wave: Task 020 / wave 3 (leaf-catalog-route)
- Level: Mid
- Depends On: leaf-catalog-seed, leaf-catalog-query
- Git Branch: task/020-leaf-catalog-route
- Owned Write Scope: src/catalog/catalog-route.ts

#### Scope And Implementation Requirements

- [ ] Expose the seed-only public catalog through GET /api/catalog-public with products, image galleries, specs, tags, served cities, and national fallback.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/020-leaf-catalog-route and record the handoff at .agent-handoffs/task-020.md.

#### Verification, Testing And Acceptance Criteria

- check-catalog-public-route (api) `GET /api/catalog-public?city=Springfield` handlePublicCatalog input: GET /api/catalog-public?city=Springfield expected: HTTP 200 response with products, 6-7 images per product, specs, tags, and served city metadata. `expect(res.status).toBe(200); expect(Array.isArray(res.body.products)).toBe(true); expect(res.body.products[0].images.length).toBeGreaterThanOrEqual(6); expect(res.body.products[0].images.length).toBeLessThanOrEqual(7); expect(res.body.products[0].cities).toContain('Springfield');`

## Task 021 Create the seed-only catalog domain model and fixtures for products with images, specs, tags, served cities, and national fallback metadata.

- Task ID & Wave: Task 021 / wave 3 (leaf-catalog-seed)
- Level: Junior
- Depends On: none
- Git Branch: task/021-leaf-catalog-seed
- Owned Write Scope: src/catalog/catalog-types.ts, src/catalog/seed-data.ts

#### Scope And Implementation Requirements

- [ ] Create the seed-only catalog domain model and fixtures for products with images, specs, tags, served cities, and national fallback metadata.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/021-leaf-catalog-seed and record the handoff at .agent-handoffs/task-021.md.

#### Verification, Testing And Acceptance Criteria

- check-catalog-seed (unit) `loadSeedCatalog` loadSeedCatalog input: loadSeedCatalog() expected: Seed catalog returns products with title, description, specs, price, 6 to 7 images, tags, and served-city metadata. `const catalog = loadSeedCatalog(); expect(catalog.products.length).toBeGreaterThan(0); expect(catalog.products[0].images.length).toBeGreaterThanOrEqual(6); expect(catalog.products[0].images.length).toBeLessThanOrEqual(7); expect(typeof catalog.products[0].specs).toBe('object'); expect(catalog.products[0].price).toBeGreaterThan(0);`

## Task 022 Render the public seed-only catalog browse surface with accessible product cards, galleries, specs, tags, and no admin controls.

- Task ID & Wave: Task 022 / wave 3 (leaf-catalog-ui)
- Level: Mid
- Depends On: leaf-catalog-seed, leaf-catalog-query
- Git Branch: task/022-leaf-catalog-ui
- Owned Write Scope: src/catalog/PublicCatalog.tsx, src/catalog/CatalogProductCard.tsx

#### Scope And Implementation Requirements

- [ ] Render the public seed-only catalog browse surface with accessible product cards, galleries, specs, tags, and no admin controls.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/022-leaf-catalog-ui and record the handoff at .agent-handoffs/task-022.md.

#### Verification, Testing And Acceptance Criteria

- check-catalog-ui (ui) `getByRole('main', { name: /catalog/i })` PublicCatalog input: renderCatalog({ city: 'Springfield' }) expected: Main catalog region displays product cards with 6-7 accessible images and no admin controls. `renderCatalog({ city: 'Springfield' }); expect(screen.getByRole('main', { name: /catalog/i })).toBeInTheDocument(); expect(screen.getAllByRole('img', { name: /product image/i }).length).toBeGreaterThanOrEqual(6); expect(screen.queryByRole('button', { name: /admin/i })).toBeNull();`

## Task 023 Integrate and verify the end-to-end single-item Buy Now checkout journey across the leaf implementation and API wiring tasks.

- Task ID & Wave: Task 023 / wave 4 (task-checkout-feature-integration-096)
- Level: Senior
- Depends On: task-leaf-checkout-buy-now, task-wiring-checkout-api
- Git Branch: task/023-task-checkout-feature-integration-096
- Owned Write Scope: src/checkout/feature-integration.ts

#### Scope And Implementation Requirements

- [ ] Integrate and verify the end-to-end single-item Buy Now checkout journey across the leaf implementation and API wiring tasks.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/023-task-checkout-feature-integration-096 and record the handoff at .agent-handoffs/task-023.md.

#### Verification, Testing And Acceptance Criteria

- checkout-journey-e2e (api) `/api/checkout-order` handleCreateCheckout input: POST /api/checkout-order for a single matched item with quantity 1 and shipping address, then GET /api/order-status?orderId=ord_123 expected: 201 Created then 200 OK with pending status and purchased item removal pending confirmation `expect(createRes.status).toBe(201); expect(statusRes.status).toBe(200); expect(statusRes.body.status).toBe('pending')`

## Task 024 Implement the single-item Buy Now checkout leaf: create a pending order with quantity 1, capture the shipping address, render checkout populated/validation/unauthorized states, and poll order status until the item is marked purchased.

- Task ID & Wave: Task 024 / wave 4 (task-leaf-checkout-buy-now)
- Level: Mid
- Depends On: none
- Git Branch: task/024-task-leaf-checkout-buy-now
- Owned Write Scope: src/checkout/buy-now-service.ts, src/checkout/checkout-screen.tsx, src/checkout/order-status-poller.ts

#### Scope And Implementation Requirements

- [ ] Implement the single-item Buy Now checkout leaf: create a pending order with quantity 1, capture the shipping address, render checkout populated/validation/unauthorized states, and poll order status until the item is marked purchased.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/024-task-leaf-checkout-buy-now and record the handoff at .agent-handoffs/task-024.md.

#### Verification, Testing And Acceptance Criteria

- check-leaf-order-scope (unit) `createPendingOrder` createPendingOrder input: createPendingOrder with one matched item id item_1, quantity 1, and shipping address addr_1 expected: order has exactly one item with quantity 1 and status pending `expect(order.items).toHaveLength(1); expect(order.items[0].quantity).toBe(1); expect(order.status).toBe('pending')`
- check-leaf-checkout-populated (ui) `role=main[name=checkout]` CheckoutScreen input: render CheckoutScreen for a guest with a single matched item and valid shipping address expected: checkout main region is visible with data-status ready `expect(screen.getByRole('main', { name: 'checkout' }).getAttribute('data-status')).toBe('ready')`
- check-leaf-validation-error (ui) `role=main[name=checkout]` CheckoutScreen input: submit Buy Now from CheckoutScreen with an empty shipping address expected: validation alert explains that a shipping address is required `expect(screen.getByRole('alert').textContent).toContain('Shipping address is required')`
- check-leaf-unauthorized (ui) `role=main[name=checkout]` CheckoutScreen input: open CheckoutScreen without an authenticated guest session expected: sign-in required heading is shown `expect(screen.getByRole('heading', { name: 'Sign in required' }).textContent).toBe('Sign in required')`

## Task 025 Wire POST /api/checkout-order and GET /api/order-status endpoints to the single-item Buy Now service and order-status poller, including the guest auth guard and response envelopes.

- Task ID & Wave: Task 025 / wave 4 (task-wiring-checkout-api)
- Level: Mid
- Depends On: task-leaf-checkout-buy-now
- Git Branch: task/025-task-wiring-checkout-api
- Owned Write Scope: src/checkout/checkout-routes.ts

#### Scope And Implementation Requirements

- [ ] Wire POST /api/checkout-order and GET /api/order-status endpoints to the single-item Buy Now service and order-status poller, including the guest auth guard and response envelopes.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/025-task-wiring-checkout-api and record the handoff at .agent-handoffs/task-025.md.

#### Verification, Testing And Acceptance Criteria

- check-wire-create-checkout-session (api) `/api/checkout-order` handleCreateCheckout input: POST /api/checkout-order as an authenticated guest with one matched item and shipping address expected: 201 Created with pending order id and Stripe Checkout session URL `expect(res.status).toBe(201); expect(res.body.orderStatus).toBe('pending')`
- check-wire-create-checkout-unauthorized (api) `/api/checkout-order` handleCreateCheckout input: POST /api/checkout-order as a guest without an authentication token expected: 401 Unauthorized response `expect(res.status).toBe(401)`
- check-wire-order-status-poll (api) `/api/order-status` getOrderStatus input: GET /api/order-status?orderId=ord_123 expected: 200 OK with pending order status `expect(res.status).toBe(200); expect(res.body.status).toBe('pending')`

## Task 026 Integrate the deck journey across price secrecy, swipe persistence, budget rejection, reset recovery, and match-scoped price reveal.

- Task ID & Wave: Task 026 / wave 5 (feature-integration-deck)
- Level: Senior
- Depends On: leaf-deck-cards-projection, leaf-swipe-budget-persistence, leaf-deck-reset-exhausted, leaf-lifecycle-authz, leaf-deck-ui, leaf-matched-price, wiring-deck-cards-route, wiring-swipe-submit-route, wiring-deck-reset-route
- Git Branch: task/026-feature-integration-deck
- Owned Write Scope: src/deck/featureIntegration.ts, src/deck/deckJourney.test.ts

#### Scope And Implementation Requirements

- [ ] Integrate the deck journey across price secrecy, swipe persistence, budget rejection, reset recovery, and match-scoped price reveal.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/026-feature-integration-deck and record the handoff at .agent-handoffs/task-026.md.

#### Verification, Testing And Acceptance Criteria

- check-journey-deck-budget-swipe (api) `POST /api/swipe-submit` submitSwipe input: authenticated shopper with budget 100 right-swipes card-1 priced 120 after onboarding expected: 200 over_budget outcome with revealed price 120 and card not saved to liked `expect(res.status).toBe(200); expect(res.body).toMatchObject({ outcome: 'over_budget', price: 120, savedToLiked: false });`
- check-integration-reset-after-exhausted (unit) `resetDeck` resetDeck input: exhausted deck then authenticated POST /api/deck-reset expected: swipes cleared, deck refilled, reset event persisted `expect(resetDeck({ shopperId: 'shopper-1', city: 'Austin' })).toMatchObject({ reset: true, cardsAvailable: 3 }); expect(deckResetHistory('shopper-1')).toHaveLength(1);`
- check-integration-match-price-visibility (api) `GET /api/matches/match-1/price` getMatchedPrice input: liked match match-1 for authenticated shopper after right-swipe within budget expected: 200 with price 80 revealed only for that match `expect(res.status).toBe(200); expect(res.body.price).toBe(80); expect(res.body.matchId).toBe('match-1');`

## Task 027 Build the city-aware price-free deck projection and DTO used by the swipe deck.

- Task ID & Wave: Task 027 / wave 5 (leaf-deck-cards-projection)
- Level: Mid
- Depends On: none
- Git Branch: task/027-leaf-deck-cards-projection
- Owned Write Scope: src/deck/deckTypes.ts, src/deck/deckCardsService.ts

#### Scope And Implementation Requirements

- [ ] Build the city-aware price-free deck projection and DTO used by the swipe deck.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/027-leaf-deck-cards-projection and record the handoff at .agent-handoffs/task-027.md.

#### Verification, Testing And Acceptance Criteria

- check-deck-cards-price-free (api) `GET /api/deck-cards?city=Austin` getDeckCards input: GET /api/deck-cards?city=Austin as authenticated shopper expected: 200 with only Austin cards and no price property `expect(res.status).toBe(200); expect(res.body.cards.every((card) => card.city === 'Austin')).toBe(true); expect(res.body.cards.every((card) => !('price' in card))).toBe(true);`
- check-deck-city-filter (unit) `filterDeckByCity` filterDeckByCity input: cards [Austin, Denver] with city Austin expected: only Austin card returned `expect(filterDeckByCity(cards, 'Austin')).toHaveLength(1); expect(filterDeckByCity(cards, 'Austin')[0].city).toBe('Austin');`

## Task 028 Provide the exhausted-deck recovery state and manual deck reset persistence.

- Task ID & Wave: Task 028 / wave 5 (leaf-deck-reset-exhausted)
- Level: Mid
- Depends On: leaf-deck-cards-projection, leaf-swipe-budget-persistence
- Git Branch: task/028-leaf-deck-reset-exhausted
- Owned Write Scope: src/deck/deckResetService.ts, src/deck/deckResetRepository.ts, src/deck/exhaustedDeckState.ts

#### Scope And Implementation Requirements

- [ ] Provide the exhausted-deck recovery state and manual deck reset persistence.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/028-leaf-deck-reset-exhausted and record the handoff at .agent-handoffs/task-028.md.

#### Verification, Testing And Acceptance Criteria

- check-deck-reset-api (api) `POST /api/deck-reset` resetDeck input: authenticated shopper with exhausted deck for city Austin expected: 200 with reset true and cardsAvailable greater than zero `expect(res.status).toBe(200); expect(res.body.reset).toBe(true); expect(res.body.cardsAvailable).toBeGreaterThan(0);`
- check-exhausted-deck-actions (unit) `buildExhaustedDeckState` buildExhaustedDeckState input: exhausted deck for Austin with no remaining cards expected: raise budget, switch city, and reset deck actions are present `expect(buildExhaustedDeckState('Austin').actions).toEqual(['raise_budget','switch_city','reset_deck']);`

## Task 029 Build the accessible swipe deck, exhausted recovery panel, and over-budget rejection banner.

- Task ID & Wave: Task 029 / wave 5 (leaf-deck-ui)
- Level: Mid
- Depends On: leaf-deck-cards-projection, leaf-swipe-budget-persistence, leaf-deck-reset-exhausted
- Git Branch: task/029-leaf-deck-ui
- Owned Write Scope: src/deck/DeckScreen.tsx, src/deck/ExhaustedDeckPanel.tsx, src/deck/OverBudgetBanner.tsx

#### Scope And Implementation Requirements

- [ ] Build the accessible swipe deck, exhausted recovery panel, and over-budget rejection banner.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/029-leaf-deck-ui and record the handoff at .agent-handoffs/task-029.md.

#### Verification, Testing And Acceptance Criteria

- check-ui-deck-price-free (ui) `screen.getByTestId('deck-card')` DeckScreen input: render DeckScreen with an Austin card that has no price expected: accessible deck card is shown and no price text appears `expect(screen.getByTestId('deck-card')).toBeInTheDocument(); expect(screen.queryByText('$120')).toBeNull();`
- check-ui-exhausted-actions (ui) `screen.getByRole('button', { name: /reset deck/i })` ExhaustedDeckPanel input: render ExhaustedDeckPanel for Austin expected: raise budget, switch city, and reset deck buttons are available `expect(screen.getByRole('button', { name: /raise budget/i })).toBeEnabled(); expect(screen.getByRole('button', { name: /switch city/i })).toBeEnabled(); expect(screen.getByRole('button', { name: /reset deck/i })).toBeEnabled();`
- check-ui-over-budget-banner (ui) `screen.getByRole('alert', { name: /over budget/i })` OverBudgetBanner input: render OverBudgetBanner with revealed price 120 expected: over-budget alert shows price and raise-budget button `expect(screen.getByRole('alert', { name: /over budget/i })).toBeInTheDocument(); expect(screen.getByTestId('over-budget-price')).toHaveTextContent('$120'); expect(screen.getByRole('button', { name: /raise budget/i })).toBeEnabled();`

## Task 030 Enforce deck lifecycle transitions, terminal purchased state, and guest authorization failures.

- Task ID & Wave: Task 030 / wave 5 (leaf-lifecycle-authz)
- Level: Senior
- Depends On: leaf-deck-cards-projection
- Git Branch: task/030-leaf-lifecycle-authz
- Owned Write Scope: src/deck/deckLifecycle.ts, src/deck/deckAuthz.ts

#### Scope And Implementation Requirements

- [ ] Enforce deck lifecycle transitions, terminal purchased state, and guest authorization failures.

#### Edge Cases And Failure Modes

- transition purchased to matched


#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/030-leaf-lifecycle-authz and record the handoff at .agent-handoffs/task-030.md.

#### Verification, Testing And Acceptance Criteria

- check-lifecycle-invalid-transition (unit) `assertDeckLifecycleTransition` assertDeckLifecycleTransition input: transition purchased to matched expected: 409 INVALID_TRANSITION result `expect(assertDeckLifecycleTransition('purchased', 'matched')).toEqual({ status: 409, code: 'INVALID_TRANSITION' });`
- check-lifecycle-terminal-purchased (unit) `assertDeckLifecycleTransition` assertDeckLifecycleTransition input: outgoing transitions from purchased to card_available and over_budget expected: both transitions return 409 INVALID_TRANSITION `expect(assertDeckLifecycleTransition('purchased', 'card_available').status).toBe(409); expect(assertDeckLifecycleTransition('purchased', 'over_budget').status).toBe(409);`
- check-guest-deck-401 (api) `GET /api/deck-cards` getDeckCards input: unauthenticated guest requests deck expected: 401 unauthorized `expect(res.status).toBe(401); expect(res.body.code).toBe('UNAUTHORIZED');`
- check-guest-swipe-401 (api) `POST /api/swipe-submit` submitSwipe input: unauthenticated guest submits a swipe expected: 401 unauthorized and no swipe persisted `expect(res.status).toBe(401); expect(res.body.code).toBe('UNAUTHORIZED'); expect(swipeCount()).toBe(0);`

## Task 031 Expose price only through a match-scoped endpoint after a liked match exists.

- Task ID & Wave: Task 031 / wave 5 (leaf-matched-price)
- Level: Mid
- Depends On: leaf-deck-cards-projection, leaf-swipe-budget-persistence
- Git Branch: task/031-leaf-matched-price
- Owned Write Scope: src/deck/matchedPriceService.ts, src/deck/matchedPriceRoute.ts

#### Scope And Implementation Requirements

- [ ] Expose price only through a match-scoped endpoint after a liked match exists.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/031-leaf-matched-price and record the handoff at .agent-handoffs/task-031.md.

#### Verification, Testing And Acceptance Criteria

- check-matched-price-route (api) `GET /api/matches/match-1/price` getMatchedPrice input: authenticated shopper with liked match match-1 expected: 200 with revealed price 120 `expect(res.status).toBe(200); expect(res.body.price).toBe(120);`
- check-matched-price-nonmatch (api) `GET /api/matches/other-match/price` getMatchedPrice input: authenticated shopper without matched item other-match expected: 403 forbidden and no price returned `expect(res.status).toBe(403); expect(Object.prototype.hasOwnProperty.call(res.body, 'price')).toBe(false);`

## Task 032 Persist every swipe append-only and reject over-budget right swipes while revealing only the rejected card price.

- Task ID & Wave: Task 032 / wave 5 (leaf-swipe-budget-persistence)
- Level: Senior
- Depends On: leaf-deck-cards-projection
- Git Branch: task/032-leaf-swipe-budget-persistence
- Owned Write Scope: src/deck/swipeService.ts, src/deck/swipeRepository.ts, src/deck/budgetPolicy.ts

#### Scope And Implementation Requirements

- [ ] Persist every swipe append-only and reject over-budget right swipes while revealing only the rejected card price.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/032-leaf-swipe-budget-persistence and record the handoff at .agent-handoffs/task-032.md.

#### Verification, Testing And Acceptance Criteria

- check-over-budget-swipe (api) `POST /api/swipe-submit` submitSwipe input: authenticated shopper right-swipes card-1 priced 120 with budget 100 expected: 200 with outcome over_budget, revealed price 120, and no liked row `expect(res.status).toBe(200); expect(res.body.outcome).toBe('over_budget'); expect(res.body.price).toBe(120); expect(res.body.savedToLiked).toBe(false);`
- check-swipe-persistence-no-undo (unit) `swipeRepository` swipeRepository input: repository object used for two successive swipes expected: repository exposes append, findLiked, and history without delete or undo `expect(Object.keys(swipeRepository).sort()).toEqual(['append','findLiked','history']);`

## Task 033 Wire the city-aware deck endpoint to the price-free deck projection and auth guard.

- Task ID & Wave: Task 033 / wave 5 (wiring-deck-cards-route)
- Level: Mid
- Depends On: leaf-deck-cards-projection, leaf-lifecycle-authz
- Git Branch: task/033-wiring-deck-cards-route
- Owned Write Scope: src/deck/deckCardsRoute.ts

#### Scope And Implementation Requirements

- [ ] Wire the city-aware deck endpoint to the price-free deck projection and auth guard.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/033-wiring-deck-cards-route and record the handoff at .agent-handoffs/task-033.md.

#### Verification, Testing And Acceptance Criteria

- check-deck-cards-route-city-filter (api) `GET /api/deck-cards?city=Denver` deckCardsHandler input: authenticated shopper requests deck for Denver expected: 200 and city-filtered cards with no price property `expect(res.status).toBe(200); expect(res.body.cards.every((card) => card.city === 'Denver')).toBe(true); expect(JSON.stringify(res.body)).not.toContain('price');`

## Task 034 Wire manual deck reset to clear swipes and persist the reset record.

- Task ID & Wave: Task 034 / wave 5 (wiring-deck-reset-route)
- Level: Mid
- Depends On: leaf-deck-reset-exhausted, leaf-lifecycle-authz
- Git Branch: task/034-wiring-deck-reset-route
- Owned Write Scope: src/deck/deckResetRoute.ts

#### Scope And Implementation Requirements

- [ ] Wire manual deck reset to clear swipes and persist the reset record.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/034-wiring-deck-reset-route and record the handoff at .agent-handoffs/task-034.md.

#### Verification, Testing And Acceptance Criteria

- check-deck-reset-route (api) `POST /api/deck-reset` deckResetHandler input: authenticated shopper resets exhausted Austin deck expected: 200 reset true and deck cards available `expect(res.status).toBe(200); expect(res.body.reset).toBe(true); expect(res.body.cardsAvailable).toBeGreaterThan(0);`

## Task 035 Wire swipe submission to budget validation and append-only swipe persistence.

- Task ID & Wave: Task 035 / wave 5 (wiring-swipe-submit-route)
- Level: Mid
- Depends On: leaf-swipe-budget-persistence, leaf-lifecycle-authz
- Git Branch: task/035-wiring-swipe-submit-route
- Owned Write Scope: src/deck/swipeSubmitRoute.ts

#### Scope And Implementation Requirements

- [ ] Wire swipe submission to budget validation and append-only swipe persistence.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/035-wiring-swipe-submit-route and record the handoff at .agent-handoffs/task-035.md.

#### Verification, Testing And Acceptance Criteria

- check-swipe-submit-matched-route (api) `POST /api/swipe-submit` swipeSubmitHandler input: authenticated shopper right-swipes card priced 80 with budget 100 expected: 200 matched state and liked row persisted `expect(res.status).toBe(200); expect(res.body.outcome).toBe('matched'); expect(res.body.savedToLiked).toBe(true);`

## Task 036 Integrate liked matches tab, match detail price reveal, and soft delete flows end to end.

- Task ID & Wave: Task 036 / wave 6 (feature-integration-matches)
- Level: Senior
- Depends On: task-matches-list-ui, task-match-detail-price-reveal, task-match-soft-delete, task-matches-api-client
- Git Branch: task/036-feature-integration-matches
- Owned Write Scope: src/matches/feature-integration.ts

#### Scope And Implementation Requirements

- [ ] Integrate liked matches tab, match detail price reveal, and soft delete flows end to end.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/036-feature-integration-matches and record the handoff at .agent-handoffs/task-036.md.

#### Verification, Testing And Acceptance Criteria

- journey-matches-price-reveal-soft-delete (ui) `screen.getByRole('main', { name: /matches/i })` MatchesJourney input: shopper opens matches tab, reveals price on a liked match detail, then removes an unpurchased match expected: price is visible and the unpurchased match is removed `expect(screen.getByTestId('match-price')).toHaveTextContent('$42.00'); expect(screen.queryByRole('heading', { name: /unpurchased match/i })).not.toBeInTheDocument()`
- check-feature-matches-guest-401 (api) `/api/matches-list` registerMatchesRoutes input: guest requests /api/matches-list expected: HTTP 401 response `expect(res.status).toBe(401)`

## Task 037 Show match detail and reveal product price only after the shopper requests it.

- Task ID & Wave: Task 037 / wave 6 (task-match-detail-price-reveal)
- Level: Senior
- Depends On: none
- Git Branch: task/037-task-match-detail-price-reveal
- Owned Write Scope: src/matches/match-detail-page.tsx, src/matches/match-price-reveal.tsx

#### Scope And Implementation Requirements

- [ ] Show match detail and reveal product price only after the shopper requests it.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/037-task-match-detail-price-reveal and record the handoff at .agent-handoffs/task-037.md.

#### Verification, Testing And Acceptance Criteria

- check-match-detail-shows-product (ui) `screen.getByRole('heading', { name: /match detail/i })` MatchDetailPage input: shopper opens match detail for a liked product expected: product title and specifications are visible `expect(screen.getByRole('heading', { name: /match detail/i })).toBeVisible()`
- check-match-price-reveal (ui) `screen.getByRole('button', { name: /reveal price/i })` MatchPriceReveal input: shopper taps reveal price on match detail expected: the product price is displayed in the price test id `expect(screen.getByTestId('match-price')).toHaveTextContent('$42.00')`

## Task 038 Allow soft deletion of an unpurchased match while hiding the action for purchased matches.

- Task ID & Wave: Task 038 / wave 6 (task-match-soft-delete)
- Level: Senior
- Depends On: none
- Git Branch: task/038-task-match-soft-delete
- Owned Write Scope: src/matches/match-soft-delete.ts, src/matches/match-delete-confirmation.tsx

#### Scope And Implementation Requirements

- [ ] Allow soft deletion of an unpurchased match while hiding the action for purchased matches.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/038-task-match-soft-delete and record the handoff at .agent-handoffs/task-038.md.

#### Verification, Testing And Acceptance Criteria

- check-match-soft-delete-unpurchased (ui) `screen.getByRole('button', { name: /remove match/i })` MatchDeleteConfirmation input: shopper confirms removal of an unpurchased match expected: the unpurchased match heading is no longer displayed `expect(screen.queryByRole('heading', { name: /unpurchased match/i })).not.toBeInTheDocument()`

## Task 039 Implement authenticated matches list and match detail price reveal API calls, including guest rejection.

- Task ID & Wave: Task 039 / wave 6 (task-matches-api-client)
- Level: Mid
- Depends On: none
- Git Branch: task/039-task-matches-api-client
- Owned Write Scope: src/matches/matches-api.ts, src/matches/matches-api-types.ts

#### Scope And Implementation Requirements

- [ ] Implement authenticated matches list and match detail price reveal API calls, including guest rejection.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/039-task-matches-api-client and record the handoff at .agent-handoffs/task-039.md.

#### Verification, Testing And Acceptance Criteria

- check-matches-list-api-ok (api) `/api/matches-list` fetchMatches input: authenticated GET /api/matches-list expected: HTTP 200 with matches array `expect(res.status).toBe(200)`
- check-matches-list-api-guest-401 (api) `/api/matches-list` fetchMatches input: guest GET /api/matches-list without a session expected: HTTP 401 unauthorized response `expect(res.status).toBe(401)`
- check-match-detail-price-api-ok (api) `/api/match-detail-price-reveal` fetchMatchDetailPrice input: authenticated GET /api/match-detail-price-reveal?matchId=match-1 expected: HTTP 200 with revealed price `expect(res.status).toBe(200); expect(res.body.price).toBe('42.00')`

## Task 040 Render the liked matches tab list with liked match cards from the matches list contract.

- Task ID & Wave: Task 040 / wave 6 (task-matches-list-ui)
- Level: Mid
- Depends On: none
- Git Branch: task/040-task-matches-list-ui
- Owned Write Scope: src/matches/matches-list-page.tsx

#### Scope And Implementation Requirements

- [ ] Render the liked matches tab list with liked match cards from the matches list contract.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/040-task-matches-list-ui and record the handoff at .agent-handoffs/task-040.md.

#### Verification, Testing And Acceptance Criteria

- check-matches-list-tab-renders (ui) `screen.getByRole('main', { name: /matches/i })` MatchesListPage input: authenticated shopper opens the matches tab with one liked match expected: the matches main region shows a liked match product title `expect(screen.getByRole('main', { name: /matches/i })).toHaveTextContent('Liked match')`

## Task 041 Wire match detail page and price reveal control to the detail price contract.

- Task ID & Wave: Task 041 / wave 6 (wiring-match-detail-price-reveal)
- Level: Senior
- Depends On: task-match-detail-price-reveal, task-matches-api-client
- Git Branch: task/041-wiring-match-detail-price-reveal
- Owned Write Scope: src/matches/match-detail-wiring.ts

#### Scope And Implementation Requirements

- [ ] Wire match detail page and price reveal control to the detail price contract.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/041-wiring-match-detail-price-reveal and record the handoff at .agent-handoffs/task-041.md.

#### Verification, Testing And Acceptance Criteria

- check-match-detail-price-wiring (ui) `screen.getByRole('button', { name: /reveal price/i })` MatchDetailWiring input: wired detail page reveals price for match-1 expected: price element contains the returned price `expect(screen.getByTestId('match-price')).toHaveTextContent('$42.00')`

## Task 042 Wire soft delete confirmation to update the matches list after removal.

- Task ID & Wave: Task 042 / wave 6 (wiring-match-soft-delete)
- Level: Senior
- Depends On: task-match-soft-delete, task-matches-list-ui
- Git Branch: task/042-wiring-match-soft-delete
- Owned Write Scope: src/matches/match-soft-delete-wiring.ts

#### Scope And Implementation Requirements

- [ ] Wire soft delete confirmation to update the matches list after removal.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/042-wiring-match-soft-delete and record the handoff at .agent-handoffs/task-042.md.

#### Verification, Testing And Acceptance Criteria

- check-match-soft-delete-wiring (ui) `screen.getByRole('button', { name: /remove match/i })` MatchSoftDeleteWiring input: wired list confirms removal of unpurchased match expected: removed match no longer appears `expect(screen.queryByRole('heading', { name: /unpurchased match/i })).not.toBeInTheDocument()`

## Task 043 Wire the matches list page to the matches API and route shell.

- Task ID & Wave: Task 043 / wave 6 (wiring-matches-list-to-api)
- Level: Mid
- Depends On: task-matches-list-ui, task-matches-api-client
- Git Branch: task/043-wiring-matches-list-to-api
- Owned Write Scope: src/matches/matches-list-wiring.ts

#### Scope And Implementation Requirements

- [ ] Wire the matches list page to the matches API and route shell.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/043-wiring-matches-list-to-api and record the handoff at .agent-handoffs/task-043.md.

#### Verification, Testing And Acceptance Criteria

- check-matches-list-wiring (ui) `screen.getByRole('main', { name: /matches/i })` MatchesListWiring input: wired matches list loads one match from the API expected: the main matches region renders the returned match title `expect(screen.getByRole('main', { name: /matches/i })).toHaveTextContent('Returned match')`

## Task 044 Register matches routes behind authentication.

- Task ID & Wave: Task 044 / wave 6 (wiring-matches-routes)
- Level: Mid
- Depends On: task-matches-api-client
- Git Branch: task/044-wiring-matches-routes
- Owned Write Scope: src/matches/matches-route-registration.ts

#### Scope And Implementation Requirements

- [ ] Register matches routes behind authentication.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/044-wiring-matches-routes and record the handoff at .agent-handoffs/task-044.md.

#### Verification, Testing And Acceptance Criteria

- check-matches-route-guest-401 (api) `/api/matches-list` registerMatchesRoutes input: guest requests /api/matches-list expected: HTTP 401 response `expect(res.status).toBe(401)`

## Task 045 Implement maximum budget validation and normalization for the onboarding profile contract.

- Task ID & Wave: Task 045 / wave 7 (task-budget-validation)
- Level: Mid
- Depends On: none
- Git Branch: task/045-task-budget-validation
- Owned Write Scope: src/onboarding/budget.ts

#### Scope And Implementation Requirements

- [ ] Implement maximum budget validation and normalization for the onboarding profile contract.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/045-task-budget-validation and record the handoff at .agent-handoffs/task-045.md.

#### Verification, Testing And Acceptance Criteria

- check-budget-validation (unit) `validateMaximumBudget` validateMaximumBudget input: maximum budget 0 expected: validation failure with INVALID_BUDGET `expect(validateMaximumBudget(0).ok).toBe(false); expect(validateMaximumBudget(0).error).toBe('INVALID_BUDGET')`

## Task 046 Implement fixed city list access and product-city deck resolution with national fallback for sparse city selections.

- Task ID & Wave: Task 046 / wave 7 (task-city-scope)
- Level: Mid
- Depends On: none
- Git Branch: task/046-task-city-scope
- Owned Write Scope: src/onboarding/city-scope.ts

#### Scope And Implementation Requirements

- [ ] Implement fixed city list access and product-city deck resolution with national fallback for sparse city selections.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/046-task-city-scope and record the handoff at .agent-handoffs/task-046.md.

#### Verification, Testing And Acceptance Criteria

- check-city-scope (unit) `resolveCityDeck` resolveCityDeck input: selectedCity Austin; servedCities Austin and Denver; products include an Austin item and a national item expected: two deck items with the Austin item first and the national item second `expect(deck.length).toBe(2); expect(deck[0].id).toBe('austin-item'); expect(deck[1].id).toBe('national-item')`

## Task 047 Implement city switching that re-queries the deck while preserving per-user swipe history and tag preferences.

- Task ID & Wave: Task 047 / wave 7 (task-city-switch-history)
- Level: Mid
- Depends On: task-city-scope
- Git Branch: task/047-task-city-switch-history
- Owned Write Scope: src/onboarding/city-switch-history.ts

#### Scope And Implementation Requirements

- [ ] Implement city switching that re-queries the deck while preserving per-user swipe history and tag preferences.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/047-task-city-switch-history and record the handoff at .agent-handoffs/task-047.md.

#### Verification, Testing And Acceptance Criteria

- check-city-switch-history (unit) `switchCityPreservingHistory` switchCityPreservingHistory input: swipe history has card-1; selected tag Hiking; switch city from Austin to Denver expected: Denver deck query executed and card-1 remains in swipe history `expect(result.selectedCity).toBe('Denver'); expect(result.history).toContain('card-1'); expect(result.likedTags).toContain('Hiking')`

## the target app foundation Implement empty-state fallback content and broadening actions when city and tag preferences leave no matching products.

- Task ID & Wave: the target app foundation / wave 7 (task-empty-state)
- Level: Mid
- Depends On: task-city-scope, task-tag-taxonomy
- Git Branch: task/048-task-empty-state
- Owned Write Scope: src/onboarding/empty-state.ts

#### Scope And Implementation Requirements

- [ ] Implement empty-state fallback content and broadening actions when city and tag preferences leave no matching products.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/048-task-empty-state and record the handoff at .agent-handoffs/task-048.md.

#### Verification, Testing And Acceptance Criteria

- check-empty-state (unit) `buildEmptyStateFallback` buildEmptyStateFallback input: selected city Austin with no matching products after disliked-tag exclusion expected: fallback message with a broaden preferences action `expect(fallback.message).toBe('No profiles match yet'); expect(fallback.actionLabel).toBe('Broaden preferences')`

## Task 049 Integrate and verify the complete onboarding profile journey across city availability, tag preferences, maximum budget, empty-state fallback, and preserved swipe history.

- Task ID & Wave: Task 049 / wave 7 (task-feature-integration)
- Level: Senior
- Depends On: task-city-scope, task-tag-taxonomy, task-budget-validation, task-empty-state, task-onboarding-form, task-city-switch-history
- Git Branch: task/049-task-feature-integration
- Owned Write Scope: src/onboarding/feature-integration.ts

#### Scope And Implementation Requirements

- [ ] Integrate and verify the complete onboarding profile journey across city availability, tag preferences, maximum budget, empty-state fallback, and preserved swipe history.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/049-task-feature-integration and record the handoff at .agent-handoffs/task-049.md.

#### Verification, Testing And Acceptance Criteria

- journey-onboarding-profile (ui) `role=main[name=onboarding]` OnboardingProfileJourney input: render onboarding with getByLabelText('City'), getByLabelText('Hiking'), getByLabelText('Maximum budget'), and getByTestId('save-profile') expected: saved profile city Austin, liked Hiking, disliked Smoking, maximum budget 500; deck requeries after city switch and prior swipes remain `expect(screen.getByLabelText('Maximum budget').value).toBe('500'); expect(screen.getByTestId('save-profile')).toBeEnabled()`

## Task 050 Build accessible onboarding form controls for city selection, like/dislike tag multi-select, and maximum budget with save action.

- Task ID & Wave: Task 050 / wave 7 (task-onboarding-form)
- Level: Mid
- Depends On: task-city-scope, task-tag-taxonomy, task-budget-validation
- Git Branch: task/050-task-onboarding-form
- Owned Write Scope: src/onboarding/onboarding-form.tsx

#### Scope And Implementation Requirements

- [ ] Build accessible onboarding form controls for city selection, like/dislike tag multi-select, and maximum budget with save action.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/050-task-onboarding-form and record the handoff at .agent-handoffs/task-050.md.

#### Verification, Testing And Acceptance Criteria

- check-onboarding-form (ui) `role=main[name=onboarding]` OnboardingForm input: render onboarding and use getByLabelText('City'), getByLabelText('Hiking'), getByLabelText('Maximum budget'), and getByTestId('save-profile') expected: city Austin, Hiking checked, maximum budget 500, and save-profile control enabled `expect(screen.getByLabelText('Maximum budget').value).toBe('500'); expect(screen.getByTestId('save-profile')).toBeEnabled()`

## Task 051 Implement tag taxonomy preference ranking where liked tags boost products and disliked tags are hard-excluded.

- Task ID & Wave: Task 051 / wave 7 (task-tag-taxonomy)
- Level: Mid
- Depends On: none
- Git Branch: task/051-task-tag-taxonomy
- Owned Write Scope: src/onboarding/tag-taxonomy.ts

#### Scope And Implementation Requirements

- [ ] Implement tag taxonomy preference ranking where liked tags boost products and disliked tags are hard-excluded.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/051-task-tag-taxonomy and record the handoff at .agent-handoffs/task-051.md.

#### Verification, Testing And Acceptance Criteria

- check-tag-taxonomy (unit) `rankProductsByTags` rankProductsByTags input: profile likes hiking and dislikes smoking; products tagged hiking, neutral, and smoking expected: smoking product is excluded and hiking product ranks above neutral `expect(result.length).toBe(2); expect(result[0].id).toBe('hiking-product'); expect(result[0].score).toBeGreaterThan(result[1].score)`

## the target app foundation Wire onboarding form controls to profile persistence, deck filtering, empty-state fallback, and city-switch history preservation.

- Task ID & Wave: the target app foundation / wave 7 (task-wire-onboarding-ui)
- Level: Senior
- Depends On: task-onboarding-form, task-city-scope, task-tag-taxonomy, task-budget-validation, task-empty-state, task-city-switch-history
- Git Branch: task/052-task-wire-onboarding-ui
- Owned Write Scope: src/onboarding/onboarding-wiring.ts

#### Scope And Implementation Requirements

- [ ] Wire onboarding form controls to profile persistence, deck filtering, empty-state fallback, and city-switch history preservation.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/052-task-wire-onboarding-ui and record the handoff at .agent-handoffs/task-052.md.

#### Verification, Testing And Acceptance Criteria

- check-onboarding-ui-wiring (ui) `role=main[name=onboarding]` OnboardingProfileWiring input: render onboarding and use getByLabelText('City'), getByLabelText('Hiking'), getByLabelText('Maximum budget'), and getByTestId('save-profile') expected: profile save request uses city Denver, liked tag Hiking, maxBudget 500, and the deck requeries for Denver `expect(screen.getByLabelText('City').value).toBe('Denver'); expect(screen.getByTestId('save-profile')).toBeEnabled(); expect(screen.getByLabelText('Maximum budget').value).toBe('500')`

## Task 053 Wire the onboarding profile API route to authenticate, validate, and persist city, likes, dislikes, and maximum budget through the onboarding profile contract.

- Task ID & Wave: Task 053 / wave 7 (task-wire-profile-route)
- Level: Senior
- Depends On: task-city-scope, task-tag-taxonomy, task-budget-validation
- Git Branch: task/053-task-wire-profile-route
- Owned Write Scope: src/onboarding/profile-route.ts

#### Scope And Implementation Requirements

- [ ] Wire the onboarding profile API route to authenticate, validate, and persist city, likes, dislikes, and maximum budget through the onboarding profile contract.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/053-task-wire-profile-route and record the handoff at .agent-handoffs/task-053.md.

#### Verification, Testing And Acceptance Criteria

- check-profile-route-api (api) `/api/onboarding-profile` PUT input: PUT /api/onboarding-profile with authenticated user, city Austin, liked tag Hiking, disliked tag Smoking, and maxBudget 500 expected: HTTP 200 with saved profile city Austin, liked Hiking, disliked Smoking, and maxBudget 500 `expect(res.status).toBe(200); expect(res.body.maxBudget).toBe(500); expect(res.body.city).toBe('Austin')`
- check-profile-route-unauthorized (api) `/api/onboarding-profile` PUT input: PUT /api/onboarding-profile without authentication expected: HTTP 401 unauthorized response `expect(res.status).toBe(401); expect(res.body.error).toBe('UNAUTHENTICATED')`

## Task 054 Integrate signed webhook fulfillment, idempotent order_events, pending-to-paid transition, and server-side partial refunds behind payment APIs and the status poller.

- Task ID & Wave: Task 054 / wave 8 (payments-feature-integration-096)
- Level: Senior
- Depends On: payments-leaf-1-webhook-signature, payments-leaf-2-order-events, payments-leaf-3-refunds, payments-leaf-4-status-poller
- Git Branch: task/054-payments-feature-integration-096
- Owned Write Scope: src/payments/feature-integration-096.ts

#### Scope And Implementation Requirements

- [ ] Integrate signed webhook fulfillment, idempotent order_events, pending-to-paid transition, and server-side partial refunds behind payment APIs and the status poller.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/054-payments-feature-integration-096 and record the handoff at .agent-handoffs/task-054.md.

#### Verification, Testing And Acceptance Criteria

- chk-journey-webhook-to-paid (api) `/api/payment-webhook` handlePaymentWebhook input: POST /api/payment-webhook with a valid signed checkout.session.completed event for pending order ord_1, then repeat the same event id, then request the order status expected: Both webhook deliveries return HTTP 200, order ord_1 is paid, and order_events has one row for the event id `expect(first.status).toBe(200); expect(second.status).toBe(200); expect(order.status).toBe('paid'); expect(orderEvents).toHaveLength(1)`
- chk-feature-refund-bounds (api) `/api/refund-request` handleRefundRequest input: POST /api/refund-request with an authorized server caller, captured total 2500 minor units, and refund amount 3000 minor units expected: HTTP 400 with an amount exceeds captured error and no refunds row `expect(res.status).toBe(400); expect(await res.json()).toMatchObject({ error: 'amount_exceeds_captured' }); expect(refundCount).toBe(0)`

## Task 055 Verify Stripe webhook signatures and normalize only signed events for fulfillment.

- Task ID & Wave: Task 055 / wave 8 (payments-leaf-1-webhook-signature)
- Level: Senior
- Depends On: none
- Git Branch: task/055-payments-leaf-1-webhook-signature
- Owned Write Scope: src/payments/webhook-signature.ts

#### Scope And Implementation Requirements

- [ ] Verify Stripe webhook signatures and normalize only signed events for fulfillment.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/055-payments-leaf-1-webhook-signature and record the handoff at .agent-handoffs/task-055.md.

#### Verification, Testing And Acceptance Criteria

- chk-webhook-signature (unit) `verifyStripeEvent` verifyStripeEvent input: Raw Stripe payload with a valid stripe-signature header and the same payload with a corrupted signature expected: The verifier returns the parsed event for the valid signature and rejects the corrupted signature `expect(verifyStripeEvent(validPayload, validHeader)).toMatchObject({ id: 'evt_1' }); expect(verifyStripeEvent(validPayload, 'bad')).toBeNull()`

## Task 056 Apply order_events idempotency and perform the pending-to-paid transition only once.

- Task ID & Wave: Task 056 / wave 8 (payments-leaf-2-order-events)
- Level: Senior
- Depends On: payments-leaf-1-webhook-signature
- Git Branch: task/056-payments-leaf-2-order-events
- Owned Write Scope: src/payments/order-events.service.ts

#### Scope And Implementation Requirements

- [ ] Apply order_events idempotency and perform the pending-to-paid transition only once.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/056-payments-leaf-2-order-events and record the handoff at .agent-handoffs/task-056.md.

#### Verification, Testing And Acceptance Criteria

- chk-order-event-idempotency (unit) `applyPaidEvent` applyPaidEvent input: Two deliveries of the same checkout.session.completed event id for a pending order expected: The first delivery inserts one order_events row and marks the order paid; the duplicate is ignored without changing state `expect(first.inserted).toBe(true); expect(first.order.status).toBe('paid'); expect(second.inserted).toBe(false); expect(second.order.status).toBe('paid'); expect(orderEvents).toHaveLength(1)`

## Task 057 Implement server-side partial refunds bounded by the captured total in minor units.

- Task ID & Wave: Task 057 / wave 8 (payments-leaf-3-refunds)
- Level: Senior
- Depends On: payments-leaf-2-order-events
- Git Branch: task/057-payments-leaf-3-refunds
- Owned Write Scope: src/payments/refunds.service.ts

#### Scope And Implementation Requirements

- [ ] Implement server-side partial refunds bounded by the captured total in minor units.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/057-payments-leaf-3-refunds and record the handoff at .agent-handoffs/task-057.md.

#### Verification, Testing And Acceptance Criteria

- chk-refund-bounds (unit) `createPartialRefund` createPartialRefund input: Captured total 2500 minor units with a requested partial refund of 1000 minor units and then a request for 3000 minor units expected: The first refund is accepted with 1500 remaining and the over-captured request is rejected `expect(refund.amount).toBe(1000); expect(refund.remainingCaptured).toBe(1500); expect(() => createPartialRefund({ captured: 2500, amount: 3000 })).toThrow('amount_exceeds_captured')`

## Task 058 Render a browser status poller that reflects order state without acting as a money authority.

- Task ID & Wave: Task 058 / wave 8 (payments-leaf-4-status-poller)
- Level: Mid
- Depends On: payments-leaf-2-order-events
- Git Branch: task/058-payments-leaf-4-status-poller
- Owned Write Scope: src/payments/order-status-poller.tsx

#### Scope And Implementation Requirements

- [ ] Render a browser status poller that reflects order state without acting as a money authority.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/058-payments-leaf-4-status-poller and record the handoff at .agent-handoffs/task-058.md.

#### Verification, Testing And Acceptance Criteria

- chk-status-poller (ui) `role=main[name=payments]` OrderStatusPoller input: A pending order page rendered while a signed webhook fulfillment is in progress expected: The accessible order status region renders Paid after polling observes the webhook transition `const status = getByRole('status', { name: /order status/i }); expect(status.textContent).toContain('Paid')`

## Task 059 Expose the signed Stripe webhook endpoint and connect verification to idempotent fulfillment.

- Task ID & Wave: Task 059 / wave 8 (payments-wiring-1-webhook-route)
- Level: Senior
- Depends On: payments-leaf-1-webhook-signature, payments-leaf-2-order-events
- Git Branch: task/059-payments-wiring-1-webhook-route
- Owned Write Scope: src/payments/webhook-route.ts

#### Scope And Implementation Requirements

- [ ] Expose the signed Stripe webhook endpoint and connect verification to idempotent fulfillment.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/059-payments-wiring-1-webhook-route and record the handoff at .agent-handoffs/task-059.md.

#### Verification, Testing And Acceptance Criteria

- chk-webhook-route-401 (api) `/api/payment-webhook` handlePaymentWebhook input: POST /api/payment-webhook without a stripe-signature header expected: HTTP 401 with an invalid signature error `expect(res.status).toBe(401); expect(await res.json()).toMatchObject({ error: 'invalid_signature' })`

## Task 060 Expose the authorized server-side refund endpoint and connect it to bounded refund logic.

- Task ID & Wave: Task 060 / wave 8 (payments-wiring-2-refund-route)
- Level: Senior
- Depends On: payments-leaf-3-refunds
- Git Branch: task/060-payments-wiring-2-refund-route
- Owned Write Scope: src/payments/refund-route.ts

#### Scope And Implementation Requirements

- [ ] Expose the authorized server-side refund endpoint and connect it to bounded refund logic.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/060-payments-wiring-2-refund-route and record the handoff at .agent-handoffs/task-060.md.

#### Verification, Testing And Acceptance Criteria

- chk-refund-route-200 (api) `/api/refund-request` handleRefundRequest input: POST /api/refund-request with an authorized server caller, captured 2500 minor units, and refund amount 1000 expected: HTTP 200 with amount 1000 and remainingCaptured 1500 `expect(res.status).toBe(200); expect(await res.json()).toMatchObject({ amount: 1000, remainingCaptured: 1500 })`

## Task 061 Verify the assembled platform foundation provides SQLite migrations, exclusive lock, audit logging, and HTTP error envelopes end to end.

- Task ID & Wave: Task 061 / wave 9 (FI-096-platform-foundation)
- Level: Senior
- Depends On: T-096-01-sqlite-store, T-096-02-migrations-lock, T-096-03-http-envelope, T-096-04-logging-audit, W-096-05-http-wiring
- Git Branch: task/061-fi-096-platform-foundation
- Owned Write Scope: src/platform/verification/foundation-journey.ts

#### Scope And Implementation Requirements

- [ ] Verify the assembled platform foundation provides SQLite migrations, exclusive lock, audit logging, and HTTP error envelopes end to end.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/061-fi-096-platform-foundation and record the handoff at .agent-handoffs/task-061.md.

#### Verification, Testing And Acceptance Criteria

- JC-096-platform-foundation (api) `/api/platform/health` platformRouter input: GET /api/platform/health after migrations run expected: HTTP 200 with status ok and schemaVersion 1 `expect(res.status).toBe(200); expect(res.body.status).toBe('ok'); expect(res.body.schemaVersion).toBe(1)`
- CHK-096-FI-audit-after-migration (unit) `runMigrations` runMigrations input: run migrations then append audit log expected: audit row persisted in migrated database `expect(rows[0].action).toBe('platform.startup')`

## Task 062 Create SQLite connection and transaction primitives with foreign-key enforcement and rollback semantics.

- Task ID & Wave: Task 062 / wave 9 (T-096-01-sqlite-store)
- Level: Senior
- Depends On: none
- Git Branch: task/062-t-096-01-sqlite-store
- Owned Write Scope: src/platform/store/sqlite.ts, src/platform/store/transactions.ts

#### Scope And Implementation Requirements

- [ ] Create SQLite connection and transaction primitives with foreign-key enforcement and rollback semantics.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/062-t-096-01-sqlite-store and record the handoff at .agent-handoffs/task-062.md.

#### Verification, Testing And Acceptance Criteria

- CHK-096-01-foreign-keys (unit) `openDatabase` openDatabase input: openDatabase(':memory:') then read PRAGMA foreign_keys expected: 1 `expect(getPragma(db, 'foreign_keys')).toBe(1)`
- CHK-096-01-rollback (unit) `withTransaction` withTransaction input: withTransaction(db, () => { insert row; throw new Error('abort') }) expected: row count remains 0 `expect(countRows(db, 'audit_logs')).toBe(0)`

## Task 063 Implement ordered SQLite migrations and a single-process exclusive lock.

- Task ID & Wave: Task 063 / wave 9 (T-096-02-migrations-lock)
- Level: Senior
- Depends On: T-096-01-sqlite-store
- Git Branch: task/063-t-096-02-migrations-lock
- Owned Write Scope: src/platform/migrations/runner.ts, src/platform/migrations/0001-foundation.sql, src/platform/lock/single-process-lock.ts

#### Scope And Implementation Requirements

- [ ] Implement ordered SQLite migrations and a single-process exclusive lock.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/063-t-096-02-migrations-lock and record the handoff at .agent-handoffs/task-063.md.

#### Verification, Testing And Acceptance Criteria

- CHK-096-02-migration-idempotent (unit) `runMigrations` runMigrations input: runMigrations(db) twice against an empty database expected: second run applies 0 pending migrations and keeps schema version 1 `expect(runMigrations(db).applied).toBe(0); expect(getSchemaVersion(db)).toBe(1)`
- CHK-096-02-lock-exclusive (unit) `acquireSingleProcessLock` acquireSingleProcessLock input: acquire lock file twice in the same process expected: second acquisition rejects with LOCK_HELD `let err; try { acquireSingleProcessLock(lockPath); } catch (e) { err = e; } expect(err.code).toBe('LOCK_HELD')`

## Task 064 Define HTTP error envelope, error mapping, and request context helpers.

- Task ID & Wave: Task 064 / wave 9 (T-096-03-http-envelope)
- Level: Mid
- Depends On: T-096-01-sqlite-store
- Git Branch: task/064-t-096-03-http-envelope
- Owned Write Scope: src/platform/http/envelope.ts, src/platform/http/errors.ts, src/platform/http/request-context.ts

#### Scope And Implementation Requirements

- [ ] Define HTTP error envelope, error mapping, and request context helpers.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/064-t-096-03-http-envelope and record the handoff at .agent-handoffs/task-064.md.

#### Verification, Testing And Acceptance Criteria

- CHK-096-03-envelope (unit) `toErrorEnvelope` toErrorEnvelope input: toErrorEnvelope({ code: 'VALIDATION_ERROR', message: 'name is required', requestId: 'req-1' }) expected: error envelope with code and requestId `expect(envelope.error.code).toBe('VALIDATION_ERROR'); expect(envelope.error.requestId).toBe('req-1')`
- CHK-096-03-status-map (unit) `mapHttpError` mapHttpError input: mapHttpError(new ValidationError('bad input')) expected: status 400 `expect(mapHttpError(new ValidationError('bad input')).status).toBe(400)`

## Task 065 Add structured logging with secret redaction and audit-log persistence.

- Task ID & Wave: Task 065 / wave 9 (T-096-04-logging-audit)
- Level: Mid
- Depends On: T-096-01-sqlite-store, T-096-02-migrations-lock
- Git Branch: task/065-t-096-04-logging-audit
- Owned Write Scope: src/platform/logging/logger.ts, src/platform/audit/audit-log.ts, src/platform/audit/audit-log-schema.ts

#### Scope And Implementation Requirements

- [ ] Add structured logging with secret redaction and audit-log persistence.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/065-t-096-04-logging-audit and record the handoff at .agent-handoffs/task-065.md.

#### Verification, Testing And Acceptance Criteria

- CHK-096-04-log-redaction (unit) `createLogger` createLogger input: createLogger().info({ password: 'secret', action: 'login' }) expected: log line omits password `expect(JSON.stringify(logLine)).not.toContain('secret'); expect(logLine.action).toBe('login')`
- CHK-096-04-audit-append (unit) `appendAuditLog` appendAuditLog input: appendAuditLog(db, { actorId: 'u1', action: 'product.create', subjectId: 'p1' }) expected: one audit_logs row with action product.create `expect(rows.length).toBe(1); expect(rows[0].action).toBe('product.create')`

## Task 066 Wire the platform router, health route, auth guard, and error envelope into the application.

- Task ID & Wave: Task 066 / wave 9 (W-096-05-http-wiring)
- Level: Mid
- Depends On: T-096-01-sqlite-store, T-096-02-migrations-lock, T-096-03-http-envelope, T-096-04-logging-audit
- Git Branch: task/066-w-096-05-http-wiring
- Owned Write Scope: src/platform/wiring/router.ts, src/platform/wiring/health-route.ts

#### Scope And Implementation Requirements

- [ ] Wire the platform router, health route, auth guard, and error envelope into the application.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/066-w-096-05-http-wiring and record the handoff at .agent-handoffs/task-066.md.

#### Verification, Testing And Acceptance Criteria

- CHK-096-05-private-401 (api) `/api/private/platform/ping` platformRouter input: GET /api/private/platform/ping without Authorization header expected: HTTP 401 with error envelope code AUTHENTICATION_REQUIRED `expect(res.status).toBe(401); expect(res.body.error.code).toBe('AUTHENTICATION_REQUIRED')`
- CHK-096-05-private-200 (api) `/api/private/platform/ping` platformRouter input: GET /api/private/platform/ping with a valid bearer token expected: HTTP 200 with ok true `expect(res.status).toBe(200); expect(res.body.ok).toBe(true)`

## Task 067 Build the app shell landmark and keyboard-operable navigation with accessible names and motion controls.

- Task ID & Wave: Task 067 / wave 10 (task-webshell-app-shell)
- Level: Mid
- Depends On: task-webshell-design-tokens
- Git Branch: task/067-task-webshell-app-shell
- Owned Write Scope: src/webshell/app-shell.tsx

#### Scope And Implementation Requirements

- [ ] Build the app shell landmark and keyboard-operable navigation with accessible names and motion controls.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/067-task-webshell-app-shell and record the handoff at .agent-handoffs/task-067.md.

#### Verification, Testing And Acceptance Criteria

- chk-ws-app-shell-keyboard (ui) `getByRole('main', { name: 'webshell' })` AppShell input: Render AppShell and activate navigation from the keyboard expected: the main landmark is present and the navigation control has an accessible name `expect(screen.getByRole('main', { name: 'webshell' })).toHaveAttribute('data-testid', 'app-shell'); expect(screen.getByRole('button', { name: 'Open navigation' })).toHaveAttribute('type', 'button')`
- chk-ws-app-shell-reduced-motion (ui) `getByRole('main', { name: 'webshell' })` AppShell input: Render AppShell with the reduced-motion preference expected: the main landmark exposes the reduced-motion state `expect(screen.getByRole('main', { name: 'webshell' })).toHaveAttribute('data-reduced-motion', 'true')`

## Task 068 Define contrast-safe design tokens, focus rings, and reduced-motion rules for the webshell.

- Task ID & Wave: Task 068 / wave 10 (task-webshell-design-tokens)
- Level: Mid
- Depends On: none
- Git Branch: task/068-task-webshell-design-tokens
- Owned Write Scope: src/webshell/design-tokens.ts

#### Scope And Implementation Requirements

- [ ] Define contrast-safe design tokens, focus rings, and reduced-motion rules for the webshell.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/068-task-webshell-design-tokens and record the handoff at .agent-handoffs/task-068.md.

#### Verification, Testing And Acceptance Criteria

- chk-ws-contrast-tokens (unit) `resolveDesignTokens` resolveDesignTokens input: resolveDesignTokens with the enhanced contrast setting expected: foreground and background contrast ratio is at least 4.5 `expect(resolveDesignTokens('enhanced').contrastRatio).toBeGreaterThanOrEqual(4.5)`

## Task 069 Integrate the webshell shell, design tokens, UiState primitives, contract adapter, accessibility, and responsive viewports into one verified journey.

- Task ID & Wave: Task 069 / wave 10 (task-webshell-feature-integration)
- Level: Senior
- Depends On: task-webshell-design-tokens, task-webshell-app-shell, task-webshell-responsive-viewports, task-webshell-ui-state-primitives, task-webshell-ui-state-edge-states, task-webshell-ui-state-contract-adapter
- Git Branch: task/069-task-webshell-feature-integration
- Owned Write Scope: src/webshell/feature-integration.ts

#### Scope And Implementation Requirements

- [ ] Integrate the webshell shell, design tokens, UiState primitives, contract adapter, accessibility, and responsive viewports into one verified journey.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/069-task-webshell-feature-integration and record the handoff at .agent-handoffs/task-069.md.

#### Verification, Testing And Acceptance Criteria

- journey-webshell-empty-mobile-375 (ui) `getByRole('main', { name: 'webshell' })` AppShell input: Open the webshell with UiState empty at viewport mobile_375 expected: the main landmark renders the empty-state message and an accessible Add record control `expect(screen.getByRole('main', { name: 'webshell' })).toHaveAttribute('data-testid', 'app-shell'); expect(screen.getByRole('main', { name: 'webshell' })).toHaveAttribute('data-viewport', 'mobile'); expect(screen.getByRole('button', { name: 'Add record' })).toHaveAttribute('type', 'button')`

## Task 070 Implement responsive layout selection for mobile 375, tablet 768, desktop 1440, and accessibility viewports.

- Task ID & Wave: Task 070 / wave 10 (task-webshell-responsive-viewports)
- Level: Mid
- Depends On: task-webshell-design-tokens
- Git Branch: task/070-task-webshell-responsive-viewports
- Owned Write Scope: src/webshell/responsive-viewports.ts

#### Scope And Implementation Requirements

- [ ] Implement responsive layout selection for mobile 375, tablet 768, desktop 1440, and accessibility viewports.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/070-task-webshell-responsive-viewports and record the handoff at .agent-handoffs/task-070.md.

#### Verification, Testing And Acceptance Criteria

- chk-ws-responsive-layouts (unit) `resolveViewport` resolveViewport input: Resolve the layout for widths 375, 768, and 1440 expected: mobile, tablet, and desktop layouts are selected `expect(resolveViewport(375).layout).toBe('mobile'); expect(resolveViewport(768).layout).toBe('tablet'); expect(resolveViewport(1440).layout).toBe('desktop')`

## Task 071 Connect the webshell to the UiState contract route and map responses into primitive state props.

- Task ID & Wave: Task 071 / wave 10 (task-webshell-ui-state-contract-adapter)
- Level: Senior
- Depends On: task-webshell-ui-state-primitives
- Git Branch: task/071-task-webshell-ui-state-contract-adapter
- Owned Write Scope: src/webshell/ui-state-contract-adapter.ts

#### Scope And Implementation Requirements

- [ ] Connect the webshell to the UiState contract route and map responses into primitive state props.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/071-task-webshell-ui-state-contract-adapter and record the handoff at .agent-handoffs/task-071.md.

#### Verification, Testing And Acceptance Criteria

- chk-ws-ui-state-api (api) `GET /api/ui-state?state=empty` loadUiState input: GET /api/ui-state?state=empty expected: HTTP 200 with UiState state empty `expect(res.status).toBe(200); expect(res.body.state).toBe('empty')`
- chk-ws-contract-map (unit) `mapUiStateResponse` mapUiStateResponse input: mapUiStateResponse with state validation_error expected: the primitive state is validation_error `expect(mapUiStateResponse('validation_error').state).toBe('validation_error')`

## Task 072 Implement offline, unauthorized, validation-error, and populated UiState edge states accessibly.

- Task ID & Wave: Task 072 / wave 10 (task-webshell-ui-state-edge-states)
- Level: Mid
- Depends On: task-webshell-ui-state-primitives
- Git Branch: task/072-task-webshell-ui-state-edge-states
- Owned Write Scope: src/webshell/ui-state-edge-states.ts

#### Scope And Implementation Requirements

- [ ] Implement offline, unauthorized, validation-error, and populated UiState edge states accessibly.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/072-task-webshell-ui-state-edge-states and record the handoff at .agent-handoffs/task-072.md.

#### Verification, Testing And Acceptance Criteria

- chk-ws-ui-state-offline (ui) `getByTestId('ui-state-offline_slow')` UiStateOffline input: Render the offline-slow UiState expected: the offline notice is announced politely `expect(screen.getByTestId('ui-state-offline_slow')).toHaveAttribute('aria-live', 'polite')`
- chk-ws-ui-state-unauthorized (ui) `getByRole('alert')` UiStateUnauthorized input: Render the unauthorized UiState expected: the unauthorized message and Sign in control are visible `expect(screen.getByRole('alert')).toHaveTextContent('Sign in'); expect(screen.getByRole('button', { name: 'Sign in' })).toHaveAttribute('type', 'button')`
- chk-ws-ui-state-validation (ui) `getByRole('alert')` UiStateValidationError input: Render the validation-error UiState expected: the validation alert exposes the validation_error state `expect(screen.getByRole('alert')).toHaveAttribute('data-state', 'validation_error')`
- chk-ws-ui-state-populated (ui) `getByRole('list', { name: 'Records' })` UiStatePopulated input: Render the populated UiState expected: the records list exposes the populated state `expect(screen.getByRole('list', { name: 'Records' })).toHaveAttribute('data-state', 'populated')`

## Task 073 Create accessible UiState primitives for empty, loading, and error screens with retry and stable layout.

- Task ID & Wave: Task 073 / wave 10 (task-webshell-ui-state-primitives)
- Level: Mid
- Depends On: task-webshell-design-tokens
- Git Branch: task/073-task-webshell-ui-state-primitives
- Owned Write Scope: src/webshell/ui-state-primitives.tsx

#### Scope And Implementation Requirements

- [ ] Create accessible UiState primitives for empty, loading, and error screens with retry and stable layout.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/073-task-webshell-ui-state-primitives and record the handoff at .agent-handoffs/task-073.md.

#### Verification, Testing And Acceptance Criteria

- chk-ws-ui-state-empty (ui) `getByRole('region', { name: 'Empty state' })` UiStateEmpty input: Render the empty UiState expected: the empty-state message names the missing records and offers an Add record control `expect(screen.getByRole('region', { name: 'Empty state' })).toHaveAttribute('data-testid', 'ui-state-empty'); expect(screen.getByRole('button', { name: 'Add record' })).toHaveAttribute('type', 'button')`
- chk-ws-ui-state-loading (ui) `getByTestId('ui-state-loading')` UiStateLoading input: Render the loading UiState after 300 ms expected: a skeleton is announced without changing the surrounding layout `expect(screen.getByTestId('ui-state-loading')).toHaveAttribute('aria-live', 'polite')`
- chk-ws-ui-state-error (ui) `getByRole('alert')` UiStateError input: Render the error UiState with a known cause expected: the error message and Retry control are visible `expect(screen.getByRole('alert')).toHaveTextContent('Retry'); expect(screen.getByRole('button', { name: 'Retry' })).toHaveAttribute('type', 'button')`

## Task 074 Full-application wiring, seed verification, and end-to-end journey

- Task ID & Wave: Task 074 / wave 99 (FI-APP)
- Level: Senior
- Depends On: F-Account, F-Auth, F-Catalog, F-Checkout, F-Deck, F-Matches, F-Onboarding, F-Payments, F-Platform, F-WebShell
- Git Branch: task/074-fi-app
- Owned Write Scope: src/**, e2e/**

#### Scope And Implementation Requirements

- [ ] Wire every feature route into the app entry, apply schema.sql, seed fixtures, and run the end-to-end journey.

#### Edge Cases And Failure Modes



#### Bug Prevention And Invariants

- Keep write scope disjoint and do not merge this branch.

#### Multi-Agent Harmony And Branch Isolation

- Commit only on task/074-fi-app and record the handoff at .agent-handoffs/task-074.md.

#### Verification, Testing And Acceptance Criteria

- CHK-E2E (ui) `e2e/journey.spec.ts`  input: shopper completes the primary journey expected: the journey reaches the confirmation screen `expect(page.getByRole('status')).toBeVisible()`