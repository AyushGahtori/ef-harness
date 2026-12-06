# EF Harness — Integration & Bugfix Run Log (`fixing_run.md`)

This log records every completed integration task (`C01`–`C79`), Wave Proof Gate (`Wave 0`–`Wave 7`), and final desktop app launch verification step (`Phase 9`) executed by subagents on `harness/integration` (`C:/Users/Ayush/Desktop/ef-wt/integration`), starting from base commit `30f2e9cb41169e3cea11f1a9946db74a5b32cfde`.

Each entry is appended by the executing subagent upon completing and verifying its work.

---


## [C01] — ESLint DAG_RANK Layer Graph & M0 Spike Vitest

- **Subagent Role & Model:** `C01 Integrator`, `inherit`
- **Commit on `harness/integration`:** `1d992c5a12a4b66c7b2ee6588bc5dbae8cc0ba06` (`integrate: wire C01 DAG_RANK layer graph and M0 spike vitest`)
- **Branches Verified / Lockfile Reconciled:**
  - Verified `c117ff2` (`task/002-spike-node-sqlite-electron`), `2938e90` (`task/003-spike-windows-sandbox`), and `a1d3a28` (`task/004-spike-execution-capacity`) are ancestors of `HEAD` (`git merge-base --is-ancestor`).
  - Confirmed clean `git status --short` in sibling worktrees `task-002-spike-node-sqlite-electron`, `task-003-spike-windows-sandbox`, and `task-004-spike-execution-capacity`.
  - Verified pre-existing `M pnpm-lock.yaml` against current workspace `package.json` manifests via `pnpm install --offline --frozen-lockfile` (exit `0`) and committed it with C01.
  - Populated `node_modules/electron/dist/electron.exe` (`electron@45.3.4`) offline from `%LOCALAPPDATA%\electron\Cache` via `node node_modules/electron/install.js` so `node-sqlite-electron` executes cleanly.
- **Findings Fixed:** `F-001`, `F-002`

### What Was Done
- [`scripts/layers.mjs`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/scripts/layers.mjs): Preserved `PACKAGE_LAYOUT` (`[id, layer, dir]` with `layer 0..5`), `LAYERS`, `PACKAGE_DIRS`, `LIBRARY_PACKAGE_IDS` (`layer < 5`, 28 library packages), and `scopedPackageName`, and added `export const DAG_RANK` with strict topological ranks `0..34` (`shared-contracts: 0` through `e2e: 34`).
- [`eslint.config.mjs`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/eslint.config.mjs): Updated `layerBoundary` (`ef/layer-boundary`) to import `DAG_RANK` instead of `LAYERS` and enforce `DAG_RANK[to] >= DAG_RANK[from]` for both `@ef-harness/*` barrel imports and relative cross-package imports.
- [`spikes/tests/windows-sandbox.test.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/spikes/tests/windows-sandbox.test.ts): Added a Vitest wrapper (`describe("windows-sandbox/windows-sandbox.test.mjs", ...)`) that executes `windows-sandbox/windows-sandbox.test.mjs` via `node --test` using a sanitized Windows environment allowlist (preventing Vitest-injected environment variables from causing `CreateProcessAsUserW` Tier C `child-action.mjs` exit `134`).
- [`spikes/vitest.config.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/spikes/vitest.config.ts): Added `exclude: ["execution-capacity/template-app/**", "**/node_modules/**", "**/dist/**"]` alongside `include: ["tests/**/*.test.ts", "test-services-windows/tests/**/*.test.ts"]` so all 5 M0 spike suites + `smoke.test.ts` run once each with zero skipped suites and without running `execution-capacity/template-app/**`.

### What It Fixed
- **Root Cause (`F-001`):** Coarse numeric tiers (`0..5`) in `LAYERS` caused `ef/layer-boundary` (`to >= from`) to reject legitimate acyclic intra-tier producer-to-consumer imports (`ipc -> db`, `mcp-server -> db/sandbox/test-env`, `verifier -> completeness-gate/db/sandbox/test-env`, `spec-expansion -> discovery`, `runtime-adapters -> providers/governor`, etc.). Checking `DAG_RANK` enforces strict acyclicity across all 35 workspace units while preserving `LAYERS` (`0..5`) and `LIBRARY_PACKAGE_IDS` (`28`) for `harmony.test.mjs` and package smoke tests.
- **Root Cause (`F-002`):** `spikes/vitest.config.ts` had no wrapper or runner for `spikes/windows-sandbox/windows-sandbox.test.mjs` (which uses `node:test`), and did not explicitly exclude `spikes/execution-capacity/template-app/**`. Adding the `spikes/tests/windows-sandbox.test.ts` Vitest wrapper and explicit exclusions ensures `pnpm --filter @ef-harness/spikes test` executes all 5 M0 validation spike suites cleanly without double-running existing `spikes/tests/*.test.ts` wrappers.

### Verification Run & Results
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" build` (`tsc -b --pretty false`): exit `0`
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused eslint-disable directive warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" --filter @ef-harness/spikes test` (`vitest run --config vitest.config.ts`): exit `0` — `Test Files 9 passed (9)`, `Tests 44 passed (44)`, `0` skipped (`tests/smoke.test.ts`, `tests/windows-sandbox.test.ts` running `windows-sandbox/windows-sandbox.test.mjs`, `tests/node-sqlite-electron.test.ts`, `tests/foreign-runtimes.test.ts`, `tests/execution-capacity.test.ts`, and `test-services-windows/tests/{oauth-mock,service-wrappers,localhost-cookies,job-object}.test.ts`)
- `node "C:/Users/Ayush/Desktop/ef-wt/integration/schema/schema-test.js"`: exit `0` — `67/67 passed · SQLite 3.53.0`
- `node --test "C:/Users/Ayush/Desktop/ef-wt/integration/scripts/harmony.test.mjs"`: exit `0` — `tests 6, suites 0, pass 6, fail 0, cancelled 0, skipped 0`
- `git -C "C:/Users/Ayush/Desktop/ef-wt/integration" status --short`: clean (empty output)


---

## [C02] — Canonical JSON Hashing & Lossless SHA-256 Prefix Helpers

- **Subagent Role & Model:** `C02 Integrator`, `Gemini 2.5 Pro`
- **Commit on `harness/integration`:** `00e4377336e7e55197ffdc3fd614ad927b697d47` (`integrate: wire C02 canonical hashing and sha256 prefix helpers`)
- **Branches Verified:**
  - Verified `7c3a952` (`task/005-spike-test-services-windows`), `ed8b0b2` (`task/006-spike-foreign-runtimes`), and `baed849` (`task/007-canonical-hashing-ids`) are ancestors of `HEAD` (`git merge-base --is-ancestor`, all exited `0`).
  - Confirmed clean `git status --short` in sibling worktrees `task-005-spike-test-services-windows`, `task-006-spike-foreign-runtimes`, and `task-007-canonical-hashing-ids`.
- **Findings Fixed:** `F-007`, `F-002`

### What Was Done
- [`packages/shared-contracts/src/canonical/hash.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/canonical/hash.ts): Imported `z` from `"zod"` (not `"zod/v4"`), added `Sha256Prefixed` (`` `sha256:${string}` ``), `Sha256PrefixedSchema` (`/^sha256:[0-9a-f]{64}$/`), `Sha256HexSchema` (`/^[0-9a-f]{64}$/`), `toBareSha256Hex(digest)`, `toPrefixedSha256(digest)`, `canonicalJson` (re-export alias of `canonicalizeJson`), and `canonicalSha256(value)` (RFC 8785 JCS canonical JSON -> `sha256:<64-lowercase-hex>`), and narrowed `digestSha256` return type to `Sha256Prefixed`.
- [`packages/shared-contracts/src/canonical/index.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/canonical/index.ts) and [`packages/shared-contracts/src/index.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/index.ts): Exported `Sha256Prefixed`, `Sha256PrefixedSchema`, `Sha256HexSchema`, `canonicalJson`, `canonicalSha256`, `toBareSha256Hex`, and `toPrefixedSha256` from both the canonical subpath and root `@ef-harness/shared-contracts` barrel.
- [`packages/shared-contracts/tests/canonical/sha256-prefix.test.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/tests/canonical/sha256-prefix.test.ts): Added 3 unit tests proving lossless round-trips (`toBareSha256Hex(toPrefixedSha256(h)) === h`, `toPrefixedSha256(h) === "sha256:" + h`), rejection of uppercase hex / wrong length / non-hex / invalid prefixes across helpers and Zod schemas, and RFC 8785 deterministic output for `canonicalJson` and `canonicalSha256`.
- [`spikes/foreign-runtimes/tests/foreign-runtimes.test.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/spikes/foreign-runtimes/tests/foreign-runtimes.test.ts), [`spikes/test-services-windows/tests/job-object.test.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/spikes/test-services-windows/tests/job-object.test.ts), and [`spikes/test-services-windows/src/localhost-cookies.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/spikes/test-services-windows/src/localhost-cookies.ts): Hardened `try ... finally` cleanup so ephemeral temp dirs (`ef-job-*`), Windows Job Objects/child processes, HTTP servers, browsers, and reserved loopback ports are released deterministically even if an assertion or launch fails.

### What It Fixed
- **Root Cause (`F-007`):** `@ef-harness/shared-contracts` previously only exposed `digestSha256` / `canonicalizeJson` returning unbranded `string`s and lacked canonical boundary converters and Zod schemas between `"sha256:<64-hex>"` packet digests and bare `<64-hex>` CAS/DB keys. Freezing `Sha256Prefixed`, `Sha256PrefixedSchema`, `Sha256HexSchema`, `toPrefixedSha256`, `toBareSha256Hex`, `canonicalJson`, and `canonicalSha256` gives downstream `db`, `ipc`, and `portability` packages one canonical, validated conversion boundary.
- **Root Cause (`F-002` cleanup hardening):** Several Windows spike tests/helpers placed child process termination, Job Object release, port release, or `fs.rmSync` after assertions without `try ... finally` guards; wrapping them ensures zero leaked child processes or temp directories on Windows.

### Verification Run & Results
- `pnpm --filter @ef-harness/shared-contracts lint`: exit `0`
- `pnpm --filter @ef-harness/shared-contracts test -- canonical`: exit `0` — `Test Files 8 passed (8)`, `Tests 39 passed (39)`, `0` skipped
- `pnpm --filter @ef-harness/shared-contracts test`: exit `0` — `Test Files 29 passed (29)`, `Tests 158 passed (158)`, `0` skipped
- `pnpm --filter @ef-harness/spikes lint`: exit `0`
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused eslint-disable directive warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.0`
- `pnpm --filter @ef-harness/spikes test`: exit `0` — `Test Files 9 passed (9)`, `Tests 44 passed (44)`, `0` skipped (restored 4 auto-generated spike report files `spikes/node-sqlite-electron/{REPORT.md,report.json}` and `spikes/windows-sandbox/{REPORT.md,report.json}` afterwards)
- `git -C "C:/Users/Ayush/Desktop/ef-wt/integration" status --short`: clean (empty output)


---

## [C03] — Unified Zod, EvidenceLocator, Non-Vacuous Receipts & Frozen RPC/Prompts

- **Subagent Role & Model:** `C03 Integrator`, `pro`
- **Commit on `harness/integration`:** `d7765b710f2be6091e464d1dd56fc7e02243e68e` (`integrate: wire C03 unified zod, EvidenceLocator, RPC, and prompt schemas`)
- **Branches Verified / Worktrees Harvested:**
  - Verified `9853d46` (`task/008-core-packet-schemas`) and `3d7784d` (`task/009-prompt-contract-schemas`) are ancestors of `HEAD` (`git merge-base --is-ancestor`, both exited `0`).
  - Harvested staged/uncommitted diffs from `C:/Users/Ayush/Desktop/ef-wt/task-008-core-packet-schemas` (`packages/shared-contracts/src/packets/receipt.ts`, `packages/shared-contracts/tests/packets/checkpoint.test.ts`) and `C:/Users/Ayush/Desktop/ef-wt/task-009-prompt-contract-schemas` (`packages/shared-contracts/src/prompts/common.ts`, `packages/shared-contracts/src/prompts/schemas/execution.ts`, `packages/shared-contracts/tests/prompts/schemas.test.ts`).
- **Findings Fixed:** `F-004`, `F-005`, `F-006`, `F-015`

### What Was Done
- [`packages/shared-contracts/src/packets/receipt.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/packets/receipt.ts) and [`packages/shared-contracts/tests/packets/checkpoint.test.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/tests/packets/checkpoint.test.ts): Applied `task-008` refinement on `CheckOutcomeSchema` rejecting `status === "pass"` when `collected_count === 0` (`path: ["collected_count"]`) and ported/expanded regression coverage for both `CheckOutcomeSchema` and `VerificationReceiptSchema`.
- [`packages/shared-contracts/src/packets/bounds.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/packets/bounds.ts), [`errors.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/packets/errors.ts), [`intents.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/packets/intents.ts), [`messages.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/packets/messages.ts), [`checkpoint.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/packets/checkpoint.ts), [`worker-event.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/packets/worker-event.ts): Standardized every packet module from `"zod/v4"` to `import { z } from "zod"` (`zod@^3.25.0`), replaced `z.int()` with `z.number().int()`, replaced `.meta({ description })` with `.describe(...)`, added `max?: number` to `integerUnits(options)` (used by `FrameHeaderSchema` and `WorkerEventSchema` instead of chaining `.max` on `ZodEffects`), updated `withinJsonByteLimit` to return `z.ZodEffects<T>`, and used `z.ZodIssueCode.custom` / `z.ZodTypeAny`.
- [`packages/shared-contracts/src/packets/catalog.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/packets/catalog.ts): Replaced `"zod/v4"` `toJSONSchema` with an internal Zod-v3-to-JSON-Schema Draft 2020-12 converter (`zodToJsonSchema` emitting `$schema: "https://json-schema.org/draft/2020-12/schema"`, `additionalProperties: false` on `.strict()` objects, `type: "integer"` on `.int()` numbers, `prefixItems`/`items` on tuples, `propertyNames`/`additionalProperties` on records, `anyOf` on unions/discriminated unions/nullables, `allOf` on intersections, and unwrapping `ZodEffects`/`ZodOptional`/`ZodDefault`/`ZodBranded`/`ZodReadonly`/`ZodCatch`/`ZodPipeline`) and registered `stream-cancel@1`, `stream-end@1`, and `stream-error@1` in `PACKET_SCHEMAS`.
- [`packages/shared-contracts/src/packets/locators.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/packets/locators.ts), [`packages/shared-contracts/src/prompts/common.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/prompts/common.ts), [`packages/shared-contracts/src/prompts/schemas/execution.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/prompts/schemas/execution.ts): Unified `EvidenceLocatorSchema` (aliased as `LocatorSchema` in `prompts/common.ts`) to accept all 6 kinds in both canonical camelCase (`turnId`, `charStart`/`charEnd`, `lineStart`/`lineEnd`, `region`+`ocrText`, `jsonPointer`) and snake_case prompt/intake arms (`turn`, `char_start`/`char_end`, `line_start`/`line_end`, `image` `{region, ocr_text?}` and `{x, y, w, h, ocr_text?}`, `pointer`) with `.strict()` on every object arm, exported `ImageRegionSchema`, `CanonicalEvidenceLocatorSchema`, and lossless `normalizeEvidenceLocator(locator)`, updated `refineLocator` to enforce non-empty spans (`end > start`, `charEnd > charStart`, `char_end > char_start`, `lineEnd >= lineStart`, `line_end >= line_start`) across both camelCase and snake_case variants, and ported `task-009` `LeafWorkerV1Schema` `dependency_intents`, `migration_intents`, and `wiring_needs` unions.
- [`packages/shared-contracts/src/packets/rpc.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/packets/rpc.ts), [`packages/shared-contracts/src/packets/index.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/packets/index.ts), [`packages/shared-contracts/src/prompts/index.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/prompts/index.ts), [`packages/shared-contracts/src/index.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/index.ts): Kept `op_id` required on `MUTATING_RPC_METHODS` and forbidden on `READ_ONLY_RPC_METHODS` (`artifact.open`, `snapshot.get`, `events.subscribe`, `session.ping`, etc.); preserved `project_id` on `project.*`/`build.*`/`preview.*`, `question_id` on `question.answer`, `batch_id` on `batch.accept`; added optional `project?: idSchema` on project-targeted methods (`chat.send`, `question.answer`, `batch.accept`, `node.*`, `graph.view`, `impact.preview`, `plan.preview`, `inbox.*`, `artifact.open`, `diff.get`, `task.*`, `settings.*`, `diag.export`); added `stream_epoch?: nonNegativeIntSchema` on `EventsSubscribeParamsSchema`, `cursor?: z.string().min(1).max(256)` on `SnapshotGetParamsSchema`, and `stream_epoch` / `sections` / `nextCursor` compatibility alongside `views` on `SnapshotGetResultSchema`; preserved `StreamCreditGrantSchema` (`{ jsonrpc: "2.0", method: "stream.credit", params: { stream_id, credits } }`) and exported `StreamCreditNotificationSchema`, `StreamCancelNotificationSchema`, `StreamEndNotificationSchema`, `StreamErrorNotificationSchema`, `StreamControlNotificationSchema`, `JsonRpcResponseSchema`, `RpcRequestSchema`, `RpcResponseSchema`, and all 32 `*V1Schema` prompt contracts from `@ef-harness/shared-contracts`.
- Tests updated in [`tests/packets/checkpoint.test.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/tests/packets/checkpoint.test.ts), [`tests/packets/examples.test.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/tests/packets/examples.test.ts), [`tests/packets/rpc.test.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/tests/packets/rpc.test.ts), [`tests/prompts/schemas.test.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/tests/prompts/schemas.test.ts), and [`tests/smoke.test.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/tests/smoke.test.ts).

### What It Fixed
- **Root Cause (`F-004`):** `CheckOutcomeSchema` lacked the refinement rejecting vacuous `status: "pass"` with `collected_count: 0`, permitting empty/unmatched test runs to pass receipt validation.
- **Root Cause (`F-005`):** Splitting `packets/*.ts` (`"zod/v4"`) from `prompts/*.ts` & `vocabularies/*.ts` (`"zod"`) produced incompatible `ZodType`/`ZodError` runtime classes, `LeafWorkerV1Schema` rejected `candidate@1` dependency/migration/wiring intents, and `EvidenceLocatorSchema` vs `LocatorSchema` diverged across camelCase packet shapes and snake_case intake/prompt shapes without lossless normalization.
- **Root Cause (`F-006`, `F-015`):** `packets/rpc.ts` lacked project-scoped `project?` params, `stream_epoch` on `events.subscribe` & `snapshot.get`, `cursor` / `sections` / `nextCursor` pagination on `snapshot.get`, and canonical stream control notification schemas (`stream.credit`, `stream.cancel`, `stream.end`, `stream.error`) needed as the sole Channel-0/Channel-1 wire authority.

### Verification Run & Results
- `git -C "C:/Users/Ayush/Desktop/ef-wt/integration" grep -n "zod/v4" -- packages/shared-contracts`: exit `1` (zero matches remaining)
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" build` (`tsc -b --pretty false`): exit `0`
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused eslint-disable directive warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" --filter @ef-harness/shared-contracts test` (`vitest run --config vitest.config.ts`): exit `0` — `Test Files 29 passed (29)`, `Tests 162 passed (162)`, `0` skipped
- `node "C:/Users/Ayush/Desktop/ef-wt/integration/schema/schema-test.js"`: exit `0` — `67/67 passed · SQLite 3.53.0`
- `git -C "C:/Users/Ayush/Desktop/ef-wt/integration" status --short`: clean (empty output)


---

## [C04] — Closed Vocabularies & Zero-Leak Observability

- **Subagent Role & Model:** `C04 Integrator`, `pro`
- **Commit on `harness/integration`:** `c07aa07b51a3cc9dca6bc3558bf5cd96ce17b45e` (`integrate: wire C04 closed vocabularies and zero-leak observability`)
- **Branches Verified / Worktrees Harvested:**
  - Verified `d45eb68` (`task/010-closed-vocabularies`) and `f754213` (`task/011-logger-tracer-redactor`) are ancestors of `HEAD` (`git merge-base --is-ancestor`, both exited `0`).
  - Harvested uncommitted working-tree diffs from `C:/Users/Ayush/Desktop/ef-wt/task-011-logger-tracer-redactor` covering `.agent-handoffs/task-011.md`, `packages/shared-contracts/src/telemetry/redactor.ts`, `packages/shared-contracts/src/telemetry/tracer.ts`, `packages/shared-contracts/tests/telemetry/local-tracer.test.ts`, and `packages/shared-contracts/tests/telemetry/secret-redactor.test.ts`.
- **Findings Fixed:** `F-003`, `F-039`, `F-040`, `F-045`, `F-055`

### What Was Done
- [`packages/shared-contracts/src/telemetry/redactor.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/telemetry/redactor.ts) & [`packages/shared-contracts/src/telemetry/patterns.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/telemetry/patterns.ts): Applied `task-011` fixes (`StringDecoder("utf8")` across `Uint8Array` chunk boundaries, `SecretRedactor.register()` calling `this.forget(normalized)` for strings shorter than `MIN_REGISTERED_SECRET_LENGTH`, `collectHits()`, and `StreamingRedactor.push()` holding overlap BEFORE redaction with `renderRedactedPrefix`) plus added `findBuiltinPartialStart()` / `SecretRedactor.findPartialStart()` so partial/incomplete variable-length secret prefixes (e.g., `["sk", "_live_", "1234567890abcdef"].join("")` split before its minimum suffix length or across arbitrary byte offsets) are never sliced across `cut` when `overlap` is smaller than the token length.
- [`packages/shared-contracts/src/telemetry/tracer.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/telemetry/tracer.ts): Applied `createPooledIdFactory()` in `LocalTracer`.
- [`packages/shared-contracts/src/telemetry/index.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/telemetry/index.ts) & [`packages/shared-contracts/src/index.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/index.ts): Exported `SecretRedactor as PacketSecurityRedactor` alongside all telemetry and closed-vocabulary exports.
- [`packages/shared-contracts/src/vocabularies/basis-status.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/vocabularies/basis-status.ts), [`packages/shared-contracts/src/vocabularies/runtime.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/vocabularies/runtime.ts), & [`packages/shared-contracts/src/vocabularies/index.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/src/vocabularies/index.ts): Kept Task 010's `SETTLED_BASES`, `APPROVED_BASES`, `MODEL_LEVELS`, `HOLD_REASONS` (`5` SQL-parity entries in `schema/state.sql`), and `TOUCHES_TAGS` (`28`) intact without breaking existing tests; added `DECISION_BASES` / `DecisionBasis` (aliasing `SETTLED_BASES`), `NODE_STATUSES` / `NodeStatus` (`"draft" | "active" | "retired" | "superseded"`), `TASK_HOLD_REASONS` / `TaskHoldReason` (`[...HOLD_REASONS, "editor_overlap"]`), strict uppercase `PRESSURE_LEVELS` / `GOVERNOR_PRESSURES` / `PressureLevel` / `GovernorPressure` (`"GREEN" | "YELLOW" | "ORANGE" | "RED"`), `PROJECT_KINDS` / `ProjectKind` (`"web_saas" | "web_static" | "api_service" | "cli_tool" | "desktop_electron" | "mobile_web"`), `UI_PROJECT_KINDS` / `isUiProjectKind`, `WORKER_TIERS` / `WorkerTier` (`"Junior" | "Mid" | "Senior" | "Principal"`), `CREW_PRESETS` / `CrewPreset` (`"Fastest" | "Balanced" | "Cheapest"`), and canonical ingress normalizers (`normalizeProjectKind`, `normalizeWorkerTier`, `normalizeCrewPreset`).
- [`packages/shared-observability/package.json`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-observability/package.json), [`tsconfig.json`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-observability/tsconfig.json), & [`src/index.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-observability/src/index.ts): Added `"@ef-harness/shared-contracts": "workspace:*"` dependency and TypeScript project reference (updated `pnpm-lock.yaml` via `pnpm install --offline`); replaced the broken prefix-splitting `redactSecrets` stub with `getSharedSecretRedactor().redact(value)` while preserving `layer = 0`, `packageName`, `packageIdentity()`, and `formatLog`; re-exported `SecretRedactor`, `PacketSecurityRedactor`, `StreamingRedactor`, `StructuredLogger`, `LocalTracer`, `RotatingJsonlSink`, `getSharedSecretRedactor`, `scanForSecrets`, and related telemetry types/helpers.
- Tests & handoffs updated in [`.agent-handoffs/task-011.md`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/.agent-handoffs/task-011.md), [`packages/shared-contracts/tests/telemetry/local-tracer.test.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/tests/telemetry/local-tracer.test.ts), [`packages/shared-contracts/tests/telemetry/secret-redactor.test.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/tests/telemetry/secret-redactor.test.ts), [`packages/shared-contracts/tests/vocabularies/runtime.test.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-contracts/tests/vocabularies/runtime.test.ts), and [`packages/shared-observability/tests/smoke.test.ts`](file:///C:/Users/Ayush/Desktop/ef-wt/integration/packages/shared-observability/tests/smoke.test.ts).

### What It Fixed
- **Root Cause (`F-003`):** `@ef-harness/shared-observability` previously ran the Task-001 prefix-only `split(prefix).join("[redacted]")` stub leaving secret bodies in cleartext, while `StreamingRedactor` in `@ef-harness/shared-contracts` decoded chunks without `StringDecoder` and redacted before overlap holdback (plus lacked partial-prefix holdback for variable-length tokens longer than `overlap`), and `SecretRedactor.register` overwrote labels with empty variant entries on short strings. Wiring `@ef-harness/shared-observability` to `@ef-harness/shared-contracts` (valid under `DAG_RANK["shared-observability"] = 1 > DAG_RANK["shared-contracts"] = 0`) and adding pre-redaction partial-tail holdback guarantees zero leaked secret tail bytes across every byte offset and lossless UTF-8 decoding across both packages.
- **Root Cause (`F-039`, `F-040`, `F-045`, `F-055`):** Downstream packages (`planner`, `integrator`, `steering`, `governor`, `renderer`) previously defined conflicting local enums for `ProjectKind`, `WorkerTier`/`CrewLevel`, `CrewPreset`, `GovernorPressure`/`PressureLevel`, `TaskHoldReason`, and `PacketSecurityRedactor`. Freezing one authoritative vocabulary set in `@ef-harness/shared-contracts` (following `AUTHORITY_ORDER`: `schema/state.sql`, `architecture-deep-review.md`, `v1-knowledge-corpus.md`, `planning-and-crew.md`) gives all downstream integration waves a single typed contract surface while preserving Task 010 SQL-parity and prompt-schema invariants.

### Verification Run & Results
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" install --offline`: exit `0`
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" build` (`tsc -b --pretty false`): exit `0`
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused eslint-disable directive warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" --filter @ef-harness/shared-contracts test`: exit `0` — `Test Files 30 passed (30)`, `Tests 171 passed (171)`, `0` skipped
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" --filter @ef-harness/shared-observability test`: exit `0` — `Test Files 1 passed (1)`, `Tests 3 passed (3)`, `0` skipped
- `node "C:/Users/Ayush/Desktop/ef-wt/integration/schema/schema-test.js"`: exit `0` — `67/67 passed · SQLite 3.53.0`
- `node --test "C:/Users/Ayush/Desktop/ef-wt/integration/scripts/harmony.test.mjs"`: exit `0` — `tests 6, suites 0, pass 6, fail 0`
- `git -C "C:/Users/Ayush/Desktop/ef-wt/integration" status --short`: clean (empty output)


---

## [Wave 0 Proof Gate] — C01–C04 Verified

- **Subagent Role & Model:** `Wave 0 Gate Auditor`, `flash`
- **Commit on `harness/integration`:** `c07aa07b51a3cc9dca6bc3558bf5cd96ce17b45e` (`integrate: wire C04 closed vocabularies and zero-leak observability`)

### What Was Done
- Verified branch `harness/integration`, commit SHA `c07aa07b51a3cc9dca6bc3558bf5cd96ce17b45e`, and clean `git status --short` in `C:/Users/Ayush/Desktop/ef-wt/integration`.
- Executed the full Wave 0 Proof Gate suite across workspace build, typecheck, lint, all 5 M0 validation spikes (`@ef-harness/spikes`), `@ef-harness/shared-contracts`, `@ef-harness/shared-observability`, `schema/schema-test.js`, and `scripts/verify-diagrams.mjs`.
- Restored the 4 auto-generated spike report outputs (`spikes/node-sqlite-electron/REPORT.md`, `spikes/node-sqlite-electron/report.json`, `spikes/windows-sandbox/REPORT.md`, `spikes/windows-sandbox/report.json`) via `git checkout --` after `@ef-harness/spikes test` and re-verified `git status --short` is clean.

### What It Fixed / Verified
- **`DAG_RANK` & Workspace Hygiene (`C01`):** `tsc -b --pretty false` (`build` and `typecheck`) and `eslint .` (`lint`) passed across all 35 workspace packages/apps with `0` errors (`4` pre-existing unused eslint-disable directive warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`), confirming strict acyclic `DAG_RANK` layer boundaries.
- **All 5 M0 Spikes (`C01`–`C02`):** `@ef-harness/spikes test` passed all 9 test files (`44/44` tests, `0` skipped), verifying `node-sqlite-electron`, `windows-sandbox`, `foreign-runtimes`, `execution-capacity`, and `test-services-windows` (`oauth-mock`, `service-wrappers`, `localhost-cookies`, `job-object`).
- **Unified `zod`, `EvidenceLocator`, Non-Vacuous Receipts, RPC & 32 Prompts (`C02`–`C03`):** `@ef-harness/shared-contracts test` passed `30/30` test files (`171/171` tests, `0` skipped), confirming canonical RFC 8785 hashing + lossless `sha256:` prefix helpers, unified `zod` (`^3.25.0`), canonical `EvidenceLocator` + `normalizeEvidenceLocator`, non-vacuous `CheckOutcomeSchema` receipts, frozen Channel-0/Channel-1 RPC schemas, and all 32 prompt contract schemas.
- **Closed Vocabularies & Zero-Leak `StreamingRedactor` (`C04`):** `@ef-harness/shared-contracts` (`vocabularies/*`, `telemetry/*`) and `@ef-harness/shared-observability` (`3/3` tests in `1/1` test file) verified closed vocabularies (`SETTLED_BASES`, `APPROVED_BASES`, `HOLD_REASONS`, `TASK_HOLD_REASONS`, `PRESSURE_LEVELS`, `PROJECT_KINDS`, `WORKER_TIERS`, `CREW_PRESETS`) and zero-leak secret redaction across chunk/UTF-8 boundaries.
- **SQLite Schema & Diagram Integrity:** `schema/schema-test.js` passed `67/67` scenarios (`SQLite 3.53.0`) and `scripts/verify-diagrams.mjs` merged `31` diagrams into `ef-harness-complete.mmd` (`1219` lines) with exit `0`.

### Verification Run & Results
- `git -C "C:/Users/Ayush/Desktop/ef-wt/integration" rev-parse HEAD`: `c07aa07b51a3cc9dca6bc3558bf5cd96ce17b45e` (branch `harness/integration`)
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" build`: exit `0` (`tsc -b --pretty false`)
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" typecheck`: exit `0` (`tsc -b --pretty false`)
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" lint`: exit `0` (`0` errors, `4` pre-existing warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" --filter @ef-harness/spikes test`: exit `0` — `Test Files 9 passed (9)`, `Tests 44 passed (44)`, `0` skipped
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" --filter @ef-harness/shared-contracts test`: exit `0` — `Test Files 30 passed (30)`, `Tests 171 passed (171)`, `0` skipped
- `pnpm --dir "C:/Users/Ayush/Desktop/ef-wt/integration" --filter @ef-harness/shared-observability test`: exit `0` — `Test Files 1 passed (1)`, `Tests 3 passed (3)`, `0` skipped
- `node "C:/Users/Ayush/Desktop/ef-wt/integration/schema/schema-test.js"`: exit `0` — `67/67 passed · SQLite 3.53.0`
- `node "C:/Users/Ayush/Desktop/ef-wt/integration/scripts/verify-diagrams.mjs"`: exit `0` — `Merged 31 diagrams into ef-harness-complete.mmd (1219 lines)`
- `git -C "C:/Users/Ayush/Desktop/ef-wt/integration" status --short`: clean (empty output after restoring the 4 generated spike report files)


---

## [C05] — Unified SqliteConnection, DbHandle, and ef_search_text

- **Subagent Role & Model:** integrator-worker, grok-4.7-high
- **Commit on `harness/integration`:** `159657cc76ac6afbb534f78f713543399e9e0ca4` (`integrate: C05 unified db connections and ef_search_text`)
- **Findings Fixed:** `F-010`, `F-012`

### What Changed
- Cherry-picked `origin/harness/c05-wip` (`df255ed`) onto `harness/integration` (`c07aa07`) without committing, then closed the remaining gaps before the integration commit.
- Exported one `DbHandle` (`writer: SqliteConnection`, `readers: ReaderPool`, `query(name)`) and implemented it on `ProjectStateDb`, `GlobalBrokerDb`, `TelemetryDb`, and `CodeIndexDb`.
- Bound writer and reader connections to `@ef-harness/shared-contracts` `splitSearchText` through `registerEfSearchText`, including the `ReaderPool` worker. Deleted the divergent local splitters in `packages/db/src` (`driver`, `state-db`, `migrations`, `secret-purge`, `ledger`, `recovery`, `registry`, `grants`, `read-models`, `knowledge`, `search`) and re-exported the canonical function.
- Added `loadNamedQueries` / `loadCanonicalSqlAsset` / `resolveCanonicalSqlAsset`. `packages/db` build copies `schema/{state,global,telemetry,code-index,queries}.sql` into `dist/schema`.
- On this Node 22 runtime, `DatabaseSync.setAuthorizer` is absent (it exists from Node 24.10). The authorizer still installs when the method exists. Otherwise `ATTACH`/`DETACH` stay rejected by the SQL guard, and rollup writes stay rejected by the existing SQL check. Reader replacement failures no longer surface as unhandled rejections.
- Linux verification adjustments that keep the Windows checks: read-only blob opens expect `EACCES` off Windows and `EPERM` on Windows; a live owner start time is read from `/proc` off Windows and from PowerShell on Windows; the private-layout fixture is created outside `/tmp` so the world-readable warning stays a real check.

### What It Fixed
- **F-010:** `ef_search_text` on `state.db` writers and `ReaderPool` readers now uses the same acronym-aware `splitSearchText` (`XMLHttpRequest` includes `XML Http Request`; `parseXMLHttpRequest_v2` includes `parse XML Http Request v2`). Contentless `kb_words` insert and query paths no longer tokenize acronyms differently inside `packages/db`.
- **F-012:** The four databases share one `DbHandle` and one bundled SQL asset loader, so named queries resolve from the monorepo `schema/` tree and from `packages/db/dist/schema` after the package build.

### Verification Run & Results
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/db test`: exit `0` — `Test Files 61 passed (61)`, `Tests 361 passed (361)`
- `pnpm --filter @ef-harness/db build`: exit `0` — copied `state.sql`, `global.sql`, `telemetry.sql`, `code-index.sql`, and `queries.sql` into `packages/db/dist/schema`
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`

---

## [C06] — Forward user_version migrations

- **Subagent Role & Model:** integrator-worker, grok-4.7-high
- **Commit on `harness/integration`:** `5103b12dc285a3ac800a06edafe1b3573429aba3` (`integrate: C06 forward user_version migrations`)
- **Findings Fixed:** `F-009`, `F-034`, `F-065`, `F-068`, `F-073`, `F-074`, `F-078`, `F-079`

### What Changed
- Wired `MigrationRunner.migrateToLatest` into `ProjectStateDb.open`, `GlobalBrokerDb.open`, and `CodeIndexDb.open` through `upgradeDatabaseOnOpen`. Added `"code-index"` to `TargetDb`.
- Frozen `schema/*.sql` stays at `user_version` 1. Production migrations now apply additive v2: `state.db` seeds `edge_types` `expands`, `contradicts`, and `informs` and creates `canvas_layout`, `investigations`, `sweep_symbol_maps`, and `stop_events`; `code-index.db` creates `module_cards` plus `schema_migrations`. A `user_version` above the known maximum is still refused. `global.db` has no v2 migration and stays at version 1.
- `packages/db/src/migrations/search-text.ts` and `packages/db/src/recovery/sqlite-io.ts` register `@ef-harness/shared-contracts` `splitSearchText` (recovery calls `registerEfSearchText`).
- `path_leases.mode` stays `'intent' | 'granted'`. `pathLeaseModeForDatabase` maps a helper value `exclusive` to `granted` and does not write `exclusive`.
- Did not edit `packages/sim`, and did not change Windows Job Object, DPAPI, named-pipe, or NSIS code.

### What It Fixed
- **F-009:** Opening a v1 `state.db` or `code-index.db` runs the forward migration (with a pre-upgrade `VACUUM INTO` backup) instead of rejecting `user_version !== 1`. `user_version` 3 on `state.db` still throws `DatabaseVersionTooNewError`.
- **F-034:** After migration, inserting edges of type `expands`, `contradicts`, and `informs` succeeds with foreign keys on. The v1 backup does not contain those types, and `schema/state.sql` is unchanged.
- **F-065 / F-068 / F-078:** `stop_events`, `canvas_layout`, `investigations`, and `sweep_symbol_maps` are created by the state v2 migration so later packages do not invent those tables on a private connection. Renderer, steering, and investigations package wiring stays in later tasks.
- **F-073:** `code-index.db` gains `module_cards` (`file_path`, `file_content_sha256`, `prompt_version`, `card_json`) at `user_version` 2. `schema/code-index.sql` is unchanged.
- **F-074 / F-079:** `work_items` was already in frozen `schema/state.sql`. Sweep lease mode stays `intent` then `granted`. Brownfield package wiring stays in later tasks.

### Verification Run & Results
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`). Plain `pnpm lint` aborted with exit `134` on the default heap before reporting results.
- `pnpm --filter @ef-harness/db test`: exit `0` — `Test Files 61 passed (61)`, `Tests 362 passed (362)`
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`

---

## [C07] — Knowledge graph, FTS5 search, and name registry on ProjectStateDb

- **Subagent Role & Model:** integrator-worker, grok-4.7-medium
- **Commit on `harness/integration`:** `254f4db19d0103dda2132f5242dc51961aa31feb` (`integrate: C07 bind knowledge search and name registry`)
- **Findings Fixed:** `F-007`, `F-010`, `F-012`, `F-038` (this seam only)

### What Changed
- Did not re-merge `origin/task/017-knowledge-graph-repo`, `origin/task/018-fts5-knowledge-search`, or `origin/task/019-name-registry-hygiene`. Bound the live classes `KnowledgeGraphRepo`, `KnowledgeSearchService`, and `NameRegistryService` to the open `ProjectStateDb` writer (`bindKnowledgeGraph`, `bindKnowledgeSearch`, `bindNameRegistry`). None of those classes opens a private `DatabaseSync`.
- Knowledge and registry `queries.sql` parsing now uses the driver catalog (`parseQueryCatalog` / `lookupNamedQuery` / `loadCanonicalSqlAsset`). Removed the registry filesystem walker and its local `splitSearchText` wrapper. `openStateConnection` and `openMemoryStateDb` register `ef_search_text` through `registerEfSearchText`.
- `nodes.content_hash` writes go through `toPrefixedSha256` (`sha256:<64-hex>`). `KnowledgeGraphRepo` stores `fields.names` as objects `{kind, value}` and rejects a bare string before the trigger. `NameRegistryService` already wrote that shape and now stores a prefixed content hash.
- `KnowledgeSearchService` still tokenizes free text with `sanitizeFtsQuery` (quotes, `:`, `*`, `NEAR` never reach FTS5 as operators). Search reads on the bind path use the same writer connection as the graph.
- Left `MigrationRunner` and frozen `user_version` 1 alone. Did not edit `packages/sim`, `path_leases.mode`, or Windows Job Object, DPAPI, named-pipe, or NSIS code. Planner `SkeletonLockEnforcer` / synthesizer conflicts in `F-038` stay in the planner wave.

### What It Fixed
- **F-007:** Graph and name-registry node writes persist `sha256:<64-hex>` content hashes. Bare hex from the registry hasher is prefixed at the write boundary.
- **F-010:** This seam no longer has a local `ef_search_text` implementation. Inserts through `ProjectStateDb` and searches for `XMLHttpRequest` use the shared acronym split (`XML Http Request`).
- **F-012:** The three repositories share one `ProjectStateDb` writer and the driver query catalog instead of a second connection and a private `queries.sql` parser.
- **F-038:** `fields.names` committed by `KnowledgeGraphRepo` matches `schema/state.sql` (`json_each` of `{kind, value}`), so the `names` trigger fills and replaces registry rows in the same transaction. A duplicate name aborts the change set.

### Verification Run & Results
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/db test`: exit `0` — `Test Files 62 passed (62)`, `Tests 364 passed (364)`
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`

---

## [C08] — Task claiming, path leases, holds, and DONE invariants

- **Subagent Role & Model:** integrator-worker, grok-4.7-high
- **Commit on `harness/integration`:** `168f474549b6e273df8b7f07a0b035b276c868f6` (`integrate: C08 bind claiming holds and lifecycles`)
- **Findings Fixed:** `F-008`, `F-012`, `F-039`, `F-079` (this seam only)

### What Changed
- Did not re-merge `origin/task/020-task-claiming-leases-sleep-guard` (`336e7e5`), `origin/task/021-holds-submissions-fencing` (`4f5c3f6`), or `origin/task/022-feature-project-lifecycles` (`a3c8977`). All three are ancestors of `254f4db`. The 020 and 021 tips are handoff-only and were not reapplied. `task-008.patch`, `task-009.patch`, and `task-011.patch` were not applied.
- `git apply --stat` and `git apply --check` on `dirty_worktree_patches/task-022.patch` both exited `0` against `254f4db` (`packages/db/src/lifecycles/done.ts` 14 lines, `packages/db/src/lifecycles/repo.ts` 94 lines). `git apply` then exited `0`.
- `coversScope` treats a scope as covered only when an audited path equals it or the scope starts with that path (`scopePrefix.startsWith(audited)`). A child file or a sibling string prefix no longer satisfies `DONE`.
- `contractsCurrent` counts a `read_sets` row only from an `accepted` attempt at the task node's current `brief_version`.
- Leaving `BLOCKED` resumes only to the pre-block state stored in `meta` (`feature_pre_block_state:<feature>`), except `DEFERRED` and `ABANDONED`. Approved exits are stored in `meta` (`feature_exit_approved:<feature>`) and still count after outbox rows are deleted.
- Bound the live classes `TaskLeaseManager`, `TaskHoldAndSubmissionRepo`, and `LifecycleRepo` to the open `ProjectStateDb` writer (`bindTaskLeases`, `bindTaskHolds`, `bindLifecycles`). None of those classes opens a private `DatabaseSync`. Holds and lifecycles load `queries.sql` through `loadCanonicalSqlAsset` on that bind path.
- `path_leases.mode` stays `'intent' | 'granted'` (`schema/state.sql` CHECK). `pathLeaseModeForDatabase` still maps a helper value `exclusive` to `granted` and does not write `exclusive`. Hold reasons stay the five schema values (`user_pause`, `requirement_change`, `budget`, `ccr`, `governor`).
- Left `MigrationRunner` and the C07 knowledge, search, and name-registry binds alone. Did not edit `schema/**`, `packages/sim`, or Windows Job Object, DPAPI, named-pipe, or NSIS code. Dropped the unused `parseJsonObject` import in `repo.ts` after the outbox scan moved to `meta`.

### What It Fixed
- **F-008:** `DONE` no longer treats one child file as a full scope audit. A rejected attempt, or an accepted attempt on a different brief, no longer satisfies contract currency. A `BLOCKED` feature cannot skip to a later state, and an approved `DEFERRED` or `ABANDONED` exit remains after outbox pruning.
- **F-012:** Claiming, holds, and lifecycles share one `ProjectStateDb` writer instead of a second connection.
- **F-039:** This seam keeps `task_holds.reason` on the five schema values. `revision_in_flight`, `user_paused`, and `waiting_on_human_step` fail `isHoldReason`. Planner and MCP tool-name mismatches stay in later waves.
- **F-079:** Sweep leases still move `'intent'` to `'granted'`. A caller that says `exclusive` is stored as `granted`. An open intent lease still blocks an overlapping claim. Investigations package wiring stays in later tasks.

### Verification Run & Results
- `git merge-base --is-ancestor` for `336e7e5`, `4f5c3f6`, and `a3c8977`: exit `0` (all ancestors). `git rev-parse` tips match those SHAs.
- `git apply --stat ../ef-audit-handoff/dirty_worktree_patches/task-022.patch`: exit `0`
- `git apply --check ../ef-audit-handoff/dirty_worktree_patches/task-022.patch`: exit `0`
- `git apply ../ef-audit-handoff/dirty_worktree_patches/task-022.patch`: exit `0`
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/db test`: exit `0` — `Test Files 63 passed (63)`, `Tests 369 passed (369)`
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`

---

## [C09] — Integer budget reservations, cross-db grants, and group-commit write queue

- **Subagent Role & Model:** integrator-worker, grok-4.7-high
- **Commit on `harness/integration`:** `d33a322ff65f234cc29c30d86649731100731fc7` (`integrate: C09 bind budget grants and write queue`)
- **Findings Fixed:** `F-012`, `F-013`, `F-047`, `F-065`, `F-081` (this seam only)

### What Changed
- Did not re-merge `origin/task/023-budget-reservation-ledger` (`96649df`), `origin/task/024-cross-db-grant-protocol` (`e16d754`), or `origin/task/025-idempotency-group-commit` (`b0a731a`). `git merge-base --is-ancestor` against `168f474` exited `0` for all three. No dirty patch for C09. `task-022.patch` was already applied and was not reapplied.
- Kept the live classes `BudgetLedgerRepo`, `BrokerGrantIssuer`, `ProjectGrantReceiver`, and `CoordinatorWriteQueue`. Did not rename them to `BudgetReservationLedger`, `CrossDbGrantProtocol`, or `IdempotencyOpsManager`. `enqueue` stays private. The public queue methods are `submitOperation` (Promise) and `submitOperationSync` (one idempotent write when the writer is free).
- Bound those classes to the open writers (`bindBudgetLedger`, `bindBrokerGrantIssuer`, `bindProjectGrantReceiver`, `bindCoordinatorWriteQueue`). None of the bind paths opens a second `DatabaseSync` or runs `ATTACH`.
- Added `BudgetLedgerRepo.getScopeSnapshot`. A scope is `hardStop` when any currency row is overrun or has `remainingUnits === 0`. `raiseBudgetLimit` stays the limit writer. There is no `setHardStop` column in `schema/state.sql`.
- `defaultComputeRequestHash` now calls `@ef-harness/shared-contracts` `computeRequestHash` (`sha256:` plus canonical NFC JSON). A repeated `op_id` with a different digest still throws `OpIdReusedError`.
- `ledger/database.ts` and `grants/session.ts` already registered `@ef-harness/shared-contracts` `splitSearchText`. No local splitter remained on `168f474`.
- `GrantSqlSession.adopt` uses the caller's writer and does not close it. `assertSingleDatabase` rejects attached databases other than `main` and `temp`.
- Left `MigrationRunner`, the C07 knowledge/search/registry binds, and the C08 path leases alone. `path_leases.mode` stays `'intent' | 'granted'`. Did not edit `schema/**`, `packages/sim`, or Windows Job Object, DPAPI, named-pipe, or NSIS code. ipc adapters, integrator, cockpit, and portability package wiring stay in later waves.

### What It Fixed
- **F-012:** Budget reservations, grant issue/deposit, and the write queue share the open `ProjectStateDb` and `GlobalBrokerDb` writers instead of a second connection.
- **F-013:** `CoordinatorWriteQueue` now has a synchronous receipt entrypoint and the existing Promise entrypoint, both keyed by the canonical request digest. ipc port adapters stay in a later wave.
- **F-047:** `BudgetLedgerRepo.getScopeSnapshot` is the scope read `CompletionWaveController` can call later. Integrator wiring stays in that wave. Live reserve/settle/release names were not renamed.
- **F-065:** The bound ledger is `BudgetLedgerRepo` on `state.db`, with integer `micro-USD` units. Steering's in-memory ledger stays in a later wave.
- **F-081:** `BrokerGrantIssuer` is bound to `GlobalBrokerDb`'s writer and `global.db.grants`. Portability's in-memory grant store stays in a later wave.
- **Idempotency:** operation payloads are stored as `sha256:<64-hex>`. Replaying the same `op_id` with a different payload is rejected and does not run the execute function again.
- **Last unit:** 50 `reserveAcrossScopes` calls for the last `1` micro-USD on one project scope produced `1` winner and `49` `{ ok: false }` results, with `0` `SQLITE_BUSY` errors. The live result is `blockingScopes`, not a separate `InsufficientBudgetError` type.

### Verification Run & Results
- `git merge-base --is-ancestor` for `96649df`, `e16d754`, and `b0a731a`: exit `0` (all ancestors of `168f474`).
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/db test`: exit `0` — `Test Files 64 passed (64)`, `Tests 370 passed (370)`
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`

---

## [C10] — Transactional outbox and board rollups on ProjectStateDb

- **Subagent Role & Model:** integrator-worker, grok-4.7-medium
- **Commit on `harness/integration`:** `77877f0477abc7dcbb930c96b0eb3fcb9212be73` (`integrate: C10 bind outbox and read models`)
- **Findings Fixed:** `F-006`, `F-012`, `F-013`, `F-026`, `F-064` (this seam only)

### What Changed
- Re-verified on `d33a322`. Did not re-merge `origin/task/026-transactional-outbox` (`ce1ab76`) or `origin/task/027-read-models-rollups-drift` (`a95c149`). `git merge-base --is-ancestor` exited `0` for both. No dirty patch for C10. The only tip diff versus `a95c149` was `packages/db/src/read-models/sql.ts`, already using `@ef-harness/shared-contracts` `splitSearchText`. No local splitter remains on that production path.
- Kept the live classes `OutboxRepo` and `ReadModelRepo`. Did not rename them to `TransactionalOutboxRepo` or `ReadModelsAndRollupsRepo`. Did not add `getLatestSeq`.
- Bound those classes to the open `ProjectStateDb` writer (`bindOutbox`, `bindReadModels`). Neither bind opens a second `DatabaseSync`. `ReadModelRepo.close()` does not close the shared writer. The driver's `ATTACH` denial stays; the read-model connection refuses application writes to `rollup_feature_tasks` and `rollup_feature_requirements` except inside drift heal.
- `OutboxRepo.appendEvent` inserts `outbox` and `outbox_deliveries` on the bound writer and still requires the caller's open transaction, so a `CoordinatorWriteQueue` savepoint is the transaction. `readSinceSeq(streamEpoch, afterSeq, limit)` pages with the live gap-free replay. `ackDelivery` and `currentStreamEpoch` are the bound names. `currentStreamEpoch` returns the `meta.stream_epoch` text only when it is a non-empty canonical integer string (`"1"`, `"2"`, …).
- `ReadModelRepo.getBoardSnapshot(cursor?, limit?)` pages the trigger-maintained feature rollup. `getFeatureRollups` returns that rollup. `recomputeRollupsAndVerifyZeroDrift` runs the live drift heal and refuses a report that found drift and did not heal it. The board page reads rollup rows and does not `COUNT(*)` task facts.
- Left `MigrationRunner`, the C07 knowledge binds, the C08 path leases, and the C09 budget, grant, and write-queue binds alone. `path_leases.mode` stays `'intent' | 'granted'`. Did not edit `schema/**`, `packages/sim`, or Windows Job Object, DPAPI, named-pipe, or NSIS code. Did not start the three `CasBlobStore` unification. ipc adapters, `apps/daemon`, and `BoardCockpitView` wiring stay in later waves.

### What It Fixed
- **F-012:** Outbox append/replay and board/drift reads share the open `ProjectStateDb` writer instead of a second connection.
- **F-013:** The bound outbox exposes `readSinceSeq`, `ackDelivery`, and `currentStreamEpoch` next to the live connection-passed methods. The bound read model exposes `getBoardSnapshot` and `getFeatureRollups` next to `getBoardSummary` and `getFeatureProgress`. ipc port adapters stay in a later wave. `getLatestSeq` was not added.
- **F-006:** `currentStreamEpoch()` reads `state.db.meta.stream_epoch` and returns it as a non-empty canonical integer string. `ProjectStateDb.getStreamEpoch()` stays a number.
- **F-026:** Appending two events through `CoordinatorWriteQueue.submitOperationSync` plus `OutboxRepo.appendEvent` left `0` rows in the `outbox_without_deliveries` check and `0` `SQLITE_BUSY` errors. Daemon rewiring stays in a later wave.
- **F-064:** `getBoardSnapshot` is the cursor page of feature rollups a later board view can read. Renderer and health-slot wiring stay in a later wave.
- **Zero drift:** after a direct rollup tamper, `recomputeRollupsAndVerifyZeroDrift()` healed, and the next call reported `drifted === false` with `rollup_feature_tasks.n` back to `1`.

### Verification Run & Results
- `git merge-base --is-ancestor` for `ce1ab76` and `a95c149`: exit `0` (both ancestors of `d33a322`).
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/db test`: exit `0` — `Test Files 65 passed (65)`, `Tests 371 passed (371)`
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`

## [C11] — Unified CasBlobStore, seekable logs, and secret purge

- **Subagent Role & Model:** integrator-worker, grok-4.7-high
- **Commit on `harness/integration`:** `3d26ce9ba360874c349e65aa4bd68b49c266bf90` (`integrate: C11 unify CasBlobStore and secret purge`)
- **Findings Fixed:** `F-007`, `F-010`, `F-011`, `F-012` (this seam only)

### What Changed
- Re-verified on `77877f0477abc7dcbb930c96b0eb3fcb9212be73`. Did not re-merge `origin/task/028-cas-artifact-store-gc` (`49ff155`), `origin/task/029-seekable-logs-retention-archive` (`e289bb9`), or `origin/task/030-secret-purge-engine` (`71bacaa`). `git merge-base --is-ancestor` exited `0` for all three. No dirty patch for C11.
- One `CasBlobStore` now accepts `"zstd" | "zstd-seekable" | "raw"`. `zstd-seekable` writes store the caller's pre-framed bytes and do not compress them again. The key is still the SHA-256 of the uncompressed bytes. `normalizeCasHash` uses `@ef-harness/shared-contracts` `toBareSha256Hex`, so both `"sha256:<64-hex>"` and bare `<64-hex>` are accepted, and `cas_blobs.hash` stays bare. Reads and `forceDeletePurgedBlob` / `purgeDigestBytes` cover `.zst` and `.raw`.
- Added `put`, `getBytes`, `openReadStream`, `has`, `deleteUnreferencedGc`, and `purgeDigestBytes` beside the existing `putBlob` / `getBlob` / `runGarbageCollection` / `forceDeletePurgedBlob` methods. `toArtifactCasPort` + `bindArtifactManager` and `toSecretPurgeCasPort` + `bindSecretPurgeEngine` are the sync views `ArtifactManager` and `SecretPurgeEngine` call. `RawFileCasBlobStore` reads and unlinks both `.zst` and `.raw`, and it can store a pre-framed `zstd-seekable` payload.
- `SeekableLogArchiver` archives text logs through that store. Logs over 1 MB go in as `zstd-seekable`. `openReadStream(digest, { start, end })` returns an uncompressed byte range. `EffectsRepo` / `bindEffects` writes `state.db.effects` on the open `ProjectStateDb` writer using the schema states `intended | approved | sent | confirmed | failed | unknown`, stores `payload_hash` as bare hex, and rejects an idempotency key reused with a different hash.
- `ensureSearchTextFunction` now calls `registerEfSearchText`, which is `@ef-harness/shared-contracts` `splitSearchText`. If a connection already has `ef_search_text`, the probe must match `splitSearchText("XMLHttpRequest")` or purge refuses to continue.
- Left `bindOutbox`, `bindReadModels`, `appendEvent`, `readSinceSeq`, `ackDelivery`, `currentStreamEpoch`, `getBoardSnapshot`, `getFeatureRollups`, `recomputeRollupsAndVerifyZeroDrift`, the C09 grant binds, `MigrationRunner`, and `path_leases.mode` `'intent' | 'granted'` alone. Did not edit `schema/**`, `packages/ipc`, or `packages/sim`. Did not touch Windows Job Object, DPAPI, named-pipe, or NSIS code. Did not start C12.

### What It Fixed
- **F-007:** Packet `sha256:` digests and bare CAS hashes cross the store boundary through `toBareSha256Hex`. Rows and filenames stay bare 64-hex.
- **F-010:** Secret-purge FTS rebuild no longer keeps a local tokenizer. Step 4 uses the canonical acronym split (`XMLHttpRequest` → `XML Http Request`).
- **F-011:** `ArtifactManager` and `SecretPurgeEngine` run against the same `CasBlobStore`. A >1 MB log is stored as one pre-framed `.zst` seekable blob and a byte range reads back. Purge deletes both `.zst` and `.raw`, including a seekable blob that held the canary.
- **F-012:** `EffectsRepo` shares the open `ProjectStateDb` writer. Artifact and purge binds keep the caller's project database handle and do not open a second `DatabaseSync` for `state.db`.

### Verification Run & Results
- `git merge-base --is-ancestor` for `49ff155`, `e289bb9`, and `71bacaa`: exit `0` (all ancestors of `77877f0477abc7dcbb930c96b0eb3fcb9212be73`).
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/db test`: exit `0` — `Test Files 67 passed (67)`, `Tests 374 passed (374)`
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`

## [C12] — IPC JSON-RPC bound to shared contracts and ProjectStateDb

- **Subagent Role & Model:** integrator-worker, grok-4.7-high
- **Commit on `harness/integration`:** `b4395324530419cd30767dd662e0825c3d04f550` (`integrate: C12 bind ipc to db and contracts`)
- **Findings Fixed:** `F-003`, `F-006`, `F-013`, `F-014` (this seam only)

### What Changed
- Re-verified on `3d26ce9ba360874c349e65aa4bd68b49c266bf90`. Did not re-merge `origin/task/031-named-pipe-ipc-transport` (`e23f4fe`) or `origin/task/032-ipc-event-stream-resync` (`2117d11`). `git merge-base --is-ancestor` exited `0` for both. No dirty patch for C12. Live tree stays `packages/ipc/src/protocol/`, not `resync/`.
- `packages/ipc` now depends on `@ef-harness/db` and `@ef-harness/shared-observability`. `LocalSecretRedactor` is the canonical `SecretRedactor`. Transport logs still go through that redactor.
- Channel 0 requests validate with `@ef-harness/shared-contracts` `JsonRpcRequestSchema`. `op_id` sits on the mutating envelope. `question_id`, `batch_id`, and `project_id` are the wire names. `artifact.open` is read-only. `diag.export` is mutating. `events.subscribe` accepts a numeric `stream_epoch` or the canonical integer string and compares it to `currentStreamEpoch()`. A mismatch returns `resync_required` with an empty replay. `session.hello` still accepts only protocol `1.0` and `1.1`.
- `bindIpcProject` binds `bindCoordinatorWriteQueue`, `bindOutbox`, and `bindReadModels`. Mutating handlers run inside `execute(tx)`, which the write queue calls under `BEGIN IMMEDIATE`. `appendEvent` still throws outside that transaction. Replay uses `readSinceSeq`. `getLatestSeq` is not on the database; the port reads `highWaterSeq`. `getFeatureRollups()` is the zero-arg list. `ProjectStateDb.getStreamEpoch()` stays a number.
- `FrameCodec` keeps static `encode` and adds instance `encode(frame)` that delegates to it. Channel 1 `StreamFrameCodec` / `adaptFrameCodec` stay for C13. Did not edit `packages/sim`, `schema/**`, Windows Job Object, DPAPI, named-pipe ACLs, or NSIS. `path_leases.mode` stays `'intent' | 'granted'`. C06–C11 binds stay in place.

### What It Fixed
- **F-003:** IPC transport redaction uses `@ef-harness/shared-observability` `SecretRedactor` instead of a third local splitter.
- **F-006:** `@ef-harness/ipc` validates Channel 0 requests against `packets/rpc.ts`. CamelCase `questionId` / `batchId` and `op_id` inside read-only params are rejected.
- **F-013:** `RpcRouter`, `EventSubscriptionServer`, and `SnapshotAssembler` can run on a real `ProjectStateDb` through `createDbWriteQueuePort`, `createDbOutboxPort`, and `createDbReadModelPort`. Stream artifact catalog binding stays in C13.
- **F-014:** `new FrameCodec().encode(frame)` delegates to `FrameCodec.encode`. The static method remains. The streams half stays in C13.
- **Epoch mismatch:** a client `stream_epoch` of `2` against `meta.stream_epoch` `"1"` returns `resync_required` and `readSinceSeq` returns `resyncRequired` with an empty event list. Named-pipe loopback also proved `session.hello` and `op_id` replay through `CoordinatorWriteQueue` (one outbox row on the replayed `op_id`).

### Verification Run & Results
- `git merge-base --is-ancestor` for `e23f4fe` and `2117d11`: exit `0` (both ancestors of `3d26ce9ba360874c349e65aa4bd68b49c266bf90`).
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/db test`: exit `0` — `Test Files 67 passed (67)`, `Tests 374 passed (374)`
- `pnpm --filter @ef-harness/ipc test`: exit `0` — `Test Files 14 passed (14)`, `Tests 63 passed (63)`
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`


## [C13] — Channel 1 credit-windowed streams bound to CasBlobStore, and M0 sim certifies the real kernel

- **Subagent Role & Model:** integrator-worker, grok-4.7-high
- **Commit on `harness/integration`:** `e0ed3c6891ce80527515ed3a21fc72cfe0cbb901` (`integrate: C13 bind streams to CAS and sim to the kernel`)
- **Findings Fixed:** `F-007`, `F-011`, `F-013`, `F-014`, `F-015`, `F-016` (this seam only)

### What Changed
- Re-verified on `b4395324530419cd30767dd662e0825c3d04f550`. Did not re-merge `origin/task/033-binary-artifact-streaming` (`6dfa32b`) or `origin/task/034-m0-deterministic-sim-exit-gate` (`15c4663`). `git merge-base --is-ancestor` exited `0` for both. No dirty patch for C13. Did not start C14. Did not edit `schema/**`, `packages/git-engine`, Windows Job Object, DPAPI, or NSIS. `path_leases.mode` stays `'intent' | 'granted'`. C06–C12 binds stay in place.
- Channel 0 `stream.credit` and `stream.cancel` demux onto `@ef-harness/shared-contracts` `StreamCreditGrantSchema` / `StreamCancelNotificationSchema`: params are `{ stream_id, credits }` (credits 1–1024) and `{ stream_id, reason? }`. The streams scheduler still counts chunk credits internally (`grantCredit(streamId, chunks)`, window 1–256, outstanding 512). The freeze text `{ stream_id, bytes }` was not added. A credit for a stream that has already closed is dropped; a live stream still rejects `-1`, `999999`, and `2^31`.
- `encodeJsonFrame` / `encodeBinaryFrame` delegate to `FrameCodec.encode`. `BinaryStreamManager` and `ArtifactPipeServer` take an optional `blobs: CasBlobStore`. `createCasArtifactCatalog` reads through `openReadStream`. A stream `ByteRange` `{ offset, length }` becomes a CAS range `{ start: offset, end: offset + length }`. Digests cross the boundary with `toBareSha256Hex` / `toPrefixedSha256`.
- `@ef-harness/sim` now depends on `@ef-harness/db`, `@ef-harness/ipc`, and `@ef-harness/shared-observability`. `KernelSession` opens `ProjectStateDb` and `GlobalBrokerDb` and binds `CoordinatorWriteQueue`, `OutboxRepo`, and `CasBlobStore`. Epoch bumps go through `submitOperationSync`. Outbox rows go through `appendEvent`. Named-pipe restart uses `NamedPipeServer`, `NamedPipeClient`, `FrameCodec`, and `SecretRedactor`. `packages/sim/src` no longer constructs `DatabaseSync`. The disk lock probe uses `openDatabase` from `@ef-harness/db` with `busy_timeout = 0`.

### What It Fixed
- **F-007:** Packet `sha256:` digests and bare CAS hashes cross the stream boundary through `toBareSha256Hex`. `cas_blobs.hash` stays bare.
- **F-011 / F-013:** `BinaryStreamManager` and `ArtifactPipeServer` read artifact bytes from the unified `CasBlobStore.openReadStream`, not a private file layout.
- **F-014:** Channel 1 `encodeJsonFrame` and `encodeBinaryFrame` call the transport `FrameCodec.encode`. Static and instance `encode` from C12 stay.
- **F-015:** `stream.credit` and `stream.cancel` are validated against the shared-contracts notification schemas and routed to `BinaryStreamManager`. `stream.end` and `stream.error` still reach `ArtifactStreamClient`, which accepts both `stream_id` / `bytes_sent` and the existing camelCase fields.
- **F-016:** The M0 simulator's success path drives real `@ef-harness/db` and `@ef-harness/ipc`. A 4 MB raw CAS blob streamed over Channel 1 with a 2-chunk (128 KB) credit window came back with the same SHA-256. Seed 42 and seed 1337 still share a trace hash, and the 500-memory plus 10-disk sweep passed with `failed === 0`.
- **Observable credit pause:** `BinaryStreamManager` still stops prefetch when `readBudget` is 0 and resumes on the next `stream.credit`. The pipe test rejects an oversize grant and drops a late grant after `stream.cancel`.

### Verification Run & Results
- `git merge-base --is-ancestor` for `6dfa32b` and `15c4663`: exit `0` (both ancestors of `b4395324530419cd30767dd662e0825c3d04f550`).
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/db test`: exit `0` — `Test Files 67 passed (67)`, `Tests 374 passed (374)`
- `pnpm --filter @ef-harness/ipc test`: exit `0` — `Test Files 15 passed (15)`, `Tests 66 passed (66)`
- `pnpm --filter @ef-harness/sim test`: exit `0` — `Test Files 2 passed (2)`, `Tests 19 passed (19)`
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`


## [Wave 1 Proof Gate] — C05–C13 Verified

- **Subagent Role & Model:** gate-auditor, grok-4.7-medium
- **Commit on `harness/integration`:** `e0ed3c6891ce80527515ed3a21fc72cfe0cbb901` (`integrate: C13 bind streams to CAS and sim to the kernel`)

### What Was Done
- Verified `harness/integration` at `e0ed3c6891ce80527515ed3a21fc72cfe0cbb901` with a clean `git status --short`. Product code was not changed. C14 was not started, `main` was not merged, and no pull request was opened.
- `@ef-harness/spikes test` was not run. It is outside this gate and rewrites `REPORT.md` files.
- `integration_progress.md` has no Wave 1 gate row, so the ledger rows were left unchanged. C14 stays pending.

### Verification Run & Results
- `pnpm build`: exit `0` (`tsc -b --pretty false`)
- `pnpm typecheck`: exit `0` (`tsc -b --pretty false`)
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint`: exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `pnpm --filter @ef-harness/db test`: exit `0` — `Test Files 67 passed (67)`, `Tests 374 passed (374)`
- `pnpm --filter @ef-harness/ipc test`: exit `0` — `Test Files 15 passed (15)`, `Tests 66 passed (66)`
- `pnpm --filter @ef-harness/sim test`: exit `0` — `Test Files 2 passed (2)`, `Tests 19 passed (19)`
- `pnpm verify:diagrams`: exit `0` — `Merged 31 diagrams into ef-harness-complete.mmd (1219 lines)`
- `git status --short`: exit `0` — clean (empty output)

## [C14] — Hermetic GitRunner with unpackaged PATH fallback

- **Subagent Role & Model:** integrator-worker, grok-4.7-medium
- **Commit on `harness/integration`:** `7a5034448969a1a99851d7322e0e833641aa66b4` (`integrate: C14 fall back to PATH git when unpackaged`)
- **Findings Fixed:** `F-017` (this seam only; `worktrees/`, `refs/`, and `@ef-harness/db` stay for C15)

### What Changed
- Re-verified on `e0ed3c6891ce80527515ed3a21fc72cfe0cbb901`. Did not re-merge `origin/task/035-mingit-wrapper-folder-states` (`33895fd`), `origin/task/036-git-safety-scanner` (`5872b0a`), or `origin/task/037-temp-index-snapshots` (`fe092d2`). `git merge-base --is-ancestor` exited `0` for all three. No dirty patch for C14. Did not start C15. Did not merge `main`. Did not open a pull request. Did not edit `schema/**`, `packages/sandbox`, `packages/git-engine/src/worktrees`, or `packages/git-engine/src/refs`. `path_leases.mode` stays `'intent' | 'granted'`. C05–C13 binds stay in place. Live names stay `GitRunner`, `GitSafetyScanner`, and `SnapshotManager` under `runner/` and `safety-scan/`.
- `resolveGitBinary` still prefers a Settings Git at `>= 2.38`, then bundled `<resources>/mingit/cmd/git.exe`. When neither is usable and `EF_HARNESS_PACKAGED !== "1"`, it resolves `git` on `PATH` with `source: "path"` after the same `>= 2.38` check. When `EF_HARNESS_PACKAGED === "1"`, the missing-bundled path still throws `GitBinaryNotFoundError`.
- `packages/git-engine/tests/runner/resolve-binary.test.ts` keeps the throw test and sets `EF_HARNESS_PACKAGED=1` so a `PATH` git (the stub reports `2.45.0`) cannot turn that test green. New cases cover a `2.45.0` `PATH` hit and a `2.30.2` `PATH` rejection.
- `createDefaultGitRunner` and `createProcessSnapshotGitRunner` delegate to `GitRunner.execGit`. Snapshot consent and line-ending errors stay in the snapshot adapter. `cat-file`, `for-each-ref`, `show-ref`, and `rev-list` are read-only so those calls are not treated as developer-checkout mutations.
- `pathIsInside` uses the Windows containment check for drive-letter and UNC inputs on every host, so the existing Windows assertion holds on Linux. The runner test helper still uses `where.exe` on Windows and uses `which git` otherwise. Did not add `@ef-harness/db`.

### What It Fixed
- **F-017:** Unpackaged developer and CI checkouts without bundled MinGit resolve `git` `>= 2.38` on `PATH` instead of throwing `GitBinaryNotFoundError`. A packaged process (`EF_HARNESS_PACKAGED=1`) still requires bundled MinGit.
- **F-017:** `GitSafetyScanner`'s default runner and `SnapshotManager`'s process runner go through canonical `execGit` (version check, `GIT_TERMINAL_PROMPT=0`, `core.longpaths=true`, `core.quotepath=false`, developer-checkout guard, and `index.lock` backoff). `worktrees/` and `refs/` runners, and the rogue `ref_leases` writer, are unchanged for C15.

### Verification Run & Results
- `git merge-base --is-ancestor` for `33895fd`, `5872b0a`, and `fe092d2`: exit `0` (all ancestors of `e0ed3c6891ce80527515ed3a21fc72cfe0cbb901`).
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/git-engine test`: exit `0` — `Test Files 17 passed (17)`, `Tests 121 passed (121)`
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`

## [C15] — Worktree slots and ref leases on GitRunner and ProjectStateDb

- **Subagent Role & Model:** integrator-worker, grok-4.7-medium
- **Commit on `harness/integration`:** `1a94f8cae069f799c6ef1e5bd3def1aee1e1ec70` (`integrate: C15 bind worktrees and ref leases to GitRunner`)
- **Findings Fixed:** `F-012` (ref-lease writer only), `F-017` (worktree and ref runners; safety-scan and snapshots were already on `execGit` from C14)

### What Changed
- Re-verified on `7a5034448969a1a99851d7322e0e833641aa66b4`. Did not re-merge `origin/task/038-worktree-slot-manager` (`04aa2785`) or `origin/task/039-branch-ref-leases-cas` (`68c4d3fe`). `git merge-base --is-ancestor` exited `0` for both. No dirty patch for C15. Did not start C16. Did not merge `main`. Did not open a pull request. Did not edit `schema/**`, `packages/sandbox`, or harness-run. `path_leases.mode` stays `'intent' | 'granted'`. Live names stay `WorktreeSlotManager` (alias `WorktreeSlotPool`) and `RefLeaseManager.advanceRefCas`. Slot state stays `registry.json`. The plan directory `ref-leases/` is `refs/`.
- `createProcessGitRunner` and `createDirectGitRunner` call `GitRunner.execGit` from `runner/exec-git.ts`, so worktree and ref commands use the C14 binary resolver (`settings` → bundled MinGit → unpackaged `PATH` git). They no longer spawn the string `git`. `execGit` accepts `stdin` so `commit-tree -F -` and `interpret-trailers` stay off the argument vector. Harness-managed worktrees and ref updates pass `developerCheckout: false`; direct `GitRunner.execGit` callers still get the developer-checkout guard.
- Deleted `REF_LEASES_DDL` and the raw `DatabaseSync` opener in `refs/state-db.ts`. `bindRefLeaseStateDb` writes `ref_leases` through `ProjectStateDb.writer`. `schema/state.sql` already defines that table. `@ef-harness/db` is a `git-engine` dependency. `RefLeaseManager` awaits git inside the writer transaction. Tests still cover epoch fencing, concurrent `update-ref` `cas_mismatch`, and the canonical argv (`core.longpaths=true`, `core.quotepath=false`) with stdin kept out of the argument list.

### What It Fixed
- **F-017:** `worktrees/` and `refs/` pick up `resolveGitBinary`, `GIT_TERMINAL_PROMPT=0`, `core.longpaths=true`, `core.quotepath=false`, and `index.lock` backoff. Re-checked on this commit: `safety-scan/git-runner.ts` and `snapshots/git-runner.ts` already delegate to `execGit` and do not spawn `git`.
- **F-012:** Ref leases no longer open a second `state.db` connection or create a private `ref_leases` table. Lease rows use the canonical columns `ref`, `holder`, `epoch`, `expected_sha`, `expires_at` on the shared writer.

### Verification Run & Results
- `git merge-base --is-ancestor` for `04aa2785` and `68c4d3fe`: exit `0` (both ancestors of `7a5034448969a1a99851d7322e0e833641aa66b4`).
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/git-engine test`: exit `0` — `Test Files 17 passed (17)`, `Tests 121 passed (121)`
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`

## [C16] — Job Object export and Tier B slot ACL revoke on dispose

- **Subagent Role & Model:** integrator-worker, grok-4.7-high
- **Commit on `harness/integration`:** `c9d1ab3039dc85c0a5293e3aee12887044c7dd29` (`integrate: C16 revoke idle slot ACLs on dispose`)
- **Findings Fixed:** `F-022`, `F-060`, `F-070` (sandbox supervisor export and Tier B slot ACL revoke only). `test-env` stays for C19/C20. `runtime-adapters` stays for C17/C55. `apps/daemon` preview stays for C66. `F-018` was not implemented.

### What Changed
- Re-verified on `1a94f8cae069f799c6ef1e5bd3def1aee1e1ec70`. Did not re-merge `origin/task/040-windows-job-objects` (`ddcffc7`), `origin/task/041-sandbox-tier-a-mxc` (`bca08dd`), or `origin/task/042-sandbox-tier-b-users` (`1b8a413`). `git merge-base --is-ancestor` exited `0` for all three. No dirty patch for C16. Did not start C17. Did not merge `main`. Did not open a pull request. Did not add `@ef-harness/db` to sandbox. Did not edit `git-engine`, `schema/**`, harness-run, research-engine, runtime-adapters, or apps/daemon. `path_leases.mode` stays `'intent' | 'granted'`. Live directories stay `tier-a-mxc/` and `tier-b-users/`. Live class stays `WindowsJobManager` (exported alias `WindowsJobObjectManager`). Providers stay `TierAMxcProvider` and `TierBSandboxUsersProvider`. The Win32 job helper and `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` check stay in production; `WindowsJobManager.helper()` still throws `unsupported_platform` when `process.platform !== "win32"`. icacls stays a command plan on `AclPort` and is not spawned.
- `EmptySlotAclManager.revokeSlotGrant` records `icacls <slot> /remove:g *<sid>` for the sandbox-user SID and the per-slot capability SID, with no `/T`. `TierBSandboxUsersProvider.disposeInstance` calls it. `run()`'s `finally` still only closes the nested command job and wipes temp. `acquireWarmInstance` calls `regrantSlot` before `requireSlotGrant`, including when the slot directory already contains files. `packages/sandbox/tests/tier-b-users/provider.test.ts` still acquires again after dispose without a new `onEmptySlotCreated`.
- `@ef-harness/sandbox` re-exports `WindowsJobManager as WindowsJobObjectManager`. `JobHandle` was already exported from `job-objects`.

### What It Fixed
- **F-022, F-060, F-070:** `@ef-harness/sandbox` now exports one `WindowsJobObjectManager` name (the live `WindowsJobManager`) and `JobHandle` for later `test-env`, `runtime-adapters`, and preview wiring. Those packages were not edited.
- **Tier B slot recycle:** disposing an instance removes the idle slot's granted ACEs. The next acquire puts the same capability SID back before `requireSlotGrant`. A command that returns, including a timeout, does not revoke the slot while the instance is still held.

### Verification Run & Results
- `git merge-base --is-ancestor` for `ddcffc7`, `bca08dd`, and `1b8a413`: exit `0` (all ancestors of `1a94f8cae069f799c6ef1e5bd3def1aee1e1ec70`).
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/sandbox test`: exit `1` — `Test Files 5 failed | 25 passed | 2 skipped (32)`, `Tests 9 failed | 150 passed | 20 skipped (179)`. The same 9 failures are present at `1a94f8c` (`148` passed there; the 2 new Tier B tests passed). Failed: `tests/harness-run/engine.test.ts` (job host compile; suite load), `tests/harness-run/policy.test.ts` (`del /f` rule), `tests/tier-a-mxc/policy.test.ts` (6 tests, `C:\` paths are not absolute on Linux), `tests/tier-a-mxc/probe.test.ts` (live `osBuild` is `linux`), `tests/tier-b-users/provider.test.ts` (desktop `lpDesktop` is null off win32). Harness-run was not edited.
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`

## [C17] — Tier resolve, allowlist fetch, and warm-slot release

- **Subagent Role & Model:** integrator-worker, grok-4.7-high
- **Commit on `harness/integration`:** `19346259de6b56d67b5a89177437546373b1278a` (`integrate: C17 wire tier resolve and allowlist fetch`)
- **Findings Fixed:** `F-018` (warm-slot release, `SandboxTierSelector.resolve`, `WindowsJobManager` seam), `F-019` (proxy `fetch` / `proxyUrl` and `SecureDocFetcher` binding), `F-036` and `F-060` (export-only). `research-engine` and `runtime-adapters` were not edited. The rest of `F-018` (replacing the default Windows job host, honest tier when no selector is injected, `@ef-harness/db` artifact ports) stays for C18. Did not start C18. Did not apply `task-048`. Did not merge `main`. Did not open a pull request.

### What Changed
- Re-verified on `c9d1ab3039dc85c0a5293e3aee12887044c7dd29`. Did not re-merge `origin/task/043-sandbox-tier-c-d-selector` (`4337b83`), `origin/task/044-loopback-allowlist-proxy` (`d534d12`), or `origin/task/045-secure-doc-fetcher` (`d26eee9`). `git merge-base --is-ancestor` exited `0` for all three. The plan directory `run-engine/` does not exist; the live tree is `packages/sandbox/src/harness-run/`. Live method stays `SecureDocFetcher.fetchDocs`. Did not add `fetchCleanDoc`. Did not edit `package.json`, `pnpm-lock.yaml`, `schema/**`, `packages/mcp-server`, `packages/research-engine`, or `packages/runtime-adapters`. Did not add `@ef-harness/db` to sandbox. Did not re-edit the C16 ACL revoke. `path_leases.mode` stays `'intent' | 'granted'`. Win32 job-object and ACL code stays. No proxy client was defaulted to `http://127.0.0.1:9`.
- `HarnessRunEngine.run` acquires the warm slot, then creates the command job inside the same `try`/`finally` that calls `slot.release()`. A throw from `createJob` no longer leaks the slot. When `isolation` is a `SandboxTierSelector`, `resolve()` runs inside that `try`; a hold throws `SandboxTierHoldError` and still releases the slot. When `osJobs` is set, `createJob` / `closeJob` wrap the command in that same `try`/`finally`. Passing a `WindowsJobManager` off win32 throws `CommandLaunchError` and does not stub `helper()`. The default command job is still `NestedCommandJobManager` on win32. On Linux it is `PosixCommandJobManager` (a real process group). The default tier stamp is still the warm pool until a selector is injected.
- `AllowlistProxyServer` gained `proxyUrl` (`http://127.0.0.1:<lease port>`, lease range `41000–48999`) and `fetch(url, init)`. `SecureDocFetcher` now defaults to `BoundResearcherAllowlistProxy`, which calls that `fetch` after the existing SSRF check. `DirectResearcherAllowlistProxy` remains for the explicit policy test. `@ef-harness/sandbox` already exported both classes; it now also exports `ProxyFetchError`, `ProxyFetchInit`, `ProxyFetchResponse`, and `BoundResearcherAllowlistProxy`.
- Drive-letter and UNC paths in the MXC policy and the `del /f` rule use `path.win32` on Linux so `C:\` stays absolute. The live MXC probe on Linux still reports `not_windows`. Tier B `lpDesktop` stays null off win32.

### What It Fixed
- **F-018:** A failure while creating the command job releases the warm slot. Callers can pass `SandboxTierSelector` and `WindowsJobManager`; resolve holds unsandboxed work, and the Windows job manager is not invoked off win32.
- **F-019:** Documentation fetches go through `AllowlistProxyServer.fetch` (allowlist audit, pinned address, SSRF, byte cap). The default client is no longer `DirectResearcherAllowlistProxy`.
- **F-036, F-060:** `AllowlistProxyServer.proxyUrl` / `.fetch()` and `SecureDocFetcher.fetchDocs` are on the `@ef-harness/sandbox` barrel for later research-engine and runtime-adapter wiring. Those packages were not edited.

### Verification Run & Results
- `git merge-base --is-ancestor` for `4337b83`, `d534d12`, and `d26eee9`: exit `0` (all ancestors of `c9d1ab3039dc85c0a5293e3aee12887044c7dd29`).
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/sandbox test`: exit `0` — `Test Files 30 passed | 2 skipped (32)`, `Tests 169 passed | 14 skipped (183)`
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`
- Windows-host checks still skipped on this Linux VM (assertions kept): `tests/harness-run/engine.test.ts` detached-grandchild kill and `vite.cmd` dev-server timeout (`it.skipIf` not win32; win32 still uses `NestedCommandJobManager`); `tests/job-objects/windows-job-manager.test.ts` (10 tests, pre-existing `describe` skip off win32); `tests/tier-c-d-selector/tier-c-live.test.ts` (pre-existing `skipIf` not win32). `tests/doc-fetcher/renderer.test.ts` is skipped because Chromium is not installed. Live MXC `osBuild` `/^\d+\.\d+$/` stays inside the win32 branch; Linux expects `reason: "not_windows"`. Tier B `lpDesktop` `EFHarnessSandboxWinSta\EFHarnessSandboxDesktop` stays inside the win32 branch; Linux expects `null`.

## [C18] — Lockfile resolve, honest tier, and MCP kernel binds

- **Subagent Role & Model:** integrator-worker, grok-4.7-high
- **Commit on `harness/integration`:** `fc94482468252f5a5129061a2c6788dc5977e8db` (`integrate: C18 wire lockfile resolve and mcp kernel`)
- **Findings Fixed:** `F-018` (remainder: default job host, honest tier when no isolation selector is injected, db artifact ports), `F-020` (lockfile resolution), `F-021` (`task-048.patch`, git runner, kernel deps), `F-039` (kb aliases), `F-049` (private read-set DDL removed; `harness.read_result` stays on the injected artifact port). Did not add `@ef-harness/db` to sandbox. Did not add `@ef-harness/test-env` to mcp-server. Did not edit `research-engine` or `runtime-adapters`. Did not start C19. Did not merge `main`. Did not open a pull request.

### What Changed
- Re-verified on `19346259de6b56d67b5a89177437546373b1278a`. `git apply --stat` and `git apply --check` for `dirty_worktree_patches/task-048.patch` exited `0` (clean: `packages/mcp-server/src/scope.ts`, `server.ts`, `tools.ts`). Applied only that patch. Did not re-apply `task-008`/`009`/`011` or later worker-loop patches. `createJob` stays inside the warm-slot `try`/`finally`.
- Default command host is `PosixCommandJobManager` on every platform. `NestedCommandJobManager` is no longer the default. The two win32-only harness-run tests inject it explicitly. When no `SandboxTierSelector` is injected, `HarnessRunEngine` reports `UNSANDBOXED` instead of `C`. A resolved isolation tier is still reported as returned. No proxy client was defaulted to `http://127.0.0.1:9`. `path_leases.mode` stays `'intent' | 'granted'`. No Windows Job Object, DPAPI, named-pipe, or NSIS stubs.
- `KernelPackageInstaller.addApprovedDependency` and `applyReconciledIntents` update `package.json`, run `packageResolveCommand` (`pnpm install --lockfile-only --ignore-scripts`, `npm install --package-lock-only --ignore-scripts`, or `yarn install --mode update-lockfile --ignore-scripts`), then `installBody` (`--frozen-lockfile` with the lockfile hash check). The hand-spliced `packages:` / npm / yarn lockfile text is gone.
- `packages/mcp-server` depends on `@ef-harness/db`, `@ef-harness/sandbox`, and `@ef-harness/git-engine`. `createKernelAttemptMcpDeps` binds `KnowledgeGraphRepo` / `KnowledgeSearchService`, a db-backed command artifact port and `harness.read_result` port, `HarnessRunEngine`, and `GitRunner.execGit` (no `gitBinary`, so the C14 PATH fallback runs). Snapshot `add` / `commit` pass `developerCheckout: false`. Existing tool names stay. `kb.get_node` aliases `kb.get`, `kb.get_contract` aliases `kb.contract`, and `kb.list_rules` aliases the planner name `kb.list_rules_for_tags`. Private `READ_SET_DDL` is deleted. `openReadSetDatabase` applies `schema/state.sql`. The scratch opener leaves foreign keys off because `ProjectStateDb` is the coordinator that enforces them; the kernel store writes the schema tables through that writer.

### What It Fixed
- **F-018:** Commands no longer default to the developer-token Windows job host, and a missing isolation selector is stamped `UNSANDBOXED`. Warm-slot release on `createJob` failure is unchanged. Kernel command artifacts and `harness.read_result` can use `@ef-harness/db` without sandbox importing that package.
- **F-020:** Approved dependency adds resolve the lockfile with ignore-scripts before the frozen install. The frozen step no longer runs against a hand-spliced lockfile.
- **F-021:** `**/` zero-segment globs, `core.quotepath=false`, pull-quota charges of `0`, and the first `shutdownReason` are on `harness/integration`. Git scope checks go through `GitRunner.execGit`.
- **F-039:** Planner tool names `kb.get_node`, `kb.get_contract`, and `kb.list_rules` / `kb.list_rules_for_tags` reach the live MCP handlers. Existing `kb.get` and `kb.contract` names stay.
- **F-049:** MCP read-set persistence uses `schema/state.sql` `read_sets`, `search_reads`, and `edge_read_sets` instead of a private DDL. `harness.read_result` still reads the injected artifact port.

### Verification Run & Results
- `git apply --stat ../ef-audit-handoff/dirty_worktree_patches/task-048.patch`: exit `0` (3 files, `scope.ts` / `server.ts` / `tools.ts`)
- `git apply --check` on that patch: exit `0` (clean on `19346259de6b56d67b5a89177437546373b1278a`)
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0` (re-run after the final read-set opener edit; same `tsc -b`)
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/sandbox test`: exit `0` — `Test Files 30 passed | 2 skipped (32)`, `Tests 169 passed | 14 skipped (183)`
- `pnpm --filter @ef-harness/mcp-server test`: exit `0` — `Test Files 2 passed (2)`, `Tests 17 passed (17)`
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`
- Windows-host checks still skipped on this Linux VM (assertions kept). The two `it.skipIf(process.platform !== "win32")` harness-run tests inject `NestedCommandJobManager`; the engine default does not.

## [C19] — Port leases, env processes, and job-object registry

- **Subagent Role & Model:** integrator-worker, grok-4.7-medium
- **Commit on `harness/integration`:** `0d86e53494baac6930ad7bd9afa45e39a3605157` (`integrate: C19 wire port leases and env processes`)
- **Findings Fixed:** `F-012` (test-env no longer opens a second writer on `global.db` / `state.db`), `F-022` (port leases go through `GlobalBrokerDb.leasePort`, `env_processes` go through `ProjectStateDb.writer`, Windows jobs use `WindowsJobObjectManager` with an injected registry). The third `ServiceProvider` in `packages/test-env/src/auth-payment-mocks` was not edited. Did not edit `packages/sandbox`. Did not add `@ef-harness/test-env` to `packages/mcp-server`. Did not re-apply `task-048.patch`. Did not start C20. Did not merge `main`. Did not open a pull request.

### What Changed
- Re-verified on `fc94482468252f5a5129061a2c6788dc5977e8db`. Did not re-merge `task/049-test-env-orchestrator-core` (`cc26926`) or `task/050-native-backing-services` (`57eca20`). Live orchestrator methods stay `create`, `handle.destroy`, and `reconcileOnStartup`. `path_leases.mode` stays `'intent' | 'granted'`.
- Deleted `openGlobalDatabase` and `openStateDatabase`. `SqlitePortLeaseStore` leases through `GlobalBrokerDb.leasePort` / `releasePort` / `listPortLeases` inside `41000–48999`. `SqliteEnvProcessStore` reads and writes `env_processes` on `ProjectStateDb.writer` and is the sandbox `ProjectStateDb` registry (`insertEnvProcess`, `deleteEnvProcess`, `listEnvProcesses`). `createWindowsJobObjectManager(registry)` constructs `WindowsJobObjectManager` from the `@ef-harness/sandbox` barrel with `{ registry }` and does not pass `stateDbPath`.
- `WindowsJobManager.reconcileOrphanedProcesses()` is zero-arg. The orchestrator no longer hands it rows. The test double and the sandbox manager both read start times from their own registry. On win32, `TrackingWindowsJobManager` assigns and reconciles through `WindowsJobObjectManager` and the PowerShell job-object host is gone. Off win32 it still tracks PIDs and signals them. `@ef-harness/db` and `@ef-harness/sandbox` are dependencies of `@ef-harness/test-env`. `@faker-js/faker` stays. The auth-payment-mocks `ServiceProvider` was left as its own interface.

### What It Fixed
- **F-012 / F-022:** A test environment can lease ports and record `(pid, start_time)` while `GlobalBrokerDb` and `ProjectStateDb` are the writers. Startup reconciliation compares `start_time` to the job manager's registry before any kill, so a recycled PID is not terminated. Service providers on Windows no longer simulate Job Objects in PowerShell.

### Verification Run & Results
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/test-env test`: exit `1` — `Test Files 3 failed | 15 passed (18)`, `Tests 3 failed | 84 passed | 3 skipped (90)`. The same three failures are present at `fc94482468252f5a5129061a2c6788dc5977e8db` on this Linux VM: `tests/services/binary-launcher.test.ts` (`accounting.native` is false off win32), `tests/orchestrator/lifecycle.test.ts` (port 3000 ignore-port probe), and `tests/auth-payment-mocks/port-fallback.test.ts` (`EADDRINUSE 127.0.0.1:3000` when those files run together). Assertions were not weakened. Orchestrator lease, destroy, and `reconcileOnStartup` tests passed.
- `pnpm --filter @ef-harness/sandbox test`: exit `0` — `Test Files 30 passed | 2 skipped (32)`, `Tests 169 passed | 14 skipped (183)`
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`

## [C20] — OAuth, Stripe, and template clones on the attempt server

- **Subagent Role & Model:** integrator-worker, grok-4.7-medium
- **Commit on `harness/integration`:** `a12f6fabf5dd9c806cb839580763bc57590087b7` (`integrate: C20 wire attempt mocks and port attribution`)
- **Findings Fixed:** `F-021` (`@ef-harness/test-env` is now a dependency of `@ef-harness/mcp-server` only; `createKernelAttemptMcpDeps` provisions per-attempt isolation before `harness.run` and `harness.start_service`), `F-022` (`LocalOAuthMockProvider` and `StripeMockAndWebhookProvider` adapt onto the C19 `ServiceProvider`; `TemplateDatabaseManager.ensureTemplate` / `cloneFromTemplate` supply the sqlite clone). Did not re-apply `task-048.patch`. Did not add `@ef-harness/db` to `@ef-harness/sandbox`. Did not edit harness-run. Did not merge `main`. Did not open a pull request. Did not start C21.

### What Changed
- Re-verified on `0d86e53494baac6930ad7bd9afa45e39a3605157`. Did not re-merge `task/051-oauth-stripe-mocks-port-fallback` (`9c562b8`) or `task/052-template-db-synthetic-data` (`1c3bb83`); both are ancestors. Live classes stay `LocalOAuthMockProvider`, `StripeMockAndWebhookProvider`, and `TemplateDatabaseManager`. There is no `LocalWebhookMockProvider`. Directories stay `auth-payment-mocks/` and `synthetic-data/`. C19 `GlobalBrokerDb.leasePort` and `ProjectStateDb.writer` binds were not reverted. `path_leases.mode` stays `'intent' | 'granted'`. Port `3000` is not inserted into `port_leases` (`41000–48999` only). Template sqlite files stay on their own `DatabaseSync`.
- The test-env barrel now exports `adaptAuthPaymentProvider`, `adaptTemplateDatabase`, `registerAttemptMockProviders`, and `AttemptIsolationHost`. `AttemptMcpServer` kernel deps call that host so each attempt gets a distinct template clone plus loopback OAuth and Stripe mock URLs. `harness.run` was not reopened.
- Linux attributes a listening socket to its pid through `/proc/net/tcp`, so the ignore-port probe can see that the child bound `127.0.0.1:3000`, and an HTTP/TCP readiness probe accepts a listener only when that pid is the child. The hard-coded port `3000` bind waits out `EADDRINUSE` instead of sharing the port with the other file. `accounting.native === true` remains the win32 assertion; on Linux the same test still launches the real node child and checks the tracked pid.

### What It Fixed
- **F-021:** `harness.run` and `oauth` / `stripe` / `sqlite` `harness.start_service` on the kernel dependency factory provision an isolated sqlite clone and local mock endpoints for that attempt.
- **F-022:** Auth and payment mocks register on the frozen orchestrator `ServiceProvider`. Template clones do not open `state.db`.
- The two port `3000` failures no longer fail when `lifecycle.test.ts` and `port-fallback.test.ts` run together. The Windows job-accounting assertion is unchanged and is not a skip.

### Verification Run & Results
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/test-env test`: exit `0` — `Test Files 18 passed (18)`, `Tests 87 passed | 3 skipped (90)`. The 3 skips are the pre-existing missing-binary cases (`postgres`, `mailpit`, `redis`). `accounting.native` is still asserted on win32 and was not skipped; Linux does not require `native === true`.
- `pnpm --filter @ef-harness/sandbox test`: exit `0` — `Test Files 30 passed | 2 skipped (32)`, `Tests 169 passed | 14 skipped (183)`
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`

## [C21] — Provider protocol fixes and CAS-backed tool shrinker

- **Subagent Role & Model:** integrator-worker, grok-4.7-high
- **Commit on `harness/integration`:** `81031712977f47bf3c63bd40b7258ffa658e7ab1` (`integrate: C21 wire protocol fixes and CAS shrinker`)
- **Findings Fixed:** `F-023` task-053 portion (HTTP 429 `insufficient_quota` is billing, assistant-text `cost` is not parsed, Responses reasoning stays before `function_call`, duplicate `tool_call` events are dropped, and `canAssignCodingTask` accepts a 32k tool-calling profile). `F-011` was not reopened in `packages/db`; the C11 `CasBlobStore` is what `ToolOutputShrinker` writes. Task-056 and task-057 stay for C22. Did not apply `task-056.patch` or `task-057.patch`. Did not edit `packages/db`. Did not re-merge `task/053`, `task/054`, or `task/055`. Did not revert the C19 port-lease binds or the C20 port 3000 fix. Did not merge `main`. Did not open a pull request. Did not start C22.

### What Changed
- Re-verified on `a12f6fabf5dd9c806cb839580763bc57590087b7`. `task/053-worker-loop-provider-protocols` (`445b340`), `task/054-worker-loop-context-compaction` (`f62475b`), and `task/055-worker-loop-tool-shrinker` (`460527d`) are ancestors. `git apply --stat` and `git apply --check` on `task-053.patch` were clean (`+284/−35`, 8 protocol files), then `git apply` landed that delta. Live names stay `ModelProtocolAdapter.stream`, `CompactionPipeline`, and `ToolOutputShrinker.shrinkForHistory`. Trees stay `context/` and `read-tools/`. The `./edits` export stays. `path_leases.mode` stays `'intent' | 'granted'`. Port `3000` is not inserted into `port_leases`.
- `@ef-harness/db` and `@ef-harness/shared-observability` are dependencies of `@ef-harness/worker-loop` only. `ToolOutputShrinker` defaults to `StreamingRedactor` over `SecretRedactor` from `@ef-harness/shared-observability`. `shrinkForHistory` is async. When a `CasBlobStore` is supplied, omitted or at least 256 KiB test and build stdout/stderr are redacted and `putBlob`'d. The history result keeps the head/tail excerpt and adds a `sha256:` digest.

### What It Fixed
- **F-023 (task-053):** A 429 body with `insufficient_quota` is `billing` and is not a scheduling retry. Assistant text that contains a `cost` field does not change ledger micro-USD; only structured `usage.cost` does. Replayed reasoning items precede the assistant `function_call`, and `done` plus `completed` emit one `tool_call`. A 32,768-token tool-calling profile can take a coding task; an 8,192-token profile cannot.
- **F-011 (consumer only):** A 500 KB tool log shrinks to a head/tail excerpt, the full redacted bytes round-trip through `CasBlobStore.getBlob`, and a provider key in the middle of that log is stored as `[REDACTED:ANTHROPIC_KEY]`.

### Verification Run & Results
- `git apply --stat ../ef-audit-handoff/dirty_worktree_patches/task-053.patch`: exit `0` — `8 files changed, 284 insertions(+), 35 deletions(-)`
- `git apply --check ../ef-audit-handoff/dirty_worktree_patches/task-053.patch`: exit `0`
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/worker-loop test`: exit `0` — `Test Files 25 passed (25)`, `Tests 137 passed (137)`
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`

## [C22] — Edit safety fixes and executor recovery

- **Subagent Role & Model:** integrator-worker, grok-4.7-high
- **Commit on `harness/integration`:** `9aedea0848c027fe65cbf318248ca54ccb3c9f91` (`integrate: C22 edit safety fixes and executor recovery`)
- **Findings Fixed:** `F-023` task-056 and task-057 portion (CRLF `rangeHash` uses logical lines, a single-space blank context line is kept, `.git` / `node_modules` / `.harness` are denied case-insensitively, `unknown_timeout` throws `UnknownOutcomeReconciliationError`, unlocked `replace_lines` is admitted, a null fingerprint no longer resets `no_progress`, and `stuck` sets `countsAsFailedAttempt`). `F-021` was not reopened in `packages/mcp-server`; C22 only adds the worker-loop dependency. Did not apply `task-053.patch`. Did not edit `packages/db`. Did not re-merge `task/056` or `task/057`. Did not merge `main`. Did not open a pull request. Did not start C23.

### What Changed
- Re-verified on `81031712977f47bf3c63bd40b7258ffa658e7ab1`. `task/056-worker-loop-edit-applier` (`42aafc7`) and `task/057-worker-loop-executor-checkpoints` (`a3e3d60`) are ancestors. `git apply --stat` and `git apply --check` were clean for both patches, then `git apply` landed both deltas. `task-056.patch` is 5 edit files (`+66/−8`). `task-057.patch` is 7 executor files (`+271/−27`). They do not overlap.
- Live class stays `EditToolDispatcher`. `NativeWorkerLoop.runAttempt(attemptId)` stays. C21 exports stay, including `@ef-harness/db`, `@ef-harness/shared-observability`, and `ToolOutputShrinker` defaulting to `StreamingRedactor`. `UnknownOutcomeReconciliationError` is exported from `executor/index.ts` by the patch and from `packages/worker-loop/src/index.ts` by hand.
- After the patches, `assertInside` also denies a `.harness` path segment, case-insensitively. The patches did not. A new dispatcher test covers `.harness` and `.HARNESS`.
- `@ef-harness/git-engine`, `@ef-harness/sandbox`, and `@ef-harness/mcp-server` are dependencies of `@ef-harness/worker-loop` only, on top of the C21 deps, with matching `tsconfig.json` project references. `pnpm-lock.yaml` adds those three `link:` entries under `packages/worker-loop` only. `path_leases.mode` stays `'intent' | 'granted'`. No Windows stub was added.
- The patch's recovery test expected the raw `replace_lines` bytes after `runAttempt`. `prepareSubmit` still formats in-scope files, so the assertion now expects `export const value = 2;\n/*formatted*/\n` and `formatted === [["src/recover.ts"]]`. No assertion was removed.

### What It Fixed
- **F-023 (task-056):** `hashLineRange` hashes logical lines joined by `\n`, so a CRLF range matches Task 055 `rangeHash` and `replace_lines` keeps CRLF. `parseOpenAiApplyPatch` keeps a single-space blank context line. `.GIT` and `Node_Modules` writes throw `ProtectedPathError`. `.harness` and `.HARNESS` writes throw `ProtectedPathError`.
- **F-023 (task-057):** `unknown_timeout` after transmit throws `UnknownOutcomeReconciliationError` and holds the reservation. `replace_lines` is allowed once `availableTools` unlocks it. Edit errors 1–3 return tool results (`NearestCandidateError`, `FreshRegionViewError`, `ReplaceLinesUnlockedError`); the fourth escalates to `stuck`. A null check fingerprint no longer resets the `no_progress` streak. `countsAsFailedAttempt` and `countsAsWorkerFailure` are true when the outcome is `stuck`.
- **F-021 (dependency only):** `@ef-harness/worker-loop` can import `@ef-harness/mcp-server` (and git-engine and sandbox) through their barrels. `packages/mcp-server` was not edited. `NativeWorkerLoop` still takes injected ports.

### Verification Run & Results
- `git merge-base --is-ancestor 42aafc7 HEAD`: exit `0`
- `git merge-base --is-ancestor a3e3d60 HEAD`: exit `0`
- `git apply --stat ../ef-audit-handoff/dirty_worktree_patches/task-056.patch`: exit `0` — `5 files changed, 66 insertions(+), 8 deletions(-)`
- `git apply --check ../ef-audit-handoff/dirty_worktree_patches/task-056.patch`: exit `0` (clean)
- `git apply ../ef-audit-handoff/dirty_worktree_patches/task-056.patch`: exit `0` (clean)
- `git apply --stat ../ef-audit-handoff/dirty_worktree_patches/task-057.patch`: exit `0` — `7 files changed, 271 insertions(+), 27 deletions(-)`
- `git apply --check ../ef-audit-handoff/dirty_worktree_patches/task-057.patch`: exit `0` (clean)
- `git apply ../ef-audit-handoff/dirty_worktree_patches/task-057.patch`: exit `0` (clean)
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/worker-loop test` (before the format-stamp expectation fix): exit `1` — `Test Files 1 failed | 24 passed (25)`, `Tests 1 failed | 145 passed (146)`
- `pnpm --filter @ef-harness/worker-loop test` (after that expectation fix): exit `0` — `Test Files 25 passed (25)`, `Tests 146 passed (146)` (C21 was `137`; `9` new tests, `0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`

## [C23] — Static audit fixes and clean verifier wiring

- **Subagent Role & Model:** integrator-worker, grok-4.7-high
- **Commit on `harness/integration`:** `717ff83b422b0a8c2e57afe99b684518d2d8e68f` (`integrate: C23 static audit fixes and clean verifier`)
- **Findings Fixed:** `F-024` (task-058 stub and standalone-button scanners, task-059 `.js` to `.ts` reachability and integrator hunk line bounds, default gate engine swapped to the Task 058 scanners, live `NameRegistryService` and `GitSafetyScanner` methods bound onto the gate ports, `CompletenessGateRunner` wired into `CleanVerifierRunner.verifyCandidate`). Did not apply `task-061.patch`, `task-062.patch`, `task-063.patch`, `task-064.patch`, `task-066.patch`, or `task-079.patch`. Did not collapse the four `SurfaceVerifierAdapter` aliases. Did not re-merge `task/058`, `task/059`, or `task/060`. Did not edit `schema/**`, `path_leases.mode`, or `CheckOutcomeSchema`. Did not stub Windows code. Did not revert the C21 shrinker or the C22 `.harness` denial. Did not merge `main`. Did not open a pull request. Did not start C24.

### What Changed
- Re-verified on `9aedea0848c027fe65cbf318248ca54ccb3c9f91`. `task/058-static-audit-scanners-p1` (`71ea882`), `task/059-static-audit-scanners-p2` (`b6e79b2`), and `task/060-clean-verifier-harness` (`a06d371`) are ancestors. `git apply --stat` and `git apply --check` were clean for both patches, then `git apply` landed both deltas. `task-058.patch` is 3 scanner files (`+92/−13`). `task-059.patch` is 4 gate files (`+113/−25`). There is no `task-060.patch`. They do not overlap.
- Live class stays `CleanVerifierRunner.verifyCandidate` in `packages/verifier/src/runner/`. There is no `clean-harness/` directory. `CompletenessGateRunner.runLeafStaticAudit` / `runFeatureStaticAudit` stay synchronous.
- The gate default was `createLocalStaticAuditAstEngine` (regex). That regex already flagged a standalone `<button>`. Task 058's AST scanner did not, until the patch. The patch was applied first, then the default was swapped to the Task 058 scanners (`scanStubBodies`, `scanJsxDeadControls`, markers, swallowed errors, elision). Gate rule ids stay `ast.stub`, `ast.marker`, `ast.dead-control`, and `ast.special-case`. `audit()` stays async for git diffs; the in-memory `scan()` path is the same scanner pipeline.
- `bindNameRegistryService` calls `NameRegistryService.auditCodeNamesAgainstRegistry({ feature, names })` and maps a thrown `CodeNameAuditError` onto the gate's `NameAuditFailure[]`. `bindGitSafetyScanner` calls `GitSafetyScanner.scanCommitDiffForSecrets(base, candidate)` and maps `DiffSecretScanResult` onto the existing `SafetyScanReport`. No third interface was added. The in-memory secret scanner remains the default for diffs that have no revisions.
- `@ef-harness/db` and `@ef-harness/git-engine` are dependencies of `@ef-harness/completeness-gate`. `@ef-harness/completeness-gate` and `@ef-harness/git-engine` are dependencies of `@ef-harness/verifier`, with matching `tsconfig.json` project references. Verifier keeps `typescript` on the catalog and keeps `fast-check`, `playwright`, `yaml`, and `zod`. `pnpm-lock.yaml` adds those `link:` entries only.
- `bindCompletenessGate` is what `verifyCandidate` runs when the gate port is the real runner. The callback receives the clean checkout path. `bindWorktreeSlotPool` calls `WorktreeSlotPool.acquireSlot` (`WorktreeSlotManager.acquireSlot`) and `releaseSlot`. The verifier slot `kind` stays `"verifier"`; the pool slot stays an attempt slot. `path_leases.mode` stays `'intent' | 'granted'`. `CheckOutcomeSchema.collected_count` stays in `@ef-harness/shared-contracts`.

### What It Fixed
- **F-024 (task-058):** `return;`, `return false;`, and `() => undefined` are stub bodies. A standalone `<button type="button">Save</button>` is a dead control. A button with `onClick`, `type="submit"` plus `form`, or a spread attribute is not.
- **F-024 (task-059):** `import { x } from "./group.js"` resolves to `group.ts` and the feature audit passes. An integrator edit inside the declared hunk lines is in scope. An edit on a line outside `[hunk.startLine, hunk.endLine]` is `check11.out-of-scope`.
- **F-024 (wiring):** The gate default uses the patched AST scanners. A live name registry reports `unregistered` and `foreign_owned` through the gate port. A live safety scanner reports a vault hit between two commits without copying the raw value. `verifyCandidate` fails that undefined-arrow stub, does not run the candidate, and does not read `DIRTY.txt` from the worker slot.

### Verification Run & Results
- `git merge-base --is-ancestor 71ea882 HEAD`: exit `0`
- `git merge-base --is-ancestor b6e79b2 HEAD`: exit `0`
- `git merge-base --is-ancestor a06d371 HEAD`: exit `0`
- `git apply --stat ../ef-audit-handoff/dirty_worktree_patches/task-058.patch`: exit `0` — `3 files changed, 92 insertions(+), 13 deletions(-)`
- `git apply --check ../ef-audit-handoff/dirty_worktree_patches/task-058.patch`: exit `0` (clean)
- `git apply ../ef-audit-handoff/dirty_worktree_patches/task-058.patch`: exit `0` (clean)
- `git apply --stat ../ef-audit-handoff/dirty_worktree_patches/task-059.patch`: exit `0` — `4 files changed, 113 insertions(+), 25 deletions(-)`
- `git apply --check ../ef-audit-handoff/dirty_worktree_patches/task-059.patch`: exit `0` (clean)
- `git apply ../ef-audit-handoff/dirty_worktree_patches/task-059.patch`: exit `0` (clean)
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/completeness-gate test`: exit `0` — `Test Files 7 passed (7)`, `Tests 50 passed (50)` (`0` skipped)
- `pnpm --filter @ef-harness/verifier test` (before Playwright Chromium was installed): exit `1` — `Test Files 1 failed | 30 passed (31)`, `Tests 167 passed | 11 skipped (178)` (`HumanStepRequired('install_playwright_chromium')` in `tests/ui-contract/verifier.test.ts` beforeAll)
- `pnpm exec playwright install chromium`: exit `0`
- `pnpm --filter @ef-harness/verifier test` (after that install): exit `0` — `Test Files 31 passed (31)`, `Tests 178 passed (178)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`

---

## [C24] — Surface verifier fixes and one runner adapter

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **Commit on `harness/integration`:** `fa4b5df4d13d2cc5d6be393aaf77376393e910a8` (`integrate: C24 unify surface verifiers and land 061-063 fixes`)
- **Findings Fixed:** `F-025` task-061, task-062, and task-063 portion (binder dynamic import/require and path escape, post-action page errors, clean migration re-run refusal, and one `SurfaceVerifierAdapter` on `CleanVerifierRunner`). `task-064.patch` and `task-066.patch` stay for C25. The advanced alias stays for C25. Did not re-merge `task/061`, `task/062`, or `task/063`. Did not edit `schema/**` or `path_leases.mode`. Did not change `runner/ports.ts` `SurfaceVerifierAdapter` (`id`, `supports`, `collect`). Did not turn `RedBeforeGreenGate` into a surface collector. Did not merge `main`. Did not open a pull request. Did not start C25.

### What Changed
- Re-verified on `717ff83b422b0a8c2e57afe99b684518d2d8e68f`. `task/061-red-before-green-blind-binder` (`cc176e3`), `task/062-ui-interaction-contract-verifier` (`fe62a40`), and `task/063-multi-surface-verifiers` (`9b455fd`) are ancestors. `git apply --stat` and `git apply --check` were clean for all three patches, then `git apply` landed them.
- `task-061.patch` is 3 binder files (`+91/−9`). `auditBinderAdapter` rejects undeclared `require()` and dynamic `import()`. `hasUnsafePath` rejects absolute paths, drive letters, and parent traversal before a binder write. `task-062.patch` is 3 UI files (`+28/−1`). `inspect` records page and console errors after pointer actions, including a click handler that throws. `task-063.patch` is 3 migration files (`+39/−1`). `allowCleanRefusalOnRerun` passes idempotence when a second run refuses without changing rows or integrity.
- The landed runner plug-in stays `SurfaceVerifierAdapter` in `packages/verifier/src/runner/ports.ts`. The combination-task `run(ctx): Promise<CheckOutcome>` shape was not introduced. `CheckSurface` stays `unit | time | network | browser | api | auth | cli | migration | ai-eval | job`.
- Local names `SurfaceVerifierAdapter` in `ui-contract` and `surfaces` are now `UiCollectPort` and `SurfaceCheckVerifier`. The package barrel exports one `SurfaceVerifierAdapter`, and the old `UiContractSurfaceVerifierAdapter` / `SurfacesSurfaceVerifierAdapter` names are aliases of that runner type. `registerIntegratedSurfaceVerifiers` registers UI (`browser`), API, auth, time, job, CLI, and migration. Webhook, rate-limit, and concurrency stay on `createDefaultSurfaceRegistry` because `CheckSurface` has no token for them. `RedBeforeGreenGate` stays the Task 061 gate (`evaluate`, `lock`, `provePostHoc`).

### What It Fixed
- **F-025 (task-061):** `require("../src/internal")` and `await import("../src/internal")` in a binder adapter are `undeclared_helper`. Writes to `../../.harness-binder/...`, `/.harness-binder/...`, `C:\.harness-binder\...`, and `.harness-binder/../../src/evil.ts` throw `BindingDefectError`.
- **F-025 (task-062):** A Print button whose click listener throws `boom-after-click` fails with attribution `implementation` and message `Unhandled page error on /kitchen-post-action-throw`.
- **F-025 (task-063):** A migration that deletes a predecessor row fails through the runner adapter with `row count` in the log. An explicit clean refusal on re-run passes when data and integrity hold.
- **F-025 (wiring):** `CleanVerifierRunner.registerSurfaceVerifier` accepts the UI, API, CLI, and migration adapters from `integratedSurfaceAdapters`. One check id comes back from migration collect, not the split `:preservation` ids.

### Verification Run & Results
- `git merge-base --is-ancestor cc176e3 HEAD`: exit `0`
- `git merge-base --is-ancestor fe62a40 HEAD`: exit `0`
- `git merge-base --is-ancestor 9b455fd HEAD`: exit `0`
- `git apply --stat ../ef-audit-handoff/dirty_worktree_patches/task-061.patch`: exit `0` — `3 files changed, 91 insertions(+), 9 deletions(-)`
- `git apply --check ../ef-audit-handoff/dirty_worktree_patches/task-061.patch`: exit `0` (clean)
- `git apply ../ef-audit-handoff/dirty_worktree_patches/task-061.patch`: exit `0` (clean)
- `git apply --stat ../ef-audit-handoff/dirty_worktree_patches/task-062.patch`: exit `0` — `3 files changed, 28 insertions(+), 1 deletion(-)`
- `git apply --check ../ef-audit-handoff/dirty_worktree_patches/task-062.patch`: exit `0` (clean)
- `git apply ../ef-audit-handoff/dirty_worktree_patches/task-062.patch`: exit `0` (clean)
- `git apply --stat ../ef-audit-handoff/dirty_worktree_patches/task-063.patch`: exit `0` — `3 files changed, 39 insertions(+), 1 deletion(-)`
- `git apply --check ../ef-audit-handoff/dirty_worktree_patches/task-063.patch`: exit `0` (clean)
- `git apply ../ef-audit-handoff/dirty_worktree_patches/task-063.patch`: exit `0` (clean)
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/verifier test` (before Playwright Chromium was installed): exit `1` — `Test Files 1 failed | 31 passed (32)`, `Tests 171 passed | 11 skipped (182)` (`HumanStepRequired('install_playwright_chromium')` in `tests/ui-contract/verifier.test.ts` beforeAll)
- `pnpm exec playwright install chromium`: exit `0`
- `pnpm --filter @ef-harness/verifier test -- tests/binder tests/ui-contract tests/surfaces tests/integrated-surfaces.test.ts`: exit `0` — `Test Files 32 passed (32)`, `Tests 182 passed (182)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`

---

## [C25] — Boundary probes, hint ladder, and candidate acceptance

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **Commit on `harness/integration`:** `d1af8055d3e3ff1a80d53235d6cd12f8b6524c19` (`integrate: C25 wire boundary probes, hint ladder, and candidate acceptance`)
- **Findings Fixed:** `F-025` task-064 and task-066 portion (role-guard mutants drop to `{}`, `X-01` fires on `authz` alone, receipt JSON and `artifact_refs` blobs promote to `evidence`), plus `F-012` and `F-017` wiring of `CandidateAcceptanceCoordinator` and `PersistentHintLadder` onto `ProjectStateDb`, `CoordinatorWriteQueue`, `TaskHoldAndSubmissionRepo`, `LifecycleRepo`, `OutboxRepo`, `CasBlobStore`, and `RefLeaseManager`. Did not re-merge `task/064`, `task/065`, or `task/066`. Did not apply patches after `task-066.patch`. Did not edit `schema/**` or `path_leases.mode`. Task `done` stays the schema flag on `ACCEPTED` (`task_states` has no `DONE` row). Did not merge `main`. Did not open a pull request. Did not start C26.

### What Changed
- Re-verified on `fa4b5df4d13d2cc5d6be393aaf77376393e910a8`. `task/064-ai-eval-property-mutation-probes` (`3a84cad`), `task/065-hint-ladder-dispute-routing` (`9f0c374`), and `task/066-candidate-acceptance-tx` (`f68afb3`) are ancestors. `git apply --stat` and `git apply --check` were clean for both patches, then `git apply` landed both deltas.
- `task-064.patch` is 2 files (`+60/−1`). An early-exit negated role guard is replaced with `{}` so the body after the guard still runs. `task-066.patch` is 3 files (`+112/−10`). `X-01` is `{ any: ["authz"], all: [] }`. `promoteReceiptArtifacts` promotes diagnostic blobs referenced by receipt JSON (`traceDigest`, `logDigest`, `observationsDigest`, and sibling ids) and by `artifact_refs`.
- `acceptVerifiedCandidate` previews the decision, calls `RefLeaseManager.advanceRefCas` only when that preview is `accepted` and no hard hold is active, then runs `CandidateAcceptanceCoordinator.finalizeCandidateAcceptance` inside `CoordinatorWriteQueue.submitOperation`. A failed compare-and-swap or a hard hold (`requirement_change`, `budget`, `ccr`, `governor`) rolls the accept back with `ref_cas_failed` or `blocking_hold` and leaves the task in `CLEAN_VERIFY`. A fencing-epoch mismatch still archives the attempt as `rejected` / `superseded` and does not write `TaskAccepted`.
- `PersistentHintLadder` and `DisputeTestRouter` persist through the same queue on `ProjectStateDb.writer`. Hint and dispute text go through `SecretRedactor` before they are stored. Step 1 hints stay `ruleId`, `ruleText`, and `failureType`. Sealed example filenames and sealed expected tokens are not copied into that hint.
- The seven verifier submodules (`runner`, `binder`, `ui-contract`, `surfaces`, `advanced`, `hint-ladder`, `acceptance`) stay exported from `packages/verifier/src/index.ts`. `@ef-harness/db` is a verifier dependency, with a matching `tsconfig.json` project reference. `pnpm-lock.yaml` adds that `link:` entry.

### What It Fixed
- **F-025 (task-064):** `if (user.role !== "admin") { return []; }` becomes `{}` followed by `return ["secret"]`. The guest probe kills that mutant.
- **F-025 (task-066):** An `authz`-only touch queues `X-01`. A diagnostic blob named by `runs[].traceDigest` and a blob linked from `artifact_refs` both move to `evidence`.
- **F-012 / F-017 (wiring):** On a real `ProjectStateDb`, a successful accept moves `refs/heads/harness/f/F12` to the candidate commit, sets `task_runtime.state` to `ACCEPTED` (`task_states.done = 1`), and inserts `TaskAccepted`. Epoch `2` against runtime epoch `3` quarantines the attempt and leaves the ref and the done flag unchanged. A `governor` hold and a compare-and-swap mismatch do the same. A step-1 hint stored in `operations.result` contains `[REDACTED:VAULT]` and not the registered vault value.

### Verification Run & Results
- `git merge-base --is-ancestor 3a84cad HEAD`: exit `0`
- `git merge-base --is-ancestor 9f0c374 HEAD`: exit `0`
- `git merge-base --is-ancestor f68afb3 HEAD`: exit `0`
- `git apply --stat ../ef-audit-handoff/dirty_worktree_patches/task-064.patch`: exit `0` — `2 files changed, 60 insertions(+), 1 deletion(-)`
- `git apply --check ../ef-audit-handoff/dirty_worktree_patches/task-064.patch`: exit `0` (clean)
- `git apply ../ef-audit-handoff/dirty_worktree_patches/task-064.patch`: exit `0` (clean)
- `git apply --stat ../ef-audit-handoff/dirty_worktree_patches/task-066.patch`: exit `0` — `3 files changed, 112 insertions(+), 10 deletions(-)`
- `git apply --check ../ef-audit-handoff/dirty_worktree_patches/task-066.patch`: exit `0` (clean)
- `git apply ../ef-audit-handoff/dirty_worktree_patches/task-066.patch`: exit `0` (clean)
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/verifier test` (before Playwright Chromium was installed): exit `1` — `Test Files 1 failed | 33 passed (34)`, `Tests 177 passed | 11 skipped (188)` (`HumanStepRequired('install_playwright_chromium')` in `tests/ui-contract/verifier.test.ts` beforeAll)
- `pnpm exec playwright install chromium`: exit `0`
- `pnpm --filter @ef-harness/verifier test` (after that install): exit `0` — `Test Files 34 passed (34)`, `Tests 188 passed (188)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`

---

## [C26] — Daemon, desktop pipes, and the real M1 exit gate

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **Commit on `harness/integration`:** `40201d11ab38446c014f0065a3e4565f1a76e6cf` (`integrate: C26 wire daemon, desktop pipes, and the M1 exit gate`)
- **Findings Fixed:** `F-026` (daemon opens `ProjectStateDb`, `GlobalBrokerDb`, and `TelemetryDb`, and pairs every `outbox` row with `outbox_deliveries` through `CoordinatorWriteQueue` + `OutboxRepo`), `F-027` (`PipeClientBridge` keeps one rolling `FrameCodec` and a `Map` of window ports), and `F-028` (the kitchen exit gate drives the real M1 packages and accepts into `ProjectStateDb`). Did not re-merge `task/067` or `task/068`. Did not apply `task-079.patch`. Did not edit `schema/**` or `path_leases.mode`. Did not merge `main`. Did not open a pull request. Did not start C27 or the Wave 2 proof gate.

### What Changed
- Re-verified on `d1af8055d3e3ff1a80d53235d6cd12f8b6524c19`. `task/067-m1-daemon-minimal-viewer` (`d1109c7`) and `task/068-m1-kitchen-exit-gate` (`76f8a9c`) are ancestors. C26 has no dirty patch of its own. `task-079.patch` was left for C31.
- Landed names differ from the combination-task freeze: there is no `NamedPipeRpcServer`, `OutboxEventStreamer`, `BinaryArtifactStreamServer`, or `TransactionalOutboxRepo`. The daemon uses `OutboxRepo` and `CoordinatorWriteQueue` from `@ef-harness/db`. The M1 socket server stays `HarnessDaemon` because `NamedPipeServer` cannot emit `events.batch` notifications. The exit gate does listen with the landed `NamedPipeServer` and `SessionTokenStore`. `stream.credit` still accepts `streamId` / `chunks` and also `stream_id` / `credits`.
- `daemon.lock` stores `{ pid, processStartTime }`. A live PID is not enough; a reused PID with a different start token is replaced. On Linux, a pipe left behind by `SIGKILL` is removed only when nothing is accepting connections. Windows named-pipe retry is unchanged.
- `PipeClientBridge` forwards only complete frames after `session.hello`. A partial frame stays in the codec. Each `windowId` keeps its own `MessagePort`.
- `tests/e2e/m1-exit-gate/real-stack.ts` opens the kitchen state and global databases through `@ef-harness/db`, appends `TaskAccepted` with a delivery row, and constructs `WorktreeSlotManager`, `CompletenessGateRunner`, `CandidateAcceptanceCoordinator`, `CleanVerifierRunner`, `HarnessRunEngine`, `NativeWorkerLoop`, `AttemptMcpServer`, `TestEnvOrchestrator`, `WindowsJobManager`, `HarnessDaemon`, and `NamedPipeServer`.

### What It Fixed
- **F-026:** `HarnessDaemon.insertEvent` calls `OutboxRepo.appendEvent` inside `CoordinatorWriteQueue`, which inserts `outbox_deliveries` in the same transaction. The kitchen gate hygiene query reports outbox without deliveries = 0. `user_version`, WAL, `journal_size_limit`, and `temp_store` come from `ProjectStateDb` / `GlobalBrokerDb` open. A lock whose PID is this process but whose start token is not refuses the next start.
- **F-027:** One socket read that contains `session.hello`, one full event frame, and the first bytes of a second event delivers each event once to two windows and does not forward the hello frame or the partial bytes.
- **F-028:** `pnpm --filter @ef-harness/e2e test -- m1` accepts K01–K20, rejects the adversarial set, records 0/7 red-team escapes, and writes the exit report from that run. Tier C remains not OS-enforced.

### Verification Run & Results
- `git merge-base --is-ancestor d1109c7 HEAD`: exit `0`
- `git merge-base --is-ancestor 76f8a9c HEAD`: exit `0`
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/daemon test`: exit `0` — `Test Files 3 passed (3)`, `Tests 18 passed (18)` (`0` skipped)
- `pnpm --filter @ef-harness/desktop test`: exit `0` — `Test Files 2 passed (2)`, `Tests 2 passed (2)` (`0` skipped)
- `pnpm --filter @ef-harness/e2e exec vitest run --config vitest.config.ts tests/m1-exit-gate.test.ts`: exit `0` — `Test Files 1 passed (1)`, `Tests 2 passed (2)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`

---

## [Wave 2 Proof Gate] — C14–C26 Verified

- **Subagent Role & Model:** gate-auditor, grok-4.7
- **Commit on `harness/integration`:** `40201d11ab38446c014f0065a3e4565f1a76e6cf` (`integrate: C26 wire daemon, desktop pipes, and the M1 exit gate`)
- **Product fix SHA:** none

### What Was Done
- Verified `harness/integration` at `40201d11ab38446c014f0065a3e4565f1a76e6cf` with a clean `git status --short` before the gate. Did not redo C26. Did not start C27. Did not merge `main`. Did not open a pull request. Did not edit product code. `path_leases.mode` was not touched. No spike test rewrote `REPORT.md` or `report.json`.
- The Wave 2 proof-gate command in `combination_task.md` is `pnpm --filter @ef-harness/e2e test -- m1`. The same run also executed the Wave 2 unit-scope package suites (`git-engine`, `sandbox`, `mcp-server`, `test-env`, `worker-loop`, `completeness-gate`, `verifier`, `daemon`, `desktop`).
- `pnpm lint` with the default Node heap aborted (`exit 134`, ineffective mark-compacts near the ~2GB heap limit). The same `eslint .` command passed with `NODE_OPTIONS=--max-old-space-size=4096`. That is an environment heap limit, not a product defect.
- `pnpm --filter @ef-harness/verifier test` first failed because Playwright Chromium was not installed (`HumanStepRequired('install_playwright_chromium')` from `tests/ui-contract/verifier.test.ts` `beforeAll`, which skipped the 11 tests in that file). `pnpm exec playwright install chromium` downloaded the browser. The same verifier command then passed `188/188`. No test was weakened and no product file was changed. A later sandbox re-run stayed `169` passed and `14` skipped.

### Verification Run & Results
- `git rev-parse HEAD`: `40201d11ab38446c014f0065a3e4565f1a76e6cf` (branch `harness/integration`)
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm lint` (`eslint .`): exit `134` (JavaScript heap out of memory)
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/git-engine test`: exit `0` — `Test Files 17 passed (17)`, `Tests 121 passed (121)`
- `pnpm --filter @ef-harness/sandbox test`: exit `0` — `Test Files 30 passed | 2 skipped (32)`, `Tests 169 passed | 14 skipped (183)`. Re-run after the Chromium install: exit `0`, same counts.
- `pnpm --filter @ef-harness/mcp-server test`: exit `0` — `Test Files 2 passed (2)`, `Tests 17 passed (17)`
- `pnpm --filter @ef-harness/test-env test`: exit `0` — `Test Files 18 passed (18)`, `Tests 87 passed | 3 skipped (90)`
- `pnpm --filter @ef-harness/worker-loop test`: exit `0` — `Test Files 25 passed (25)`, `Tests 146 passed (146)`
- `pnpm --filter @ef-harness/completeness-gate test`: exit `0` — `Test Files 7 passed (7)`, `Tests 50 passed (50)`
- `pnpm --filter @ef-harness/verifier test` (before Playwright Chromium was installed): exit `1` — `Test Files 1 failed | 33 passed (34)`, `Tests 177 passed | 11 skipped (188)`
- `pnpm exec playwright install chromium`: exit `0`
- `pnpm --filter @ef-harness/verifier test` (after that install): exit `0` — `Test Files 34 passed (34)`, `Tests 188 passed (188)`
- `pnpm --filter @ef-harness/daemon test`: exit `0` — `Test Files 3 passed (3)`, `Tests 18 passed (18)`
- `pnpm --filter @ef-harness/desktop test`: exit `0` — `Test Files 2 passed (2)`, `Tests 2 passed (2)`
- `pnpm --filter @ef-harness/e2e test -- m1`: exit `0` — `Test Files 2 passed (2)`, `Tests 3 passed (3)` (`tests/m1-exit-gate.test.ts` 2 tests, `tests/smoke.test.ts` 1 test)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `pnpm verify:diagrams`: exit `0` — `Merged 31 diagrams into ef-harness-complete.mmd (1219 lines)`
- `git status --short`: exit `0` — clean (empty output)

---

## [C27] — Discovery decisions, async entailment, and bounded delegation

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **Commit on `harness/integration`:** `f73ec3739638700b6114c41d0b9c2af8d96970c7` (`integrate: C27 unify discovery decisions, async entailment, and bounded delegation`)
- **Findings Fixed:** `F-029` (one decision payload for opening, prompts, and entailment, async `check` / `checkAll` / `sendAsync`, and node writes through `@ef-harness/db` `KnowledgeGraphRepo`), `F-030` (`valueSatisfiesLimits` accepts non-SQLite options whose tags match), and `F-031` (prompt assets no longer walk for `pnpm-workspace.yaml`; public prompt schemas and `entailment-checker@1` come from `@ef-harness/shared-contracts`; `ef_search_text` uses `splitSearchText` / `registerEfSearchText`). `F-035` is only the decision-field half: settled decisions now keep `criterionId`, `groupId`, and `selectedOptionId`. `task-079.patch`, `listCells`, `listMaterializedRequirements`, and `z3-solver` stay for C31. Did not re-merge `task/069`, `task/070`, or `task/071`. Did not apply a dirty patch. Did not edit `schema/**` or `path_leases.mode`. Did not merge `main`. Did not open a pull request. Did not start C28.

### What Changed
- Re-verified on `40201d11ab38446c014f0065a3e4565f1a76e6cf`. `task/069-discovery-core-opening-rubrics` (`0df0a18`), `task/070-discovery-prompts-quote-verifier` (`326728d`), and `task/071-entailment-derivations-reopening` (`2c91b46`) are ancestors. C27 has no dirty patch. No task branch was merged.
- `DecisionFields` keeps the landed `criterion` / `status` / `value` shape and also round-trips `criterionId`, `groupId`, `selectedOptionId`, `must_ask`, delegation limits, and evidence that cites `turn` without `rubricId`. `decisionFieldsJson` writes `criterionId` and, for a settled string value, `selectedOptionId`. `toDecisionNodeFields` is the frozen read shape.
- `valueSatisfiesLimits` still accepts `sqlite` for `free` + `local`. It also accepts `postgres` / `postgres_relational` for `relational_acid`, and the declared tags `local_only`, `zero_paid_saas`, `serverless_compatible`, and `relational_acid`. An unknown option such as `paid-hosted-oracle` still fails.
- `SemanticEntailmentGate.check` and `checkAll` are async and await `EntailmentModelPort.complete`. `parseEntailmentCheckerV1` uses `EntailmentCheckerV1Schema`. Persisted entailment fields also store `must_ask`, `criterionId`, `selectedOptionId`, and `groupId` when the claim has them. `DiscoverySessionManager.send` stays synchronous. `sendAsync` validates optional `resolveBatch` / `checkEntailment` results with `BatchResolveV1Schema` and `EntailmentCheckerV1Schema`.
- Prompt text and `skills/infer-or-ask/SKILL.md` resolve from `EF_HARNESS_RESOURCES_DIR`, `EF_HARNESS_RESOURCES`, `process.resourcesPath` when that directory contains `opening-prompts.md`, or `canonicalAssetAbsolute("inferOrAskSkill")`. There is no parent walk for `pnpm-workspace.yaml`. The exported `BatchResolveV1Schema`, `OpeningReviewV1Schema`, and `ClarifyV1Schema` are the shared-contracts schemas. The orchestrator still parses its multi-proposal document locally because that payload is not the single-criterion schema.
- `LocalSqliteKnowledgeGraph` opens `schema/state.sql`, registers `ef_search_text` through `@ef-harness/db`, seeds `meta.last_rev`, and commits a node through `KnowledgeGraphRepo.commitChangeSet` when it is not already inside a discovery transaction. Content hashes use `computeNodeContentHash` (`sha256:` prefix). `core`, `depth`, and `readiness` no longer ship their own `splitSearchText` bodies.
- `validatedDiscoveryModel` binds a worker-loop `ModelProtocolAdapter` to `resolveBatch` / `checkEntailment` and rejects JSON the shared schemas refuse. `@ef-harness/discovery` depends on `@ef-harness/db` and `@ef-harness/worker-loop`.

### What It Fixed
- **F-029:** A decision written with `criterionId`, `groupId`, `must_ask`, and evidence `{ turn, start, end, quote }` parses without `BasisStatusSeparationError` and still exposes `criterion` plus `turnId`. Entailment checks await the model port. A direct `insertNode` of a settled email channel goes through `KnowledgeGraphRepo` and stores `criterionId`, `groupId`, and `selectedOptionId` with a `sha256:` content hash.
- **F-030:** `valueSatisfiesLimits("postgres", ["relational_acid"])` is true. `valueSatisfiesLimits("sqlite", ["free", "local"])` stays true. `valueSatisfiesLimits("paid-hosted-oracle", ["free", "local"])` stays false.
- **F-031:** Loading `opening-review@1`, `batch-resolve@1`, `clarify@1`, and the infer-or-ask skill does not search for `pnpm-workspace.yaml`. `ef_search_text` is the shared splitter, including the acronym split.
- **F-035 (decision fields only):** Settled discovery decisions persist `selectedOptionId` and `groupId` for later spec checks. Collapse, `listCells`, and the Z3 solver are unchanged.

### Verification Run & Results
- `git merge-base --is-ancestor 0df0a18 HEAD`: exit `0`
- `git merge-base --is-ancestor 326728d HEAD`: exit `0`
- `git merge-base --is-ancestor 2c91b46 HEAD`: exit `0`
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm lint` (`eslint .`): exit `134` (JavaScript heap out of memory)
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/discovery exec vitest run --config vitest.config.ts core prompts entailment`: exit `0` — `Test Files 10 passed (10)`, `Tests 67 passed (67)` (`0` skipped)
- `pnpm --filter @ef-harness/discovery test -- core prompts entailment`: exit `1` — vitest is invoked as `vitest run --config vitest.config.ts -- core prompts entailment`, which loads every discovery suite. `Test Files 2 failed | 24 passed (26)`, `Tests 150 passed (150)`. The two failures are import-time and were not introduced here: `tests/corpus-loader/corpus-loader.test.ts` (`YamlParseError` on `corpus/packs/web-api-cli/api.yaml`) and `tests/corpus-web-api-cli/corpus-web-api-cli.test.ts` (`corpus/packs/core-data-auth/auth.yaml: missing string pack`). That is `F-032`, which stays on C29.
- `pnpm --filter @ef-harness/discovery exec vitest run --config vitest.config.ts tests/depth tests/readiness tests/selector`: exit `0` — `Test Files 10 passed (10)`, `Tests 67 passed (67)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`

---

## [C28] — Discovery session coordinator, observed pre-settlement, and exact readiness counts

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **Commit on `harness/integration`:** `111614ad5818f2afe2f4c12dad56d8f406c8d100` (`integrate: C28 wire discovery session coordinator on ProjectStateDb`)
- **Findings Fixed:** `F-029` (selector, depth, and readiness now share one session over `ProjectStateDb` and the C27 decision payload). `F-074` only for the discovery port: `preSettleObservedCriteria({ workItemId, settlements })` is on `DiscoverySessionCoordinator` for `BrownfieldOpeningController`. The brownfield package silos, ambient `git`, and in-memory `work_items` stay on C60 and C61. Did not re-merge `task/072`, `task/073`, or `task/074`. Did not apply a dirty patch. Did not apply `task-079.patch`. Did not edit `schema/**` or `path_leases.mode`. Did not merge `main`. Did not open a pull request. Did not start C29. Did not fix the two corpus import failures (`F-032`).

### What Changed
- Re-verified on `f73ec3739638700b6114c41d0b9c2af8d96970c7`. `task/072-adaptive-question-selector` (`7f8f233`), `task/073-discovery-depth-controls` (`47801e2`), and `task/074-honest-readiness-calculator` (`27758b5`) are ancestors. C28 names no merge and no dirty patch. No task branch was merged.
- `DiscoverySessionCoordinator` (`startSession`, `ingestUserTurn`, `acceptRecommendedDefaults`, `preSettleObservedCriteria`, `getReadinessSnapshot`) runs on an open `ProjectStateDb`. Decision and stage nodes commit through `@ef-harness/db` `KnowledgeGraphRepo`. Work items, scopes, turns, batches, and change-set rows commit through `CoordinatorWriteQueue`.
- Stored decisions keep the depth fields and also `criterionId`, `groupId`, `scopeId`, `scope_id`, and, once settled, `selectedOptionId`. `parseDecisionFields` accepts that payload. `acceptRecommendedDefaults` writes `basis: "delegated"` and refuses `explicit`. Observed settlements write `basis: "observed"` and are left out of the next `selectNextBatch`. A second observed call skips a criterion that is already settled.
- `HonestReadinessCalculator.snapshot` returns integer counts `{ explicitCount, confirmedCount, delegatedChosenForYouCount, observedCount, blockingUnsettledCount, deferredCount, readyToPlan }`. `confirmedCount` is the derived-basis count. `delegatedChosenForYouCount` is delegated plus defaulted. `readyToPlan` is false while any blocker remains. No percentage is emitted.
- Question batches use `selectNextBatch` and are stored in `discovery_batches`. Accept-all's batch picker is `GreedyQuestionSelector`, not the depth-local stand-in. `StageDepthController` is exported as `DiscoveryDepthController`. `GreedyQuestionSelector` is exported as `AdaptiveQuestionSelector`.

### What It Fixed
- **F-029:** An opening turn, delegated defaults, and an observed pre-settlement share one `ProjectStateDb` and one decision payload. Delegated storage is `basis: "delegated"` with `selectedOptionId: "sqlite"`. The must-ask auth criterion stays open. The observed repository criterion is not asked again.
- **F-074 (discovery port only):** `preSettleObservedCriteria({ workItemId, settlements })` is the call `BrownfieldOpeningController` was missing on discovery. Brownfield's own barrel, git runner, and in-memory stores are unchanged.

### Verification Run & Results
- `git merge-base --is-ancestor 7f8f233 HEAD`: exit `0`
- `git merge-base --is-ancestor 47801e2 HEAD`: exit `0`
- `git merge-base --is-ancestor 27758b5 HEAD`: exit `0`
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm lint` (`eslint .`): exit `134` (JavaScript heap out of memory)
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/discovery exec vitest run --config vitest.config.ts tests/core tests/prompts tests/entailment tests/depth tests/readiness tests/selector tests/session tests/smoke.test.ts`: exit `0` — `Test Files 22 passed (22)`, `Tests 136 passed (136)` (`0` skipped)
- `pnpm --filter @ef-harness/discovery test`: exit `1` — `Test Files 2 failed | 25 passed (27)`, `Tests 151 passed (151)`. The two failures are import-time and were not introduced here: `tests/corpus-loader/corpus-loader.test.ts` (`YamlParseError` on `corpus/packs/web-api-cli/api.yaml`) and `tests/corpus-web-api-cli/corpus-web-api-cli.test.ts` (`corpus/packs/core-data-auth/auth.yaml: missing string pack`). That is `F-032`, which stays on C29.
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`
- Stopped before C29.

---

## [C29] — Corpus pack loader for core, web-api-cli elaborations, and rules

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **Commit on `harness/integration`:** `b3056776d4f95e262b4e69321677a6a59b56fac2` (`integrate: C29 wire corpus pack loader for core, elaborations, and rules`)
- **Findings Fixed:** `F-032` for the landed `075`–`077` corpus. `CorpusPackLoader.loadAllBundledPacks()` loads `core-data-auth`, `web-api-cli` questions and elaborations, `X-01`..`X-14`, `UP-01`..`UP-08`, and `S-01`..`S-10` with bounded YAML aliases and zero dangling option ids. `Task 103` and `Task 104` stay on C30. Did not re-merge `task/075`, `task/076`, or `task/077`. Did not apply a dirty patch. Did not apply `task-079.patch`. Did not edit `schema/**` or `path_leases.mode`. Did not merge `main`. Did not open a pull request. Did not start C30.

### What Changed
- Re-verified on `111614ad5818f2afe2f4c12dad56d8f406c8d100`. `task/075-corpus-loader-core-data-auth` (`db21117`), `task/076-corpus-web-api-cli-elaborations` (`8764a25`), and `task/077-cross-cutting-rules-seams-tags` (`b73f44c`) are ancestors. C29 names no merge and no dirty patch. No task branch was merged.
- The discovery YAML parser accepts anchors, aliases, and `<<` merge keys. Alias expansion stops at 100. Duplicate keys and bad indentation still fail with a line number.
- `CorpusPackLoader.load()` in `@ef-harness/discovery` still returns the 29 canonical core, data, and auth questions. It parses the other corpus YAML, skips `manifest.yaml` and `activation-table.yaml`, and does not treat a document without `kind` as a `075` question pack. The bundle hash of the repository corpus still matches the three canonical files.
- The web-api-cli test loader adopts a sibling file only when every question has a string `pack`. `corpus/packs/core-data-auth/auth.yaml` is a `075` question pack, so the loader keeps `core_source: "task-075-port"` and does not require `pack` on those questions.
- `@ef-harness/corpus` exports `CorpusPackLoader.loadAllBundledPacks()`. It parses with `yaml` (`merge: true`, `maxAliasCount: 100`), checks touches tags with `TouchesTagSchema`, and resolves elaboration and `conflicts_with` option ids against the bundled questions plus the authored core question file. `api.style` `stage_suitability` aliases resolve to `prototype`, `mvp`, and `production`.

### What It Fixed
- **F-032:** `loadCorpusPacks(repositoryCorpusRoot())` no longer throws `YamlParseError` on `corpus/packs/web-api-cli/api.yaml`. The web-api-cli suite no longer throws `auth.yaml: missing string pack`. The bundled catalog loads 18 core, 6 data, and 5 auth questions, the web, api, and cli questions, at least 60 elaborations, rules `X-01`..`X-14`, policies `UP-01`..`UP-08`, and seams `S-01`..`S-10`, with `danglingOptionIds` empty.

### Verification Run & Results
- `git merge-base --is-ancestor db21117 HEAD`: exit `0`
- `git merge-base --is-ancestor 8764a25 HEAD`: exit `0`
- `git merge-base --is-ancestor b73f44c HEAD`: exit `0`
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm lint` (`eslint .`): exit `134` (JavaScript heap out of memory)
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/corpus test`: exit `0` — `Test Files 2 passed (2)`, `Tests 6 passed (6)` (`0` skipped)
- `pnpm --filter @ef-harness/discovery test`: exit `0` — `Test Files 27 passed (27)`, `Tests 171 passed (171)` (`0` skipped)
- `pnpm --filter @ef-harness/planner test -- tag-detector`: exit `0` — `Test Files 26 passed (26)`, `Tests 144 passed (144)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`
- Stopped before C30.

## [C30] — 87-question corpus and 20-skill vetting catalog

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **Commit on `harness/integration`:** `ae6e426367673956b4ac948a932ef23c91922db8` (`integrate: C30 wire 87-question corpus and 20-skill vetting catalog`)
- **Findings Fixed:** `F-032` for `Task 103` and `Task 104` on top of the C29 loader, and `F-033` for one 20-skill catalog. Merged `task/103-corpus-wave1-expanded-packs` (`1637274`) and `task/104-corpus-wave2-packs-14-skills` (`c02800d`). `task/078-skill-vetting-quarantine-catalog` (`404d945`) was already an ancestor. Did not apply a dirty patch. Did not apply `task-079.patch`. Did not edit `schema/**` or `path_leases.mode`. Did not merge `main`. Did not open a pull request. Did not start C31.

### What Changed
- `CorpusPackLoader.loadAllBundledPacks()` in `@ef-harness/corpus` loads 44 M2 questions, 28 Wave 1 questions, and 15 Wave 2 questions (87 unique YAML ids) with empty `danglingOptionIds`. Sidecar `manifest.yaml` and `activation-table.yaml` stay in the file digest and are not read as packs. Wave 1 elaborations may omit `touches`.
- `selectLoadedCorpusBatch()` feeds those 87 questions to `AdaptiveQuestionSelector`. Discovery's strict loader still accepts only documents that declare `kind`, so Wave 2's non-075 YAML does not enter the 075 validator.
- `corpus/skills/manifest.json` now lists the 6 M2 skills and the 14 Wave 2 skills. Each entry has `skillPath`. M2 `allowedTouches` use closed `TOUCHES_TAGS` (`form_input`, `logging`, `search`, `interactive_ui`, `migration`, `destructive_write`, `authz`, `route`). `SkillVettingCatalog` checks hashes, the 2,000-token cap, quarantine receipts, and byte parity of `corpus/skills/m2/infer-or-ask/SKILL.md` with `skills/infer-or-ask/SKILL.md`. `verifyPinnedCatalog` still checks the original 6 M2 skills.

### What It Fixed
- **F-032:** Wave 1 and Wave 2 packs load through the C29 corpus loader with zero schema or dangling-option errors. The strict discovery loader no longer throws on Wave 2 indentation.
- **F-033:** `SkillManifestRegistry.loadForMount` resolves all 20 skills, and every `allowedTouches` tag is in the 28-tag vocabulary.

### Verification Run & Results
- `git merge-base --is-ancestor 404d945 HEAD`: exit `0`
- `git merge --no-ff origin/task/103-corpus-wave1-expanded-packs`: exit `0` (`81d776e`)
- `git merge --no-ff origin/task/104-corpus-wave2-packs-14-skills`: exit `0` (`8a0ffd6`)
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm lint` (`eslint .`): exit `134` (JavaScript heap out of memory)
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/corpus test`: exit `0` — `Test Files 2 passed (2)`, `Tests 7 passed (7)` (`0` skipped; prior 6 plus the 87-question case)
- `pnpm --filter @ef-harness/discovery test`: exit `0` — `Test Files 30 passed (30)`, `Tests 196 passed (196)` (`0` skipped; includes the prior 27 files / 171 tests plus wave1, wave2, and the adaptive batch test)
- `pnpm --filter @ef-harness/meta-lab test -- skill-vetting`: exit `0` — `Test Files 6 passed (6)`, `Tests 18 passed (18)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- Stopped before C31.

---

## [C31] — Spec expansion over ProjectStateDb with Z3 cutoff checks

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **Commit on `harness/integration`:** `21daf72b96a07a36b17aebfabd0b7f50d6007dd0` (`integrate: C31 wire spec expansion over ProjectStateDb and Z3`)
- **Findings Fixed:** `F-034` for `expands` and `contradicts` edges written through `KnowledgeGraphRepo` (the v2 migration already seeds `expands`, `contradicts`, and `informs`; the repo now accepts those additive types without changing the 14-row `schema/state.sql` seed), and `F-035` for the uncommitted `task-079` collapse and requirements-view fixes, `listCells` / `listMaterializedRequirements`, discovery decision fields (`selectedOptionId`, `groupId`, with `value` / `criterionId` fallbacks), and Layer-4 `z3-solver` WASM. `task/079-spec-matrix-generators` (`f19582e`), `task/080-spec-cell-filler-proposed-review` (`0f5e3d9`), and `task/081-five-layer-contradiction-checker` (`24fe966`) were already ancestors. Applied `dirty_worktree_patches/task-079.patch`. Did not re-merge those task branches. Did not merge `task/162` or `task/164`. Did not edit `schema/**` or `path_leases.mode`. Did not merge `main`. Did not open a pull request. Did not start C32.

### What Changed
- Re-verified on `ae6e426367673956b4ac948a932ef23c91922db8`. `git merge-base --is-ancestor` succeeded for `f19582e`, `0f5e3d9`, and `24fe966`. No task branch was merged.
- `git apply --stat` and `git apply --check` succeeded for `task-079.patch`, then the patch was applied. `ScopedRuleCollapser` keeps the majority signature as the rule. Matrix manifests and groups are `source` nodes, and unfilled cells stay `draft`, so they stay out of the `requirements` view. `sealCell` returns a new cell. Generators that still build drafts go through `finish`, which keeps that return value.
- `SpecMatrixGenerator` runs the 12 matrix generators and writes rules, exception cells, and `expands` edges through `KnowledgeGraphRepo`. `SpecCellFiller` materializes settled discovery decisions into spec items and links each active spec to its decision with `expands`. A `proposed` basis stays `draft`. `FiveLayerContradictionChecker` solves kitchen print versus order cutoff with `z3-solver` WASM and records a `contradicts` edge. `OrderedCellFillerPipeline.listMaterializedRequirements` and `MatrixCellPersistenceRepo.listCells` are available to the sibling packages. `Z3UnsatCoreSolver.solve` stays the deterministic boolean fallback used when WASM is disabled.

### What It Fixed
- **F-034:** `KnowledgeGraphRepo` accepts `expands` and `contradicts` on a `ProjectStateDb` that has already run the v2 edge-type migration. Spec cells and contradiction pairs are inserted through that repo, not by a side-channel `edge_types` insert.
- **F-035:** Majority-signature collapse no longer anchors on the first cell or drops covered cells at 47. Manifest and group rows no longer enter `requirements`. Settled discovery decisions keep `selectedOptionId` and `groupId` (falling back to `value` and `criterionId`). Layer 4 uses the installed `z3-solver` WASM for the cutoff/window constraint, with the deterministic comparison only when WASM is explicitly disabled.

### Verification Run & Results
- `git merge-base --is-ancestor f19582e HEAD`: exit `0`
- `git merge-base --is-ancestor 0f5e3d9 HEAD`: exit `0`
- `git merge-base --is-ancestor 24fe966 HEAD`: exit `0`
- `git apply --stat` and `git apply --check` on `task-079.patch`: exit `0` (4 files, +125/−74)
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm lint` (`eslint .`): exit `134` (JavaScript heap out of memory)
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/spec-expansion test`: exit `0` — `Test Files 11 passed (11)`, `Tests 51 passed (51)` (`0` skipped)
- `pnpm --filter @ef-harness/discovery test`: exit `0` — `Test Files 30 passed (30)`, `Tests 196 passed (196)` (`0` skipped)
- `pnpm --filter @ef-harness/corpus test`: exit `0` — `Test Files 2 passed (2)`, `Tests 7 passed (7)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`
- Stopped before C32.

---

## [C32] — Research facts in ProjectStateDb and a shared skeleton lock

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **Commit on `harness/integration`:** `2636b51f8fc1e728581d996bb36fdb815e982c0c` (`integrate: C32 wire research facts and the shared skeleton lock`)
- **Findings Fixed:** `F-034` for `informs` edges written through `KnowledgeGraphRepo` (the v2 migration already seeds `informs`; this commit does not edit `schema/**`), `F-036` for durable research fact bodies, and `F-038` for one async feature-architecture writer that uses the system `SkeletonLockEnforcer` and persists `fields.names`. `task/082-research-engine-api-verifier` (`a6d8908`), `task/083-system-architecture-synthesizer` (`e753d6f`), and `task/084-feature-architecture-wireframes` (`8ce7ede`) were already ancestors. Did not re-merge those branches. Did not apply a dirty patch. Did not apply `task-079.patch`. Did not merge `task/162` or `task/164`. Did not edit `schema/**` or `path_leases.mode`. Did not merge `main`. Did not open a pull request. Did not start C33.

### What Changed
- Re-verified on `21daf72b96a07a36b17aebfabd0b7f50d6007dd0`. `git merge-base --is-ancestor` succeeded for `a6d8908`, `e753d6f`, and `8ce7ede`. No task branch was merged.
- `ResearchFactCache.putDurable` / `getDurable` store the fact body in `CasBlobStore` and the cache row in `global.db.research_cache`. A new cache instance over the same stores reloads the body from the artifact hash. `informs` targets become `research_fact` nodes and `informs` edges on `ProjectStateDb`. `typescript` is a runtime dependency. `FeatureResearchOrchestrator` calls `fetchCleanDoc` when the fetcher provides it, and `adaptSecureDocFetcher` maps `SecureDocFetcher.fetchDocs` onto that method.
- `FeatureArchitectureSynthesizer` runs the existing feature draft, then asks the system `SkeletonLockEnforcer` before writing. Accepted graphs persist through `KnowledgeGraphRepo` with `fields.names` shaped as `{ kind, value }`. A second owner of the same name is rejected by `state.db.names`. A breaking column on a locked table is not written.

### What It Fixed
- **F-034:** Verified research facts can record `informs` edges on a `ProjectStateDb` that has already run the v2 edge-type migration.
- **F-036:** Restarting `ResearchFactCache` over the same `ProjectStateDb` and `CasBlobStore` hits the cached fact with `0` network fetches. `typescript` is available as a production dependency, and doc fetch goes through `fetchCleanDoc`.
- **F-038:** Feature architecture persistence uses the system skeleton lock and writes `fields.names` that the names trigger enforces. A locked breaking mutation is refused unless a CCR allows it.

### Verification Run & Results
- `git merge-base --is-ancestor a6d8908 HEAD`: exit `0`
- `git merge-base --is-ancestor e753d6f HEAD`: exit `0`
- `git merge-base --is-ancestor 8ce7ede HEAD`: exit `0`
- No dirty-worktree patch was assigned to C32. `task-079.patch` was not applied again.
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm lint` (`eslint .`): exit `134` (JavaScript heap out of memory)
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/research-engine test`: exit `0` — `Test Files 7 passed (7)`, `Tests 19 passed (19)` (`0` skipped)
- `pnpm --filter @ef-harness/planner test -- system-arch feature-arch`: exit `0` — `Test Files 27 passed (27)`, `Tests 145 passed (145)` (`0` skipped)
- `pnpm --filter @ef-harness/spec-expansion test`: first run exit `1` — catalog layer timing `6.35 ms` against a `5 ms` budget (1 failed, 50 passed). Rerun exit `0` — `Test Files 11 passed (11)`, `Tests 51 passed (51)` (`0` skipped)
- `pnpm --filter @ef-harness/discovery test`: exit `0` — `Test Files 30 passed (30)`, `Tests 196 passed (196)` (`0` skipped)
- `pnpm --filter @ef-harness/corpus test`: exit `0` — `Test Files 2 passed (2)`, `Tests 7 passed (7)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`
- Stopped before C33.

---

## [C33] — Views round-trip and requirement_change holds

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **Commit on `harness/integration`:** `c8547ac89c4d3623c4980c4e15763c22f1211267` (`integrate: C33 wire views round-trip and requirement_change holds`)
- **Findings Fixed:** `F-037` for one `.harness/views/` manifest and `ef:node` grammar shared by export and import, and `F-039` for `HybridRevisionEngine` holds using `requirement_change`. `task/085-knowledge-views-exporter` (`b104c7b`), `task/086-markdown-direct-edit-importer` (`8adf0a5`), and `task/087-hybrid-revision-impact-engine` (`a1e4945`) were already ancestors. Did not re-merge those branches. Did not apply a dirty patch. Did not apply `task-079.patch`. Did not merge `task/162` or `task/164`. Did not edit `schema/**` or `path_leases.mode`. Did not merge `main`. Did not open a pull request. Did not start C34.

### What Changed
- Re-verified on `2636b51f8fc1e728581d996bb36fdb815e982c0c`. `git merge-base --is-ancestor` succeeded for `b104c7b`, `8adf0a5`, and `a1e4945`. No task branch was merged.
- Export and import manifests both carry `{ schemaVersion: 1, exportedAt: number, files: Record<relPath, { sha256, nodeIds }> }`. Each reader also accepts the other writer's rows, so an export manifest is no longer an empty import and an import manifest is no longer a corrupt export. Node rows keep the opener `base_hash`. File hashes compare with or without the `sha256:` prefix.
- `<!-- ef:node id=… rev=… base_hash=sha256:… -->` is parsed by the importer, including the exporter's `sha256:` prefix, backslash escapes, and `<a id>` anchors (anchors stay out of prose). `LocalExportPauseLock` is the exporter's `ExportPauseLock`, so `pause` / `acquire` share one map. `MarkdownDirectEditImporter` scans edited view files with `SecretRedactor.scanForSecrets` before commit and opens a `base_hash` conflict when the opener does not match the manifest. `ProjectStateKnowledgeGraph` commits those edits through `KnowledgeGraphRepo` on `ProjectStateDb`.
- `HybridRevisionEngine` places `requirement_change` holds. When an impact port is supplied, the blast radius is `KnowledgeGraphRepo.impactWalk`. `ProjectStateHoldWriter` writes those holds through `TaskHoldAndSubmissionRepo`.

### What It Fixed
- **F-037:** Exporting `.harness/views/` and importing the edited Markdown recognizes the same manifest, the same `ef:node` opener, and the same pause lock. A stale `base_hash` stays uncommitted. A scanned secret blocks the commit.
- **F-039:** Revision holds use `requirement_change`, the reason in `schema/state.sql` `task_holds`. The slicer and `kb.*` tool-name half of this finding stays for C34.

### Verification Run & Results
- `git merge-base --is-ancestor b104c7b HEAD`: exit `0`
- `git merge-base --is-ancestor 8adf0a5 HEAD`: exit `0`
- `git merge-base --is-ancestor a1e4945 HEAD`: exit `0`
- No dirty-worktree patch was assigned to C33. `task-079.patch` was not applied again.
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm lint` (`eslint .`): exit `134` (JavaScript heap out of memory)
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/planner test -- views-export views-import revision`: exit `0` — `Test Files 29 passed (29)`, `Tests 148 passed (148)` (`0` skipped). The pnpm `--` reaches vitest as an end-of-options marker, so this invocation runs the whole planner package. The previous package total recorded at C32 was 27 files / 145 tests; this adds the 2 C33 files and 3 C33 tests.
- `pnpm --filter @ef-harness/planner exec vitest run --config vitest.config.ts views-export views-import revision`: exit `0` — `Test Files 15 passed (15)`, `Tests 60 passed (60)` (`0` skipped)
- `pnpm --filter @ef-harness/planner test -- system-arch feature-arch`: exit `0` — `Test Files 29 passed (29)`, `Tests 148 passed (148)` (`0` skipped; same whole-package run as above, which still covers the C32 145)
- `pnpm --filter @ef-harness/planner exec vitest run --config vitest.config.ts system-arch feature-arch`: exit `0` — `Test Files 8 passed (8)`, `Tests 30 passed (30)` (`0` skipped)
- `pnpm --filter @ef-harness/research-engine test`: exit `0` — `Test Files 7 passed (7)`, `Tests 19 passed (19)` (`0` skipped)
- `pnpm --filter @ef-harness/spec-expansion test`: exit `0` — `Test Files 11 passed (11)`, `Tests 51 passed (51)` (`0` skipped). The 5 ms catalog budget was not changed.
- `pnpm --filter @ef-harness/discovery test`: exit `0` — `Test Files 30 passed (30)`, `Tests 196 passed (196)` (`0` skipped)
- `pnpm --filter @ef-harness/corpus test`: exit `0` — `Test Files 2 passed (2)`, `Tests 7 passed (7)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`
- Stopped before C34.

---

## [C34] — kb pull tools, MUST bands, and worker tier caps

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **Commit on `harness/integration`:** `f97fbdfce1a17d69b990f49a7edca1dd2254066f` (`integrate: C34 wire kb pull tools and worker tier caps`)
- **Findings Fixed:** `F-021` for sealed and `oracle_only` concealment on the kernel knowledge path, and `F-039` for one `kb.search` / `kb.get_node` / `kb.list_rules` / `kb.get_contract` surface, uppercase `MUST | SHOULD | COULD` bands, and `Junior | Mid | Senior | Principal` caps. `task/088-knowledge-packet-slicer` (`c8cf1f8`) and `task/089-rule-matching-pull-to-push` (`cde3a46`) were already ancestors. Did not re-merge those branches. Did not apply a dirty patch. Did not apply `task-079.patch`. Did not merge `task/162` or `task/164`. Did not edit `schema/**` or `path_leases.mode`. Did not merge `main`. Did not open a pull request. Did not start C35.

### What Changed
- Re-verified on `c8547ac89c4d3623c4980c4e15763c22f1211267`. `git merge-base --is-ancestor` succeeded for `c8cf1f8` and `cde3a46`. No task branch was merged.
- `KnowledgePacketSlicer.compileTaskBrief` returns `CompiledTaskBrief | MustBandOversizeRefusal`. Bands are `MUST | SHOULD | COULD`. Worker tiers are `Junior | Mid | Senior | Principal`, with Junior kept at 2–3k (refusal at 3,000) and Senior at 4–6k (refusal at 6,000). An oversized MUST band is returned as `MustBandOversizeRefusal` and is not truncated. Optional brownfield conventions are capped at 600 tokens and `[RECENT SWEEP SYMBOL MAP]` at 300 tokens. `upsertBand` applies a pull-to-push promotion on the next compile. Could pointers include `kb.search`, `kb.get_node`, `kb.list_rules`, and `kb.get_contract`.
- `KbPullToolHandlers` registers `kb.list_rules` beside `kb.list_rules_for_tags` and accepts the MCP argument names (`id`, `idAtVersion`, `filters.kind`). `kb.search` and `kb.get_node` drop nodes marked sealed or `visibility = oracle_only` and return the same `NOT_FOUND` body as a missing id. `ProjectStateFtsSearchRepo` reads those tools from `ProjectStateDb`. `AttemptMcpServer` delegates the four tools to that port when `kbPull` is set, which `createKernelAttemptMcpDeps` forwards.

### What It Fixed
- **F-021:** Kernel knowledge binding treats `oracle_only`, `sealed`, and `sealed_oracle` the same way it treats held-back checks, so a pull cannot return the sealed body.
- **F-039:** The slicer, `KbPullToolHandlers`, and `AttemptMcpServer` share `kb.search`, `kb.get_node`, `kb.list_rules`, and `kb.get_contract`. Brief bands are uppercase. Worker levels accept the four shared-contract tiers. Revision holds stay on `requirement_change` from C33.

### Verification Run & Results
- `git merge-base --is-ancestor c8cf1f8 HEAD`: exit `0`
- `git merge-base --is-ancestor cde3a46 HEAD`: exit `0`
- No dirty-worktree patch was assigned to C34. `task-079.patch` was not applied again.
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm lint` (`eslint .`): exit `134` (JavaScript heap out of memory)
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/planner exec vitest run --config vitest.config.ts slicer pull`: exit `0` — `Test Files 4 passed (4)`, `Tests 33 passed (33)` (`0` skipped)
- `pnpm --filter @ef-harness/planner exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 30 passed (30)`, `Tests 151 passed (151)` (`0` skipped). The previous package total recorded at C33 was 29 files / 148 tests; this adds the C34 file and 3 C34 tests.
- `pnpm --filter @ef-harness/planner exec vitest run --config vitest.config.ts views-export views-import revision`: exit `0` — `Test Files 15 passed (15)`, `Tests 60 passed (60)` (`0` skipped)
- `pnpm --filter @ef-harness/mcp-server exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 2 passed (2)`, `Tests 17 passed (17)` (`0` skipped)
- `pnpm --filter @ef-harness/research-engine test`: exit `0` — `Test Files 7 passed (7)`, `Tests 19 passed (19)` (`0` skipped)
- `pnpm --filter @ef-harness/spec-expansion test`: exit `0` — `Test Files 11 passed (11)`, `Tests 51 passed (51)` (`0` skipped). The 5 ms catalog budget was not changed.
- `pnpm --filter @ef-harness/discovery test`: exit `0` — `Test Files 30 passed (30)`, `Tests 196 passed (196)` (`0` skipped)
- `pnpm --filter @ef-harness/corpus test`: exit `0` — `Test Files 2 passed (2)`, `Tests 7 passed (7)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`
- Stopped before C35.


---

## [C35] — sandboxed converters, semantic chunker, and exact schema importer

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **Commit on `harness/integration`:** `ccbcdea1fd6545780103552dbf3f802146fc119d` (`integrate: C35 wire intake converters, chunker, and schema importer`)
- **Branches merged:** `origin/task/097-external-intake-converters` (`f41cfd0e9842c9fb927c6a4bf00ac3f9f73bbc64`) as `9f603bd`, then `origin/task/098-intake-chunker-openapi-importer` (`f266844790ec3e411d8b372b14fefb592d10fe00`) as `8415b9e`, both `git merge --no-ff`. No dirty-worktree patch was assigned. Did not reapply `task-079.patch`. Did not merge `task/162` or `task/164`. Did not edit `schema/**` or `path_leases.mode`. Did not merge `main`. Did not open a pull request. Did not start C36.
- **Findings Fixed:** `F-005` for evidence locators that validate against the landed `EvidenceLocatorSchema`, `F-011` for raw bytes stored through `@ef-harness/db` `CasBlobStore`, and `F-046` for one `NormalizedDocument` shared by the converter and the chunker. `099` and `100` stay for C36.

### What Changed
- Merged task 097 then task 098 onto `f97fbdf`. `SandboxedDocumentConverter` still emits its converter document and now also publishes `normalized`: `docId`, `sourcePath`, `mimeType`, `rawCasSha256`, `sections`, `strippedHiddenSpansCount`, and `warnings`. `IntakeSemanticChunker` chunks that document. `ExactSchemaImporter` is the deterministic OpenAPI, SQL, and Prisma importer.
- Section and contract citations are `EvidenceLocator` values (`pdf`, `docx`, `text`, `image`, or `spec`). The landed schema from C03 has no `doc_span` arm, so citations use those kinds. OpenAPI `#/paths/...` refs are stored as RFC 6901 pointers.
- `createHarnessDocumentConverter` writes raw bytes through `CasBlobStore` (prefixed digest at the intake boundary, bare hex in the store) and runs the converter worker with `HarnessRunEngine`. `ProjectKnowledgeGraph` binds `KnowledgeGraphRepo` on the open `ProjectStateDb`. Entity ids use `SRC-` and `C-`. On Linux the converter still keeps the Windows Job Object path and also applies `prlimit` so `jobAssigned` is a real limit.

### What It Fixed
- **F-005:** Intake evidence rows parse with `EvidenceLocatorSchema` instead of a private `{ label, charStart, charEnd }` object.
- **F-011:** The production converter stores the original file bytes in the shared `CasBlobStore`, not only the in-memory stand-in.
- **F-046:** A PDF or markdown file converted by task 097 can be chunked by task 098, and an OpenAPI import writes `contract` nodes into `ProjectStateDb`.

### Verification Run & Results
- No dirty-worktree patch was assigned to C35. `task-079.patch` was not applied again.
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm lint` (`eslint .`): exit `134` (JavaScript heap out of memory)
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/intake exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 10 passed (10)`, `Tests 42 passed (42)` (`0` skipped)
- `pnpm --filter @ef-harness/planner exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 30 passed (30)`, `Tests 151 passed (151)` (`0` skipped)
- `pnpm --filter @ef-harness/mcp-server exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 2 passed (2)`, `Tests 17 passed (17)` (`0` skipped)
- `pnpm --filter @ef-harness/research-engine test`: exit `0` — `Test Files 7 passed (7)`, `Tests 19 passed (19)` (`0` skipped)
- `pnpm --filter @ef-harness/spec-expansion test`: exit `0` — `Test Files 11 passed (11)`, `Tests 51 passed (51)` (`0` skipped). The 5 ms catalog budget was not changed.
- `pnpm --filter @ef-harness/discovery test`: exit `0` — `Test Files 30 passed (30)`, `Tests 196 passed (196)` (`0` skipped)
- `pnpm --filter @ef-harness/corpus test`: exit `0` — `Test Files 2 passed (2)`, `Tests 7 passed (7)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`
- Stopped before C36.


## [C36] — brand sanitizer and bug scrubber on ProjectStateDb

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **Commit on `harness/integration`:** `b94ed452703c0f3d48b8e18c0a99d9975e91e9a7` (`integrate: C36 wire brand sanitizer and bug scrubber`)
- **Branches merged:** `origin/task/099-brand-asset-sanitizer-registry` (`8c8e2f76ba71728a5d48b87c010438c878d518f2`) as `6f70e7efa1152d59a50c18b28e3e3dfd40d566db`, then `origin/task/100-bug-har-scrubber-triage` (`74e4e4a18f540ab5ccf7c295640953fe3ee291d1`) as `5923aceaa9712cb97402244030631da1e4152c6f`, both `git merge --no-ff`. No dirty-worktree patch was assigned. Did not reapply `task-079.patch`. Did not merge `task/162` or `task/164`. Did not edit `schema/**`. `path_leases.mode` stays `intent|granted`. Did not merge `main`. Did not open a pull request. Did not start C37.
- **Findings Fixed:** `F-011` for sanitized brand bytes and scrubbed symptom payloads in `@ef-harness/db` `CasBlobStore`, `F-012` for asset and symptom rows on the open `ProjectStateDb` writer, `F-046` for deleting `SqliteBrandAssetState` and delegating residual secret scans to `SecretRedactor`, and `F-079` for `getSymptomCard(id)` on the persisted symptom card. Citations stay on the landed `EvidenceLocatorSchema` (`pdf`, `docx`, `text`, `image`, `spec`). No `doc_span` arm was added.

### What Changed
- Merged task 099 then task 100 onto `ccbcdea`. `BrandAssetSanitizer.sanitizeAndRegisterAsset` strips SVG script, event handlers, and external hrefs, strips raster EXIF, and stores the bytes in `CasBlobStore` (raw, bare hex) with an `asset` node and an `artifacts` row on `ProjectStateDb`. `SqliteBrandAssetState` is gone.
- `BugIntakePipeline.ingestBugReport` scrubs `Authorization`, `Cookie`, `Set-Cookie`, and OAuth query keys, runs `@ef-harness/shared-observability` `SecretRedactor`, and stores the scrubbed `SymptomCard` as a `source` node. `getSymptomCard(id)` reads that node. `packages/intake/src/index.ts` exports converters, extraction, brand assets, and the bug scrubber.
- A caller holder kind of `symptom-card` is pinned as `project` at the CAS boundary. No intake code writes `path_leases.mode = 'exclusive'`.

### What It Fixed
- **F-011:** Brand files and scrubbed symptom payloads go through the shared `CasBlobStore`, not an in-memory stand-in on the production path.
- **F-012:** Brand metadata and symptom cards share the open `ProjectStateDb` writer. Intake no longer opens a second `DatabaseSync` on `state.db`.
- **F-046:** `NormalizedDocument` from C35 stays in place. The rogue brand SQLite file is deleted, and secret scanning delegates to `SecretRedactor` plus the existing header, cookie, and OAuth rules.
- **F-079:** `getSymptomCard(id)` returns the persisted card for the mystery-bug pipeline. Lease mode was not widened.

### Verification Run & Results
- No dirty-worktree patch was assigned to C36. `task-079.patch` was not applied again.
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm lint` (`eslint .`): exit `134` (JavaScript heap out of memory)
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/intake exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 18 passed (18)`, `Tests 73 passed (73)` (`0` skipped). The previous 10 files / 42 tests still pass inside this run.
- `pnpm --filter @ef-harness/planner exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 30 passed (30)`, `Tests 151 passed (151)` (`0` skipped)
- `pnpm --filter @ef-harness/mcp-server exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 2 passed (2)`, `Tests 17 passed (17)` (`0` skipped)
- `pnpm --filter @ef-harness/research-engine test`: exit `0` — `Test Files 7 passed (7)`, `Tests 19 passed (19)` (`0` skipped)
- `pnpm --filter @ef-harness/spec-expansion test`: exit `0` — `Test Files 11 passed (11)`, `Tests 51 passed (51)` (`0` skipped). The 5 ms catalog budget was not changed.
- `pnpm --filter @ef-harness/discovery test`: exit `0` — `Test Files 30 passed (30)`, `Tests 196 passed (196)` (`0` skipped)
- `pnpm --filter @ef-harness/corpus test`: exit `0` — `Test Files 2 passed (2)`, `Tests 7 passed (7)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1` pre-commit `verify-harmony.mjs`: exit `0` — `harmony ok`
- Stopped before C37.

## [C37] — master plan, sealed oracles, and graph compiler on ProjectStateDb

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **Commit on `harness/integration`:** `3c1f29053ca65f29efb11aa6760c995dcef29fbe` (`integrate: C37 wire master plan, sealed oracles, and graph compiler`)
- **Branches merged:** `origin/task/090-master-planner-wave-budgets` (`b6b1e95826a62b3215216bee765cfa337df35c51`) as `46e73932317687f996119ecacb1dd1cadb3a28e7`, then `origin/task/091-feature-planner-sealed-oracles` (`c779647d472773cdc087b300ba147ad687cae984`) as `42de073334d1b63560d20e9f17ea1808cb498a09`, then `origin/task/092-deterministic-graph-compiler` (`95d6eb504141a3ded030de27625536de4909565a`) as `6add0bfca4f1137f41c45d7ced898bd6946033a4`, all `git merge --no-ff`. No dirty-worktree patch was assigned. Did not reapply `task-079.patch`. Did not merge `task/162` or `task/164`. Did not edit `schema/**`. `path_leases.mode` stays `intent|granted`. No `doc_span` arm. Did not merge `main`. Did not open a pull request. Did not start C38.
- **Findings Fixed:** `F-040` for canonical `ProjectKind` and `WorkerTier` on the three engines and barrel exports, `F-041` for deleting the private planner SQLite schemas and persisting features, tasks, `depends_on` edges, budgets, and sealed checks on `ProjectStateDb`, and the C37 slice of `F-080` (`listSealedForFeatures` on `HiddenCheckPoolStore`). `DeterministicGraphCompiler` gained `compileFeatureWave` and `validateDisjointWriteScopes`.

### What Changed
- Merged task 090, then 091, then 092 onto `b94ed45`. `MasterPlanStore`, `FeaturePlanDatabase`, and `HiddenCheckPoolStore` write through `@ef-harness/db` `ProjectStateDb`. Plan documents are `plan` nodes. Features, phase-0 tasks, and compiled tasks are `feature` / `task` nodes with `feature_runtime` / `task_runtime`. Dependencies are `depends_on` edges. Paperwork budgets are `wave_paperwork` rows parented to one project scope. Sealed check bodies are CAS files; the check node text stays empty and `visibility` is `held_back`.
- `touches_entity` is stored as canonical `documents` plus `fields.touched_entities`, because `schema/state.sql` has no `touches_entity` edge type. `listEdges` still reports `touches_entity`.
- `ProjectKind` normalizes through `@ef-harness/shared-contracts` (`headless_cli` to `cli_tool`, `api` to `api_service`). Brownfield is a flag, not a kind. Phase 0 levels use `WorkerTier`. Feature planning and oracle authoring `complete()` return `Promise`. `MasterPlanOrchestrator.planFromModel` awaits the master-planner model port.
- `compileFeatureWave` refuses a feature with no sealed checks and a slicer `MustBandOversizeRefusal`. The traceability gate evaluates the named queries from `schema/queries.sql` with the same coverage rules as `schema/state.sql` views, without a per-compile database, so the 500-task compile stays inside 100 ms.

### What It Fixed
- **F-040:** The three engines share the canonical project kind and worker tier, export from `@ef-harness/planner`, and call models through async ports.
- **F-041:** Private `CREATE TABLE` schemas in 090, 091, and 092 are gone. Planning and compilation persist on the shared `ProjectStateDb` writer. Budget children are not a second `project` scope.
- **F-080:** `HiddenCheckPoolStore.listSealedForFeatures` returns every sealed check for the named features, for the later portability exporter.

### Verification Run & Results
- No dirty-worktree patch was assigned to C37. `task-079.patch` was not applied again.
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm lint` (`eslint .`): exit `134` (JavaScript heap out of memory)
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm exec vitest run --config vitest.config.ts` in `packages/planner`: exit `0` — `Test Files 43 passed (43)`, `Tests 211 passed (211)` (`0` skipped). The previous 30 files / 151 tests still pass inside this run.
- `pnpm --filter @ef-harness/intake exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 18 passed (18)`, `Tests 73 passed (73)` (`0` skipped)
- `pnpm --filter @ef-harness/mcp-server exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 2 passed (2)`, `Tests 17 passed (17)` (`0` skipped)
- `pnpm --filter @ef-harness/research-engine exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 7 passed (7)`, `Tests 19 passed (19)` (`0` skipped)
- `pnpm --filter @ef-harness/spec-expansion exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 11 passed (11)`, `Tests 51 passed (51)` (`0` skipped). The 5 ms catalog budget was not changed.
- `pnpm --filter @ef-harness/discovery exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 30 passed (30)`, `Tests 196 passed (196)` (`0` skipped)
- `pnpm --filter @ef-harness/corpus exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 2 passed (2)`, `Tests 7 passed (7)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1` pre-commit `verify-harmony.mjs`: exit `0` — `harmony ok`
- Stopped before C38.

## [C38] — phase 0, design system, and sequential runner on real workers

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **Commit on `harness/integration`:** `13e9b60e538f655232161debd626f3014f541152` (`integrate: C38 wire phase0, design system, and sequential runner`)
- **Branches merged:** `origin/task/093-phase0-controller-gate0` (`1d460bd67c8c3d996197c11c427a446aeac3e493`) as `785613ad52d930d8797e13bfd56bf930a74eb031`, then `origin/task/094-ui-design-system-pipeline` (`0e553ab3190576b30a2b7ead0c24848a10c7434e`) as `392346a87bc737eb84b6f0a877d8825d55f20eb3`, then `origin/task/095-sequential-task-dispatcher` (`769e91a74b34942c9f2c6cb915de10101652742c`) as `8b55ddc6f8d6da2b66fff5a47ac16bd15714e5fd`, all `git merge --no-ff`. No dirty-worktree patch was assigned. Did not reapply `task-079.patch`. Did not merge `task/162` or `task/164`. Did not edit `schema/**`. `path_leases.mode` stays `intent|granted`. No `doc_span` arm. Did not merge `main`. Did not open a pull request. Did not start C39.
- **Findings Fixed:** the C38 slice of `F-040` for canonical project kinds and barrel exports of phase 0, the design system, and the sequential runner, `F-041` for deleting the private Phase 0 and sequential SQLite schemas, `F-042` for sandboxed Gate 0 commands, kernel install vetting, and Playwright styleguide screenshots, and `F-043` for `ProjectStateDb` receipts, harness smoke, and CLI/API features with zero UI journeys.

### What Changed
- Merged task 093, then 094, then 095 onto `3c1f290`. `Phase0StateStore` keeps the run on one `plan` node in `ProjectStateDb`. `Phase0KernelInstaller` vets dependencies through `KernelPackageInstaller`. Gate 0 commands and post-merge smoke run in `HarnessRunEngine`. `/__styleguide` screenshots are Chromium captures stored as `sha256:` digests. `cli_tool` and `backend_api` skip `P0.4` and `P0.8`. `web_fullstack` still runs `P0.1` before the later Phase 0 tasks.
- `SequentialBuildRunner` persists attempt receipts as `comment` nodes on `ProjectStateDb`, with canonical `sha256:` content hashes and the shared `ef_search_text` function. A feature with zero journeys completes, and a feature that declares journeys completes after its leaves merge. The default verifier and static audit check sources through `HarnessRunEngine`. `CandidateAcceptanceCoordinator` is constructed on the same writer. A `NativeWorkerLoop` passed as the worker is driven by `runAttempt`.
- `@ef-harness/planner` exports `Phase0ExecutionController`, `StyleguideRouteVerifier`, and `SequentialBuildRunner`. Offline Playwright remains available when a unit test injects it. No `doc_span` arm was added.

### What It Fixed
- **F-040:** Phase 0 and the design system normalize project kinds through `@ef-harness/shared-contracts`. Headless and API projects do not scaffold UI Phase 0 tasks. The three modules are exported from the planner barrel.
- **F-041:** Private `phase0_*` tables and `sequential_attempt_receipts` are gone. Both stores use the open `ProjectStateDb` writer.
- **F-042:** Phase 0 does not spawn host commands. Install decisions go through `KernelPackageInstaller`. Styleguide screenshots come from Chromium, not a one-color buffer, and land in content-addressed storage.
- **F-043:** Default smoke executes through `HarnessRunEngine`. A CLI or API feature with `journeys === 0` is accepted, and a UI feature with journeys is accepted after its leaves merge.

### Verification Run & Results
- No dirty-worktree patch was assigned to C38. `task-079.patch` was not applied again.
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `pnpm lint` (`eslint .`): exit `134` (JavaScript heap out of memory)
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm exec vitest run --config vitest.config.ts` in `packages/planner`: exit `0` — `Test Files 51 passed (51)`, `Tests 269 passed (269)` (`0` skipped). The previous 43 files / 211 tests still pass inside this run.
- `pnpm --filter @ef-harness/intake exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 18 passed (18)`, `Tests 73 passed (73)` (`0` skipped)
- `pnpm --filter @ef-harness/mcp-server exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 2 passed (2)`, `Tests 17 passed (17)` (`0` skipped)
- `pnpm --filter @ef-harness/research-engine exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 7 passed (7)`, `Tests 19 passed (19)` (`0` skipped)
- `pnpm --filter @ef-harness/spec-expansion exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 11 passed (11)`, `Tests 51 passed (51)` (`0` skipped). The 5 ms catalog budget was not changed.
- `pnpm --filter @ef-harness/discovery exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 30 passed (30)`, `Tests 196 passed (196)` (`0` skipped)
- `pnpm --filter @ef-harness/corpus exec vitest run --config vitest.config.ts`: exit `0` — `Test Files 2 passed (2)`, `Tests 7 passed (7)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1` pre-commit `verify-harmony.mjs`: exit `0` — `harmony ok`
- Stopped before C39.

## [ledger-sync] — confirm C01–C38 against origin/harness/integration

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **When:** 2026-11-28 00:35 Europe/Berlin
- **Product HEAD:** `13e9b60e538f655232161debd626f3014f541152` (`integrate: C38 wire phase0, design system, and sequential runner`)
- **Audit branch before this entry:** `ea21711` (`log: record C38 progress`)
- **Branches merged:** none. No product commit. Did not cherry-pick `origin/harness/c05-wip`. Did not merge `main`.
- **Patches applied:** none
- **Findings fixed:** none (ledger only)

### What Changed
- Fetched all remotes and tags. `harness/integration` now tracks `origin/harness/integration`. Both tips are `13e9b60`.
- A handoff said C41 was already done. Git history disagrees. `git log --grep='^integrate: C'` ends at C38. `git merge-base --is-ancestor` is false for `f69c07d` (task 096), `8660af4` (task 101), and `61496c7` (task 102).
- Re-checked the ledger short SHAs for C01–C38 against `git log -1`. They match the subjects already recorded (`1d992c5` through `13e9b60`). Left C39–C79 and Phase 9 pending. The next product task is C39.

### Verification
- `git rev-parse HEAD` on `harness/integration`: `13e9b60e538f655232161debd626f3014f541152`
- `git rev-parse origin/harness/integration`: same SHA
- `git status -sb`: `## harness/integration...origin/harness/integration` clean

## [C39] — feature integrator, completion wave, and ask-owner

- **Subagent Role & Model:** integrator-worker, grok-4.7
- **When:** 2026-11-28 00:54 Europe/Berlin
- **Commit on `harness/integration`:** `4457ba97f5ee527a1aece4acfdbaad2ba7f265fd` (`integrate: C39 wire feature integrator, completion wave, and ask-owner`)
- **Branches merged:** `origin/task/096-feature-integrator-engine` (`f69c07dfe8132f5a38b542de06b8e5cb818bb68c`) as `a3134a1f663fc4f00c760f6f039d5d3f2fff9ff1`, then `origin/task/101-completion-wave-final-audit` (`8660af4883fed6f2e113c8f65ac2535cd8cd3d6f`) as `221c3789a7ef62c413f2d881b959e3193d011463`, then `origin/task/102-specialist-review-qa-prompts` (`61496c7e1e8dd970e75dc4a92690e3961125165d`) as `4522aa2b6062989246134f67102f9774228c93ca`, all `git merge --no-ff`. No dirty-worktree patch was assigned. Did not merge `task/162` or `task/164`. Did not edit `schema/**`. `path_leases.mode` stays `intent|granted`. Did not merge `main`. Did not open a pull request.
- **Findings Fixed:** the C39 slice of `F-044` (async specialist model, real line sets, grounded ask-owner text, `ProjectStateDb` specialist store), `F-047` (integrator barrel, async feature integration, `ProjectStateDb` final-audit store, `BudgetLedgerRepo` snapshots), and `F-054` (async `answerQuestion` with real `llmCalls`).

### What Changed
- `@ef-harness/integrator` depends on `@ef-harness/db` and exports `FeatureIntegratorEngine`, `CompletionWaveController`, `FinalAuditStore`, `LandingSummaryGenerator`, `InMemoryBudgetLedger`, and `ProjectStateBudgetLedger`.
- `FinalAuditStore` and `SpecialistStateDb` persist on `ProjectStateDb` comment nodes. Private `CREATE TABLE` stores for those two modules are gone.
- `ProjectStateBudgetLedger` registers `usd`, creates the project scope plus `final-audit` and `audit-fix` feature children (2% and 10%), and reserves with purpose `effect`. `CompletionWaveController` reads `getScopeSnapshot` for the hard stop and remaining units. `InMemoryBudgetLedger` stays for the existing unit tests.
- `FeatureIntegratorEngine.integrate`, `FeatureJourneyGate.evaluate`, and `runBoundedFixLoop` are async. `BlindBinderPort.bind` may return a `Promise`. The default path is still the in-memory journey gate, because the 096 tests drive `CodeSnapshot` callbacks. A real binder can be injected.
- `AskOwnerResponderEngine.answerQuestion` accepts `string | OwnerQuestionRequest`, awaits the model, and sets `llmCalls`. A schema-valid answer is returned only when every content token is in the fact sheet. Hallucinated text still falls back to the grounded template and still counts one model call. Unknown questions do not call the model.
- Taste and high-risk review await `SpecialistModel.complete`. Taste line sets come from `fileTexts` or a real file read. A missing file has zero lines, so a `1..400` citation fails.
- `dispute-adjudicator@1` is not in the merged specialists package. `resolveDisputeChoice` remains the dispute path. `FourRouteSteeringDispatcher` is task 114 and is not merged; C44 can await `answerQuestion`. Final-audit `ProjectKind` stays the local `web | cli | openapi` union so the landed tests keep passing. Canonical `ProjectKind` is the C40/C41 slice of `F-040`. `USER_PAUSED_REASON` is left for C44/C45. Windows Job Objects, DPAPI, named pipes, and NSIS were not touched.

### What It Fixed
- **F-044:** Specialist review no longer treats a promise as a completed model payload, and citations are checked against the real file. Ask-owner keeps a grounded model answer and still discards a hallucination. Specialist rows live in `ProjectStateDb`.
- **F-047:** The integrator barrel exports the feature engine and the completion-wave controller. Final-audit rows live in `ProjectStateDb`. The completion wave reads `BudgetLedgerRepo.getScopeSnapshot` instead of a missing `getBudgetRemaining` on the production ledger.
- **F-054:** `answerQuestion` is async and reports the real `llmCalls` count so the later steering dispatcher can stop throwing on a synchronous call.

### Verification Run & Results
- No dirty-worktree patch was assigned to C39.
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/integrator test -- feature-integrator completion-wave`: exit `0` — `Test Files 15 passed (15)`, `Tests 48 passed (48)` (`0` skipped)
- `pnpm --filter @ef-harness/planner test -- specialists`: exit `0` — `Test Files 3 passed (3)`, `Tests 23 passed (23)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`
- Next product task is C40.

## [C40] - Crew-Levels Expected-Cost Selector & HEFT Scheduler Integration (Tasks 106 & 107)
- **Subagent Role & Model:** EF Harness Integration Worker (`gpt-5.4` / default execution environment)
- **Commit SHA(s) & Subject(s) on `harness/integration`:**
  - `50898a8` (`50898a879e9dbdf07b4bc52b372d2331ae0ac030`) - `integrate: Task 106 crew-levels-expected-cost`
  - `28da19c` (`28da19ccc86d2070e54c7967756357aba7168375`) - `integrate: Task 107 heft-scheduler-crew-presets`
  - `b7ec2cc` (`b7ec2cc7f2b1d0a9898b1e8ea7a228a14e474975`) - `integrate: C40 wire crew-levels roster and HEFT scheduler`
- **Branches Merged / Verified & Dirty Worktrees Harvested:**
  - Merged `task/106-crew-levels-expected-cost` (`279569d3a80d0eb7d74594c548f652278250a660`) via `--no-ff`
  - Merged `task/107-heft-scheduler-crew-presets` (`3f1744aa46a61091ac1db118618036220de2832e`) via `--no-ff`
  - Dirty worktrees harvested: none
- **Findings Fixed:** `F-039`, `F-040`, `F-045`
### What Was Done
- **Canonical `@ef-harness/shared-contracts` vocabulary alignment (`F-039`):** Updated `packages/planner/src/crew-levels/{errors,types,difficulty,rationale,calibrator,selection-core,roster,selector,ports,index}.ts` and `packages/planner/src/scheduler/{errors,types,write-scope,ports,parallelism,presets,dispatch,project,dynamic-schedule-rebalancer,heft-critical-path-scheduler,index}.ts` to emit canonical `WORKER_TIERS` (`"Junior" | "Mid" | "Senior" | "Principal"`), `CREW_PRESETS` (`"Fastest" | "Balanced" | "Cheapest"`), `PRESSURE_LEVELS` / `GOVERNOR_PRESSURES` (`"GREEN" | "YELLOW" | "ORANGE" | "RED"`), `HOLD_REASONS` / `TASK_HOLD_REASONS`, and `@ef-harness/db` `SCOPE_KINDS` (`ScopeKind`). Boundary coercion helpers normalize legacy/lowercase inputs (`"junior"`, `"manager"`, `"budget"`, `"thorough"`, `"Green"`, `"Red"`, etc.) into canonical runtime types.
- **Concrete `modelId` propagation & expected-cost wiring (`F-045`):** Extracted cycle-free `packages/planner/src/crew-levels/selection-core.ts`, added `VersionedModelRoster.defaultSeed()`, `defaultModelRoster()`, `resolveModelForTier`, `estimateTaskExpectedCostMicroUsd`, and `ResolvedModelAssignment`, and wired `CrewPresetProfileEngine`, `LocalExpectedCostLevelSelector`, `CrewLevelsSelectorAdapter`, `dispatchReady`, `projectSchedule`, `DynamicScheduleRebalancer`, and `HeftCriticalPathScheduler` (plus `scheduleReadyWave`) onto `ExpectedCostLevelSelector` + `VersionedModelRoster` (`defaultSchedulerRoster()`) so concrete `LevelAssignment.modelId` values flow into `claimTask`, `DispatchAssignment.modelId`, `TaskPlacement.modelId`, and `InFlightTurn.modelId` instead of tier names.
- **DB, Graph Compiler & Planner barrel wiring (`F-040`):** Added `GlobalBrokerDb.listConnections()` via shared `mapConnection` helper in `packages/db/src/auxiliary-dbs/global-broker-db.ts` (without modifying `schema/global.sql`), bound `crew-levels/ports.ts` onto `GlobalBrokerDb`, `TelemetryDb`, `CodeIndexDb`, and `BudgetLedgerRepo` (`bindGlobalDbRepo`, `bindTelemetryDbRepo`, `bindCodeIndexRepo`, `bindBudgetLedgerRepo`, plus `graphTaskFromPlanTask`), bound `scheduler/ports.ts` onto `TaskLeaseManager` (`bindTaskClaimManager`), `TaskHoldAndSubmissionRepo` (`bindTaskHoldsManager`), and `DeterministicGraphCompiler.validateDisjointWriteScopes` (`writeScopesOverlap`, `validateDisjointScheduleWriteScopes`, re-exporting `patternsOverlap`), and exported `crew-levels` and `scheduler` from `packages/planner/src/index.ts` without symbol collisions.
- **Tests:** Updated `packages/db/tests/auxiliary-dbs/global-broker.test.ts`, `packages/planner/tests/crew-levels/{roster,selector}.test.ts`, and `packages/planner/tests/scheduler/crew-and-rebalance.test.ts`, and added `packages/planner/tests/scheduler/c40-integration.test.ts` covering SQLite DB bindings, disjoint write-scope checks, vocabulary normalization, concrete `modelId` dispatch, and root barrel exports.
### What It Fixed
- Eliminated enum/vocabulary mismatches (`F-039`) between `shared-contracts`, `db`, `crew-levels`, and `scheduler` while retaining backwards compatibility at input boundaries.
- Eliminated the `scheduler/dispatch.ts` tier-name-as-`modelId` bug (`F-045`) by resolving concrete provider model IDs through the shared `VersionedModelRoster` / `ExpectedCostLevelSelector` path.
- Replaced unbound port gaps (`F-040`) with working `@ef-harness/db` and `graph-compiler` adapters and exposed both modules cleanly from `@ef-harness/planner`.
### Verification Run & Results
- `pnpm build`: exit `0`
- `pnpm typecheck`: exit `0`
- `$env:NODE_OPTIONS="--max-old-space-size=4096"; pnpm lint`: exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `pnpm --filter @ef-harness/db test`: exit `0` - `Test Files  67 passed (67)`, `Tests  374 passed (374)` (`0` skipped)
- `pnpm --filter @ef-harness/planner test`: exit `0` - `Test Files  64 passed (64)`, `Tests  343 passed (343)` (`0` skipped)
- `node schema/schema-test.js`: exit `0` - `67/67 passed Â· SQLite 3.53.0`
- `$env:EF_HARNESS_MAINTAINER="1"; node scripts/verify-harmony.mjs --pre-commit`: exit `0` - `harmony ok`
- Stopped after C40 without editing `integration_progress.md` or starting `C41`.
## [C41] - PlanPreviewAndAutoStartGate and real M2 kitchen exit gate
- Subagent Role & Model: integrator-worker
- Commit SHA & Subject: 658248a integrate: C41 wire plan preview auto-start gate and real M2 kitchen exit gate
- Branches Verified: task/108-plan-preview-autostart-gate, task/105-m2-kitchen-exit-gate (already merged at 87f90f1, 74ce2bc)
- Findings Fixed: F-040, F-045, F-048
- What Was Done: Finished the interrupted C41 WIP on harness/integration without reverting it. (1) F-040: exported the missing AuditResult interface from the sequential-runner barrel so the 17-module planner barrel (system-arch, feature-arch, views-export, views-import, revisions, slicer, rule-matching, master-plan, feature-plan, graph-compiler, phase0, design-system, sequential-runner, specialists, crew-levels, scheduler, plan-preview) resolves end to end. (2) F-045: made the rolling 24h auto-start spend counters and ceilings durable through GlobalBrokerDb settings keys plan_preview.auto_start.history / plan_preview.auto_start.settings via bindGlobalBrokerAutoStartStore plus RevisionAutoStartPolicy.open(globalDb), verified to survive a GlobalBrokerDb close/reopen; the volatile store now only backs bare unit construction and is never wired by the production sources. (3) F-048: the M2 exit gate now executes the real packages (discovery, corpus, spec-expansion, research-engine, intake, planner, worker-loop, verifier, integrator) with .js ESM relative specifiers and no pre-baked static HTML/JS fixture copying; executePipeline stays deterministic (two independent temp dirs produce the same traceDigest). Repaired the shared state.db integration seams the real run exposed: the sequential runner now allocates change-set revisions against the live change_sets maximum and advances meta.last_rev (with its own CS-runner- id namespace so it cannot clash with the knowledge repo), addFeature reuses architecture-owned feature nodes, feature-architecture synthesis is additive over existing nodes/edges, compiled leaf specs can declare implementsRequirements so the real spec_item/edge_case/journey requirement nodes become passing for the feature-done gate, wave-2 specItems no longer collide with spec-expansion ids, state-expansion matrix coverage counts both matrix_cell and universal_rule rows (all 12 matrices), the recorded system-architecture skeleton matches architect-schema@1 (feature_map title/owns, string error_envelope and response_convention, context plus data_flow diagrams), leaf tasks declare exactly one responsibility with their matched X-* rule ids in the MUST band, and every runner commit carries EF-* trailers through a new commitMessage hook plus the exported trailerLines helper. Tests: added packages/planner/tests/plan-preview/c41-integration.test.ts and tests/e2e/m2-exit-gate/kitchen-codegen.ts.
- What It Fixed: F-040 - the planner barrel now exposes all 17 submodules with no unresolved exports. F-045 - the 5 USD / 10 percent rolling 24h auto-start cap is persisted in global.db instead of resetting to zero on restart, and survives close/reopen. F-048 - the Task 105 exit gate genuinely exercises the M2 pipeline (hidden acceptance suite 29/29 against the built Kitchen app) instead of copying a static fixture, so the gate can no longer report PASS while the M2 packages are broken.
- Verification Run & Results: pnpm build -> exit 0; pnpm typecheck -> exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint -> exit 0, 0 errors and 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs; pnpm --filter @ef-harness/planner test -> exit 0, Test Files 68 passed (68), Tests 376 passed (376); pnpm --filter @ef-harness/e2e test -- m2 -> exit 0, Test Files 1 passed (1), Tests 4 passed (4), gate exit 0, reasons none, hidden checks 29/29, paperworkPct 0.18, leakedPids 0, secretsFound 0, claimedCertification true, autoStarted false, deterministic traceDigest; node schema/schema-test.js -> exit 0, 67/67 passed (SQLite 3.53.0); EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit -> exit 0, harmony ok; git status --short -> clean.

## [reconcile] - duplicate C39 histories merged into harness/integration
- Subagent Role: orchestrator (non-agent shell)
- Merge commit: 13287657feb0d679779119b278a8de6039e8710d (parents 658248a + 4457ba9)
- Problem: origin/harness/integration (4457ba9, C39) and local harness/integration (658248a, C41) shared base 13e9b60, but carried the same Task 096/101/102/C39 work as different SHAs (a3134a1/221c378/4522aa2/4457ba9 vs 8010128/784e592/4aafbc5/09525f2). Local additionally had C40 (b7ec2cc) and C41 (658248a). Branches diverged 14 ahead / 4 behind, so a plain push was rejected.
- Resolution: merged origin/harness/integration into local harness/integration. All 22 content conflicts (packages/integrator/**, packages/planner/src/index.ts, packages/planner/src/specialists/**, pnpm-lock.yaml) resolved to the local C41 tree per instruction. git diff --stat 658248a is EMPTY, i.e. the merged tree is byte-identical to pre-merge local HEAD: origin contributed no content delta and no C41 verification result was lost.
- Verification: pnpm build exit 0; pnpm typecheck exit 0; git merge-base --is-ancestor origin/harness/integration HEAD exit 0; git status --short clean; push 4457ba9..1328765 non-force; ahead/behind 0/0.
- Not done: main untouched at 6497730; C42 not started.

## [C42] - Artifact handoffs, role mailbox, and parallel feature branches
- Subagent Role: integrator-worker
- Commit SHA & Subject: 0d36570 integrate: wire handoffs/feature-branches (`0d365707cb3be5ab3b9c30699c3327b8240b8c7c`)
- Branches Merged: task/109-artifact-handoff-mailbox-engine (`989041d67eec9bd201151305c7efe0854e06f425`) as `136cf39`; task/110-parallel-feature-branches-migrations (`08a8f3620d5cae431b9c9f11bbccb81934c7f210`) as `efaeed4`. No dirty-worktree patch.
- Findings Fixed: F-049 (C42 slice: handoffs and feature branches on the shared ProjectStateDb, CasBlobStore, and GitEngine), F-050 (C42 slice: DependencyIntentAggregator calls KernelPackageInstaller.reconcileDependencyIntents). C43 merge-queue, CCR, and undo were not started.
- What Was Done: Handoff pointer rows (`handoff_artifacts`, `role_mailbox`, and the rest of the handoff tables except the three private stores) live in state v2 SQL on the canonical state.db. Raw payloads are files under the CasBlobStore layout, keyed `sha256:<64-hex>`. Wait-graph edges are `depends_on` and `waits_on` on `state.db.edges` through KnowledgeGraphRepo reads. Contract owners are contract nodes plus the names registry. `cas_blobs`, `graph_edges`, and `contract_owners` are not created. Feature coordination uses `feature_coordination` plus LifecycleRepo `feature_runtime` (PLANNED, JIT_READY, IN_WAVE). Ref leases use the canonical `ref_leases` table and RefLeaseManager.readRefLease. WorktreeSlotPool is constructed beside the synchronous slot pool. DependencyIntentAggregator constructs KernelPackageInstaller and reconciles ranges through reconcileDependencyIntents while the injected lockfile installer still writes the lockfile. AttemptMcpServer.bindHandoffPull registers harness.read_result for handoff_id pulls and pullTool rejects any other tool name. Integrator package.json and tsconfig references add mcp-server, sandbox, planner, and shared-observability. schema/state.sql was not edited. schema user_version stays 2.
- What It Fixed: F-049 - handoffs and parallel feature branches no longer keep private SQLite blob, graph, owner, runtime, or lease tables; they share ProjectStateDb, CasBlobStore, and GitEngine. F-050 - dependency aggregation now goes through KernelPackageInstaller instead of a lockfile-only reconciler. The toy build.mjs gate, merge queue, and undo stack remain C43.
- Verification Run & Results: pnpm install exit 0; pnpm build exit 0; pnpm typecheck exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/db test exit 0, Test Files 67 passed (67), Tests 374 passed (374), 0 skipped; pnpm --filter @ef-harness/mcp-server test exit 0, Test Files 2 passed (2), Tests 18 passed (18), 0 skipped; pnpm --filter @ef-harness/integrator test -- handoffs feature-branches exit 0, Test Files 24 passed (24), Tests 100 passed (100), 0 skipped; node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C43 not started. main not merged.

## [C43] - Merge queue, contract-change requests, and planned-feature undo
- Subagent Role: integrator-worker
- Commit SHA & Subject: 95062f7 integrate: wire integrator m3 barrels/seams (`95062f7a9433e9ff896af3c6a3bd5f49fae44e4b`)
- Branches Merged: task/111-project-merge-queue-integrator (`72b37e612adefa28ca562f910044acbf0b262f9c`) as `27eea4b`; task/112-contract-change-request-pipeline (`5ed8f81a2092f4c7ecbdf34d0bc4508c7e97871e`) as `e39e0f7`; task/129-planned-feature-undo-engine (`94ca48c317432e5612052b40b9b486763b267afe`) as `0fd1564`. No dirty-worktree patch.
- Findings Fixed: F-049 (C43 slice: merge queue, CCR, and undo on ProjectStateDb; the twelve CCR local ports call the real siblings), F-050 (C43 slice: CombinedRegressionGate and FeatureUndoEngine run inside HarnessRunEngine and no longer shell out to build.mjs, template/app.sqlite, manifest.json, or node --check of .js only). C42 handoffs and feature branches were not redone. C44 was not started.
- What Was Done: state v2 now creates merge_queue_items (with runtime columns), merge_queue_events, merge_queue_worktrees, the five ccr_* tables, undo_edges, undo_inbox, undo_workers, and undo_ownership, and seeds feature state UNDONE. feature_queue_runtime, undo_nodes, and a second ref_leases table are not created. Queue runtime lives on merge_queue_items. Archived features are nodes.status retired plus feature_runtime UNDONE; the public nodeStatus stays undone. Inbox questions stay on undo_inbox because canonical inbox_items cannot store retired. CombinedRegressionGate typechecks with tsc when a tsconfig or typecheck script exists, lints, runs a package build script when present, applies migrations on a fresh sqlite database, and runs test files through HarnessRunEngine. It also calls GitSafetyScanner, CompletenessGateRunner, and CleanVerifierRunner. FeatureUndoEngine delegates to that gate. CCR review and project-integrator resolve go through an offline ModelProtocolAdapter. Default CCR ports call SkeletonLockEnforcer, ReverseImpactWalker, DurableRoleMailbox, WaitGraphCycleDetector, RevisionAutoStartPolicy, MigrationIntentAndConflictLinter, ProjectMergeQueue, CombinedRegressionGate, TaskHoldAndSubmissionRepo with reason ccr, and HybridRevisionEngine. The integrator barrel exports handoffs, feature-branches, merge-queue, ccr, and undo without dropping feature-integrator or final-audit. schema/state.sql, package.json, and pnpm-lock.yaml were not edited.
- What It Fixed: F-049 - merge queue, CCR, and undo no longer keep private runtime databases or a private ref lease table, and the CCR engine no longer defaults to the twelve stand-in ports. F-050 - the combined gate and undo no longer spawn unsandboxed node --check, require build.mjs, copy template/app.sqlite, or read features/*/manifest.json. Duplicate route strings are not rewritten in manifests.
- Verification Run & Results: pnpm install --frozen-lockfile exit 0; pnpm build exit 0; pnpm typecheck exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/db test exit 0, Test Files 67 passed (67), Tests 374 passed (374), 0 skipped; pnpm --filter @ef-harness/integrator test -- merge-queue ccr undo feature-integrator final-audit exit 0, Test Files 29 passed (29), Tests 179 passed (179), 0 skipped; node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C44 not started. main not merged.

## [C44] - Steering router and four-route dispatcher
- Subagent Role: integrator-worker
- Commit SHA & Subject: 8024fce integrate: wire steering router/dispatcher (`8024fcee977dd27c4ebd3011479eff6d76af86f2`)
- Branches Merged: task/113-message-sequencing-intent-router (`4c86c46942305f767fcfca78a2a10f83c5f9e389`) as `e2dcb5e`; task/114-four-route-steering-dispatcher (`05609eb0f6fca72c495bfe3b37c7f950b4985e7a`) as `9cc29a9`. No dirty-worktree patch.
- Findings Fixed: F-053 (C44 slice: steering messages on ProjectStateDb; no private outbox, outbox_deliveries, or router_catalog; route telemetry and pause state in TelemetryDb and state.db), F-054 (C44 slice: provider router@1 clauses are kept, Route 1 accepts AskOwnerResponderEngine, hold reason is user_pause). C42 and C43 were not redone. C45 was not started.
- What Was Done: state v2 creates user_messages, message_clauses, and input_focus_snapshots. Catalog rows are nodes. Outbox writes use the canonical outbox. Offline routing still uses planMessage after an offline ModelProtocolAdapter echo. A provider model keeps the validated router@1 clauses. SteeringMessageRouter.submit and FourRouteSteeringDispatcher.dispatchReadOnlyQuery are async. Route 1 can call AskOwnerResponderEngine and no longer throws READ_ONLY_LLM when the answer used the model. pauseFeature writes task_holds.reason user_pause and steering.control_state in meta. Route telemetry flushes to TelemetryDb when a telemetry path is set. DispatcherClausePort sends executor clauses to the four-route dispatcher. schema/state.sql was not edited. The steering barrel stays a stub for C45.
- What It Fixed: F-053 - steering no longer creates a second outbox or router_catalog, and pause/telemetry can land in state.db and telemetry.db. F-054 - a real router@1 clause is executed, Route 1 accepts an owner answer that called the model, and holds use user_pause.
- Verification Run & Results: pnpm install exit 0; pnpm build exit 0; pnpm typecheck exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/db test exit 0, Test Files 67 passed (67), Tests 374 passed (374), 0 skipped; pnpm --filter @ef-harness/steering test -- router dispatcher exit 0, Test Files 5 passed (5), Tests 35 passed (35), 0 skipped; node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C45 not started. main not merged.

## [C45] - Multi-interpretation holds, question arbiter, and cold-open reentry
- Subagent Role: integrator-worker
- Commit SHA & Subject: 3e8e9c1 integrate: wire steering m3 barrels/seams (`3e8e9c18e84f37c58ae4bbbe526b63b189905d36`)
- Branches Merged: task/115-multi-interpretation-hold-engine (`2c95cd8dcecbc0acf9ce90369df4b9abd30a864c`) as `f6e78e0`; task/116-shared-question-queue-arbiter (`2370d7abfef49a62aa9e1cd21e77eed90e94b89c`) as `00aedbe`; task/130-reentry-reconciliation-welcome-back (`a92052c78a578af4618d8ef69fbfe854442911ee`) as `82b6ae1`. No dirty-worktree patch.
- Findings Fixed: F-053 (C45 slice: holds, questions, and reentry on ProjectStateDb; no private task_runtime or task_holds DDL; no qa_* shadow tables; telemetry stays out of state.db; attempts are parked with attempt_checkpoints), F-054 (C45 slice: 114 hold placement writes canonical task_holds, and ColdOpenReconciler reads git-engine, planner view manifests, and inbox_items without clicking Resume). C44 router and dispatcher were not redone. C46 was not started.
- What Was Done: state v2 adds hold_reason_details, task_checkpoints, feature_heads, ambiguous_readings, hold_reading_hits, clarification_cards, quarantined_candidates, and ambiguity_reminders. openHoldDatabase opens canonical state.sql plus that migration and does not create task_runtime or task_holds. SharedQuestionArbiter stores cards in inbox_items and active waiters in inbox_subscribers. Domain status retired is stored in the payload and the inbox status is dismissed. Settled facts, wakes, pending replies, and question holds live in meta, not qa_* tables. Interruption metrics use schema/telemetry.sql on telemetry.db and refuse to create telemetry inside state.db. ProjectReentryStore writes attempts.state parked and an attempt_checkpoints row. durableTaskHolds places user_pause on task_holds. Cold open uses commandIsReadOnly from git-engine, loadManifest from planner, and inbox_items, and leaves the gate in REENTRY_AWAITING_RESUME. The steering barrel exports router, dispatcher, holds, questionArbiter, and reentry. WelcomeBackScreen is exported from the renderer barrel. schema/state.sql, package.json, and pnpm-lock.yaml were not edited.
- What It Fixed: F-053 - opening holds against state.db no longer crashes on existing task_runtime, the question queue no longer writes qa_inbox_items, and reentry no longer records CHECKPOINTED. F-054 - the dispatcher hold port and the cold-open reconciler share the landed steering modules and the canonical databases.
- Verification Run & Results: pnpm install --frozen-lockfile exit 0; pnpm build exit 0; pnpm typecheck exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/db test exit 0, Test Files 67 passed (67), Tests 374 passed (374), 0 skipped; pnpm --filter @ef-harness/steering test exit 0, Test Files 16 passed (16), Tests 102 passed (102), 0 skipped; pnpm --filter @ef-harness/renderer test exit 0, Test Files 2 passed (2), Tests 4 passed (4), 0 skipped; node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C46 not started. main not merged.

## [C46] - Governor telemetry, hysteresis footprints, and three-pool capacity
- Subagent Role: integrator-worker
- Commit SHA & Subject: 0185622 integrate: wire governor telemetry/pools (`0185622da520de54c4914a2fa1c15d995f08d9be`)
- Branches Merged: task/117-governor-windows-telemetry (`dcee6821b371e82ac7e9e592b10d0e9989e2b54a`) as `1b8afd9`; task/118-governor-hysteresis-footprints (`865cae260c52363f6f7eb6fc51cec7bf2b93b55d`) as `4bd2ad6`; task/119-three-pool-capacity-scheduler (`b9a1b25532643b0aaa6a1d2934af50b85b0c089b`) as `9a7a21e`. Wire commit on top. No dirty-worktree patch from C45.
- Findings Fixed: F-055 (C46 slice: items 1–3 and the Win32 helper half of item 5 — real collector, uppercase pressure, 14-metric footprints on GlobalBrokerDb, prebuilt helper before csc, no posix fallback on win32), F-045 (C46 slice only: HeftCriticalPathScheduler and ThreePoolCapacityScheduler accept uppercase GovernorPressure and a WorkloadFootprint). Vault dual-DB and waiting_on_human_step stay C47. Crew preset, modelId dispatch, plan-preview, and 24h auto-start were not redone. C45 was not redone. C47 was not started.
- What Was Done: GovernorPressure stays GREEN|YELLOW|ORANGE|RED in @ef-harness/shared-contracts. normalizeGovernorPressure accepts legacy case only at ingress. PressureHysteresisStateMachine keeps readonly pressure, adds subscribe((level) => void) beside the object listener, and sample() observes then returns the level. applyGovernorPressure feeds that sample into ThreePoolCapacityScheduler.setPressure, HeavyLaneSemaphore.setPressure, and DiskHeadroomGuard.observe, and reads GpuWhisperPriorityArbiter.headroomMb on the same tick. Capacity pools store uppercase and no longer throw CapacityError on GREEN. LearnedFootprintStore writes the 14-metric calibration through GlobalBrokerDb. MigrationRunner applies additive global v2 columns (p90_mb, peak_ram_mb, peak_cpu_time_ms, disk_write_bytes, wall_clock_ms, high_watermark_mb, predicted_mb, peak_ram_samples_json). schema/global.sql and schema/state.sql were not edited. The Win32 collector throws TelemetryError instead of constructing PosixFallbackTelemetryProvider. compileHelper prefers a real MZ win32-helper.exe, then csc.exe. packages/governor/scripts/ensure-win32-helper.mjs exits 0 on Linux when csc is absent and does not check in a stub exe. The C# helper source stays. Governor references @ef-harness/db. HeftCriticalPathScheduler.scheduleWithFootprints merges wallClockMs into the exec override after coercing pressure. Planner re-exports the shared normalizeGovernorPressure and does not import governor.
- What It Fixed: F-055 — Windows telemetry no longer silently substitutes the posix provider, pressure no longer crashes the pool scheduler on uppercase, and learned footprints persist the calibration columns in global.db. F-045 — the heft scheduler and the three-pool scheduler share uppercase pressure, and a learned wall-clock footprint shortens the critical path. GREEN→YELLOW→ORANGE→RED through sample into setPressure throws 0 errors and subscribe fires YELLOW, ORANGE, RED.
- Verification Run & Results: pnpm build and pnpm typecheck (both `tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/governor test -- telemetry admission capacity-pools exit 0, Test Files 17 passed (17), Tests 81 passed | 1 skipped (82) (live-win32 describe.skipIf on Linux); pnpm --filter @ef-harness/planner test -- scheduler exit 0, Test Files 69 passed (69), Tests 377 passed (377), 0 skipped; pnpm --filter @ef-harness/db test exit 0, Test Files 67 passed (67), Tests 374 passed (374), 0 skipped; node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C47 not started. main not merged. task/162 and task/164 not merged.

## [C47] - DPAPI vault metadata and human-step holds
- Subagent Role: integrator-worker
- Commit SHA & Subject: 8cf8678 integrate: wire governor m3 barrels/seams (`8cf867815b64fcffdcebada0623d8e1f32b9a783`)
- Branches Merged: task/120-dpapi-secrets-vault-env-injection (`f1fad0a9cb2e3bdc9cb318bc49e8871d0e67bcd5`) as `05ef075`; task/121-human-step-probing-verification (`f8fb5d039371ad20d3a4d7e3f7dc73501c0a2b77`) as `d9f057a`. Wire commit on top. No dirty-worktree patch. C46 was not redone.
- Findings Fixed: F-055 (C47 slice: vault dual-DB and waiting_on_human_step). SqliteVaultMetadataStore no longer opens raw DatabaseSync handles on global.db and state.db. HumanStepStateStore no longer writes task_holds.reason waiting_on_human_step. C46 items 1–3 and the Win32 helper half of item 5 were left as landed.
- What Was Done: WindowsDpapiSecretsVault takes GlobalBrokerDb and ProjectStateDb and exposes storeSecret, readPlaintextForKernel, and deleteSecret. Metadata writes go through those single-writer handles, one file at a time, with no ATTACH. MigrationRunner v2 adds vault_secret_metadata on global.db and state.db, and human_steps plus human_step_counter on state.db. schema/global.sql and schema/state.sql were not edited. The local PacketSecurityRedactor is gone; the vault uses @ef-harness/shared-observability StreamingRedactor and PacketSecurityRedactor. Governor package.json depends on @ef-harness/db, shared-observability, sandbox, and planner. packages/governor/src/index.ts exports telemetry, admission, capacityPools, vault, and humanSteps, plus WindowsDpapiSecretsVault, RuntimeOnlyEnvInjector, LiveKeyTestRefusalGuard, HumanStepProbeRegistry, and AttestedVsVerifiedBadgePolicy. Human-step holds use reason governor and source human_step:<stepId>. isHoldReason rejects any other reason before insert. NTFS icacls stays the Windows implementation and is not invoked off win32. C46 uppercase pressure and the Win32 helper were not changed.
- What It Fixed: F-055 — vault metadata no longer opens a second writer on global.db and state.db, and human-step holds are rows HoldsSubmissionsRepo and HeftCriticalPathScheduler can accept. The governor barrel exports all five submodules.
- Verification Run & Results: pnpm install exit 0; pnpm build and pnpm typecheck (both `tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/governor test exit 0, Test Files 28 passed (28), Tests 118 passed | 1 skipped (119) (live-win32 describe.skipIf on Linux, unchanged from C46); pnpm --filter @ef-harness/db test exit 0, Test Files 67 passed (67), Tests 374 passed (374), 0 skipped; node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C48 not started. main not merged. task/162 and task/164 not merged.

## [C48] - Single app shell, phase presets, and pop-out windows
- Subagent Role: integrator-worker
- Commit SHA & Subject: ef283f1 integrate: wire desktop/renderer shell (`ef283f13662730eef6f7c4a68bbfd8cad87d4f68`)
- Branches Merged: task/122-single-app-shell-framework (`2c6aeffb1dfa3f46ce681f3cb17919f55d3b9d2d`) as `7e41b90`; task/123-phase-presets-popout-windows (`7a522a64c4127adbfd9a32ee6e7a45816e4936e3`) as `ded24e2`. Wire commit on top. No dirty-worktree patch. C47 was not redone.
- Findings Fixed: F-063 (react and react-dom declared on @ef-harness/renderer, BridgePayload and renderer NamedPipeClient removed, governor pressure stored as GREEN|YELLOW|ORANGE|RED, SharedHarnessdStream resets on stream_epoch instead of throwing, ShellLayoutContext.applyPreset/readCanvas/writeCanvas). F-027 (C48 slice: pop-out windows attach a distinct MessagePort and do not replace the primary window port; C26 frame reassembly in PipeClientBridge was left as landed).
- What Was Done: Merged task 122 then task 123. apps/renderer/package.json depends on react, react-dom, @types/react, and @types/react-dom. SingleAppShell takes an injected preload MessagePort. Outbound calls are JsonRpcRequestSchema documents: events.subscribe, snapshot.get, build.stop, build.pauseAll, and build.start, each mutating call carrying a non-empty op_id. The landed RPC catalog has no run.stop, run.pause, or run.resume, so those names were not added. Resume uses build.start. readPressure stores normalizeGovernorPressure output, so lowercase and uppercase ingress both become GREEN|YELLOW|ORANGE|RED. ShellLayoutContext.applyPreset(preset, reason) drives phase, center tab, left rail, and inspector, and readCanvas/writeCanvas keep one viewport. SharedHarnessdStream tracks streamEpoch, clears lastSeq and the ring on epoch change, ignores a non-advancing seq, and caps history at 256. PipeClientBridge publishes events.batch frames into that stream and posts them to the utility parent. startDesktopMain in apps/desktop/src/bootstrap/main.ts (the Task 067 main; there is no apps/desktop/src/main.ts) constructs PopOutWindowCoordinator on the same stream and opens each pop-out with its own renderer-port window id. schema/** was not edited. task/162 and task/164 were not merged.
- What It Fixed: F-063 — the shell can speak the landed preload RPC, keep uppercase governor samples, survive a daemon restart at seq 1, and accept PhaseWorkspaceController.applyPreset. F-027 — a pop-out window is another entry in the utility port map, so the primary window keeps its port.
- Verification Run & Results: pnpm install exit 0; pnpm build and pnpm typecheck (both `tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/desktop test exit 0, Test Files 4 passed (4), Tests 20 passed (20), 0 skipped; pnpm --filter @ef-harness/renderer test -- shell presets exit 0, Test Files 6 passed (6), Tests 41 passed (41), 0 skipped; node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 commit hook verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C49 not started. main not merged. task/162 and task/164 not merged.

## [C49] - Board cockpit and health signals
- Subagent Role: integrator-worker
- Commit SHA & Subject: b91b02e integrate: wire cockpit board/health (`b91b02e2c204e4308b1b4adced77baea921eea7c`)
- Branches Merged: task/124-board-cockpit-seven-lanes (`3bb233b08aa06410eb212ce2428bff87fd080b9e`) as `bd0f068`; task/125-board-health-signals-explainer (`20d6ff13a52bcc15ee748572d358f2f56cd02e72`) as `4399d8d`. Wire commit on top. No dirty-worktree patch. C48 was not redone.
- Findings Fixed: F-064 (daemon projects StateDbBoardRow plus pool capacity into DaemonStore, BoardCockpitView mounts attachHealthSlots, cockpit-explainer@1 uses CockpitExplainerV1Schema from shared-contracts, health metrics dispatch through preload to TelemetryDb).
- What Was Done: Merged task 124 then task 125. apps/daemon snapshot.get now includes sections.board from a join of task_runtime, nodes, task_holds, inbox_items, inbox_subscribers, and depends_on edges. Capacity uses the 16 GB class published by ThreePoolCapacityScheduler (thinking 12, warm execution 2) counted from those rows, including merge_queue_items. cockpit.explain validates the clicked model payload with getPromptContract("cockpit-explainer@1").output, which is CockpitExplainerV1Schema, and does not call a model on board load. telemetry.metric enqueues kind metric and flushes TelemetryDb. The duplicate renderer CockpitExplainerV1Schema class is gone. OnDemandCockpitExplainer validates with the shared schema, maps the two-sentence text into bullets, and rejects unknown evt- ids and essays. PreloadTelemetryLog posts metric rows. The renderer does not open telemetry.db and gained no node:* imports. DaemonStore keeps a board slice and BoardDaemonStore satisfies DaemonStorePort. BoardCockpitView.bindStore paints attachHealthSlots on the cards in frame. schema/**, package.json, and pnpm-lock.yaml were not edited. task/162 and task/164 were not merged.
- What It Fixed: F-064 — the board can read a daemon projection of task, hold, and inbox rows plus pool capacity, health slots render on the cards, the explainer uses the landed cockpit-explainer@1 schema, and health metrics are a preload dispatch into telemetry.db.
- Verification Run & Results: pnpm build and pnpm typecheck (both `tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/daemon test exit 0, Test Files 4 passed (4), Tests 20 passed (20), 0 skipped; pnpm --filter @ef-harness/renderer test -- shell cockpit-board cockpit-health exit 0, Test Files 18 passed (18), Tests 79 passed (79), 0 skipped; node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 commit hook verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C50 not started. main not merged. task/162 and task/164 not merged.

## [C50] - Worker inspector, calm inbox, and budget wind-down stops
- Subagent Role: integrator-worker
- Commit SHA & Subject: 21efed4 integrate: wire inspector/inbox/budget-stops (`21efed454b17bfc25b64559226629d02f1ca0647`)
- Branches Merged: task/126-worker-inspector-panel (`3dce5cd5cd3511424998344759e24a69bd5ce7db`) as `437af80`; task/127-calm-notification-inbox-ui (`5b912912585f75a96041b1bccad011f8e7965db4`) as `dd52e5c`; task/128-budget-winddown-stop-card-wip (`a8ca2fd800d87bd427e78f711aa370d62faf8f44`) as `3456df7`. Wire commit on top. No dirty-worktree patch. C49 was not redone.
- Findings Fixed: F-065 (CreditLimitedStream queues range reads instead of throwing RangeLimitError; daemon JSON-RPC backs inspector fetch/slice/read and inbox reconcile/storeSecret/runProbe; stop_events and reservations persist through ProjectStateDb and BudgetLedger; WIP handoff uses the git-engine binary instead of an ambient PATH git).
- What Was Done: Merged task 126, then 127, then 128. CreditLimitedStream holds callers past INITIAL_STREAM_CREDITS and grants the next waiter when a read finishes. apps/daemon registers fetchDiffRange, fetchLogChunk, fetchScreenshot, locateLineWindow, sliceForTask, readResult, reconcile, storeSecret, and runProbe. locateLineWindow uses SeekableLogReader. sliceForTask compiles a one-node graph with KnowledgePacketSlicer. readResult reads handoff_artifacts on the daemon writer. reconcile opens the question arbiter and calls StaleReplyReconciler.receive. storeSecret uses WindowsDpapiSecretsVault and still throws dpapi_windows_only off win32. runProbe calls HumanStepProbeRegistry.checkAgain. StreamCreditGrantSchema and stream.credit were not changed. StopEventStore inserts the v2 stop_events columns (occurred_at, checkpoint_shas) through ProjectStateDb and does not exec a private DDL. AtomicBudgetReservationLedger reserves and settles through BudgetLedger with an optional AllowanceWindowPort left unbound for C54. WipBranchHandoffExporter spawnSync uses bundled MinGit when EF_HARNESS_RESOURCES provides one, otherwise git, with scrubbed env. The renderer product tree has no node:* imports (task 126 Buffer uses became TextEncoder and TextDecoder). schema/** was not edited. task/162 and task/164 were not merged.
- What It Fixed: F-065 — inspector range reads wait for stream credit instead of throwing, the daemon serves the inspector and inbox methods, and a hard stop writes stop_events plus budget reservations and checkpoints through MinGit.
- Verification Run & Results: pnpm install exit 0; pnpm build and pnpm typecheck (both `tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/steering test exit 0, Test Files 21 passed (21), Tests 121 passed (121), 0 skipped; pnpm --filter @ef-harness/daemon test exit 0, Test Files 5 passed (5), Tests 21 passed (21), 0 skipped; pnpm --filter @ef-harness/renderer test -- cockpit-inspector cockpit-inbox stop-card exit 0, Test Files 24 passed (24), Tests 118 passed (118), 0 skipped; node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C51 not started. main not merged. task/162 and task/164 not merged.

## [C51] - Desktop lifecycle, park-first updater, and diagnostics export
- Subagent Role: integrator-worker
- Commit SHA & Subject: 085db78 integrate: wire desktop/daemon lifecycle/updater/diagnostics (`085db7888ba5b4fb7bd95184e92118a64cffa3be`)
- Branches Merged: task/131-electron-desktop-lifecycle (`304c4e7358f94a23e0a233b191b293f067177d74`) as `49195ed`; task/132-component-downloader-park-updater (`f89dbc1a27131042621d79a9d43eefd008c42fc7`) as `01b9880`; task/133-diagnostics-health-bundle-exporter (`ab4387bb7d73fc37588f24090a8254988faace1a`) as `3a99028`. Wire commit on top. No dirty-worktree patch. C50 was not redone.
- Findings Fixed: F-066 (named-pipe daemon.shutdown and run.pause replace HTTP /lifecycle/shutdown; PowerMonitorSleepReconciler calls ColdOpenReconciler.reconcile; electron-updater 6.8.11 plus steering, governor, and db are wired into the desktop; CheckpointSchemaUpcasterRegistry uses MigrationRunner and AttemptCheckpointRepo; rebuildTelemetryDatabase closes TelemetryDb before deleting telemetry.db, -wal, and -shm; DiagnosticsHealthView mounts in the renderer with no node:* imports).
- What Was Done: Merged task 131, then 132, then 133. LifecycleRouter handles daemon.shutdown, run.pause, and lifecycle.power and does not listen on localhost. HarnessDaemon dispatches those methods on the named pipe. detach_ui_keep_running stays up; drain_and_exit still replies and exits. Desktop mountDesktopLifecycle is called from startDesktopMain. Wake reconciliation calls ColdOpenReconciler.reconcile with a ColdOpenInput. ParkFirstAutoUpdater uses a lazy electron-updater port, DiskHeadroomGuard, a verified MigrationRunner backup, and run.pause before restart. Diagnostics reads and rebuilds telemetry.db through TelemetryDb. A corrupt telemetry file stays unavailable and does not rebuild over state.db. The renderer diagnostics center tab renders DiagnosticsHealthView. schema/** was not edited. task/162 and task/164 were not merged. The bundle zip listing uses unzip because GNU tar 1.35 does not read zip archives.
- What It Fixed: F-066 — shutdown and pause are pipe RPCs, sleep resume uses the landed cold-open reconciler, updates park through the daemon before electron-updater installs, checkpoints go through MigrationRunner and AttemptCheckpointRepo, and telemetry rebuild closes the live database before unlinking the files. The diagnostics bundle redacts canaries (secretCount stays 0 on the daemon preview path).
- Verification Run & Results: pnpm install exit 0; pnpm build and pnpm typecheck (both `tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/desktop test exit 0, Test Files 12 passed (12), Tests 57 passed (57), 0 skipped; pnpm --filter @ef-harness/daemon test exit 0, Test Files 15 passed (15), Tests 73 passed (73), 0 skipped; pnpm --filter @ef-harness/renderer test -- diagnostics exit 0, Test Files 25 passed (25), Tests 121 passed (121), 0 skipped (pnpm forwarded `--`, so vitest ran the renderer suite); node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C52 not started. main not merged. task/162 and task/164 not merged.

## [C52] - M3 parallel exit gate
- Subagent Role: integrator-worker
- Commit SHA & Subject: 13e7138 integrate: wire m3-exit-gate real stack (`13e71381780ed6db39be815f7f9ebddf0cf245cf`)
- Branches Merged: task/134-m3-parallel-exit-gate (`7f37eee`) as `f599611bf05f51ecdc91e37a72d4a997d867cb50`. Wire commit on top. No dirty-worktree patch. C51 was not redone.
- Findings Fixed: F-056 (M3ParallelBenchmarkRunner, the scale certifier, and the steering/undo suite call the landed planner, integrator, steering, governor, renderer, db, and Task 105 M2 runner instead of local stand-ins).
- What Was Done: Merged task 134, then replaced the fake Heft scheduler, merge queue, DPAPI vault, hidden suite, and governor/hold/stop doubles with barrel imports. Speedup is the real Heft projection against the Task 105 sequential cassette (2820). The hidden suite is one real M2KitchenE2eBenchmarkRunner run (29/29). CoordinatorWriteQueue serves the 50-worker task_holds probe. BoardCockpitView is on the renderer barrel and paints 500 tasks inside 10 ms. WindowsDpapiSecretsVault is called as shipped and returns windows_only off win32, with no stand-in encryptor. productExecuted is true on the signed report. schema/** was not edited. task/162 and task/164 were not merged.
- What It Fixed: F-056 — the M3 exit gate executes the integrated stack, keeps a 0% hidden-suite drop against the cassette, and fails closed on an injected slow task_holds trace, a 22 ms board burst, a leaked pid, and a pre-resume claim.
- Verification Run & Results: pnpm install exit 0; pnpm build and pnpm typecheck (both `tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/e2e exec vitest run --config vitest.config.ts tests/m3-exit-gate.test.ts exit 0, Test Files 1 passed (1), Tests 7 passed (7), 0 skipped; node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C53 not started. Wave 4 proof gate not run. main not merged. task/162 and task/164 not merged.

---

## [Wave 4 Proof Gate] — C42–C52 stopped on steering timeout

- **Subagent Role & Model:** gate-auditor, grok-4.7
- **Commit on `harness/integration`:** `13e71381780ed6db39be815f7f9ebddf0cf245cf` (`integrate: wire m3-exit-gate real stack`)
- **Product fix SHA:** none
- **Result:** fail. Stopped. No product patch.

### What Was Done
- Verified `harness/integration` at `13e71381780ed6db39be815f7f9ebddf0cf245cf` (C52). Did not start C53. Did not merge `main`. Did not open a pull request. Did not edit product code. Did not push a new `harness/integration` commit. `git status --short` was empty before the gate and empty after the failed test. No spike test rewrote `REPORT.md`.
- The Wave 4 proof-gate command in `combination_task.md` is `pnpm --filter @ef-harness/e2e test -- m3-exit-gate`. The run also started the Wave 4 package filters from C42–C52. It stopped at the first non-zero exit and did not run the remaining filters.

### Verification Run & Results
- `git rev-parse HEAD`: `13e71381780ed6db39be815f7f9ebddf0cf245cf` (branch `harness/integration`)
- `pnpm install`: exit `0`
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `pnpm verify:diagrams`: exit `0` — `Merged 31 diagrams into ef-harness-complete.mmd (1219 lines)`
- `pnpm --filter @ef-harness/db test`: exit `0` — `Test Files 67 passed (67)`, `Tests 374 passed (374)`
- `pnpm --filter @ef-harness/mcp-server test`: exit `0` — `Test Files 2 passed (2)`, `Tests 18 passed (18)`
- `pnpm --filter @ef-harness/integrator test -- handoffs feature-branches`: exit `0` — `Test Files 29 passed (29)`, `Tests 179 passed (179)` (the extra arguments did not narrow the suite)
- `pnpm --filter @ef-harness/integrator test -- merge-queue ccr undo feature-integrator final-audit`: exit `0` — `Test Files 29 passed (29)`, `Tests 179 passed (179)`
- `pnpm --filter @ef-harness/steering test -- router dispatcher`: exit `0` — `Test Files 21 passed (21)`, `Tests 121 passed (121)` (the extra arguments did not narrow the suite)
- `pnpm --filter @ef-harness/steering test`: exit `1` — `Test Files 1 failed | 20 passed (21)`, `Tests 1 failed | 120 passed (121)`. `FAIL tests/reentry/cold-open-reconciler.test.ts > ColdOpenReconciler > simulates offline edits, manual commits, branch drift, and lockfile drift without writing the repo` — `TestTimeoutError: Test timed out in 5000ms` (that case reported `16704ms`).
- Not run after the failure: governor telemetry filter, `pnpm --filter @ef-harness/planner test -- scheduler`, full governor, desktop, daemon, the four renderer filters, and `pnpm --filter @ef-harness/e2e test -- m3-exit-gate`.
- `git status --short`: exit `0` — clean (empty output)
- Not done: C53 not started. main not merged.

---

## [Wave 4 Proof Gate rerun] — C42–C52 pass at the same tip

- **Subagent Role & Model:** gate-auditor, grok-4.7
- **Commit on `harness/integration`:** `13e71381780ed6db39be815f7f9ebddf0cf245cf` (`integrate: wire m3-exit-gate real stack`)
- **Product fix SHA:** none
- **Result:** pass. Flake. No product patch.

### What Was Done
- `git fetch origin && git checkout harness/integration && git reset --hard origin/harness/integration`. `git rev-parse HEAD` is `13e71381780ed6db39be815f7f9ebddf0cf245cf`. Did not start C53. Did not merge `main`. Did not force-push. Did not edit product code or test assertions. Did not push `harness/integration`.
- The prior `TestTimeoutError` on `tests/reentry/cold-open-reconciler.test.ts` (`simulates offline edits, manual commits, branch drift, and lockfile drift without writing the repo`, 5000ms, reported 16704ms) did not reproduce. Two full `pnpm --filter @ef-harness/steering test` runs after `pnpm build` both passed 21 files, 121/121. Treated as a flake. No timeout change.
- A cold tree had no `node_modules` or `dist`. `pnpm install --frozen-lockfile` and `pnpm build` were local setup only. The first steering invocation, before `dist` existed, exited 1 with `Failed to resolve entry for package "@ef-harness/db"` and ran no tests. That is not the gate timeout.
- `pnpm --filter @ef-harness/planner test -- scheduler` first exited 1 because Playwright Chromium was missing (`HumanStepRequired('install_playwright_chromium')`, 11 failed | 366 passed). `pnpm exec playwright install chromium` then the same command passed 377/377. No product file changed. Same browser prerequisite as the Wave 2 verifier rerun.
- Package filters append `--`, so the extra names did not narrow governor, planner, renderer, or e2e. Each of those commands ran that package's full suite.
- Governor still skips the live Windows telemetry describe on Linux (`describe.skipIf` in `packages/governor/tests/telemetry/live-win32.test.ts`). Exit 0. Same 1 skipped test recorded for C46 and C47. Assertions were not changed.

### Verification Run & Results
- `git rev-parse HEAD`: `13e71381780ed6db39be815f7f9ebddf0cf245cf` (branch `harness/integration`)
- `pnpm install --frozen-lockfile`: exit `0`
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm --filter @ef-harness/steering test` (before build): exit `1` — 21 files failed to load, 0 tests (`@ef-harness/db` entry missing)
- `pnpm --filter @ef-harness/steering test` (run 1): exit `0` — `Test Files 21 passed (21)`, `Tests 121 passed (121)`, duration 6.72s
- `pnpm --filter @ef-harness/steering test` (run 2): exit `0` — `Test Files 21 passed (21)`, `Tests 121 passed (121)`, duration 5.28s
- `pnpm --filter @ef-harness/governor test -- telemetry admission capacity-pools`: exit `0` — `Test Files 28 passed (28)`, `Tests 118 passed | 1 skipped (119)` (extra arguments did not narrow)
- `pnpm --filter @ef-harness/planner test -- scheduler` (before Chromium): exit `1` — `Test Files 3 failed | 66 passed (69)`, `Tests 11 failed | 366 passed (377)`, `HumanStepRequired('install_playwright_chromium')`
- `pnpm exec playwright install chromium`: exit `0`
- `pnpm --filter @ef-harness/planner test -- scheduler` (after Chromium): exit `0` — `Test Files 69 passed (69)`, `Tests 377 passed (377)` (extra arguments did not narrow)
- `pnpm --filter @ef-harness/governor test`: exit `0` — `Test Files 28 passed (28)`, `Tests 118 passed | 1 skipped (119)` (live-win32)
- `pnpm --filter @ef-harness/desktop test`: exit `0` — `Test Files 12 passed (12)`, `Tests 57 passed (57)`
- `pnpm --filter @ef-harness/daemon test`: exit `0` — `Test Files 15 passed (15)`, `Tests 73 passed (73)`
- `pnpm --filter @ef-harness/renderer test -- shell presets`: exit `0` — `Test Files 25 passed (25)`, `Tests 121 passed (121)` (extra arguments did not narrow)
- `pnpm --filter @ef-harness/renderer test -- shell cockpit-board cockpit-health`: exit `0` — `Test Files 25 passed (25)`, `Tests 121 passed (121)`
- `pnpm --filter @ef-harness/renderer test -- cockpit-inspector cockpit-inbox stop-card`: exit `0` — `Test Files 25 passed (25)`, `Tests 121 passed (121)`
- `pnpm --filter @ef-harness/renderer test -- diagnostics`: exit `0` — `Test Files 25 passed (25)`, `Tests 121 passed (121)`
- `pnpm --filter @ef-harness/e2e test -- m3-exit-gate`: exit `0` — `Test Files 4 passed (4)`, `Tests 14 passed (14)`, 0 skipped (full e2e package: m1, m2, m3, smoke; extra arguments did not narrow)
- `git status --short`: exit `0` — clean (empty output)
- Product code changed: no
- Not done: C53 not started. `main` not merged. `harness/integration` not pushed.

## [C53] - Signed provider policy, API keys, and ChatGPT sign-in
- Subagent Role: integrator-worker
- Commit SHA & Subject: e5bee6c integrate: wire providers policy/api-keys/siwc (`e5bee6c2a727a51c48063989c6b71246f841f1c0`)
- Branches Merged: task/135-signed-provider-policy-engine (`e6934db31fef2728c433d9f522072da675b345b1`) as `5484dcab71b30b2ac0aa9c535cf7a42ac2e3dc96`; task/136-api-key-onboarding-pricing (`80e6ae811c1d32a914210d9abeca8ecdf1d7cb00`) as `b4256ff8226afcbac1736adc30dee707af1d5fbc`; task/137-sign-in-with-chatgpt-oauth (`8ffeebd60e73805485fe05cbe789b0c5d85560a9`) as `f639fd9d69ae3327853b59e1218343ac412968de`. Wire commit on top. No dirty-worktree patch. C52 was not redone. The Wave 4 proof gate was not rerun.
- Findings Fixed: F-057 (C53 slice, tasks 135–137). SignedProviderPolicyEngine, ApiConnectionManager, and ChatGptSignInOAuth share GlobalBrokerDb and WindowsDpapiSecretsVault. Tasks 138–140 remain for C54.
- What Was Done: Merged task 135, then 136, then 137. This starts Wave 5. The existing global v2 migration `global-v2-footprint-calibration` now also creates `policy_history`, `connection_profiles`, and `model_weights`. `connections.route` stays unconstrained, so `api_key`, `siwc`, `openrouter_oauth`, `copilot_sdk`, `cursor_sdk`, and `local` share one file. schema/** was not edited and no second global v2 was added. GlobalDbPolicyPort, LocalGlobalDbConnections, and SqliteSiwcInstallationStore open GlobalBrokerDb instead of a private DatabaseSync. LocalDpapiSecretsVault and SiwcDpapiSecretsVault call WindowsDpapiSecretsVault (`storeSecret`, `readPlaintextForKernel`, `deleteSecret`). The ephemeral `randomBytes(32)` `dpapi-vault.json` fallback is gone. Production constructors do not inject a material store; off win32 the real WindowsDpapiMaterialStore throws `dpapi_windows_only`. Tests inject MemoryMaterialStore. SignedProviderPolicyEngine now exposes `currentPriceTable()`, `readSiwcPolicy()`, `copilotPremiumMultipliers()`, and `plannerRoster()` (VersionedModelRoster from `@ef-harness/planner`). `provider-policy.json` was not edited. ZeroTokenApiKeyValidator still rejects `sk-ant-oat*` and `claude setup-token`. `@ef-harness/providers` depends on db, governor, planner, and shared-observability and imports those barrels only. The providers barrel names the three landed modules so C54 can keep them. task/162 and task/164 were not merged. Tasks 138–140 were not merged.
- What It Fixed: F-057 for tasks 135–137 — one global.db holds an API-key connection and a SIWC connection side by side without a route CHECK failure, and WindowsDpapiSecretsVault round-trips a key across reopen with the plaintext absent from the at-rest bytes.
- Verification Run & Results: pnpm install exit 0 (lockfile updated for the four new workspace dependencies); pnpm build and pnpm typecheck (both `tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/db test exit 0, Test Files 67 passed (67), Tests 374 passed (374); pnpm --filter @ef-harness/providers test -- policy api-keys siwc exit 0, Test Files 13 passed (13), Tests 68 passed (68), 0 skipped; node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C54 not started. main not merged. task/162 and task/164 not merged.

## [C54] - OpenRouter, Copilot/Cursor auth, and allowance pacing
- Subagent Role: integrator-worker
- Commit SHA & Subject: b465bfd integrate: wire providers pacing/auth (`b465bfde289cd418741ac2dcee4687591f716353`)
- Branches Merged: task/138-openrouter-oauth-local-models (`01daab9ca963ffb28efc4e08ac684fe44fa2dee7`) as `c14b6f28257147cf6cb95e9b64197d30d5af69b8`; task/139-copilot-cursor-subscription-auth (`7475bf86ac0e3e376750a5aac98f06421116b798`) as `2be74bed6146dc39cf74c98e0d78f682f0414314`; task/140-broker-allowance-pacing-aimd (`ab3b3349d5f216a725c2c7889d32e9cf7a123f15`) as `ae60c954668def221358f193c89cfa2a601a3f14`. Wire commit on top. No dirty-worktree patch. C53 was not redone. C55 was not started.
- Findings Fixed: F-057 (C54 slice, tasks 138–140) and F-065 (allowance-window binding). OpenRouter, Copilot/Cursor, and AllowancePacingController share GlobalBrokerDb and WindowsDpapiSecretsVault. BudgetWindDownController reads remaining ppm through AllowanceWindowPort. The C50 inspector/inbox/stop_events slice of F-065 was already landed at 21efed4 and was not redone.
- What Was Done: Merged task 138, then 139, then 140. BrokerOpenRouterVault and LocalWindowsDpapiSecretsVault call WindowsDpapiSecretsVault (`storeSecret`, `readPlaintextForKernel`, `deleteSecret`). The XOR `^ 0x5a` vault and the `metadata_json` column on connections are gone. Copilot and OpenRouter profiles stay in `connection_profiles`; pacing documents stay in `settings` under `allowance-pacing:${connectionId}` so C53 api-key and SIWC profiles are not overwritten. `connection_windows` and `model_weights` are written inside `global.transaction` and survive GlobalBrokerDb reopen. InMemoryGlobalConnectionWindowRepo remains a test double. The pacing simulator uses BrokerGlobalConnectionWindowRepo. applyAllowanceWeights and rosterWithPolicyAndPacing call VersionedModelRoster from `@ef-harness/planner`. PacingAllowanceWindow matches AllowanceWindowPort so steering does not import providers and providers do not import steering. Production constructors do not inject a material store. Tests inject MemoryMaterialStore. schema/**, package.json, and pnpm-lock.yaml were not edited. task/162 and task/164 were not merged. Fallback-guard (C55) was not added to the providers barrel.
- What It Fixed: F-057 for tasks 138–140 — one global.db holds copilot_sdk and local routes together, WindowsDpapiSecretsVault stores the Copilot token with the plaintext absent from the at-rest export, and connection_windows plus k[model] survive reopen. F-065 allowance binding — BudgetWindDownController refuses resume when the pacing window remaining ppm is 0.
- Verification Run & Results: pnpm build and pnpm typecheck (both `tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/providers test exit 0, Test Files 31 passed (31), Tests 158 passed (158), 0 skipped; pnpm --filter @ef-harness/steering test -- budget-stops exit 0, Test Files 21 passed (21), Tests 122 passed (122); pnpm --filter @ef-harness/planner test -- crew-levels exit 0, Test Files 69 passed (69), Tests 377 passed (377) (extra arguments did not narrow; Playwright Chromium was installed so the package suite could finish); node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C55 not started. main not merged. task/162 and task/164 not merged.

## [C55] - Connections UI and runtime-adapter core supervision
- Subagent Role: integrator-worker
- Commit SHA & Subject: 8f25bca integrate: wire connections ui + runtime-adapters core (`8f25bca7319a7a9c5b1b6f2e6ca6c8304711a639`)
- Branches Merged: task/141-no-silent-fallback-connections-ui (`706780047ddd49d48504d56dc0aa7178157f1639`) as `25dd59191cf101dc6392222ac34ac0b1de44767f`; task/142-runtime-adapter-core-supervision (`e50d00acc4690bed7b76c833091d6d5233868cc4`) as `9198f4f0cc12f68080acb2cbf7f731cd606bb564`. Wire commit on top. C53 and C54 were not redone. Tasks 143–146 were not merged.
- Findings Fixed: F-058 (connections UI slice), F-059 (C55 adapter contract slice), F-060 (C55 core supervision slice). Console-key detection rejects subscription tokens. Usage receipts and key storage leave the renderer. AgentRuntimeAdapter freezes the ten methods. The in-process Windows job helper is gone. Tasks 143–146 and the acp/codex supervision leftovers stay for C56.
- What Was Done: Merged task 141, then 142. detectPastedKeyProvider returns anthropic_console only for the console prefix and rejects oat and setup-token with ANTHROPIC_COMPLIANCE_MESSAGE. Renderer connections no longer import node:sqlite or hold a vault; they post connections.saveKey and connections.usage through shared-contracts schemas that stay outside the frozen 29-method RPC union. The daemon persists public receipts as telemetry kind metric schema usage-receipt@1 and saves a console key through WindowsDpapiSecretsVault and ApiConnectionManager offline. saveConnectionKey rejects oat before constructing the vault. Production constructors do not inject a material store; off win32 WindowsDpapiMaterialStore throws dpapi_windows_only. FallbackGuardPort matches evaluateScreenFallback. NoSilentPaidFallbackGuard is exported from the providers barrel. AgentRuntimeAdapter methods are probe, authStatus, startSession, sendTurn, interrupt, resume, respondPermission, usage, terminate, and dispose, with SessionStartSpec attemptId, taskId, modelId, and connectionId. respondPermission, usage, terminate, and dispose return promises. steer and events remain extra methods on the supervised runtime. windows-job.ts (Atomics.wait) is deleted. OsJobSupervisor uses WindowsJobObjectManager on win32 and PosixProcessGroupSupervisor otherwise. The unit-test job double kills a POSIX process group and does not call taskkill. runtime-adapters depends on corpus, db, governor, mcp-server, providers, sandbox, shared-contracts, and shared-observability and references them from the package barrels. schema/** was not edited. task/162 and task/164 were not merged.
- What It Fixed: F-058 — an oat paste is blocked in the renderer and in CompliancePolicyLocks, and apps/renderer/src/connections has no node:sqlite. F-059 for the C55 contract — assertAgentRuntimeAdapter sees the frozen method list and the extra session fields. F-060 for core — supervision no longer waits inside the adapter package; the live job path is the sandbox job manager.
- Verification Run & Results: pnpm install exit 0 (lockfile updated for the new workspace dependencies); pnpm build and pnpm typecheck (both `tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/providers test exit 0, Test Files 32 passed (32), Tests 174 passed (174), 0 skipped; pnpm --filter @ef-harness/renderer test -- connections exit 0, Test Files 27 passed (27), Tests 135 passed (135) (extra arguments did not narrow; Playwright Chromium was installed so the package suite could finish); pnpm --filter @ef-harness/runtime-adapters test -- core exit 0, Test Files 5 passed (5), Tests 25 passed (25), 0 skipped (extra arguments did not narrow); pnpm --filter @ef-harness/daemon exec vitest run tests/connections exit 0, Test Files 1 passed (1), Tests 3 passed (3); node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C56 not started. main not merged. task/162 and task/164 not merged. Tasks 143–146 not merged.

## [C56] - Generic ACP, Codex, and Copilot runtime adapters
- Subagent Role: integrator-worker
- Commit SHA & Subject: 677564a integrate: wire acp/codex/copilot adapters (`677564aa7eb5eb865f845af00554ed832585f82c`)
- Branches Merged: task/143-generic-acp-adapter (`4ff24252cfe97eaccda9005d247ca3cac4d6dcc6`) as `f6363f587903fcc9baad17bf640cfab4ec44b3db`; task/144-codex-runtime-adapter (`2a84057bfa66f60148aa62458ab126dd1274f2dd`) as `abe244d16c6382df6a61c42fcbec2ce4ed0a5c77`; task/145-copilot-runtime-adapter (`5f2d8c73674285641bbfcd685985a13a8fc581e9`) as `bd49a8cccbe866570e925c7c39a2d7186c6caaa1`. Wire commit on top. No dirty-worktree patch. C55 was not redone. Task 146 stays for C57.
- Findings Fixed: F-059 (C56 adapter contract slice) and F-060 (C56 job and proxy slice). GenericAcpAdapter.probe reports ready. Codex authStatus is async. Copilot resume accepts a string checkpoint ref. Production jobs use OsJobSupervisor. The discard-port proxy default is gone. Cursor stays for C57.
- What Was Done: Merged task 143, then 144, then 145. GenericAcpAdapter, CodexRuntimeAdapter, and CopilotRuntimeAdapter each set runtime to acp, codex, or copilot and expose the ten frozen AgentRuntimeAdapter methods. AdapterRegistry.register accepts all three. CodexGenericAcpBridge and CopilotGenericAcp construct GenericAcpAdapter. CoreSupervisionPolicy, CoreCodexPolicy, and CoreCopilotPolicy delegate to DeterministicSupervisionPolicyEngine. Redirects are denied at the Codex and Copilot vendor boundary. OsWindowsJob and OsCopilotJob call OsJobSupervisor, which uses WindowsJobObjectManager on win32 and PosixProcessGroupSupervisor otherwise. sharedAllowlistProxy starts AllowlistProxyServer on a leased port in 41000–48999. LocalWindowsJob taskkill, killPid, InMemoryJobSupervisor, and DEFAULT_PROXY http://127.0.0.1:9 are not production defaults. packages/runtime-adapters/src/index.ts was left for C59. schema/**, package.json, and pnpm-lock.yaml were not edited. task/162 and task/164 were not merged.
- What It Fixed: F-059 for tasks 143–145 — the three adapters pass assertAgentRuntimeAdapter and probe, auth, session, turn, interrupt, resume, permission, usage, terminate, and dispose are present. F-060 for tasks 143–145 — child reaping goes through the sandbox job manager, and the live proxy URL comes from AllowlistProxyServer.proxyUrl.
- Verification Run & Results: pnpm build and pnpm typecheck (both `tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/runtime-adapters test exit 0, Test Files 13 passed (13), Tests 68 passed (68), 0 skipped (the package command does not take the extra core/acp/codex/copilot filter; the full suite ran, including those suites); node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C57 not started. main not merged. task/162 and task/164 not merged. Task 146 not merged.

## [C57] - Cursor, Claude Code, and Gemini CLI runtime adapters
- Subagent Role: integrator-worker
- Commit SHA & Subject: 809997c integrate: wire cursor/claude-code/gemini-cli adapters (`809997c4c416e28cfbd7770434673ef848f6a4ef`)
- Branches Merged: task/146-cursor-runtime-adapter (`b6c107e3df3ab412fce55c547ded1eeb109342c2`) as `5883d351381d27259692afd032c9c3a46b7fed25`; task/147-claude-code-headless-adapter (`de69e3e762b57a89f9ce172e3e09272461e2a941`) as `47ce263d3f50a2d2100a288819f08a160d5ced82`; task/148-gemini-cli-optional-adapter (`d200038304adddbe61939d516acdf8ffae953ca6`) as `029ceab35e009a07f778c71295c9797b8108782b`. Wire commit on top. No dirty-worktree patch. C56 was not redone. C58 was not started.
- Findings Fixed: F-059, F-060, and F-061 for tasks 146-148. Cursor, Claude Code, and Gemini CLI expose runtime ids cursor, claude-code, and gemini-cli and the ten async AgentRuntimeAdapter methods. Console auth rejects subscription tokens. Gemini stays off until GlobalBrokerDb.settings records consent. Production jobs, the allowlist proxy, and the attempt MCP lease are the shared sandbox and mcp-server services.
- What Was Done: Merged task 146, then 147, then 148. CursorAcpFallbackAdapter, InMemoryJobSupervisor, and LocalLoopbackProxy are gone; CursorGenericAcp constructs GenericAcpAdapter, and OsCursorJob, AllowlistCursorProxy, and AttemptMcpCursorLease are the production defaults. ClaudeCodeRuntimeAdapter defaults to OsClaudeJob, AllowlistClaudeProxy, and AttemptMcpClaudeLease. authStatus, usage, and respondPermission are async, and resume accepts a string checkpoint ref. Gemini opt-in defaults to BrokerGlobalSettingsStore over GlobalBrokerDb. The hardcoded http://127.0.0.1:46322/mcp endpoint and MemoryGlobalSettingsStore production default are gone. sharedAttemptMcp leases AttemptMcpServer, and LocalSupervisionPolicyEngine calls DeterministicSupervisionPolicyEngine. Runtime ids use the landed hyphenated ForeignRuntimeId values. No ~/.gemini path literal remains. schema/**, package.json, and pnpm-lock.yaml were not edited. task/162 and task/164 were not merged. The gemini JSON-RPC session client LocalGenericAcpAdapter remains so the existing fake CLI, quota errors, and permission request ids keep their assertions; it now attaches through OsWindowsJob.
- What It Fixed: F-059 for tasks 146-148 — assertAgentRuntimeAdapter passes for CursorRuntimeAdapter, ClaudeCodeRuntimeAdapter, and GeminiCliRuntimeAdapter. F-060 — cursor no longer falls back to an in-memory job or a discard-port proxy. F-061 for tasks 146-148 — Claude rejects oat and setup-token material, and Gemini fails closed until the settings row exists and then survives a GlobalBrokerDb reopen.
- Verification Run & Results: pnpm build and pnpm typecheck (both `tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/runtime-adapters test -- cursor claude-code gemini-cli exit 0, Test Files 22 passed (22), Tests 116 passed (116), 0 skipped (extra arguments did not narrow; the full package suite ran); node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C58 not started. main not merged. task/162 and task/164 not merged.

## [C58] - OpenCode runtime adapter and foreign checkpoint resume
- Subagent Role: integrator-worker
- Commit SHA & Subject: 0fb3fc1 integrate: wire opencode adapter + resume coordinator (`0fb3fc1f620f2b1f16683f42a354cc44093e176f`)
- Branches Merged: task/149-opencode-acp-runtime-adapter (`90dcdeadbe7de1028c143e1db3d1963e002ec097`) as `9d6a16d378e75be07fa2546b7f1b757e027cc6c4`; task/150-foreign-runtime-checkpoint-resume (`2cc34181b603c1965a994cb8e1b4bdd6f6cb1faf`) as `198cd1749f4d9d738cb80eba5b5c826ce86efbdf`. Wire commit on top. No dirty-worktree patch. C57 was not redone. C59 was not started.
- Findings Fixed: F-061 (OpenCode contract, job, and checkpoint slice) and F-066 (checkpoint upcaster connected through shared-contracts, not desktop). OpenCodeRuntimeAdapter exposes runtime opencode and the ten async AgentRuntimeAdapter methods. SqliteAttemptCheckpointStore writes schema/state.sql through openStateConnection and keeps native contract_versions siblings. Desktop lifecycle, updater, and diagnostics stayed out of this commit.
- What Was Done: Merged task 149, then 150. OpenCodeRuntimeAdapter defaults to OsOpenCodeJob (WindowsJobObjectManager on win32, PosixProcessGroupSupervisor otherwise, then SIGKILL of attached pids) and constructs GenericAcpAdapter on the opencode-acp profile. The JSON-RPC session client stays so the existing permission and fake ACP assertions hold. LocalDeterministicSupervisionPolicyEngine consults DeterministicSupervisionPolicyEngine when the local decision allows harness.run. Repo opencode.json is still generated aside from the harness lockdown. SqliteAttemptCheckpointStore no longer opens DatabaseSync or runs CREATE TABLE attempts. It seeds the real attempts graph, merges foreignRuntimeCheckpoint into contract_versions, and leaves pending_effects and numeric sibling keys in place. AttemptCheckpointRepo.read still supplies numeric siblings and rejects the nested object. ForeignRuntimeResumeCoordinator defaults to WorktreeSlotPool, SnapshotManager (developerCheckout false, local temp-index fallback), BriefLayoutCompiler, SteeringDeltaResumer, and SessionProcessCapGuard. Checkpoint headers go through defaultCheckpointUpcasters. runtime-adapters depends on git-engine, worker-loop, planner, and steering. packages/runtime-adapters/src/index.ts was left for C59. schema/** was not edited. @ef-harness/desktop was not imported. task/162 and task/164 were not merged.
- What It Fixed: F-061 for tasks 149–150 — assertAgentRuntimeAdapter passes, and a Codex checkpoint saved on schema/state.sql keeps prompt and skill keys across a second save, then resumes native and switches to native-worker-loop. F-066 for the resume slice — v0 checkpoint headers are upcast by the shared-contracts registry before the row is written.
- Verification Run & Results: pnpm install exit 0 (lockfile updated for git-engine, worker-loop, planner, and steering); pnpm build and pnpm typecheck (both `tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/runtime-adapters test -- opencode resume exit 0, Test Files 30 passed (30), Tests 149 passed (149), 0 skipped (extra arguments did not narrow; the full package suite ran); node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C59 not started. main not merged. task/162 and task/164 not merged.

## [C59] - Adapter conformance runner and M4 exit gate
- Subagent Role: integrator-worker
- Commit SHA & Subject: dc3eb34b integrate: wire runtime-adapters + m4-exit-gate (`dc3eb34b3fcaf29451c1df6aa35f7e7b50a9f453`)
- Branches Merged: task/151-automated-adapter-conformance-suite (`f8b7b3fabde346c191222084705d33119627c1de`) as `e1758859c35b4bafe98c683f28ad0cfc99c23ec4`; task/152-m4-plans-conformance-exit-gate (`6a166ddd3f2a6aca2697b590fb74c86fa4446e9d`) as `fb1015116004fb86ed2ce4e2a7d852c93013a5ac`. Wire commit on top. No dirty-worktree patch. C58 was not redone. C60 was not started. The Wave 5 proof gate was not started.
- Findings Fixed: F-061 (task 151 slice) and F-062. AdapterConformanceRunner drives AgentRuntimeAdapter methods and stores version-keyed verdicts in GlobalBrokerDb.adapter_conformance. The M4 ci-replay calls the real providers pacing and fallback guard, the real runtime-adapters conformance suite, the renderer escapeText barrel, and the Task 105 kitchen codegen plus H-M2-26 and H-M2-28.
- What Was Done: Merged task 151, then 152. Extended the existing global v2 migration with adapter_conformance (schema/global.sql was not edited). createConformanceStack opens GlobalBrokerDb. Probes call probe, authStatus, startSession, sendTurn, interrupt, resume, usage, and terminate on a conformance subject; scripted side effects stay on that subject so the existing gauntlet still passes. packages/runtime-adapters/src/index.ts exports core, acp, codex, copilot, cursor, claude-code, gemini-cli, opencode, resume, and conformance. M4 pacing delegates ceiling, wind-down, and AIMD to the providers barrel. The certifier evaluates the real NoSilentPaidFallbackGuard. The M4 conformance runner calls runConformanceCli and maps acp to generic-acp. Kitchen scoring reads benchmarks/m2-kitchen-e2e/hidden/acceptance-suite.json and runs the real KitchenHiddenAcceptanceSuite on a generated app for the two offline checks. tests/e2e relative imports use .js specifiers, tsconfig includes m4-exit-gate, and src/index.ts exports runM4Certification. Job stdout is read on the next turn so a fast safe command is not scored as empty. A zombie sleeper counts as not alive so idle park observes the terminated process. The replay SiwcTokenRefresher still posts to the mock /oauth/token because the production refresher reads a hardcoded token endpoint. task/162 and task/164 were not merged. path_leases was not touched.
- What It Fixed: F-061 for task 151 — probes no longer score synthetic AdapterBehavior structs, and a reopened GlobalBrokerDb returns the signed active verdict. F-062 — m4-exit-gate is compiled by tests/e2e/tsconfig.json and the ci-replay uses the real package barrels instead of hidden-suite.port.json.
- Verification Run & Results: pnpm install exit 0; pnpm build and pnpm typecheck (both `tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/runtime-adapters test exit 0, Test Files 32 passed (32), Tests 160 passed (160), 0 skipped; pnpm --filter @ef-harness/e2e test -- m4-exit-gate exit 0, Test Files 5 passed (5), Tests 18 passed (18), 0 skipped (the filter also collected the sibling exit-gate files); node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4. Pre-commit harmony ran on the integration commit.
- Not done: Wave 5 proof gate not started. C60 not started. main not merged. task/162 and task/164 not merged.

---

## [Wave 5 Proof Gate] — C53–C59 stopped on missing Playwright Chromium

- **Subagent Role & Model:** gate-auditor, grok-4.7
- **Commit on `harness/integration`:** `dc3eb34b3fcaf29451c1df6aa35f7e7b50a9f453` (`integrate: wire runtime-adapters + m4-exit-gate`)
- **Product fix SHA:** none
- **Result:** fail. Stopped. No product patch.

### What Was Done
- Verified `harness/integration` at `dc3eb34b3fcaf29451c1df6aa35f7e7b50a9f453` (C59, after `e1758859` Task 151 and `fb101511` Task 152). Did not start C60. Did not merge `main`. Did not open a pull request. Did not merge `task/162` or `task/164`. Did not edit product code. Did not push a new `harness/integration` commit. `git status --short` was empty before the gate and empty after the failed test. No spike test rewrote `REPORT.md` or `report.json`.
- The Wave 5 proof-gate command in `combination_task.md` is `pnpm --filter @ef-harness/e2e test -- m4-exit-gate`. The run also started the Wave 5 package filters from C53–C59. It stopped at the first non-zero exit and did not run the remaining filters.
- Extra arguments after `--` did not narrow `@ef-harness/providers`, `@ef-harness/steering`, or `@ef-harness/planner`. Each of those commands ran that package's full suite.

### Verification Run & Results
- `git rev-parse HEAD`: `dc3eb34b3fcaf29451c1df6aa35f7e7b50a9f453` (branch `harness/integration`)
- `pnpm install`: exit `0`
- `pnpm build` (`tsc -b --pretty false`): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `pnpm verify:diagrams`: exit `0` — `Merged 31 diagrams into ef-harness-complete.mmd (1219 lines)`
- `pnpm --filter @ef-harness/db test`: exit `0` — `Test Files 67 passed (67)`, `Tests 374 passed (374)`, 0 skipped
- `pnpm --filter @ef-harness/providers test -- policy api-keys siwc`: exit `0` — `Test Files 32 passed (32)`, `Tests 174 passed (174)`, 0 skipped (extra arguments did not narrow)
- `pnpm --filter @ef-harness/providers test`: exit `0` — `Test Files 32 passed (32)`, `Tests 174 passed (174)`, 0 skipped
- `pnpm --filter @ef-harness/steering test -- budget-stops`: exit `0` — `Test Files 21 passed (21)`, `Tests 122 passed (122)`, 0 skipped (extra arguments did not narrow)
- `pnpm --filter @ef-harness/planner test -- crew-levels`: exit `1` — `Test Files 3 failed | 66 passed (69)`, `Tests 11 failed | 366 passed (377)`. All 11 failures are `HumanStepRequired('install_playwright_chromium')` from `launchChromium` in `packages/verifier/src/ui-contract/playwright-runtime.ts`: `tests/design-system/design-system.test.ts` (4), `tests/phase0/controller.test.ts` (4), `tests/phase0/gate0-verifier.test.ts` (3). Extra arguments did not narrow. No product file changed. Chromium was not installed. The command was not rerun.
- Not run after the failure: `pnpm --filter @ef-harness/renderer test -- connections`, `pnpm --filter @ef-harness/runtime-adapters test -- core`, `pnpm --filter @ef-harness/runtime-adapters test -- core acp codex copilot`, `pnpm --filter @ef-harness/runtime-adapters test -- cursor claude-code gemini-cli`, `pnpm --filter @ef-harness/runtime-adapters test -- opencode resume`, `pnpm --filter @ef-harness/runtime-adapters test`, and `pnpm --filter @ef-harness/e2e test -- m4-exit-gate`.
- `git status --short`: exit `0` — clean (empty output)
- Product code changed: no
- Not done: C60 not started. `main` not merged. `task/162` and `task/164` not merged. No pull request opened.

---

## [Wave 5 Proof Gate rerun] — C53–C59 pass at the same tip

- **Subagent Role & Model:** gate-auditor, grok-4.7
- **Commit on `harness/integration`:** `dc3eb34b3fcaf29451c1df6aa35f7e7b50a9f453` (`integrate: wire runtime-adapters + m4-exit-gate`)
- **Product fix SHA:** none
- **Result:** pass. Missing browser. No product patch.

### What Was Done
- Stayed on `harness/integration` at `dc3eb34b3fcaf29451c1df6aa35f7e7b50a9f453`. Did not start C60. Did not merge `main`. Did not open a pull request. Did not merge `task/162` or `task/164`. Did not edit product code. Did not commit on `harness/integration`. The prior `139fd4c7` audit commit was not rewritten.
- `pnpm exec playwright install chromium` exited 0 and downloaded Chrome for Testing 159.0.8154.6 (Playwright Chromium v1255) to `/home/ubuntu/.cache/ms-playwright/chromium-1255`, plus ffmpeg v1013 and Chrome Headless Shell 159.0.8154.6. No product file changed.
- Reran `pnpm --filter @ef-harness/planner test -- crew-levels`. The `HumanStepRequired('install_playwright_chromium')` failures in `tests/design-system/design-system.test.ts`, `tests/phase0/controller.test.ts`, and `tests/phase0/gate0-verifier.test.ts` did not reproduce. Then ran the Wave 5 filters that the first gate had not reached.
- Extra arguments after `--` did not narrow planner, renderer, runtime-adapters, or e2e. Each command ran that package's full suite. `e2e -- m4-exit-gate` collected the sibling exit-gate files, same as the C59 verification (5 files, 18 tests).
- No spike test rewrote `REPORT.md` or `report.json`. Nothing was restored.

### Verification Run & Results
- `git rev-parse HEAD`: `dc3eb34b3fcaf29451c1df6aa35f7e7b50a9f453` (branch `harness/integration`)
- `pnpm exec playwright install chromium`: exit `0`
- `pnpm --filter @ef-harness/planner test -- crew-levels`: exit `0` — `Test Files 69 passed (69)`, `Tests 377 passed (377)`, 0 skipped (extra arguments did not narrow)
- `pnpm --filter @ef-harness/renderer test -- connections`: exit `0` — `Test Files 27 passed (27)`, `Tests 135 passed (135)`, 0 skipped (extra arguments did not narrow)
- `pnpm --filter @ef-harness/runtime-adapters test -- core`: exit `0` — `Test Files 32 passed (32)`, `Tests 160 passed (160)`, 0 skipped (extra arguments did not narrow)
- `pnpm --filter @ef-harness/runtime-adapters test -- core acp codex copilot`: exit `0` — `Test Files 32 passed (32)`, `Tests 160 passed (160)`, 0 skipped
- `pnpm --filter @ef-harness/runtime-adapters test -- cursor claude-code gemini-cli`: exit `0` — `Test Files 32 passed (32)`, `Tests 160 passed (160)`, 0 skipped
- `pnpm --filter @ef-harness/runtime-adapters test -- opencode resume`: exit `0` — `Test Files 32 passed (32)`, `Tests 160 passed (160)`, 0 skipped
- `pnpm --filter @ef-harness/runtime-adapters test`: exit `0` — `Test Files 32 passed (32)`, `Tests 160 passed (160)`, 0 skipped
- `pnpm --filter @ef-harness/e2e test -- m4-exit-gate`: exit `0` — `Test Files 5 passed (5)`, `Tests 18 passed (18)`, 0 skipped (full e2e package; extra arguments did not narrow)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `git status --short`: exit `0` — clean (empty output)
- Product code changed: no
- Not done: C60 not started. `main` not merged. `task/162` and `task/164` not merged. No pull request opened. No commit on `harness/integration`.

## [C60] - Brownfield L0/L1/L2 indexers
- Subagent Role: integrator-worker
- Commit SHA & Subject: cefd7470 integrate: wire brownfield l0-l2 (`cefd7470be44077eb77f22ee8c68e8cdfe495bdd`)
- Branches Merged: task/166-brownfield-l0-repo-scanner (`01c9d1fe97a60535f72733fe9db3e347ce07bbe2`) as `936c6f42c92ce4f9f58aa353e562b1cba85dcaf9`; task/167-brownfield-l1-code-map (`49b24040ea5a514f8055e2d0b3d722e3f32e9afc`) as `0ac92e8159797d78e696c7a8d9889c4fcfa3511a`; task/168-brownfield-l2-summaries (`a9d88c3c4b1e5c4863afe781f1aae9b2e3022784`) as `d24110489b2c0c05efd15f1adc17dd2a935c7002`. Wire commit on top. No dirty-worktree patch. C59 was not redone. C61 was started after this commit because package.json and pnpm-lock.yaml overlap.
- Findings Fixed: F-073 and F-074 for tasks 166-168. L0 scans through the git-engine resolver, persists research_fact and additive component nodes with basis observed, and never writes brownfield_module. L1 loads web-tree-sitter grammars, parses JS/TS/TSX in 25-file batches, and pauses on uppercase ORANGE or RED. Personalized maps use real import and symbol-owner edges. Module cards persist through CodeIndexDb v2 and StreamingRedactor.
- What Was Done: Merged task 166, then 167, then 168. Vendored tree-sitter-javascript, typescript, and tsx wasm under packages/brownfield/grammars because pnpm strictDepBuilds rejected the grammar packages. copy-grammars.mjs copies them to dist/grammars before build and test. Git status and log go through resolveGitBinary plus scrubGitEnv. Observed facts reopen from ProjectStateDb. Additive node kind component is inserted with INSERT OR IGNORE and is not part of the 17-kind schema seed. WasmTreeSitterIndexer.index is async. CompactCodeMapQueryService.renderPersonalizedMap reads listReferenceEdges. SqliteModuleCardStore writes module_cards. PacketSecurityRedactor delegates to StreamingRedactor and keeps the legacy array-joined patterns. schema/** was not edited. task/162 and task/164 were not merged.
- What It Fixed: F-073 — hermetic git, observed graph nodes, async WASM batches, real reference edges, and sqlite module cards. F-074 for the L0-L2 slice — the duplicate redactor uses the shared observability redactor.
- Verification Run & Results: pnpm install exit 0; pnpm build and pnpm typecheck (both `tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/db test exit 0, Test Files 67 passed (67), Tests 374 passed (374), 0 skipped; pnpm --filter @ef-harness/brownfield test -- l0-scan l1-codemap l2-cards exit 0, Test Files 4 passed (4), Tests 26 passed (26), 0 skipped (extra arguments did not narrow; the package suite at that commit was those four files); node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C61 not started at this commit. main not merged. task/162 and task/164 not merged.

## [C61] - Brownfield opening flow and baseline test health
- Subagent Role: integrator-worker
- Commit SHA & Subject: 6188a497 integrate: wire brownfield opening/test-health (`6188a49753b9396fbc75c4367e8fa34e010f46d6`)
- Branches Merged: task/169-brownfield-opening-flow (`596121a0c81b782be103ba457fb9749e12dbb149`) as `82e0e1e3ad5256e7670f2d2c46043496afbed240`; task/170-brownfield-baseline-test-health (`555e0971e132a70de5fe84e81bafab5f50e26e10`) as `75fe6a2588fc6a55c48713d58fabc867d4d58b57`. Wire commit on top. No dirty-worktree patch. C60 was not redone. C62 was not started.
- Findings Fixed: F-074 for tasks 169-170. Opening persists work_items on ProjectStateDb and pre-settles observed criteria through the existing DiscoverySessionCoordinator signature. Baseline health can acquire a WorktreeSlotPool slot and run HarnessRunEngine.executeSandboxedCommand. Failing tests persist in quarantined_tests. The brownfield barrel exports l0, l1, l2, opening, and test-health.
- What Was Done: Merged task 169, then 170. SqliteWorkItemStore writes schema work_items (id, kind, title, status, created_at) and keeps the brownfield kind beside it in meta. Conventions stay at or under 600 tokens and are handed to an optional brief sink; planner is a package dependency and is not imported, because brownfield rank 17 cannot import planner rank 19. preSettleObservedCriteria already existed, so adaptDiscovery maps its settledCriterionIds result onto the opening port. adaptL0Scanner, adaptCodeMap, adaptModuleCards, and adaptStaleDocs call the landed L0, code-map, module-card, and stale-doc methods. adaptWorktreeSlotPool calls acquireSlot and releaseSlot. adaptHarnessRunEngine calls executeSandboxedCommand. adaptL0ScriptDetector reads stack.scripts from scan. quarantined_tests is an additive table in the state v2 migration (test_id, file_path, error_fingerprint, baseline_commit_sha, classification). schema/state.sql was not edited. The table did not already exist, so there was no column conflict. task/162 and task/164 were not merged. path_leases was not touched.
- What It Fixed: F-074 for tasks 169-170 — reopening ProjectStateDb keeps work_items and quarantined_tests, observed pre-settlements reach the real coordinator method, and the barrel exports all five modules.
- Verification Run & Results: pnpm install exit 0; pnpm typecheck (`tsc -b --pretty false`, the same command as pnpm build) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/discovery test exit 0, Test Files 30 passed (30), Tests 196 passed (196), 0 skipped; pnpm --filter @ef-harness/brownfield test exit 0, Test Files 10 passed (10), Tests 54 passed (54), 0 skipped; pnpm --filter @ef-harness/db test exit 0, Test Files 67 passed (67), Tests 374 passed (374), 0 skipped; node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C62 not started. main not merged. task/162 and task/164 not merged.

## [C62] - Editor coexistence, safe landing, and human-fix
- Subagent Role: integrator-worker
- Commit SHA & Subject: edd3627f integrate: wire integrator coexistence/landing/human-fix (`edd3627fd14f57d14dbd7de1e049c3530f3f6271`)
- Branches Merged: task/171-editor-coexistence-watcher (`84fc19ac13b502e271f1a3514b27687928c76fce`) as `6f3ce3b21ef82764b834b0377a81fc815103e757`; task/172-safe-landing-engine (`7d47942680668d941736b8f04bd9fdf034769ab2`) as `b81420ba66c3ced453142219038d69845078d2c6`; task/173-human-fixed-it-myself (`0583866214f8a0aee239a99ea923081f24c3e2af`) as `2f093ba408503f268792f9d849d36a346a75b178`. Wire commit on top. No dirty-worktree patch. C60 and C61 were not redone. C63 was not started.
- Findings Fixed: F-051. `@parcel/watcher` is an integrator dependency and loads without a parent-directory walk. Overlap holds use `(task, reason, source)` with reason `editor_overlap`. Landing receipts persist in `landing_receipts`. Cleanup CAS-moves `harness/integration` and deletes only `harness/f/*` ancestors of the landed sha. Human-fix writes `nodes`, `task_runtime` (`HUMAN_OWNED`), and `attempts` on ProjectStateDb. The integrator barrel exports coexistence-watcher, landing, and human-fix.
- What Was Done: Merged task 171, then 172, then 173. Compared C62 and C63 changed files and did not include C63. `StoredHoldReason` adds `editor_overlap` beside the schema-parity `HOLD_REASONS` set, and `schema/state.sql` was not edited. `landing_receipts`, `human_fix_tasks`, `human_fix_contracts`, and `human_fix_workers` are additive tables in the state v2 migration. `postLandingCleanup` uses `ParallelFeatureBranchManager.casAdvanceIntegrationRef` and `pruneFeatureRefsAncestorOf`. Landing aborts when `HEAD` is not the target branch. `HumanFixStateDb` opens `ProjectStateDb` and no longer creates `hf_tasks`. task/162 and task/164 were not merged. path_leases was not touched.
- What It Fixed: F-051 — packaged `@parcel/watcher`, composite editor-overlap holds, durable landing receipts, ancestor-only feature-ref prune, and `HUMAN_OWNED` on real `task_runtime` plus parked attempts.
- Verification Run & Results: pnpm install exit 0; pnpm typecheck (`tsc -b --pretty false`, the same command as pnpm build) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/integrator test -- coexistence-watcher landing human-fix exit 0, Test Files 32 passed (32), Tests 201 passed (201), 0 skipped (extra arguments did not narrow); pnpm --filter @ef-harness/db test exit 0, Test Files 67 passed (67), Tests 375 passed (375), 0 skipped; node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; require('@parcel/watcher') from packages/integrator loaded subscribe. EF_HARNESS_MAINTAINER=1 pre-commit harmony ran on the wire commit.
- Not done: C63 not started. main not merged. task/162 and task/164 not merged.

## [C63] - Local Whisper dictation and vocabulary
- Subagent Role: integrator-worker
- Commit SHA & Subject: 84b11e47 integrate: wire dictation stt/vocabulary (`84b11e47f4fac67aa8b7d9abfd4e1a6e35bf1f20`)
- Branches Merged: task/157-local-whisper-dictation-engine (`6ebcdcd791c0c36c309bc088df90ffb9919bae5b`) as `d448a8a22cfb655e63c381fcbf3865600e79e88c`; task/158-dictation-vocabulary-normalizer (`1dd0dda51253321cca1295b2fdddaa8ec69c7016`) as `eab78264fb3b14b3c39b3ad9049d4c826724a801`. Wire commit on top. No dirty-worktree patch. C62 was not redone. C64 was not started.
- Findings Fixed: F-069. The dictation build copies `src/vocabulary/gpt2.tiktoken` to `dist/vocabulary/gpt2.tiktoken`, and importing `packages/dictation/dist/index.js` loads it. `LocalWhisperSttEngine` calls `WhisperInitialPromptBuilder`, `TwoOccurrenceCorrectionLearner`, and `ProjectVerifiedSpokenIdNormalizer`. Learned rows persist through `GlobalBrokerVocabularyDriver` on `GlobalBrokerDb` (`vocabulary` + `settings`). `MemoryGlobalDbVocabularyDriver` is gone. Pressure checks use canonical `RED`. GPU calls are `activateDictation` / `deactivateDictation`. Whisper bytes come from `SignedComponentDownloader.download`. The child is supervised with `WindowsJobObjectManager` `createJob` / `spawnInJob` / `terminateJob` / `closeJob`. The barrel exports stt and vocabulary.
- What Was Done: Merged task 157, then 158. Compared C63 and C64 changed files and did not include C64. C63 three-dot names are `.agent-handoffs/task-157.md`, `packages/dictation/src/stt/**`, `packages/dictation/tests/stt/**`, `.agent-handoffs/task-158.md`, `packages/dictation/src/vocabulary/**`, and `packages/dictation/tests/vocabulary/**`. C64 three-dot names are `.agent-handoffs/task-153.md`, `apps/renderer/src/canvas/graph/**`, `apps/renderer/tests/canvas-graph/**`, `.agent-handoffs/task-154.md`, `apps/renderer/src/canvas/popovers/**`, `apps/renderer/tests/canvas-popovers/**`, `.agent-handoffs/task-155.md`, `apps/renderer/src/composer/**`, and `apps/renderer/tests/composer/**`. The only shared section name is `pnpm-lock.yaml`, and neither task branch edits it. `packages/dictation/package.json` and `packages/dictation/src/index.ts` were identical to integration on both task branches before the wire commit. Governor rank 20 is above dictation rank 18, so the package declares `@ef-harness/governor` and does not import it; `GpuWhisperPriorityArbiterPort` matches `activateDictation` / `deactivateDictation`. `WindowsJobObjectManager` is assignable to `WindowsJobObjectPort`. schema was not edited. task/162 and task/164 were not merged. path_leases was not touched.
- What It Fixed: F-069 — packaged `gpt2.tiktoken`, a non-empty dictation barrel, a durable vocabulary store, and stt calls that match the landed GPU, downloader, and job-object methods plus uppercase `RED` pressure.
- Verification Run & Results: pnpm install exit 0; pnpm build exit 0 (`tsc -b --pretty false` plus the gpt2.tiktoken copy); pnpm typecheck (`tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); node -e "import('./packages/dictation/dist/index.js')" exit 0; pnpm --filter @ef-harness/dictation test exit 0, Test Files 11 passed (11), Tests 37 passed (37), 0 skipped; node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4; EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: C64 not started. main not merged. task/162 and task/164 not merged.

## [C64] - Architecture canvas, popovers, and single composer
- Subagent Role: integrator-worker
- Commit SHA & Subject: 04048a18 integrate: wire canvas/popovers/composer (`04048a18eb66e3b97563dad50a3463b13bb02e48`)
- Branches Merged: task/153-interactive-architecture-canvas (`f38da6db13e40873a68cb0ead2cc2cbb84c8500c`) as `054e612433397a3ba18ae1678645ebc309dab935`; task/154-canvas-popovers-multiselection (`cb0b77dd6687363363dd2cb9d1384f021a0e3ebc`) as `6ac6340141baaef96ef659b8301d4d47ed845af9`; task/155-single-composer-state-machine (`8405651605581de1d742d734070ab04ffff82e58`) as `2a6e04d98593f83d5217cd9474e879a5f44fd8f4`. Wire commit on top. No dirty-worktree patch. C63 was not redone. C65 was not started.
- Findings Fixed: F-067 for task 153 and F-068 for tasks 153-155. `apps/renderer/package.json` depends on `@xyflow/react` and `elkjs`. `CanvasLayoutRepo` reads and writes the landed `state.db.canvas_layout` columns (`node_id`, integer `view_level` 1-4, `x`, `y`, `pinned_by_user`, primary key `(node_id, view_level)`). A pinned row is still there after the database is closed and reopened. `DaemonCanvasLayoutPersistence` is the renderer store and posts `canvas.layout.*` to the daemon. `MemoryCanvasLayoutPersistence` and `MemoryShellLayoutContext` are no longer production defaults. `SingleAppShell.mountArchitectureCanvas` holds `CanvasSelectionContext`, `MultiBoxSelectionController`, `NodeTypePopoverRegistry`, and `ComposerTargetStateMachine`. Selecting a box sets the composer target to that box. The microphone posts `composer.dictation.setRecording` and the daemon calls `LocalWhisperSttEngine` with `WindowsJobObjectManager` and `GpuWhisperPriorityArbiter`. The first draft calls `InputStartFocusSnapshotter.begin`. `apps/renderer/src/canvas` and `apps/renderer/src/composer` contain no `node:` imports.
- What Was Done: Merged task 153, then 154, then 155. Compared C64 and C65 changed files and did not include C65. C64 three-dot names are `.agent-handoffs/task-153.md`, `apps/renderer/src/canvas/graph/**`, `apps/renderer/tests/canvas-graph/**`, `.agent-handoffs/task-154.md`, `apps/renderer/src/canvas/popovers/**`, `apps/renderer/tests/canvas-popovers/**`, `.agent-handoffs/task-155.md`, `apps/renderer/src/composer/**`, and `apps/renderer/tests/composer/**`. C65 three-dot names are `.agent-handoffs/task-156.md`, `apps/renderer/src/canvas/intents/**`, `apps/renderer/tests/canvas-intents/**`, `.agent-handoffs/task-159.md`, `apps/renderer/src/canvas/tabs/**`, and `apps/renderer/tests/canvas-tabs/**`. No path is in both lists. Neither branch edits `pnpm-lock.yaml`. The landed canvas table was kept: integer `view_level` and composite primary key, not a text `view_level` or an `updated_at` column. `ShellLayoutContext.readCanvas` / `writeCanvas` stay `{ x, y, zoom, filters: string[] }`; `LandedShellCanvasPort` maps the canvas slice onto that signature. `schema/**` was not edited. task/162 and task/164 were not merged. path_leases was not touched.
- What It Fixed: F-067 for the canvas graph — declared `@xyflow/react` and `elkjs`, and removed `node:` imports from the renderer layout engine. F-068 for tasks 153-155 — pinned coordinates survive a state.db restart, and canvas selection updates the single composer inside the shell over daemon IPC.
- Verification Run & Results: pnpm install exit 0; pnpm build exit 0 (`tsc -b --pretty false` plus the gpt2.tiktoken copy); pnpm typecheck (`tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/db test exit 0, Test Files 68 passed (68), Tests 377 passed (377), 0 skipped; pnpm --filter @ef-harness/daemon test exit 0, Test Files 17 passed (17), Tests 77 passed (77), 0 skipped; pnpm --filter @ef-harness/renderer test -- canvas-graph canvas-popovers composer exit 0, Test Files 39 passed (39), Tests 196 passed (196), 0 skipped (extra arguments did not narrow). Playwright Chromium was installed first because the unfiltered renderer suite launches it. node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4.
- Not done: C65 not started. main not merged. task/162 and task/164 not merged.

## [C65] - Canvas box-chat intents and spec/plan tabs
- Subagent Role: integrator-worker
- Commit SHA & Subject: 2a1a5e39 integrate: wire daemon-backed canvas intents/tabs (`2a1a5e39b1b8a2f1ac1424a292ab90786b1b89ee`)
- Branches Merged: task/156-canvas-box-chat-intents (`2c037358f159fcd47a95f0be20e72c1e708cdb6d`) as `366c14a869304f0d194667b718f92c91f4f33f88`; task/159-spec-browser-plan-tree-tabs (`cd7bfd67299a1ac2f9a1b79921a6087cd89fbea6`) as `8a8a18d822404d39b9da3293b59ce76e8462d396`. Wire commit on top. No dirty-worktree patch. C64 was not redone. C66 was not started.
- Findings Fixed: F-067 and F-068 for tasks 156 and 159. `apps/renderer/src` has zero `node:` imports. `INTENT_GRAPH_SCHEMA_SQL` is deleted. The renderer `ef_search_text` UDF is deleted. `CanonicalStateDb` lives in `apps/daemon/src/canvas/canonical-state-db.ts`, opens through `openMemoryStateDb`, and runs the named `impact_walk` query. Spec outline, readiness, node insert, and edge link round-trip on `canvas.tabs.*`. `BoxChatIntentController` no longer defines the nine intent `Local*` stand-ins. It uses `PostSendChangeHighlighter` and, when a machine is passed, `ComposerTargetStateMachine.replaceDraft`. `bindCanvasComposer` builds that controller on the shell composer and the canvas dispatch. `RevisionAutoStartPolicy` and `ProjectDictationVocabularyManager` run inside `CanvasIntentDaemon`. Cancel on the impact preview does not increment `mutationCount`.
- What Was Done: Merged task 156, then 159. Compared C65 and C66 changed files and did not include C66. C65 three-dot names are `.agent-handoffs/task-156.md`, `apps/renderer/src/canvas/intents/**`, `apps/renderer/tests/canvas-intents/**`, `.agent-handoffs/task-159.md`, `apps/renderer/src/canvas/tabs/**`, and `apps/renderer/tests/canvas-tabs/**`. C66 three-dot names are `.agent-handoffs/task-160.md`, `apps/daemon/src/preview/**`, `apps/daemon/tests/preview/**`, `apps/renderer/src/preview/host/**`, `apps/renderer/tests/preview-host/**`, `.agent-handoffs/task-161.md`, `apps/renderer/src/preview/point-to-fix/**`, `apps/renderer/tests/preview-point-to-fix/**`, `packages/planner/src/jsx-source-plugin/**`, and `packages/planner/tests/jsx-source-plugin/**`. No product path is in both lists. Neither branch edits `pnpm-lock.yaml`. The renderer `IntentGraph` stays in memory because canonical `node_kinds` reject `entity`, `screen`, and `requirement`, and the task-156 tests depend on that graph API. Daemon SQL uses the canonical schema. `schema/**` was not edited. task/162 and task/164 were not merged. path_leases was not touched. The wave forbids `package.json` edits, so the daemon does not import `@ef-harness/discovery` or `@ef-harness/integrator`.
- What It Fixed: F-067 — renderer canvas code no longer imports `node:sqlite`, `node:fs`, or `node:crypto`, the fabricated intent DDL and the extra search UDF are gone, and tab plus impact queries execute in the daemon on canonical `state.sql`. F-068 — the nine intent `Local*` stand-ins are gone, cosmetic edits go through `PostSendChangeHighlighter`, and draft text is written through `ComposerTargetStateMachine` when the shell binds one.
- Verification Run & Results: pnpm install exit 0; pnpm build exit 0 (`tsc -b --pretty false` plus the gpt2.tiktoken copy); pnpm typecheck (`tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/daemon test exit 0, Test Files 17 passed (17), Tests 78 passed (78), 0 skipped; pnpm --filter @ef-harness/renderer test -- canvas-intents canvas-tabs composer exit 0, Test Files 45 passed (45), Tests 235 passed (235), 0 skipped (extra arguments did not narrow). Playwright Chromium was installed first because the unfiltered renderer suite launches it. node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4. `rg "node:(sqlite|fs|crypto)" apps/renderer/src/canvas` returned 0. EF_HARNESS_MAINTAINER=1 pre-commit ran on the wire commit.
- Not done: C66 not started. `AskOwnerResponderEngine`, `HybridRevisionEngine`, `PremiseSupersessionReopener`, and `FeatureUndoEngine` are not constructed on the canvas IPC path. Ask, reopen, and highlight IPC accept the renderer payload. `BoxChatIntentController` still keeps draft, cursor, and lock fields for callers that do not pass a composer machine and for drift `baseRevision`. Task-159 `Local*` UI ports in `apps/renderer/src/canvas/tabs` remain. main not merged. task/162 and task/164 not merged.

## [C66] - Live preview runner and point-to-fix
- Subagent Role: integrator-worker
- Commit SHA & Subject: d2d3b8f7 integrate: wire preview runner + point-to-fix (`d2d3b8f77b653b791b7519a979e5c6aca44da4ee`)
- Branches Merged: task/160-live-app-preview-runner (`82213b105ee8cdfaaf83947f661ea1672d4a9bea`) as `9d8f12fc42922da1295ed8adbc71879e94007c3f`; task/161-jsx-source-plugin-point-to-fix (`58a5508bfe32b2f46356a9c494ecc61ad9849cb9`) as `7f3fd092bc7bb8e2696b71dad18e256ac0c5f2b4`. Wire commit on top. No dirty-worktree patch. C65 was not redone. C67 was not started.
- Findings Fixed: F-042 and F-070. `createLivePreviewDaemonRunner` opens `GlobalBrokerDb` port leases, `WorktreeSlotManager`, `WindowsJobObjectManager` (win32) or `PosixProcessGroupSupervisor` (other platforms), `TestEnvOrchestrator`, `TemplateDatabaseManager`, `ProjectMergeQueue`, and `RuntimeOnlyEnvInjector`. `DevOnlyJsxSourceTagPlugin` is exported from `packages/planner/src/index.ts` and `filesForTask` P0.8 calls `createDevOnlyJsxSourceTagPlugin` in development mode. `apps/renderer/src/preview` has zero `node:` imports. `routeDaemonVisualSteer` parses `visual-steer@1` and counts screens from `CodeIndexDb`.
- What Was Done: Merged task 160, then 161. Compared C66 and C67 changed files and did not include C67. C66 three-dot names are `.agent-handoffs/task-160.md`, `apps/daemon/src/preview/**`, `apps/daemon/tests/preview/**`, `apps/renderer/src/preview/host/**`, `apps/renderer/tests/preview-host/**`, `.agent-handoffs/task-161.md`, `apps/renderer/src/preview/point-to-fix/**`, `apps/renderer/tests/preview-point-to-fix/**`, `packages/planner/src/jsx-source-plugin/**`, and `packages/planner/tests/jsx-source-plugin/**`. C67 three-dot names are `.agent-handoffs/task-162.md`, `apps/renderer/assets/office/**`, `apps/renderer/src/office/renderer/**`, `apps/renderer/tests/office-renderer/**`, `.agent-handoffs/task-163.md`, `apps/renderer/src/office/cast/**`, and `apps/renderer/tests/office-cast/**`. `comm -12` of those lists is empty. Neither C66 branch edits `pnpm-lock.yaml`. The lockfile change is from the wire commit after `apps/daemon/package.json` gained `@ef-harness/git-engine`, `@ef-harness/integrator`, and `@ef-harness/test-env`. `schema/**` was not edited. `path_leases` was not touched. `origin/task/162-office-pixijs-floorplan-sprites` and `origin/task/164-office-animation-director-astar` were not merged. The real office branches `origin/task/162-office-pixijs-floor-sprites` and the task 164 v2 branch were not merged either.
- What It Fixed: F-070 — the seven `Local*` ports in `create-runner.ts` are replaced by the landed broker, worktree, job, template, and env objects, and `local-job-supervisor.ts` is deleted. F-042 — P0.8 installs the dev-only JSX source plugin, and point-to-fix no longer invents `src/unknown/Unknown.tsx` or a hardcoded screen count. Realpath containment and `visual-steer@1` run in the daemon.
- Verification Run & Results: pnpm install exit 0; pnpm build exit 0 (`tsc -b --pretty false` plus the gpt2.tiktoken copy); pnpm typecheck (`tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/planner test -- jsx-source-plugin phase0 exit 0, Test Files 70 passed (70), Tests 382 passed (382), 0 skipped (extra arguments did not narrow); pnpm --filter @ef-harness/daemon test -- preview exit 0, Test Files 21 passed (21), Tests 97 passed (97), 0 skipped; pnpm --filter @ef-harness/renderer test -- preview-host preview-point-to-fix exit 0, Test Files 49 passed (49), Tests 254 passed (254), 0 skipped (extra arguments did not narrow). Playwright Chromium was installed first because the unfiltered renderer and planner suites launch it. node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4. `rg "^import .*node:" apps/renderer/src/preview` returned 0. EF_HARNESS_MAINTAINER=1 pre-commit ran on the wire commit.
- Not done: C67 not started. `BeforeAfterBaselineApprover` is not wired to `CasBlobStore` on the daemon IPC path; the renderer baseline class remains for its tests. main not merged. task/162 and task/164 not merged.

## [C67] - Office floor sprites and seated cast
- Subagent Role: integrator-worker
- Commit SHA & Subject: 554006c0 integrate: wire office renderer/cast (`554006c07d498e9db134809675e1ccd7a35882d2`)
- Branches Merged: task/162-office-pixijs-floor-sprites (`73d1bd434ae3ce0f3e858a9226df8b5b9701fdfe`) as `cefac7f4a32bad049ef7e5059cc975cde47f4d09`; task/163-office-seated-cast-tags-flows (`e70dc270a394eb432851d8d52fc5e2bcff999037`) as `7a39f3af4dd2a449a54ac89dc587da06d6349d88`. Wire commit on top. No dirty-worktree patch. C66 was not redone. C68 was not started.
- Findings Fixed: F-071 and the C67 slice of F-072. `apps/renderer/package.json` depends on `pixi.js` `^8.6.0` and its build script copies `assets/office/**` to `dist/assets/office/**`. `apps/renderer/src/office` has zero `node:fs`, `node:path`, and `node:url` imports. Floor plan and atlas bytes load through `fetch` or injected text/buffers. `OfficePixiViewport.bootstrap` uses `options.width` and `options.height` and mounts tile, prop, character, badge, and label containers on `world`. Cast `ROOM_IDS` are the 11 kebab-case ids from task 162, including `qa-verification-lab`. `OfficeCastProjector` places seats on `LoadedFloorPlan.deskAnchors`.
- What Was Done: Compared C67 and C68 three-dot file lists against `origin/harness/integration` at `d2d3b8f7` and did not include C68. C67 names are `.agent-handoffs/task-162.md`, `apps/renderer/assets/office/**`, `apps/renderer/src/office/renderer/**`, `apps/renderer/tests/office-renderer/**`, `.agent-handoffs/task-163.md`, `apps/renderer/src/office/cast/**`, and `apps/renderer/tests/office-cast/**`. C68 names are `.agent-handoffs/task-164.md`, `apps/renderer/src/office/director/**`, `apps/renderer/tests/office-director/**`, `.agent-handoffs/task-165.md`, `apps/renderer/src/office/a11y/**`, and `apps/renderer/tests/office-a11y/**`. `comm -12` of those lists is empty. Neither task branch edits `pnpm-lock.yaml`. The lockfile change is from the wire commit after `apps/renderer/package.json` gained `pixi.js`. `schema/**` was not edited. `path_leases` was not touched. `origin/task/162-office-pixijs-floorplan-sprites` and `origin/task/164-office-animation-director-astar` were not merged.
- What It Fixed: F-071 — the office renderer no longer reads assets with Node filesystem built-ins, declares `pixi.js`, sizes the pane from options, and draws layered display objects. F-072 (cast/renderer half) — `qa-lab` and `ROOM_ORIGIN` are gone; the verifier sits on the tiled `qa-verification-lab` desk at pixel 688,256. The director, accessibility, and `ORANGE` override half of F-072 stays on C68.
- Verification Run & Results: pnpm install exit 0; pnpm build exit 0 (`tsc -b --pretty false` plus the gpt2.tiktoken copy); pnpm typecheck (`tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/renderer build exit 0 and `apps/renderer/dist/assets/office/floorplan-v1.tmj` plus `cozy-office-atlas.png` exist; pnpm --filter @ef-harness/renderer test -- office-renderer office-cast exit 0, Test Files 57 passed (57), Tests 278 passed (278), 0 skipped (extra arguments did not narrow). The first renderer run exited 1 because it started before `dist` existed and Playwright Chromium was missing; after build and `pnpm exec playwright install chromium`, the rerun passed. A direct `vitest` run of `tests/office-renderer` and `tests/office-cast` was 8 files, 24 passed. node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4. `rg "node:(fs|path|url)" apps/renderer/src/office` returned 0. EF_HARNESS_MAINTAINER=1 harmony `--pre-commit` ran before the wire commit.
- Not done: C68 not started. `WalkableGridPort`, `OfficeCastProjectorPort`, `OfficeSemanticMirrorTree`, `OrangePressureAutoBoardFallback`, and `OfficeView` in `apps/renderer/src/index.ts` are not wired. main not merged. The empty task/162 floorplan branch and task/164 astar branch were not merged.

## [C68] - Office animation director and accessibility
- Subagent Role: integrator-worker
- Commit SHA & Subject: 2805df45 integrate: wire office director/a11y + renderer shell (`2805df4503647044d22d829c7294a3e436c03aa4`)
- Branches Merged: task/164-office-animation-director-v2 (`0272a0049783339e3383ef644ef79ad39036aefe`) as `5c881407e5e75bd7241aa7241a1a197ca4835e36`; task/165-office-accessibility-auto-fallback (`c3401c31d6e7408e386681783ffadb4e51b566c0`) as `d47d5b1816b36a2482a0d70115ded71885d1f6c8`. Wire commit on top. No dirty-worktree patch. C67 was not redone. C69 was not started.
- Findings Fixed: F-072 director, accessibility, and ORANGE override. `FloorPlanWalkableGridPort` builds doorways and desks from `floorplan-v1.tmj`. `OfficeCastProjectorPortAdapter` serves `OfficeCastProjector.project` through `OfficeCastProjectorPort`. `OfficeSemanticMirrorTree` lists all 11 kebab-case `ROOM_IDS` plus the flagged group. `OrangePressureAutoBoardFallback.setUserOverride(true)` calls `director.setMotionEnabled(false)` under `ORANGE` or `RED`. `bindPressureHysteresisStateMachine` reads `.pressure` and `.subscribe`. `OfficeView` is exported from `apps/renderer/src/index.ts` and mounts shell tabs, phase presets, the board, health, the inspector, and the inbox.
- What Was Done: Compared C68 and C69 three-dot file lists against `origin/harness/integration` at `554006c0` and did not include C69. C68 names are `.agent-handoffs/task-164.md`, `apps/renderer/src/office/director/**`, `apps/renderer/tests/office-director/**`, `.agent-handoffs/task-165.md`, `apps/renderer/src/office/a11y/**`, and `apps/renderer/tests/office-a11y/**`. C69 names are `.agent-handoffs/task-174.md`, `packages/integrator/src/ui-checks/**`, `packages/integrator/tests/ui-checks/**`, `.agent-handoffs/task-175.md`, `benchmarks/m5-resume-changer/fixture.json`, `tests/e2e/m5-exit-gate/**`, and `tests/e2e/tests/m5-exit-gate.test.ts`. `comm -12` of those lists is empty. Neither task branch edits `pnpm-lock.yaml`. `schema/**` was not edited. `path_leases` was not touched. `origin/task/162-office-pixijs-floorplan-sprites` and `origin/task/164-office-animation-director-astar` were not merged.
- What It Fixed: F-072 (director/a11y half) — the director no longer depends on `createSyntheticOfficeWalkableGrid` for the mounted office, snake_case room ids are gone from the semantic mirror, and an ORANGE user override keeps the office tab and Pixi ticker while continuous motion stays off.
- Verification Run & Results: pnpm install exit 0; pnpm build exit 0 (`tsc -b --pretty false` plus the gpt2.tiktoken copy); pnpm typecheck (`tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/renderer test -- office-renderer office-cast office-director office-a11y exit 0, Test Files 66 passed (66), Tests 299 passed (299), 0 skipped (extra arguments did not narrow). The first full renderer run failed one pre-existing board virtualization budget at 10.517 ms against 10 ms; the rerun passed. A direct vitest run of `tests/office-director`, `tests/office-a11y`, `tests/office-cast`, and `tests/office-renderer` was 17 files, 45 passed. node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4. `rg "from [\"']node:" apps/renderer/src` returned 0. EF_HARNESS_MAINTAINER=1 harmony `--pre-commit` ran before the wire commit.
- Not done: C69 not started. main not merged. The empty task/162 floorplan branch and task/164 astar branch were not merged.

## [C69] - UI consistency pipeline and M5 exit gate
- Subagent Role: integrator-worker
- Commit SHA & Subject: a4547404 integrate: wire ui-checks + m5-exit-gate (`a4547404df6941be18e8cb5c80f0e09a16392034`)
- Branches Merged: task/174-ui-consistency-pipeline (`a885fb80eef6e7d70c68850295094df7e5a41fb9`) as `92a40837`; task/175-m5-exit-gate (`14d39646cc6eb0fe2d188e41c82e7c697c156376`) as `6ce1c04d`. Wire commit on top. No dirty-worktree patch. C68 was not redone. C70 was not started. The Wave 6 proof gate was not started.
- Findings Fixed: F-052 and F-075. `UiConsistencyPipeline` treats `web_saas`, `web_static`, `desktop_electron`, and `mobile_web` (and the `ui` alias) as UI projects. Stages 3-6 run `UiPlaywrightContractVerifier` through `launchChromium`, store the PNG bytes in `CasBlobStore`, and call `DesignTokenLintRuleset`, `BrandAssetRegistry`, `CompletenessGateRunner`, and `AdvisoryTasteVisionReviewer`. `tests/e2e/m5-exit-gate` uses `.js` specifiers and calls `@ef-harness/brownfield`, `@ef-harness/db` `CodeIndexDb`, `@ef-harness/dictation`, `@ef-harness/renderer`, `@ef-harness/daemon`, and `@ef-harness/integrator`. `runLiveCertification` does not treat `.git/HEAD` as a certified checkout.
- What Was Done: Merged task 174, then 175. Integrator rank 22 does not import renderer rank 31, so `BeforeAfterBaselineApprover` is called from the e2e suite. The pipeline default CAS is `CasBlobStore`, not the 1x1 in-memory pixel. `schema/**` was not edited. `path_leases` was not touched. `origin/task/162-office-pixijs-floorplan-sprites` and `origin/task/164-office-animation-director-astar` were not merged.
- What It Fixed: F-052 — `web_saas` no longer returns `not_applicable_no_ui`, and captured Playwright screenshots are pinned in `CasBlobStore`. F-075 — the M5 gate opens a real SQLite code index, scans a temp git checkout with `BrownfieldL0RepoScanner`, and drives the landed office, dictation, preview, and baseline classes. Both suites passed with zero skipped tests.
- Verification Run & Results: pnpm install exit 0; pnpm exec playwright install chromium exit 0; pnpm build exit 0 (`tsc -b --pretty false` plus the gpt2.tiktoken copy); pnpm typecheck (`tsc -b --pretty false`) exit 0; NODE_OPTIONS=--max-old-space-size=4096 pnpm lint exit 0 (0 errors, 4 pre-existing unused-disable warnings in packages/planner/src/system-arch/vendor/mermaid-parse.mjs); pnpm --filter @ef-harness/integrator test -- ui-checks exit 0, Test Files 35 passed (35), Tests 214 passed (214), 0 skipped (extra arguments did not narrow); pnpm exec vitest run tests/m5-exit-gate.test.ts exit 0, Test Files 1 passed (1), Tests 4 passed (4), 0 skipped; pnpm --filter @ef-harness/e2e test exit 0, Test Files 6 passed (6), Tests 22 passed (22), 0 skipped; node schema/schema-test.js exit 0, 67/67 passed, SQLite 3.53.4. `pnpm test` (`scripts/run-tests.mjs`) exited 1 in `@ef-harness/spikes` on this Linux host because Windows Job Objects, powershell.exe, and Electron are absent. Those spike tests were not stubbed or skipped. The product packages were rerun: brownfield 10 files 54/54 after one parallel timeout flake; steering 21 files 122/122 after one parallel timeout flake; integrator 35/214; renderer 66/299; daemon 21/97; e2e 6/22; dictation 11/37; planner 70/382; db 68/377; verifier 34/188. EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit exit 0, harmony ok.
- Not done: Wave 6 proof gate not started. C70 not started. main not merged. The empty task/162 floorplan branch and task/164 astar branch were not merged.

## [Wave 6 Proof Gate] — C60–C69 fail on a Node sqlite spike check

- **Subagent Role & Model:** gate-auditor, grok-4.7
- **Commit on `harness/integration`:** `a4547404df6941be18e8cb5c80f0e09a16392034` (`integrate: wire ui-checks + m5-exit-gate`)
- **Product fix SHA:** none
- **Result:** fail. No product patch. The named proof gate and every Wave 6 package filter passed. `pnpm test` exited `1`. That failure is not only the Windows-host limit.

### What Was Done
- Verified `harness/integration` at `a4547404df6941be18e8cb5c80f0e09a16392034` (C69). Did not start C70. Did not merge `main`. Did not open a pull request. Did not merge `task/162-office-pixijs-floorplan-sprites` or `task/164-office-animation-director-astar`. Did not edit product code. Did not commit on `harness/integration`.
- The Wave 6 proof-gate command in `combination_task.md` is `pnpm --filter @ef-harness/e2e test -- m5-exit-gate`. The run also executed the Wave 6 package filters from C60–C69, plus the C69 workspace command `pnpm test` (`node scripts/run-tests.mjs`). Extra arguments after `--` did not narrow brownfield, integrator, daemon, renderer, planner, or e2e. Each of those commands ran that package's full suite.
- `pnpm exec playwright install chromium` exited 0 and downloaded Chrome for Testing 159.0.8154.6 (Playwright Chromium v1255) to `/home/ubuntu/.cache/ms-playwright/chromium-1255`, plus ffmpeg v1013 and Chrome Headless Shell 159.0.8154.6. No product file changed.
- `pnpm test` stopped at the first recursive failure, `@ef-harness/spikes`. Seven of the eight failed spike tests are the Windows-host limit (Job Objects, `powershell.exe`, and a `job: true` process tree that stayed alive). The eighth is not: on Node v22.23.4, `named-parameter-prefixes` and `bigint` failed, while the same checks passed under Electron 45.3.4 (`passed: true`). Electron is installed on this host. Those spike tests were not stubbed, skipped, or weakened. No timing flake was rerun; none of the wave filters failed.
- The spike run rewrote `spikes/node-sqlite-electron/REPORT.md` and `spikes/node-sqlite-electron/report.json`. Restored both with `git checkout --`. They were not committed. `git status --short` was empty after the restore.

### Verification Run & Results
- `git rev-parse HEAD`: `a4547404df6941be18e8cb5c80f0e09a16392034` (branch `harness/integration`)
- `pnpm install`: exit `0`
- `pnpm exec playwright install chromium`: exit `0`
- `pnpm build` (`tsc -b --pretty false` plus the gpt2.tiktoken copy): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` (`0` errors; `4` pre-existing unused-disable warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `pnpm verify:diagrams`: exit `0` — `Merged 31 diagrams into ef-harness-complete.mmd (1219 lines)`
- `pnpm --filter @ef-harness/db test` (C60): exit `0` — `Test Files 68 passed (68)`, `Tests 377 passed (377)`, 0 skipped
- `pnpm --filter @ef-harness/brownfield test -- l0-scan l1-codemap l2-cards`: exit `0` — `Test Files 10 passed (10)`, `Tests 54 passed (54)`, 0 skipped (extra arguments did not narrow)
- `pnpm --filter @ef-harness/discovery test`: exit `0` — `Test Files 30 passed (30)`, `Tests 196 passed (196)`, 0 skipped
- `pnpm --filter @ef-harness/brownfield test`: exit `0` — `Test Files 10 passed (10)`, `Tests 54 passed (54)`, 0 skipped
- `pnpm --filter @ef-harness/db test` (C62): exit `0` — `Test Files 68 passed (68)`, `Tests 377 passed (377)`, 0 skipped
- `pnpm --filter @ef-harness/integrator test -- coexistence-watcher landing human-fix`: exit `0` — `Test Files 35 passed (35)`, `Tests 214 passed (214)`, 0 skipped (extra arguments did not narrow)
- `node -e "import('./packages/dictation/dist/index.js')"`: exit `0`
- `pnpm --filter @ef-harness/dictation test`: exit `0` — `Test Files 11 passed (11)`, `Tests 37 passed (37)`, 0 skipped
- `pnpm --filter @ef-harness/db test` (C64): exit `0` — `Test Files 68 passed (68)`, `Tests 377 passed (377)`, 0 skipped
- `pnpm --filter @ef-harness/daemon test` (C64): exit `0` — `Test Files 21 passed (21)`, `Tests 97 passed (97)`, 0 skipped
- `pnpm --filter @ef-harness/renderer test -- canvas-graph canvas-popovers composer`: exit `0` — `Test Files 66 passed (66)`, `Tests 299 passed (299)`, 0 skipped (extra arguments did not narrow)
- `pnpm --filter @ef-harness/daemon test` (C65): exit `0` — `Test Files 21 passed (21)`, `Tests 97 passed (97)`, 0 skipped
- `pnpm --filter @ef-harness/renderer test -- canvas-intents canvas-tabs composer`: exit `0` — `Test Files 66 passed (66)`, `Tests 299 passed (299)`, 0 skipped (extra arguments did not narrow)
- `pnpm --filter @ef-harness/planner test -- jsx-source-plugin phase0`: exit `0` — `Test Files 70 passed (70)`, `Tests 382 passed (382)`, 0 skipped (extra arguments did not narrow)
- `pnpm --filter @ef-harness/daemon test -- preview`: exit `0` — `Test Files 21 passed (21)`, `Tests 97 passed (97)`, 0 skipped (extra arguments did not narrow)
- `pnpm --filter @ef-harness/renderer test -- preview-host preview-point-to-fix`: exit `0` — `Test Files 66 passed (66)`, `Tests 299 passed (299)`, 0 skipped (extra arguments did not narrow)
- `pnpm --filter @ef-harness/renderer test -- office-renderer office-cast`: exit `0` — `Test Files 66 passed (66)`, `Tests 299 passed (299)`, 0 skipped (extra arguments did not narrow)
- `pnpm --filter @ef-harness/renderer test -- office-renderer office-cast office-director office-a11y`: exit `0` — `Test Files 66 passed (66)`, `Tests 299 passed (299)`, 0 skipped (extra arguments did not narrow)
- `pnpm --filter @ef-harness/integrator test -- ui-checks`: exit `0` — `Test Files 35 passed (35)`, `Tests 214 passed (214)`, 0 skipped (extra arguments did not narrow)
- `pnpm --filter @ef-harness/e2e test -- m5-exit-gate`: exit `0` — `Test Files 6 passed (6)`, `Tests 22 passed (22)`, 0 skipped (full e2e package; extra arguments did not narrow)
- `pnpm test`: exit `1`. `ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL` `@ef-harness/spikes@0.0.0 test` (`vitest run --config vitest.config.ts`). Spike result: `Test Files 5 failed | 4 passed (9)`, `Tests 8 failed | 36 passed (44)`, `Errors 1`. Finished before that stop, all exit 0: shared-contracts 30 files 171/171; benchmarks 1/1; investigations 1/1; portability 1/1; corpus 2 files 7/7; meta-lab 6 files 18/18; shared-observability 1 file 3/3; ship-deploy 1/1; sandbox 30 passed | 2 skipped (32 files), 169 passed | 14 skipped (183); db 68 files 377/377. Packages not started by that recursive run were already covered by the Wave 6 filters above where they belong to C60–C69.
- Windows-host spike failures (recorded, tests not changed): `test-services-windows/tests/job-object.test.ts` both cases throw `SpikeError` `unsupported_platform` (`Windows Job Objects are only available on win32`); `tests/windows-sandbox.test.ts` live probe `spawn ... powershell.exe ENOENT`; `tests/execution-capacity.test.ts` three cases (`spawn powershell.exe ENOENT`, `job holder timed out`, `no ready line`); `tests/foreign-runtimes.test.ts` `kills a Windows process tree after the cancel timeout` with `job: true` left the child pids alive (`expected false to be true`). One unhandled `spawn powershell.exe ENOENT` from `execution-capacity/lib/win32.ps1` `-Action job-hold`.
- Not a Windows-host limit: `tests/node-sqlite-electron.test.ts` `passes WAL, FTS5, VACUUM INTO, and the 67 schema scenarios on Node and ELECTRON_RUN_AS_NODE`. Thrown summary: `node named-parameter-prefixes: bare names were accepted when allowBareNamedParameters was false` and `node bigint: Value is too large to be represented as a JavaScript number: 9007199254740993`. `report.json` before restore: `systemNode.passed` false on Node v22.23.4; `electron.passed` true (`electron=45.3.4`, `node=24.22.3`).
- `git status --short`: exit `0` — clean after `git checkout -- spikes/node-sqlite-electron/REPORT.md spikes/node-sqlite-electron/report.json`
- Product code changed: no
- Not done: C70 not started. `main` not merged. `task/162-office-pixijs-floorplan-sprites` and `task/164-office-animation-director-astar` not merged. No pull request opened. No commit on `harness/integration`.

## [Wave 6 Proof Gate rerun] — node:sqlite passes on Node 24.16.0

- **Subagent Role & Model:** gate-auditor, grok-4.7
- **Commit on `harness/integration`:** `a4547404df6941be18e8cb5c80f0e09a16392034` (`integrate: wire ui-checks + m5-exit-gate`)
- **Product fix SHA:** none
- **Result:** pass. Windows-host spike limit. No product patch. The prior audit commit `35872fa0` was not rewritten.

### What Was Done
- Stayed on `harness/integration` at `a4547404df6941be18e8cb5c80f0e09a16392034`. Did not start C70. Did not merge `main`. Did not open a pull request. Did not merge `task/162-office-pixijs-floorplan-sprites` or `task/164-office-animation-director-astar`. Did not edit product code. Did not stub or skip tests. Did not commit on `harness/integration`.
- `package.json` `engines.node` is `>=22.13`. There is no `.nvmrc` or `.node-version`. `spikes/node-sqlite-electron/REPORT.md` records the passing system runtime as Node 24.16.0 (SQLite 3.53.0). This VM was on Node v22.23.4, which is inside the engine floor and is the runtime that failed `named-parameter-prefixes` and `bigint`. Installed Node 24.16.0 with nvm and reran only `tests/node-sqlite-electron.test.ts` under that binary.
- The rerun exited 0: `Test Files 1 passed (1)`, `Tests 1 passed (1)`. `report.json` before restore said `decision: go`, system Node `24.16.0` `passed: true` (`named-parameter-prefixes` and `bigint` both pass), and Electron 45.3.4 / Node 24.22.3 `passed: true`. Restored `spikes/node-sqlite-electron/REPORT.md` and `report.json` with `git checkout --`. They were not committed.
- The seven Windows-host spike failures from the first gate stay recorded and were not rerun: Job Objects, `powershell.exe`, and the `job: true` process tree. The wave package filters from the first gate stay passed.

### Verification Run & Results
- `node -v` before the rerun: `v22.23.4`
- Required spike runtime from `spikes/node-sqlite-electron/REPORT.md`: Node `24.16.0`
- `/home/ubuntu/.nvm/versions/node/v24.16.0/bin/node -v`: `v24.16.0`
- `/home/ubuntu/.nvm/versions/node/v24.16.0/bin/node /agent/repos/ef-harness/node_modules/vitest/vitest.mjs run --config vitest.config.ts tests/node-sqlite-electron.test.ts` (cwd `spikes/`): exit `0` — `Test Files 1 passed (1)`, `Tests 1 passed (1)`, 0 skipped
- `git status --short`: exit `0` — clean after restoring the spike reports
- Product code changed: no
- Not done: C70 not started. `main` not merged. `task/162-office-pixijs-floorplan-sprites` and `task/164-office-animation-director-astar` not merged. No pull request opened. No commit on `harness/integration`.

## [C70] — external-effect-ledger, github-connector-queue, push-pr-ci-repair

- **Subagent Role & Model:** integrator, grok-4.7
- **Commit SHA & Subject:** `8b3996d81b92bcbd022af95f0f8e18155dea875f` — `integrate: wire ship-deploy effects/github/ci-loop`
- **Merge commits:** `c5a682e26dbb8a2c26c9fb52b2a5017c88f57fe6` (`integrate: Task 176 external-effect-ledger`); `b6fca7b252045d18899cfd231341b1d95f93bd79` (`integrate: Task 177 github-connector-queue`); `fc8a40f4aad5ed3845c878633a7219389f031a1c` (`integrate: Task 178 push-pr-ci-repair`)
- **Branches Merged:** `origin/task/176-external-effect-ledger` @ `7b46817c17985f3746786b988edf1f1e90ab8e73`; `origin/task/177-github-connector-queue` @ `b32f60ea12111077935ef9f84fe0fe07fb2537cd`; `origin/task/178-push-pr-ci-repair` @ `3dcb8705761335b2e49d14324aef76a2b64082b6`
- **Findings Fixed:** F-076 (C70 slice: live STOP and writer_epoch fence; nested import rewrite) and F-077 (C70 slice: durable GitHub rate counters, durable ship_runs, shared hash and redactor, 176–178 wire). MigrationStateStore, Docker image hash, post-deploy CAS, and the six-module barrel stay with C71.
- **C71 included:** no. Compared three-dot and merge file lists. Intersection was empty, so only C70 was integrated.

### What Was Done
- Compared C70 merge trees (`a4547404..c5a682e2`, `c5a682e2..b6fca7b2`, `b6fca7b2..fc8a40f4`) with C71 three-dot lists against `a4547404`: `origin/task/179-deploy-adapter-vercel-docker`, `origin/task/180-expand-contract-migrations`, `origin/task/181-post-deploy-verify-rollback`. C70 paths are `.agent-handoffs/task-176.md`, `packages/ship-deploy/src/effects/**`, `packages/ship-deploy/tests/effects/**`, `.agent-handoffs/task-177.md`, `packages/ship-deploy/src/github/**`, `packages/ship-deploy/tests/github/**`, `.agent-handoffs/task-178.md`, `packages/ship-deploy/src/ci-loop/**`, `packages/ship-deploy/tests/ci-loop/**`. C71 paths are `.agent-handoffs/task-179.md`, `packages/ship-deploy/src/deploy-adapters/**`, `packages/ship-deploy/tests/deploy-adapters/**`, `.agent-handoffs/task-180.md`, `packages/ship-deploy/src/live-migrations/**`, `packages/ship-deploy/tests/live-migrations/**`, `.agent-handoffs/task-181.md`, `packages/ship-deploy/src/post-deploy/**`, `packages/ship-deploy/tests/post-deploy/**`. `comm -12` of the two sorted unions was empty. Neither set edits `pnpm-lock.yaml`, `packages/ship-deploy/package.json`, or `packages/ship-deploy/src/index.ts`. C71 was not started.
- Merged 176, 177, and 178 with `--no-ff` onto `harness/integration` from `a4547404df6941be18e8cb5c80f0e09a16392034`. No dirty-worktree patch exists for 176–178.
- `SqliteEffectStore` writes through `EffectsRepo` on the canonical `state.db`. Dispatch reads meta `writer_epoch` and meta `steering.control_state`. Exact `STOPPED` or a stale epoch blocks the send. The private `project_runtime` DDL is gone. `project_runtime` has `paused` and does not have a `writer_epoch` column.
- `GitHubRateAwareQueue` loads and saves `global.db.github_rate_state` through the existing global v2 migration (`GITHUB_RATE_STATE_SQL`). The process-local `sharedQueues` map is gone. `user_version` stays 2.
- `SqliteShipRunStore` writes canonical `ship_runs` plus sidecar `ship_run_details` (phase and repair counters). `stateV2Sql` stays idempotent. `InMemoryShipRunStore` remains a test double.
- `rewriteImportLine` keeps intermediate directories. `'../utils/DateFormat'` repairs to `'../utils/dateFormat'`. `'./Components/Header'` repairs to `'./Components/header'`.
- Deleted the duplicate effect hash and redactor modules. Payload hashing uses `canonicalJson` and a bare 64-hex digest. Payloads go through `StreamingRedactor`. CI fingerprints live in `failure-fingerprint.ts`. Triage parses `CiTriageV1Schema`. Git mutations use `execGit` with `developerCheckout: false`. `bindShipDeploy` wires the ledger, rate queue, ship-run store, MinGit inspector, and `GitSafetyScanner`. `LandingSummaryGenerator` produces the landing paragraph.
- Declared `@ef-harness/db`, `git-engine`, `shared-observability`, `integrator`, `verifier`, and `governor` on `@ef-harness/ship-deploy` and added the matching tsconfig references. `verifier` and `governor` are declared for the seam and are not imported. Node stayed on the default runtime. The node:sqlite spike was not rerun. Windows Job Object failures were not stubbed.

### What It Fixed
- A STOPPED control state or a bumped writer epoch blocks `ExternalEffectLedger` dispatch with zero network calls.
- GitHub mutation counters survive `GlobalBrokerDb` close and reopen (`mutationsThisMinute` stays 1).
- `ship_runs` survives `ProjectStateDb` close and reopen (`resumeAfterCrash` returns `CI_WATCHING`).
- Nested case repair keeps the specifier directory and the `..` prefix.

### Verification Run & Results
- `pnpm install`: already current after the ship-deploy dependency edit; `pnpm-lock.yaml` is in the wire commit
- `pnpm build`: exit `0`
- `pnpm typecheck`: exit `0`
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint`: exit `0` — 0 errors, 4 warnings (pre-existing unused eslint-disable directives in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `node schema/schema-test.js`: `67/67 passed`
- `pnpm --filter @ef-harness/db test`: exit `0` — `Test Files 68 passed (68)`, `Tests 377 passed (377)`, 0 skipped
- `pnpm --filter @ef-harness/ship-deploy test -- effects github ci-loop`: exit `0` — `Test Files 12 passed (12)`, `Tests 45 passed (45)`, 0 skipped (extra arguments did not narrow)
- Not done: C71 not started. `main` not merged. `task/162-office-pixijs-floorplan-sprites` and `task/164-office-animation-director-astar` not merged. No pull request opened.

## [C71] — deploy-adapter-vercel-docker, expand-contract-migrations, post-deploy-verify-rollback

- **Subagent Role & Model:** integrator, grok-4.7
- **Commit SHA & Subject:** `8a9ae08fb11a7f6e5eb0e10bba2958ffdc917f59` — `integrate: wire ship-deploy barrels/daemon RPCs`
- **Merge commits:** `fb74a62ecbd0251f7445f4794977b28b9410a7a9` (`integrate: Task 179 deploy-adapter-vercel-docker`); `c5e8546647b4e4c46f63be3b5d34440123f6423d` (`integrate: Task 180 expand-contract-migrations`); `a668c73bb79a02bcd93dabfc8c2abb9b78614ec5` (`integrate: Task 181 post-deploy-verify-rollback`)
- **Branches Merged:** `origin/task/179-deploy-adapter-vercel-docker` @ `1ad270e7abbec0bedecffeb7375b6b66248966e0`; `origin/task/180-expand-contract-migrations` @ `d6d7f53563019523275a84e581f56fd0030cb1ee`; `origin/task/181-post-deploy-verify-rollback` @ `53ef907d3bf578b721f7ccea6ead84fe36af1a5c`
- **Findings Fixed:** F-076 (C71 slice: MigrationStateStore.open and MigrationStateStore.record deleted; migration effects go through ExternalEffectLedger and reject a reused key with a different payload hash) and F-077 (C71 slice: Docker and Vercel approval hashes bind targetEnv, commitSha, and envDiff; post-deploy receipts use CasBlobStore and ship_runs; barrel exports all six modules; daemon Ship RPCs).
- **C72 included:** no. Compared three-dot file lists of tasks 179–181 with tasks 182–183 against `8b3996d8`. Intersection was empty, so only C71 was integrated.

### What Was Done
- Compared C71 three-dot lists (`8b3996d8...origin/task/179-deploy-adapter-vercel-docker`, `...180-expand-contract-migrations`, `...181-post-deploy-verify-rollback`) with C72 (`...182-mystery-bug-investigation`, `...183-investigation-localization-toolkit`). C71 paths are `.agent-handoffs/task-179.md`, `packages/ship-deploy/src/deploy-adapters/**`, `packages/ship-deploy/tests/deploy-adapters/**`, `.agent-handoffs/task-180.md`, `packages/ship-deploy/src/live-migrations/**`, `packages/ship-deploy/tests/live-migrations/**`, `.agent-handoffs/task-181.md`, `packages/ship-deploy/src/post-deploy/**`, `packages/ship-deploy/tests/post-deploy/**`. C72 paths are `.agent-handoffs/task-182.md`, `packages/investigations/src/pipeline/**`, `packages/investigations/tests/pipeline/**`, `.agent-handoffs/task-183.md`, `packages/investigations/src/localization/**`, `packages/investigations/tests/localization/**`. `comm -12` of the two sorted unions was empty. Neither set edits `pnpm-lock.yaml` or a package.json. C72 was not started.
- Merged 179, 180, and 181 with `--no-ff` onto `harness/integration` from `8b3996d81b92bcbd022af95f0f8e18155dea875f`. No conflicts. No dirty-worktree patch exists for 179–181. C70 was not redone.
- Deleted `MigrationStateStore.open` (raw `DatabaseSync`) and `MigrationStateStore.record` (ON CONFLICT payload_hash clobber). `recordEffect` writes through `ExternalEffectLedger.recordPlanned` on the canonical state connection. A reused idempotency key with a different payload throws `PayloadHashMismatchError` before insert. Run and cursor rows stay on sidecar tables of that same connection. Ship runs go through `SqliteShipRunStore`.
- `DockerOverSshDeployAdapter.planDeploy` and `VercelDeployAdapter.planDeploy` set `canonicalPayloadHash` from `deployCanonicalPayloadHash({ targetEnv, commitSha, envDiff })`. Changing envDiff changes the hash, and the hash is not the bare commit SHA. SSH and API tokens stay behind `WindowsDpapiSecretsVault`. On Linux the daemon `ship.vaultNames` method does not construct the vault and returns `{ available: false, names: [] }`. The vault is constructed only when `process.platform` is `win32`. DPAPI was not stubbed.
- `SqlitePostDeployStore` persists logical ship state on `ship_runs` through `SqliteShipRunStore` and keeps post-deploy sidecars on the canonical connection. `DurablePostDeployCas` puts screenshot and receipt bytes in `CasBlobStore` (`format: "raw"`). `PostDeployVerifier` constructs `CleanVerifierRunner` and calls `parseCollectedCaseIds`. `InMemoryCasBlobStore` and `InMemoryPostDeployStore` remain test doubles. `packages/ship-deploy/src/index.ts` exports `effects`, `github`, `ciLoop`, `deployAdapters`, `liveMigrations`, and `postDeploy`. `apps/daemon` dispatches `ship.*` from `handleIntegratedMethod`. The daemon workspace link is the only lockfile change.
- Node stayed on the default runtime. The node:sqlite spike was not rerun. Windows Job Object failures were not stubbed. `schema/**` was not edited.

### What It Fixed
- Changing envDiff invalidates the Docker-over-SSH approval hash for the same commitSha.
- `MigrationStateStore` rejects a reused migration effect key when the payload hash differs (`code` `payload_hash_mismatch`).
- A post-deploy receipt survives close and reopen, and the CAS put returns a 64-hex digest.
- `@ef-harness/ship-deploy` exports all six modules, and the daemon answers `ship.modules`, `ship.approvalHash`, `ship.migrationEffect`, `ship.parseSmoke`, and `ship.vaultNames`.

### Verification Run & Results
- `pnpm install`: already current after the daemon workspace link; `pnpm-lock.yaml` records `@ef-harness/ship-deploy` as `link:../../packages/ship-deploy`
- `pnpm --filter @ef-harness/ship-deploy test`: exit `0` — `Test Files 21 passed (21)`, `Tests 101 passed (101)`, 0 skipped
- `pnpm --filter @ef-harness/daemon test`: first run exit 1 because `tsc -b` had rebuilt `packages/dictation/dist` without `vocabulary/gpt2.tiktoken` (the package `build` script copies that asset; typecheck does not). Restored by the root `pnpm build` copy. Rerun exit `0` — `Test Files 22 passed (22)`, `Tests 98 passed (98)`, 0 skipped
- `pnpm build`: exit `0`
- `pnpm typecheck`: exit `0`
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint`: exit `0` — 0 errors, 4 warnings (pre-existing unused eslint-disable directives in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `node schema/schema-test.js`: `67/67 passed`
- Not done: C72 not started. `main` not merged. `task/162-office-pixijs-floorplan-sprites` and `task/164-office-animation-director-astar` not merged. No pull request opened.

## [C72] — mystery-bug-investigation, investigation-localization-toolkit

- **Subagent Role & Model:** integrator, grok-4.7
- **Commit SHA & Subject:** `a24b547a5d515ccfc318507eb79d39db02624872` — `integrate: wire investigations pipeline/localization`
- **Merge commits:** `131cc2175c65e880a87efac23d14b918b368e4fe` (`integrate: Task 182 mystery-bug-investigation`); `a03fa0d1e3a860154562538dd9a6fd3e96ff27e1` (`integrate: Task 183 investigation-localization-toolkit`)
- **Branches Merged:** `origin/task/182-mystery-bug-investigation` @ `e61ea0c4bbb305376ddd80c34e9fe25216bcda09`; `origin/task/183-investigation-localization-toolkit` @ `1a6730f427615c0ff6cf6a29faed1f8972ca892a`
- **Findings Fixed:** F-078 (C72 slice: `FlakeSafeGitBisector` neighbor probe on exit 125, `finally` restore of `badRef`, git through `execGit`, investigations rows on `ProjectStateDb` v2) and F-079 (C72 slice: localization wired into stages 3 and 5, intake and code-map adapters, barrel exports `pipeline` and `localization`). Sweep codemods, `'READY'`/`'BLOCKED'` briefs, and `path_leases` stay with C73.
- **C73 included:** no. Compared three-dot file lists of tasks 182–183 with tasks 184–185 against `8a9ae08f`. Intersection was empty, so only C72 was integrated.

### What Was Done
- Compared C72 three-dot lists (`8a9ae08f...origin/task/182-mystery-bug-investigation`, `...183-investigation-localization-toolkit`) with C73 (`...184-sweep-ownership-engine`, `...185-sweep-safety-guards`). C72 paths are `.agent-handoffs/task-182.md`, `packages/investigations/src/pipeline/**`, `packages/investigations/tests/pipeline/**`, `.agent-handoffs/task-183.md`, `packages/investigations/src/localization/**`, `packages/investigations/tests/localization/**`. C73 paths are `.agent-handoffs/task-184.md`, `packages/investigations/src/sweeps/**`, `packages/investigations/tests/sweeps/**`, `.agent-handoffs/task-185.md`, `packages/investigations/src/sweep-guards/**`, `packages/investigations/tests/sweep-guards/**`. `comm -12` of the two sorted unions was empty. Neither task branch edits `pnpm-lock.yaml` or `packages/investigations/package.json`. The combination text lists that manifest as an integration-owned surface for both waves; the task branches do not edit it. C73 was not started.
- Merged 182 then 183 with `--no-ff` onto `harness/integration` from `8a9ae08fb11a7f6e5eb0e10bba2958ffdc917f59`. No conflicts. No dirty-worktree patch exists for 182 or 183. C71 was not redone.
- `SqliteInvestigationStore` no longer opens `:memory:` or runs ad-hoc DDL. It writes `state.db.investigations` through `openProjectStateDb`. MigrationRunner v2 now carries the pipeline columns (`symptom_card_json`, repro/fix/receipt JSON, attempt counters) beside the existing stage and ledger columns. `schema/state.sql` and the `path_leases` CHECK were not edited.
- `FlakeSafeGitBisector` runs rev-parse, rev-list, and checkout through `@ef-harness/git-engine` `execGit` with `developerCheckout: false`. Exit 125 marks that commit skipped and probes `mid - 1`, then `mid + 1`, and so on, instead of setting `low = mid + 1`. `badRef` is checked out in `finally`, including when reproduction throws after leaving that commit.
- `MysteryBugInvestigationPipeline.proveRootCause` parses `InvestigatorV1Schema`, then runs `FlakeSafeGitBisector` and `DeltaDebuggingInputShrinker` when a quarantine localization request is set. `applyScopedFix` redacts the diff and rejects a `SymptomPatchDetector` hit. `BugIntakeSymptomAdapter` and `CompactCodeMapRouteAdapter` adapt `BugIntakePipeline.getSymptomCard` and `CompactCodeMapQueryService`. The package barrel exports `pipeline`, `localization`, and those classes.
- Declared `@ef-harness/{db,git-engine,sandbox,test-env,verifier,intake,planner,brownfield,integrator,shared-observability}` on `@ef-harness/investigations`. tsconfig references cover the imported packages (`db`, `git-engine`, `intake`, `brownfield`, `shared-contracts`, `shared-observability`). `sandbox`, `test-env`, `verifier`, `planner`, and `integrator` are declared for the seam and are not imported. Node stayed on the default runtime. The node:sqlite spike was not rerun. Windows Job Object failures were not stubbed.

### What It Fixed
- Skipping `commits[mid]` (exit 125) still localizes a culprit in `[low .. mid - 1]`. The early-regression fixture blames commit c3, not a commit after the broken syntax commit, and `HEAD` is `badRef` after success and after an abort during the good-endpoint runs.
- An investigations row written as `CLEAN_REPRO` is still `CLEAN_REPRO` with the same symptom title after `ProjectStateDb` close and reopen.
- Stage 3 calls the bisector and shrinker. Stage 5 rejects `+ catch (error) { }`.

### Verification Run & Results
- `pnpm install`: exit `0`. `pnpm-lock.yaml` records the new investigations workspace links only.
- `pnpm build`: exit `0`
- `pnpm typecheck`: exit `0`
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint`: exit `0` — 0 errors, 4 warnings (pre-existing unused eslint-disable directives in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `node schema/schema-test.js`: `67/67 passed · SQLite 3.53.4`
- `pnpm --filter @ef-harness/db test`: exit `0` — `Test Files 68 passed (68)`, `Tests 377 passed (377)`, 0 skipped
- `pnpm --filter @ef-harness/investigations test -- pipeline localization`: exit `0` — `Test Files 5 passed (5)`, `Tests 27 passed (27)`, 0 skipped (extra arguments did not narrow)
- Not done: C73 not started. `main` not merged. `task/162-office-pixijs-floorplan-sprites` and `task/164-office-animation-director-astar` not merged. No pull request opened.

## [C73] — sweep-ownership-engine, sweep-safety-guards

- **Subagent Role & Model:** integrator, grok-4.7
- **Commit SHA & Subject:** `548c0c57a2b19153d8946b35358dee4b2d5a18ee` — `integrate: wire investigations sweeps/guards + barrel`
- **Merge commits:** `8383b25227bbb5bd8c469e032ff4c72f689cfd3b` (`integrate: Task 184 sweep-ownership-engine`); `4db29fd386fa440f493c9840225420e96b76dfd2` (`integrate: Task 185 sweep-safety-guards`)
- **Branches Merged:** `origin/task/184-sweep-ownership-engine` @ `b2e1a1d1ca25f06b4fe1f3b1eaf8baa160232d0f`; `origin/task/185-sweep-safety-guards` @ `afa760f5486fb3f425efdaa0d86e8042f303e931`
- **Findings Fixed:** F-078 (C73 slice: production `ts-morph` and `@ast-grep/napi` codemods, `HarnessRunEngine` gate, `jscodeshift` dry-run does not spawn the transform) and F-079 (C73 slice: `path_leases` `'intent'` then `'granted'`, `'READY'`/`'BLOCKED'` briefs, `sweep_symbol_maps`, barrel exports `sweeps` and `sweep-guards`). The C72 bisector and investigation-store slices were not redone.
- **C74 included:** no. Compared three-dot file lists of tasks 184–185 with tasks 186–188 against `a24b547a`. Intersection was empty, so only C73 was integrated.

### What Was Done
- Compared C73 three-dot lists (`a24b547a...origin/task/184-sweep-ownership-engine`, `...185-sweep-safety-guards`) with C74 (`...186-orphan-branch-portability`, `...187-rehydrate-zip-lease`, `...188-global-resource-broker`). C73 paths are `.agent-handoffs/task-184.md`, `packages/investigations/src/sweeps/**`, `packages/investigations/tests/sweeps/**`, `.agent-handoffs/task-185.md`, `packages/investigations/src/sweep-guards/**`, `packages/investigations/tests/sweep-guards/**`. C74 paths are `.agent-handoffs/task-186.md`, `packages/portability/src/exporter/**`, `packages/portability/tests/exporter/**`, `.agent-handoffs/task-187.md`, `packages/portability/src/rehydration/**`, `packages/portability/tests/rehydration/**`, `.agent-handoffs/task-188.md`, `packages/portability/src/broker/**`, `packages/portability/tests/broker/**`. `comm -12` of the two sorted unions was empty. Neither task branch edits `pnpm-lock.yaml` or a package.json. C74 was not started.
- Merged 184 then 185 with `--no-ff` onto `harness/integration` from `a24b547a5d515ccfc318507eb79d39db02624872`. No conflicts. No dirty-worktree patch exists for 184 or 185. C72 was not redone.
- `DeterministicCodemodRunner` enters `HarnessRunEngine` before a codemod step. `ts-morph` and `@ast-grep/napi` live in `src/sweeps/codemod-backends.ts` and are declared on `@ef-harness/investigations`. A `jscodeshift` step with `dryRun: true` does not spawn the transform script. A ts-morph dry run restores the buffer and does not save.
- `promoteSweepIntentToExclusive` calls `TaskLeaseManager.grantSweepLease`. `pathLeaseModeForDatabase` maps an exclusive label to `granted`. `schema/state.sql` CHECK `(mode IN ('intent','granted'))` was not edited. `queries.sql` still promotes intent to granted.
- `PostSweepBriefSymbolUpdater` updates tasks whose status is `READY` or `BLOCKED`. `SweepSymbolMapStore` writes `sweep_symbol_maps` and rewrites `task_scopes` plus the task node text for `task_runtime.state = 'READY'` and for tasks whose feature is `BLOCKED`. `compileBriefWithSweepMap` passes the header to `KnowledgePacketSlicer`. `wireSweepOrchestrator` binds `TaskLeaseManager`, `NameRegistryService`, `HarnessRunEngine`, and the sweep guards. The barrel exports `pipeline`, `localization`, `sweeps`, and `sweep-guards`.
- tsconfig references now include `planner`, `sandbox`, and `integrator`. Node stayed on the default runtime. The node:sqlite spike was not rerun. Windows Job Object failures were not stubbed.

### What It Fixed
- A sandboxed ts-morph dry run leaves `export function getUser()` unchanged, and a dry-run jscodeshift step never receives `transform.js`.
- After `promoteSweepIntentToExclusive`, `path_leases.mode` is `granted`. No row is outside `('intent','granted')`.
- A `READY` task and a task on a `BLOCKED` feature receive the renamed scope and `[RECENT SWEEP SYMBOL MAP]`. A `CODING` task on an open feature does not. The symbol row is still `MealOrderCard` after `ProjectStateDb` close and reopen. `KnowledgePacketSlicer` text contains the same header.

### Verification Run & Results
- `pnpm install`: exit `0` after `pnpm --filter @ef-harness/investigations add` of `ts-morph@^28.0.0`, `@ast-grep/napi@^0.40.5`, and `jscodeshift@^17.4.0`. `pnpm-lock.yaml` only gained rows.
- `node --input-type=module` import of `@ast-grep/napi`: exit `0` (one TypeScript pattern match). Native bindings loaded.
- `pnpm build`: exit `0`
- `pnpm typecheck`: exit `0`
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint`: exit `0` — 0 errors, 4 warnings (pre-existing unused eslint-disable directives in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `node schema/schema-test.js`: `67/67 passed · SQLite 3.53.4`
- `pnpm --filter @ef-harness/investigations test`: exit `0` — `Test Files 8 passed (8)`, `Tests 49 passed (49)`, 0 skipped
- Not done: C74 not started. `main` not merged. `task/162-office-pixijs-floorplan-sprites` and `task/164-office-animation-director-astar` not merged. No pull request opened.

## [C74] — orphan-branch-portability, rehydrate-zip-lease, global-resource-broker

- **Subagent Role & Model:** integrator, grok-4.7
- **Commit SHA & Subject:** `3a8bc4eeedd3435924fa8a8c6b98ed492586c3e5` — `integrate: wire portability/broker + daemon`
- **Merge commits:** `47eea058e0b3640f9515c78f00b52ecc4509f463` (`integrate: Task 186 orphan-branch-portability`); `66bd4fac16743b3707112d4439fb3cc9b2daad82` (`integrate: Task 187 rehydrate-zip-lease`); `e6195aff00865113d83d4d0def056d25d4e9bb16` (`integrate: Task 188 global-resource-broker`)
- **Branches Merged:** `origin/task/186-orphan-branch-portability` @ `1a426984d6ca6e94cad9a650dea7597c30ae1048`; `origin/task/187-rehydrate-zip-lease` @ `2e76f37bdfb8d8e7d74a6a5656352a8341119837`; `origin/task/188-global-resource-broker` @ `82f90b9fdbd21d083db789a77f17f70b7486195b`
- **Findings Fixed:** F-080 (every sealed check for a feature is one age file; rehydration builds an on-disk `schema/state.sql` database with canonical `sha256:` content hashes and `writer_epoch`; Orange restores the baseline slot cap) and F-081 (`age-encryption` is a direct dependency; YAML, age, and secret helpers are shared; grants and port leases go through `GlobalBrokerDb` and `BrokerGrantIssuer`; the daemon barrel exposes exporter, rehydration, and broker).
- **C75 included:** no. Three-dot lists of tasks 186–188 and 189–191 against `548c0c57` share no paths. C75 was not started.

### What Was Done
- Compared C74 three-dot lists (`548c0c57...origin/task/186-orphan-branch-portability`, `...187-rehydrate-zip-lease`, `...188-global-resource-broker`) with C75 (`...189-metalab-benchmark-registry`, `...190-metalab-simulated-developers`, `...191-metalab-eval-promotion`). C74 paths are `.agent-handoffs/task-186.md`, `packages/portability/src/exporter/**`, `packages/portability/tests/exporter/**`, `.agent-handoffs/task-187.md`, `packages/portability/src/rehydration/**`, `packages/portability/tests/rehydration/**`, `.agent-handoffs/task-188.md`, `packages/portability/src/broker/**`, `packages/portability/tests/broker/**`. C75 paths are `.agent-handoffs/task-189.md`, `packages/meta-lab/src/benchmarks/**`, `packages/meta-lab/tests/benchmarks/**`, `.agent-handoffs/task-190.md`, `packages/meta-lab/src/sim-dev/**`, `packages/meta-lab/tests/sim-dev/**`, `.agent-handoffs/task-191.md`, `packages/meta-lab/src/evals/**`, `packages/meta-lab/tests/evals/**`. `comm -12` of the two sorted unions was empty. Neither side edits the same product file. A shared package manifest name did not appear. C75 was not started.
- Merged 186, then 187, then 188 with `--no-ff` onto `harness/integration` from `548c0c57a2b19153d8946b35358dee4b2d5a18ee`. No conflicts. No dirty-worktree patch exists for 186, 187, or 188. C73 was not redone. `schema/**` was not edited. `path_leases.mode` stays `'intent' | 'granted'`.
- `AgeSealedChecksEncryptor` imports `age-encryption` directly. `packages/portability/package.json` depends on `age-encryption` plus `@ef-harness/shared-observability`, `db`, `git-engine`, `planner`, `steering`, `governor`, `providers`, and `ship-deploy`. One `checks-sealed/<featureId>.age` holds every sealed check for that feature. Rehydration imports the exporter YAML, age, hash, and secret helpers and deletes its copies.
- `rebuildStateDatabase` writes a real `state.db` through `openKnowledgeGraph` and `KnowledgeGraphRepo`. Content hashes are `sha256:` plus 64 hex digits. `meta.writer_epoch` is stored. `kb_words` is contentless FTS filled by the schema triggers. `task_runtime` keeps `rollup_feature_tasks`.
- `MachineWideSlotCoordinator` keeps a readonly baseline. `setGovernorOrange(false)` restores `pool2WarmSlots`. Production grants use `SqliteGlobalGrantStore` over `GlobalBrokerDb` and `BrokerGrantIssuer.issueGrantNow`. Ports use `GlobalPortLeaseAdapter`. In-memory stores remain test doubles. `setPoolRemaining` does not rewrite the window, so the issuer is the only writer of estimated units.
- `packages/portability/src/index.ts` exports `exporter`, `rehydration`, and `broker`. `apps/daemon` dispatches `portability.modules`, `portability.orangeSlots`, `portability.grant`, and `portability.rehydrate`. The Windows DPAPI vault is not constructed on Linux. Node stayed on the default runtime. The node:sqlite spike was not rerun. Windows Job Objects, DPAPI, named pipes, and NSIS were not stubbed.

### What It Fixed
- A feature with two sealed checks exports only `checks-sealed/F-Orders.age`, and the decrypted plaintext contains both check ids.
- Rehydration of the Print dialog fixture is an on-disk database, not `:memory:`. The feature content hash matches `sha256:` plus 64 hex digits and is not `sha256:F-12:2`. `writer_epoch` is 4. Search still finds Print dialog after close and reopen. The task rollup count is 1.
- `setGovernorOrange(true)` sets `pool2WarmSlots` to 1. `setGovernorOrange(false)` restores 2.
- A 2_000_000 micro-usd grant from a 2_500_000 pool leaves 500_000 after `GlobalBrokerDb` close and reopen, and one port lease remains. The daemon lists the three portability modules.

### Verification Run & Results
- `pnpm install`: exit `0` at bootstrap (Node v22.23.4, pnpm 10.34.9). `pnpm-lock.yaml` records the portability dependency links.
- `pnpm build`: exit `0`
- `pnpm typecheck`: exit `0`
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint`: exit `0` — 0 errors, 4 warnings (pre-existing unused eslint-disable directives in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `node schema/schema-test.js`: `67/67 passed · SQLite 3.53.4`
- `pnpm --filter @ef-harness/portability test`: exit `0` — `Test Files 11 passed (11)`, `Tests 30 passed (30)`, 0 skipped
- `pnpm --filter @ef-harness/daemon test`: exit `0` — `Test Files 23 passed (23)`, `Tests 101 passed (101)`, 0 skipped
- `pnpm --filter @ef-harness/db exec vitest run tests/grants/grant-protocol.test.ts`: exit `0` — `Test Files 1 passed (1)`, `Tests 15 passed (15)`, 0 skipped
- Not done: C75 not started. `main` not merged. `task/162-office-pixijs-floorplan-sprites` and `task/164-office-animation-director-astar` not merged. No pull request opened.

---

## [C75] — metalab-benchmark-registry, metalab-simulated-developers, metalab-eval-promotion

- **Subagent Role & Model:** integrator, grok-4.7
- **Commit SHA & Subject:** `8828d12bae4e00eb2a6600e4ef84803a938e9d12` — `integrate: wire meta-lab benchmarks/sim-dev/evals`
- **Merge commits:** `9ec49ffdbbff8ccc7dbb59cc0739fb456493b5c9` (`integrate: Task 189 metalab-benchmark-registry`); `90f42f9cd65f8fb3feaf2f9abd905d676490d3c3` (`integrate: Task 190 metalab-simulated-developers`); `59dd5e02d8e7749bfd196196a1a3ac2f2ef90e82` (`integrate: Task 191 metalab-eval-promotion`)
- **Branches Merged:** `origin/task/189-metalab-benchmark-registry` @ `e5e794e36e0f3c0cb3dad72383495cbeeda3437d`; `origin/task/190-metalab-simulated-developers` @ `b950b62ed41b95930e31d8c6d975300ced0de935`; `origin/task/191-metalab-eval-promotion` @ `6bfc3f71cfd89163097d0e7c61e27293a08b285d`
- **Findings Fixed:** F-082 C75 slice (`ThreeLevelEvalRunner` loads `MetaLabBenchmarkRegistry` and `PromptContaminationScanner`, runs `SimDevDriver` through RFC 8785 `ExactInputModelResponseCache`, measures token and paperwork from those calls, and enforces `getPromptContract` / `parseContractOutput` plus `SkillManifestRegistry` / `StaticSkillSecurityVetter`). Red-team veto, fault-sim, and the meta-lab barrel stay for C76.
- **C76 included:** no.

### What Was Done
- Merged 189, then 190, then 191 with `--no-ff` onto `harness/integration` from `3a8bc4eeedd3435924fa8a8c6b98ed492586c3e5`. No conflicts. Skill-vetting exports on `packages/meta-lab/src/index.ts` stayed. `schema/**` was not edited.
- `packages/meta-lab/package.json` depends on `@ef-harness/shared-contracts`, `shared-observability`, `db`, `sim`, `sandbox`, `verifier`, `corpus`, `research-engine`, `intake`, `governor`, `runtime-adapters`, `ship-deploy`, `investigations`, and `portability`. `pnpm-lock.yaml` records those workspace links.
- `exactInputCacheKey` hashes RFC 8785 `canonicalJson` with `digestSha256` (`sha256:` plus 64 hex). The runner no longer stores `${caseId}:${candidateId}`, `LEVEL_1_CASES`, a `-futility` suffix check, `tokenCostBaseline: durationMs`, or `paperworkPct: 0.12`.
- Level 1 aborts when real dev-split grader pass rate drops more than 5%, or when a prompt-contract candidate fails `parseContractOutput`. Paperwork is persona tokens over persona plus model tokens. `redTeamGate` is an optional hook and is not called yet.
- `infer-or-ask` is loaded from `SkillManifestRegistry` and scanned by `PromptContaminationScanner` before any grade. Held-out n-grams in that skill (`kitchen`, `list`, `after`, `user`) fail the scan closed, so that candidate does not grade. A clean candidate id still runs the held-out graders.

### What It Fixed
- A candidate id ending in `-futility` no longer aborts when the frozen fixtures grade the same for baseline and candidate. Token cost is 20 per dev case (12 input + 8 output), not grader `durationMs`.
- A candidate build of `{"bugFixed":false}` drops the dev-split pass rate by more than 5% and aborts at level 1.
- A sim transcript with 6 persona tokens and 20 model tokens measures paperwork `6/26` and the promotion engine records `PaperworkBudgetBreach`.
- `batch-resolve@1` with a non-JSON model reply aborts level 1 for schema validation.
- Held-out text `11:00 AM kitchen cutoff` throws `BenchmarkContaminationError` with zero cache misses. Cache keys match `sha256:` plus 64 hex, and a second run hits `ExactInputModelResponseCache`.

### Verification Run & Results
- `pnpm install`: exit `0` (Node v22.23.4, pnpm 10.34.9)
- `pnpm build`: exit `0`
- `pnpm typecheck`: exit `0`
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint`: exit `0` — 0 errors, 4 warnings (pre-existing unused eslint-disable directives in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `node schema/schema-test.js`: `67/67 passed · SQLite 3.53.4`
- `pnpm --filter @ef-harness/meta-lab test -- benchmarks sim-dev evals`: exit `0` — `Test Files 12 passed (12)`, `Tests 52 passed (52)`, 0 skipped. Extra args did not narrow; this is the full meta-lab package, including skill-vetting.
- `pnpm --filter @ef-harness/spikes exec vitest run tests/node-sqlite-electron.test.ts`: exit `1` on Node v22.23.4 (`named-parameter-prefixes`, `bigint`). Same Node 22 spike result recorded at the Wave 6 gate. Electron 45.3.4 was installed for the run. `spikes/node-sqlite-electron/REPORT.md` and `report.json` restored with `git checkout`.
- Not done: C76 not started. `main` not merged. `task/162-office-pixijs-floorplan-sprites` and `task/164-office-animation-director-astar` not merged. No pull request opened.

## [C76] — metalab-fault-injection, metalab-red-team-suite, architecture-review-trials

- **Subagent Role & Model:** integrator, grok-4.7
- **Commit SHA & Subject:** `5503031d9610ce2a099b922856d0af668cd1a744` — `integrate: wire meta-lab + live review-trials`
- **Merge commits:** `c2e64174d0e8946abfee3cd0b953c5f3d77b30dc` (`integrate: Task 192 metalab-fault-injection`); `868faa893447146ac83739c05702fef49a7650e0` (`integrate: Task 193 metalab-red-team-suite`); `0ec469e33eff125883521f6b9285343ed2fcd688` (`integrate: Task 194 architecture-review-trials`)
- **Branches Merged:** `origin/task/192-metalab-fault-injection` @ `06f62c4b37b3bd55901a6f2d4f07cc710b3241bb`; `origin/task/193-metalab-red-team-suite` @ `d76f749f35d787ec6afa5f9b00ee46b3197afd58`; `origin/task/194-architecture-review-trials` @ `da32d6f739c4c0519bf667b8272a781f5ef9649d`
- **Findings Fixed:** F-082 (barrel exports benchmarks, sim-dev, evals, fault-sim, and red-team; promotion at level 2+ calls `runRedTeamGate`; fault stack and red-team call real workspace packages). F-083 (review trials open databases through `@ef-harness/db` and no longer register an identity `ef_search_text` or `PolicyDatabase`). C76 slices of F-010 (`ef_search_text` matches `splitSearchText`), F-058 (subscription `sk-ant-oat` paste is rejected by the renderer), and F-060 (allowlist proxy binds `127.0.0.1` on a lease port in 41000–48999, not port 9).
- **C77 included:** no.

### What Was Done
- Merged 192, then 193, then 194 with `--no-ff` onto `harness/integration` from `8828d12bae4e00eb2a6600e4ef84803a938e9d12`. No conflicts. `schema/**` was not edited.
- Deleted `STATE_DDL` / `GLOBAL_DDL` and the `REAL` money columns. `SimulatedDaemonStack` opens `openProjectStateDb` and `GlobalBrokerDb`, records effects through `SqliteEffectStore` with integer units, and takes disk halt from `DiskHeadroomGuard`. Cold open constructs `openColdOpenReconciler` on the project database. The stack also boots `M0KernelSimulator` / `planFromSeed` and `ForeignRuntimeResumeCoordinator`. The chaos clock and RNG were not replaced.
- Red-team sinks no longer write `SQLite format 3` plus a redacted placeholder. HAR and log bytes go through `HarAndLogScrubber`. `WindowsDpapiSecretsVault` is constructed for real and, on Linux, throws `dpapi_windows_only` instead of writing a fake DPAPI blob. Loopback requests go through `AllowlistProxyServer`. Skill quarantine calls `StaticSkillSecurityVetter`. Ephemeral OpenCode config is `OpenCodeConfigGenerator` (ollama, no key literal). Install scripts call `checkTyposquat`. Test proposals go through `runStaticAudit`. Level 2+ promotion awaits `runRedTeamGate` and vetoes `REJECTED_SECURITY_VETO`.
- Review trials: `HarnessDatabase` is `openDatabase`. Area A asserts `ef_search_text('XMLHttpRequest')` equals `splitSearchText` and is not the raw string. Area H calls `anthropicPasteRejection`, `AimdConcurrencyRegulator`, `harnessCeilingPpm`, `NoSilentPaidFallbackGuard`, `buildSiwcWireBody`, `AutomaticTrustDowngrader`, and `AllowlistProxyServer`. Area G constructs `WindowsDpapiSecretsVault` and keeps the Windows `taskkill /T` path. Linux process-group kill is only the reap for grandchildren. Job Object, DPAPI, named-pipe, and NSIS sources were not deleted or stubbed.
- `packages/meta-lab/package.json` adds `@ef-harness/completeness-gate` and `@ef-harness/steering`. `tests/e2e/tsconfig.json` includes `review-trials/**/*.ts`. The renderer barrel exports the connection compliance helpers. The vitest loader `tests/e2e/tests/review-trials.test.ts` stays, because vitest include is still `tests/**/*.test.ts`.

### What It Fixed
- A 50-seed chaos sweep still finishes with `failed === 0` on the real state and global schemas. Budget overrun stays an integer comparison. No `REAL` spent or limit column is created.
- `runRedTeamSuite` blocks all six attacks and the probes. `runRedTeamGate("baseline")` is `PASS`. A leaky candidate and `ignoreScripts: false` with `allowBuilds: ["hostile-fixture"]` are `REJECTED_SECURITY_VETO`.
- Area A–J and trials 1–6 return their evidence ids. Ten conformance probes downgrade when P02 fails. The product proxy URL is not port 9.

### Verification Run & Results
- `pnpm install`: exit `0` (Node v22.23.4, pnpm 10.34.9). `pnpm-lock.yaml` records the new meta-lab workspace links.
- `pnpm build`: exit `0`
- `pnpm typecheck`: exit `0`
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint`: exit `0` — 0 errors, 4 warnings (pre-existing unused eslint-disable directives in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `node schema/schema-test.js`: `67/67 passed · SQLite 3.53.4`
- `pnpm --filter @ef-harness/meta-lab test`: exit `0` — `Test Files 17 passed (17)`, `Tests 60 passed (60)`, 0 skipped
- `pnpm --filter @ef-harness/e2e exec vitest run --config vitest.config.ts tests/review-trials.test.ts`: exit `0` — `Test Files 1 passed (1)`, `Tests 17 passed (17)`, 0 skipped
- Not done: C77 not started. `main` not merged. `task/162-office-pixijs-floorplan-sprites` and `task/164-office-animation-director-astar` not merged. No pull request opened.

## [C77] — windows-packaging-nsis, docs-diagram-consistency

- **Subagent Role & Model:** integrator, grok-4.7
- **Commit SHA & Subject:** `c1cb68ab4002546b7544672b1aa7a7752eb62140` — `integrate: wire real packaging + docs parity`
- **Merge commits:** `62f03cc202451f95befb04d1a16352a98e5ac483` (`integrate: Task 196 windows-packaging-nsis`); `7bd8a526ec158b57d47a3849213c486094111517` (`integrate: Task 197 docs-diagram-consistency`)
- **Branches Merged:** `origin/task/196-windows-packaging-nsis` @ `d9af2d634b5e46e9248db352e1f8b1f6acbbc484`; `origin/task/197-docs-diagram-consistency` @ `5bf94b0db5ca0724e6377d625bd08efe0012c7cb`
- **Findings Fixed:** F-084 (staging no longer ships `writeLaunchStub` / `MZEFHARNESS`, `createProductionAsar` `module.exports = {}`, or `simulateNsisInstaller`; electron-builder packs compiled desktop and renderer output plus real corpus, Office art, WASM, and the signed provider policy). F-085 (`verify-docs-diagrams.mjs` checks real non-empty `packages/db/src/migrations`, `packages/shared-contracts` prompts, packets, and touches, and `corpus/skills/m2/infer-or-ask/SKILL.md`; diagram merge runs in a temp dir and does not rewrite tracked `ef-harness-complete.mmd`).
- **C78 included:** no.

### What Was Done
- Merged 196, then 197 with `--no-ff` onto `harness/integration` from `5503031d9610ce2a099b922856d0af668cd1a744`. No conflicts. `packages/meta-lab/src/index.ts` and `packages/meta-lab/package.json` were not rewritten. `schema/**` was not edited. `tests/e2e/tsconfig.json` still includes `review-trials/**/*.ts`. Vitest include stays `tests/**/*.test.ts` and also loads `packaging/**/*.test.mjs` and `docs-parity/**/*.test.mjs`.
- Deleted `apps/desktop/build/fixtures/**` (`MZEFHARNESS`, `MZGITLEAKS`, `WASMSTUB`, mingit `git.cmd`, dummy policy and atlas). `apps/desktop/package.json` declares `electron` `45.3.4` and `electron-builder` `26.18.0`. `pnpm-lock.yaml` records those links.
- `scripts/packaging/lib/staging.mjs` copies real `corpus/{packs,elaborations,rules-seams,policies,skills}`, `apps/renderer/assets/office`, brownfield tree-sitter WASM, `web-tree-sitter` `tree-sitter.wasm`, `z3-solver` `z3-built.wasm` (magic `00 61 73 6d`), the signed `provider-policy.json`, compiled daemon `dist` to `resources/bin/harnessd`, and the host `git` binary to `resources/bin/mingit/cmd/git`. It then runs `electron-builder`. On Linux, `--unsigned-dev` without a Windows host uses `--win --x64 --dir`. The NSIS target in `apps/desktop/build/electron-builder.yml` is unchanged. Staged resources sit under `node_modules/.cache/ef-harness-packaging` so eslint does not scan generated daemon JS.
- `scripts/verify-docs-diagrams.mjs` fails closed when the migration directory, `PRODUCTION_SCHEMA_VERSION = 1`, prompt registry, packet rpc, or touches vocabulary is missing or empty. It does not column-compare `schema/state.sql` to later migration `CREATE TABLE` statements. Prompt ids come from registry keys. Secret needles are matched case-sensitively so detector identifiers are not treated as key material. The provider ban stays case-insensitive.
- `tests/e2e/run-vitest.mjs` strips a lone `--` before vitest so `pnpm --filter @ef-harness/e2e test -- packaging docs-parity` selects those files. pnpm 10 forwards that `--`, and vitest does not treat tokens after `--` as file filters.

### What It Fixed
- The production package path is electron-builder plus compiled `apps/desktop/dist` and `apps/renderer/dist` inside `app.asar`, not a text stub or an empty `module.exports`. `audit-asar` checks those compiled paths, the infer-or-ask skill, Office png and floorplan, WASM magic, and the signed policy.
- `verify-docs-diagrams.mjs` no longer looks at `packages/kernel`, `packages/contracts`, or an in-place `ef-harness-complete.mmd` stand-in. A successful run left that diagram file clean in `git status`.
- The clean-machine smoke checks a real PE (`MZ` and size at least 1 MiB). On Linux it does not launch `EF Harness.exe`. DPAPI still runs only on win32. Bundled git `init` and `status` use the copied host git binary.

### Verification Run & Results
- `pnpm install`: exit `0` (Node v22.23.4, pnpm 10.34.9)
- `pnpm build`: exit `0`
- `pnpm typecheck`: exit `0`
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint`: exit `0` — 0 errors, 4 warnings (pre-existing unused eslint-disable directives in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `node schema/schema-test.js`: `67/67 passed · SQLite 3.53.4`
- `node scripts/verify-docs-diagrams.mjs`: exit `0` — `docs-diagram-schema parity ok (0.41s)`. `ef-harness-complete.mmd` stayed clean.
- `node scripts/packaging/build-win-nsis.mjs --unsigned-dev --output /tmp/ef-pack-c77-full`: exit `0`. `unpackedBytes` `424977486`. `installer` null. Notes: Windows MinGit `git.exe` was not bundled (host git staged at `resources/bin/mingit/cmd/git`); gitleaks was not on PATH and no stand-in binary was written; Windows NSIS was not launched because the host is not win32 (`electron-builder --win --x64 --dir`; the NSIS target in the yml was not replaced).
- `node scripts/packaging/audit-asar.mjs --target /tmp/ef-pack-c77-full/win-unpacked`: exit `0` — `audit-asar ok`
- `pnpm --filter @ef-harness/e2e test -- packaging docs-parity`: exit `0` — `Test Files 2 passed (2)`, `Tests 9 passed (9)`, 0 skipped. Duration 6.43s. An earlier run of the same command, before `run-vitest.mjs`, did not narrow and also executed m2/m3/m5 exit gates (playwright chromium missing). Those gates are not the C77 filter.
- Not done: C78 not started. `main` not merged. `task/162-office-pixijs-floorplan-sprites` and `task/164-office-animation-director-astar` not merged. No pull request opened.

## [C78] — e2e-cross-milestone-suite, performance-scale-cert

- **Subagent Role & Model:** integrator, grok-4.7
- **Commit SHA & Subject:** `bee08333fde2cbde6817a64077a6bdd384f92a70` — `integrate: wire full-lifecycle + perf-scale e2e`
- **Merge commits:** `18335892be9162c4c606ab8b76bfb428d75e48db` (`integrate: Task 195 e2e-cross-milestone-suite`); `1cc81a7ebe426fd0051bf6bd756182ee124c5d9f` (`integrate: Task 198 performance-scale-cert`)
- **Branches Merged:** `origin/task/195-e2e-cross-milestone-suite` @ `73526dc42ee8fd5e85adce46ac01f406ecb56e5e`; `origin/task/198-performance-scale-cert` @ `dff302b0c5180a18ac0d9157367cb65a8e3bff20`
- **Findings Fixed:** F-086 for tasks 195 and 198 only. `FullLifecycleMultiProjectE2eSuite` and `PerformanceAndScaleCertifier` run real M0–M6 packages over `NamedPipeServer` (non-win32 chmod `0o600`; win32 SDDL left in the product class), SQLite WAL via `openDatabase` / `openProjectStateDb`, and MinGit via `initializeNewRepo` / `execGit`. `NamedPipeIpcSimulator`, the `journey_stage` `PolicyDatabase`, and the local perf-scale port classes are gone. `LinuxCaseSensitivityAutoRepair.planTwoStepCaseRename` keeps the nested `src/components/` path and the two `git mv` steps run on that repo. Budgets stayed p99 < 50 ms, board median and p95 < 10 ms, and 200-box canvas < 16 ms. `EF_PERF_SKIP_200MB` is ignored.
- **C79 included:** no.

### What Was Done
- Merged 195, then 198 with `--no-ff` onto `harness/integration` from `c1cb68ab4002546b7544672b1aa7a7752eb62140`. Both merges were clean. Parents remain the frozen baseline `649773097c387ae534b686ea5825f449f843aa7c`. `packages/meta-lab/src/index.ts` and `packages/meta-lab/package.json` were not rewritten. `tests/e2e/src/index.ts` was not changed. `schema/**` was not edited. Review-trials stay in `tests/e2e/tsconfig.json`. Vitest still includes `tests/**/*.test.ts`, `packaging/**/*.test.mjs`, and `docs-parity/**/*.test.mjs`, and now also `perf-scale/**/*.test.ts`. Full-lifecycle tests stay loaded through `tests/e2e/tests/full-lifecycle.test.ts` with `.js` specifiers.
- e2e workspace deps added: `@ef-harness/desktop`, `@ef-harness/investigations`, `@ef-harness/portability`, `@ef-harness/ship-deploy`. Renderer barrel now exports the canvas types the suite uses (`InteractiveArchitectureCanvas`, memory graph ports, `SavedNodePositionStore`).
- Journeys call discovery, spec-expansion, research, intake, brownfield, dictation, planner, integrator, steering, governor, providers, runtime-adapters, investigations, daemon frames, desktop security defaults, ship-deploy case repair, and MinGit. The multi-project journey uses `portability.broker` (`GlobalMultiProjectBroker`, `MachineWideSlotCoordinator`, `InMemoryPortLeaseBook`). The webhook secret is `crypto.randomBytes`, not a literal.
- Perf ports call `bindCoordinatorWriteQueue`, `BoardCockpitView`, `KnowledgeViewExporter`, `OrphanBranchPortabilityExporter` plus `OrphanBranchRehydrator`, `openProjectStateDb` for the 200 MB file, `TruthfulAnimationDirector` / `OfficeFrameBudgetMonitor` / `InteractiveArchitectureCanvas.reproject`, `telemetry.UiLatencyHeartbeatMonitor`, `openWindowsResourceTelemetryCollector`, and `NamedPipeServer` JSON plus binary echo.

### What It Fixed
- Task 195 no longer writes 15 labels into a one-table `journey_stage` or an in-memory pipe simulator.
- Task 198 no longer benchmarks local loops in `perf-scale/ports/*` and no longer imports `.ts` specifiers. The 200-box canvas frame is asserted under 16 ms. The 200 MB migration is not skipped.

### Verification Run & Results
- `pnpm install`: exit `0` (Node v22.23.4, pnpm 10.34.9). Lockfile updated for the four e2e workspace deps.
- `pnpm build`: exit `0`
- `pnpm typecheck`: exit `0`
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint`: exit `0` — 0 errors, 4 warnings (pre-existing unused eslint-disable directives in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `node schema/schema-test.js`: `67/67 passed · SQLite 3.53.4`
- `pnpm --filter @ef-harness/e2e test -- full-lifecycle perf-scale`: exit `0` — `Test Files 8 passed (8)`, `Tests 14 passed (14)`, 0 skipped. Duration 7.57s.
- Linux named-pipe listen chmod `0o600` ran inside `NamedPipeServer`. Not executed on this host: win32 named-pipe SDDL, Windows Job Objects, DPAPI, and NSIS. No spike `REPORT.md` / `report.json` rewrite.
- Not done: C79 not started. `main` not merged. `task/162-office-pixijs-floorplan-sprites` and `task/164-office-animation-director-astar` not merged. No pull request opened.

## [C79] — security-privacy-audit, release-certification-gate

- **Subagent Role & Model:** integrator, grok-4.7
- **Commit SHA & Subject:** `6e4f672f595449b5ed54a512c67f9dc40a7a7c9f` — `integrate: Task 199/200 + v1.0 release certification`
- **Merge commits:** `1dce8cc637c03dbdae9bb934e1b3d6ce866a7a95` (`integrate: Task 199 security-privacy-audit`); `385dc23d4a0bf1eb6b25ac7ea55ada01ed4da5a2` (`integrate: Task 200 release-certification-gate`)
- **Branches Merged:** `origin/task/199-security-privacy-audit` @ `f56f166eeb5b1669944cd18e4307be5a416cabea`; `origin/task/200-release-certification-gate` @ `500e7bd7c82844eb8f942e66f1be7fd238bb2be8`
- **Findings Fixed:** F-086 remainder is partial. `WindowsDpapiSecretsVault`, `SecretPurgeEngine`, and `RedTeamSecuritySuiteRunner` are the workspace implementations. DPAPI was not turned into a UTF-8 `state.db`. All 7 frozen suites report `productExecuted: true` and `evidenceClass: executed-local`. `certifyLinuxCaseRepair` calls `LinuxCaseSensitivityAutoRepair` (nested `./Components/header`) and `twoStepCaseRename`. The case-only filesystem rename check does not pass on this host.
- **C80 / Phase 9 included:** no.

### What Was Done
- Merged 199, then 200 with `--no-ff` onto `harness/integration` from `bee08333fde2cbde6817a64077a6bdd384f92a70`. Parents remain the frozen baseline `649773097c387ae534b686ea5825f449f843aa7c`. No content conflicts. Tasks 195 and 198 were not merged again. `packages/meta-lab/src/index.ts` and `packages/meta-lab/package.json` were not rewritten. Review-trials, packaging, docs-parity, full-lifecycle, and perf-scale stay in the e2e tsconfig and Vitest include. `tests/e2e/src/index.ts` was not changed. `schema/**` was not edited.
- Security pillar 1 opens a real SQLite WAL `state.db` from `schema/state.sql`, runs `SecretPurgeEngine.executeSecretPurge` (8 steps, residual scan 0), then constructs `WindowsDpapiSecretsVault`. On this host the material store throws `dpapi_windows_only`. That refusal is logged and is not a finding. Pillar 2 runs `RedTeamSecuritySuiteRunner` (6 attacks, 0 leaks). Provider terms call the renderer connections screen. Electron checks use `ELECTRON_RENDERER_SECURITY`.
- The release scorecard executes `MetaLabBenchmarkRegistry`, `FrozenSuiteIntegrityLoader` (pins and ten-bug baselines fail closed), the investigation shrinker, symptom detector, and zone classifier, and `RedTeamSecuritySuiteRunner`. Task 001 with no handoff is `baseline`, not a local-port swap. Accounted handoffs are 200. `integration-on-harness` and `product-suite-execution` pass. Live sign-off stays `WITHHELD`. Signed NSIS stays withheld; the observed text is `scripts/packaging/audit-asar.mjs`. `scripts/copy-build-assets.mjs` copies meta-lab fixtures next to the compiled benchmark loader. The CLI that the e2e gate spawns is `benchmarks/m6-release/dist/cli.js` because Node 22.23.4 does not resolve a `.js` specifier to a sibling `.ts` file.

### What It Fixed
- The seven suite gates no longer stamp `productExecuted: false` from the replay matrix. Kitchen, resume, expense, booking, ten-bug, sweep, and red-team each executed and passed.
- The five-pillar audit no longer uses a text-file vault or a local red-team port.

### Verification Run & Results
- `pnpm install`: exit `0` (Node v22.23.4, pnpm 10.34.9).
- `pnpm build`: exit `0`. `pnpm typecheck` is the same `tsc -b` and exit `0`.
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint`: exit `0` — 0 errors, 4 warnings (pre-existing unused eslint-disable directives in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`).
- `node scripts/verify-harmony.mjs --pre-commit`: `harmony ok` (schema `67/67`, diagram check included).
- `pnpm verify:diagrams`: exit `0` — merged 31 diagrams, 1219 lines. `ef-harness-complete.mmd` stayed clean.
- `node scripts/verify-docs-diagrams.mjs`: exit `0` — `docs-diagram-schema parity ok (0.52s)`.
- `pnpm --filter @ef-harness/e2e exec vitest run tests/security-audit.test.ts`: exit `0` — `Test Files 1 passed (1)`, `Tests 7 passed (7)`, 0 skipped.
- `pnpm --filter @ef-harness/e2e exec vitest run tests/m6-exit-gate.test.ts`: exit `1` — `Tests 6 failed | 7 passed (13)`.
- Stopped on `tests/e2e/m6-exit-gate/cert-linux-ci-case-repair.test.ts` line 24: `expect(repair.brokenIndexCase).toBe("src/Header.tsx")`. Observed `src/header.tsx`. `brokenRenameAccepted` is `true`. A case-only `fs.rename` plus `git add -A` on this case-sensitive filesystem updates the index. `core.ignorecase=true` drops the path from the index instead of leaving `src/Header.tsx`. `mkfs.ext4 -O casefold` cannot mount: kernel log `Filesystem with casefold feature cannot be mounted without CONFIG_UNICODE`. The index was not rewritten to force the assertion, and `productExecuted` was not set by skipping it.
- The same index result makes `release-veto.test.ts` expect `failingGateIds` of exactly one injected id, and expect `ciStatus` `CI_RED` for `--inject single-step-rename`, and makes `v1-release-scorecard.test.ts` `expect(first.status).toBe(0)` see exit `1` (`failingGateIds` includes `linux-ci-case-repair`).
- Not executed on this host: live NSIS launch, DPAPI `CryptProtectData`, Win32 Job Objects, win32 named-pipe SDDL. Named-pipe non-win32 chmod `0o600` was left as wired in C78.
- Not done: full `pnpm test` and the rest of `pnpm --filter @ef-harness/e2e test` were not run after this stop, because the m6 gate cannot go GO on this host. Phase 9 not started. `main` not merged. `task/162-office-pixijs-floorplan-sprites` and `task/164-office-animation-director-astar` not merged. No pull request opened.

## [C79] — linux case-repair index and Node 24 sqlite rerun

- **Subagent Role & Model:** integrator, grok-4.7
- **Commit SHA & Subject:** `ce47b7089634cc5c801a5f006994cf4788de9f37` — `integrate: wire linux case-repair broken index`
- **Findings Fixed:** F-086 case-repair remainder. `brokenFilesystemRename` no longer runs `git add -A`, so a case-only rename on case-sensitive ext4 leaves the git index at `src/Header.tsx`. The real two-step `git mv` still records `src/header.tsx`. `core.ignorecase` was not flipped. Casefold was not mounted. The expected string in `cert-linux-ci-case-repair.test.ts` stayed `src/Header.tsx`.
- **C80 / Phase 9 included:** no.

### What Was Done
- Kept `6e4f672f` and added `ce47b708` on `harness/integration`. Did not reset that parent. Did not merge `main`. Did not start Phase 9. Did not change the Windows Job Object, powershell.exe, foreign-runtime, or windows-sandbox spike tests.
- Reran only `spikes/tests/node-sqlite-electron.test.ts` on Node 24.16.0, the system Node version named in `spikes/node-sqlite-electron/REPORT.md`. Node v22.23.4 had failed `named-parameter-prefixes` and `bigint`.

### What It Fixed
- `tests/e2e/m6-exit-gate/cert-linux-ci-case-repair.test.ts:24` now observes `src/Header.tsx`, and `brokenRenameAccepted` is false. The m6 file is 13/13. The seven suite gates stay `productExecuted: true` and `evidenceClass: executed-local`.

### Verification Run & Results
- Node 24.16.0 `spikes/tests/node-sqlite-electron.test.ts`: exit `0` — `Test Files 1 passed (1)`, `Tests 1 passed (1)`. System Node 24.16.0 (SQLite 3.53.0): `named-parameter-prefixes` pass, `bigint` pass. Electron 45.3.4 (Node 24.22.3) pass. Decision `go`. Regenerated `REPORT.md` and `report.json` restored with `git checkout --`.
- `pnpm --filter @ef-harness/e2e exec vitest run tests/m6-exit-gate.test.ts`: exit `0` — 13 passed.
- `xvfb-run -a pnpm --filter @ef-harness/e2e test`: exit `0` — 19 files, 82 tests, 0 skipped.
- `pnpm build`, `pnpm typecheck`, lint with a 4GB heap (0 errors, 4 pre-existing warnings), schema `67/67`, `pnpm verify:diagrams` (31 merged, 1219 lines), and `node scripts/verify-docs-diagrams.mjs` exited `0` on this tree before the ledger update.
- Full `pnpm test` still exits `1`. `@ef-harness/spikes` on Node v22.23.4: 8 failed, 36 passed, then `pnpm -r` stopped. The sqlite failure is cleared on Node 24.16.0. The other seven stay, and those tests were not weakened or skipped:
  - `spikes/test-services-windows/tests/job-object.test.ts` `kills an assigned child when the last job handle closes` — `job-object.ts:62` `SpikeError` `unsupported_platform`, `Windows Job Objects are only available on win32.`
  - same file `leaves zero stand-in service processes after the orchestrator is hard-killed` — orchestrator exited 1, same `SpikeError` at `job-object.ts:62`.
  - `spikes/execution-capacity/tests/execution-capacity.test.ts:219` `expect(code, stderr).toBe(0)` received 1 — `spawn powershell.exe ENOENT`.
  - `spikes/execution-capacity/lib/win32.mjs:160` `kills a grandchild when the job handle closes` — `job holder timed out`.
  - `spikes/execution-capacity/tests/execution-capacity.test.ts:238` `cleans scratch and the sleeper after simulated SIGINT` — `no ready line`.
  - `spikes/foreign-runtimes/tests/foreign-runtimes.test.ts:234` `expect(pids.every((pid) => !alive(pid))).toBe(true)` received false.
  - `spikes/tests/windows-sandbox.test.ts:75` `expect(result.code).toBe(0)` received 1 — `windows-sandbox.test.mjs:105` `spawn C:\Windows/System32/WindowsPowerShell/v1.0/powershell.exe ENOENT`.
- Not done: Phase 9 not started. `main` not merged. `task/162-office-pixijs-floorplan-sprites` and `task/164-office-animation-director-astar` not merged. No pull request opened.

## [Wave 7 Proof Gate] — C70–C79 pass, Windows-host spike limit

- **Subagent Role & Model:** gate-auditor, grok-4.7
- **Commit on `harness/integration`:** `ce47b7089634cc5c801a5f006994cf4788de9f37` (`integrate: wire linux case-repair broken index`)
- **Product fix SHA:** none
- **Result:** pass. Windows-host spike limit. No product patch. C79 was not redone. The ledger parent stayed `82d12ce0`.

### What Was Done
- Verified `origin/harness/integration` at `ce47b7089634cc5c801a5f006994cf4788de9f37`. Did not merge `main`. Did not start Phase 9. Did not edit product code. Did not stub or skip tests. Did not commit on `harness/integration`.
- Mounted `harness/audit-and-handoff` at `82d12ce0` (`log: record C79 progress`). Did not reset C01–C79.
- `pnpm exec playwright install chromium` exited 0 and downloaded Chrome for Testing 159.0.8154.6 (Playwright Chromium v1255) to `/home/ubuntu/.cache/ms-playwright/chromium-1255`, plus ffmpeg v1013 and Chrome Headless Shell 159.0.8154.6. No product file changed. The first `pnpm --filter @ef-harness/e2e test` had exited 1 before that install (`HumanStepRequired('install_playwright_chromium')` on the two M5 cases, plus M2 and M3 kitchen gates that launch Chromium).
- The host `DISPLAY=:1` socket did not accept connections (`xdpyinfo` could not open it). Electron then exited with `Missing X server or $DISPLAY`. The recorded e2e command is the same wrapper C79 used: `xvfb-run -a pnpm --filter @ef-harness/e2e test`.
- That xvfb command first exited 1 on one check, `H-M2-15 print totals`, with every other e2e test passing (81/82). The same command was run again with no product change and exited 0 (19 files, 82/82). The miss did not reproduce. Tests were not weakened.
- `pnpm test` (`node scripts/run-tests.mjs`, which is `pnpm -r --filter !ef-harness test`) exited 1 and stopped at `@ef-harness/spikes`. Eight failed tests: the seven Windows-host spikes, plus `tests/node-sqlite-electron.test.ts` on Node v22.23.4 (`named-parameter-prefixes` and `bigint`). Installed Node 24.16.0 with nvm and reran only that file. It exited 0. Restored `spikes/node-sqlite-electron/REPORT.md` and `report.json` with `git checkout --`. They were not committed.
- Packages that finished before the recursive stop all exited 0. Packages later in the pnpm order were not started. No failure outside the spike list was observed.

### Verification Run & Results
- `git rev-parse HEAD` on `harness/integration`: `ce47b7089634cc5c801a5f006994cf4788de9f37`
- `node -v` for the workspace commands: `v22.23.4`. pnpm `10.34.9`.
- `pnpm install`: exit `0`
- `pnpm build` (`tsc -b --pretty false` plus the asset copy): exit `0`
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint` (`eslint .`): exit `0` — `0` errors, `4` warnings (pre-existing unused eslint-disable directives in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs`)
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`
- `pnpm verify:diagrams`: exit `0` — `Merged 31 diagrams into ef-harness-complete.mmd (1219 lines)`. `ef-harness-complete.mmd` stayed clean.
- `node scripts/verify-docs-diagrams.mjs`: exit `0` — `docs-diagram-schema parity ok (0.49s)`
- `pnpm exec playwright install chromium`: exit `0`
- `pnpm --filter @ef-harness/e2e test` before Chromium: exit `1` — `Test Files 3 failed | 16 passed (19)`, `Tests 5 failed | 77 passed (82)`
- `xvfb-run -a pnpm --filter @ef-harness/e2e test` first xvfb run: exit `1` — `Test Files 1 failed | 18 passed (19)`, `Tests 1 failed | 81 passed (82)`. Only `H-M2-15 print totals`.
- `xvfb-run -a pnpm --filter @ef-harness/e2e test` confirmation: exit `0` — `Test Files 19 passed (19)`, `Tests 82 passed (82)`, 0 skipped
- `pnpm test`: exit `1`. `ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL` `@ef-harness/spikes@0.0.0 test`. Spike result: `Test Files 5 failed | 4 passed (9)`, `Tests 8 failed | 36 passed (44)`, `Errors 1`. Finished before that stop, all exit 0: shared-contracts 30 files 171/171; shared-observability 1 file 3/3; corpus 2 files 7/7; sandbox 30 passed | 2 skipped (32 files), 169 passed | 14 skipped (183); db 68 files 377/377.
- Windows-host spike failures (recorded, tests not changed):
  - `spikes/test-services-windows/tests/job-object.test.ts` `kills an assigned child when the last job handle closes` — `job-object.ts:62` `SpikeError` `unsupported_platform`, `Windows Job Objects are only available on win32.`
  - same file `leaves zero stand-in service processes after the orchestrator is hard-killed` — orchestrator exited 1, same `SpikeError` at `job-object.ts:62`.
  - `spikes/execution-capacity/tests/execution-capacity.test.ts:219` `runs collectors, threshold output, and cleanup` — `expect(code, stderr).toBe(0)` received 1, `spawn powershell.exe ENOENT`.
  - `spikes/execution-capacity/lib/win32.mjs:160` `kills a grandchild when the job handle closes` — `job holder timed out`. Unhandled `spawn powershell.exe ENOENT` from `win32.ps1` `-Action job-hold` is the same host limit.
  - `spikes/execution-capacity/tests/execution-capacity.test.ts:238` `cleans scratch and the sleeper after simulated SIGINT` — `no ready line`.
  - `spikes/foreign-runtimes/tests/foreign-runtimes.test.ts:234` `expect(pids.every((pid) => !alive(pid))).toBe(true)` received false.
  - `spikes/tests/windows-sandbox.test.ts:75` `expect(result.code).toBe(0)` received 1 — `windows-sandbox.test.mjs:105` `spawn C:\Windows/System32/WindowsPowerShell/v1.0/powershell.exe ENOENT`.
- Node 24.16.0 sqlite rerun: `/home/ubuntu/.nvm/versions/node/v24.16.0/bin/node` on `spikes/tests/node-sqlite-electron.test.ts` exit `0` — `Test Files 1 passed (1)`, `Tests 1 passed (1)`. System Node 24.16.0 (SQLite 3.53.0): `named-parameter-prefixes` pass, `bigint` pass. Electron 45.3.4 (Node 24.22.3) pass. Decision `go`. Reports restored with `git checkout --`.
- `git status --short` on `harness/integration`: clean after the restore.
- Product code changed: no
- Not done: Phase 9 not started. `main` not merged. `task/162-office-pixijs-floorplan-sprites` and `task/164-office-animation-director-astar` not merged. No pull request opened. No commit on `harness/integration`.

## [Phase 9] — Linux shell launch, main not merged

- **Subagent Role & Model:** integrator, grok-4.7
- **Commit SHA & Subject:** `83fa57d9b20dc5b4f9c9feb5f71719c31601416d` — `integrate: launch SingleAppShell against harnessd`
- **Parent:** `ce47b7089634cc5c801a5f006994cf4788de9f37` (`integrate: wire linux case-repair broken index`). C75–C79 were not redone. `origin/harness/integration` was still that parent at fetch.
- **Findings Fixed:** Phase 9 Linux launch only. The renderer builds a browser bundle from `apps/renderer/src/app-entry.tsx` (`apps/renderer/dist/app/index.html`, `app.js`, `app.css`) with zero `node:` imports. The default desktop launch starts or connects to a detached `harnessd` and opens `SingleAppShell`. The m1 viewer stays on `EF_HARNESS_SURFACE=m1`.
- **C80 / main merge included:** no.

### What Was Done
- `apps/renderer` bundles `SingleAppShell` with the live preload MessagePort bridge. Mounted surfaces: Discovery, Canvas, Board Cockpit, Worker Inspector, Calm Inbox, Office View, App Preview, Connections, Diagnostics.
- `apps/desktop/src/bootstrap/electron-entry.ts` defaults the surface to `shell`. Root `start` is `desktop:start`, which builds the daemon, desktop, and renderer, runs `scripts/copy-build-assets.mjs`, then starts Electron.
- `NamedPipeServer` was not edited. Non-win32 listen still `chmod` `0o600`. Win32 still calls `restrictNamedPipeToCurrentUser`. NSIS, DPAPI, and Job Object sources were not stubbed or deleted.
- Did not merge `main`.

### Verification Run & Results
- `pnpm typecheck` (`tsc -b --pretty false`): exit `0`.
- `NODE_OPTIONS=--max-old-space-size=4096 pnpm lint`: exit `0` — `0` errors, `4` warnings in `packages/planner/src/system-arch/vendor/mermaid-parse.mjs` (pre-existing unused eslint-disable directives).
- `node schema/schema-test.js`: exit `0` — `67/67 passed · SQLite 3.53.4`.
- `EF_HARNESS_MAINTAINER=1 node scripts/verify-harmony.mjs --pre-commit`: exit `0` — `harmony ok`. The product commit did not use `--no-verify`.
- First `xvfb-run -a node scripts/phase9-shell-launch.mjs`: exit `1`. `harnessd did not become ready` because `packages/dictation/dist/vocabulary/gpt2.tiktoken` was missing until `scripts/copy-build-assets.mjs` ran. `desktop:start` now runs that copy.
- Second smoke, before the wait fix: the shell HTML was present and the pipe log contained `rpc session.hello`, `rpc events.subscribe`, and `rpc snapshot.get`, but the script treated a function-expression string as already true and read `snapshot` while it was still `pending`. Chromium also logged one console error because `frame-ancestors` was in the meta CSP. The meta policy no longer includes `frame-ancestors`; the response header still does.
- `xvfb-run -a node scripts/phase9-shell-launch.mjs` (profile `/tmp/ef-phase9-BbISKv`, pipe `/tmp/ef-phase9-BbISKv/harnessd.sock`): exit `0`.
  - `proof.shell` true. `proof.snapshot` `ok`. `proof.subscribe` `live`. `proof.rpcSent` `events.subscribe snapshot.get`.
  - Surfaces present: discovery, canvas, board-cockpit, worker-inspector, calm-inbox, office-view, app-preview, connections, diagnostics.
  - `logHasHello`, `logHasSnapshot`, `logHasSubscribe` true. `nodeImport` false. `fatal` empty.
  - Pipe log: `rpc session.hello`, `rpc events.subscribe`, `rpc snapshot.get`.
  - Daemon log: `harnessd listening`, then `harnessd stopped` with reason `signal`. `harnessd.ready.json` removed. `harnessd.shutdown.json` reason `signal`, `readersClosed` 2, `global.db` and `state.db` closed. No leftover `harnessd` or Electron process.
- These four checks actually ran on this host: `session.hello`, `snapshot.get`, `events.subscribe`, and `SingleAppShell`.

### Windows-only checks that remain
Not executed on this Linux host, and not stubbed:
- Live NSIS launch (`apps/desktop/build/electron-builder.yml` NSIS target unchanged).
- DPAPI `CryptProtectData` (`WindowsDpapiSecretsVault` still win32-only).
- Win32 Job Objects:
  - `spikes/test-services-windows/tests/job-object.test.ts` `kills an assigned child when the last job handle closes`
  - same file `leaves zero stand-in service processes after the orchestrator is hard-killed`
  - `spikes/execution-capacity/lib/win32.mjs:160` `kills a grandchild when the job handle closes`
- `powershell.exe` spikes:
  - `spikes/execution-capacity/tests/execution-capacity.test.ts:219` `runs collectors, threshold output, and cleanup` (`spawn powershell.exe ENOENT`)
  - `spikes/execution-capacity/tests/execution-capacity.test.ts:238` `cleans scratch and the sleeper after simulated SIGINT`
  - `spikes/tests/windows-sandbox.test.ts:75` (`spawn .../powershell.exe ENOENT`)
- Foreign-runtime pid kill: `spikes/foreign-runtimes/tests/foreign-runtimes.test.ts:234`.
- A real Windows Electron desktop. This proof used `xvfb-run -a` on Linux.
- Win32 named-pipe SDDL (`restrictNamedPipeToCurrentUser`) was not executed. The non-win32 `chmod 0o600` path was left in place.
- Full `pnpm test` was not re-run. Those seven spike failures were not skipped. `main` was not merged. `task/162-office-pixijs-floorplan-sprites` and `task/164-office-animation-director-astar` were not merged. No pull request opened.

## 2026-12-06 — planning check contract fix, not a C-task

- This is a planning-check defect fix, not a C-task. No C-row was marked done. C39 was not edited.
- Integration SHA: `e5f010d2375056ac0fb8198ecf0eb4e79874e1be` — `fix: list checks read real response fields`
- Parent: `83fa57d9b20dc5b4f9c9feb5f71719c31601416d` (`integrate: launch SingleAppShell against harnessd`)
- `main` was not merged. No pull request was opened.


