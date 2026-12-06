---
task_id: "Task-255"
branch: "task/255-harnessd-durable-m0"
base_commit: "5dd0c42fcf6c05e53d6863332bb93f5f38a5fbfb"
owned_paths:
  - "apps/daemon/src/durable/**"
  - "apps/daemon/src/bootstrap/daemon-server.ts"
  - "apps/daemon/src/project/project-runtime.ts"
  - "apps/daemon/src/discovery/discovery-controller.ts"
  - "apps/daemon/src/steering/steering-handler.ts"
  - "apps/daemon/src/resume/**"
  - "apps/daemon/tests/durable/**"
  - "packages/db/src/migrations/**"
  - "packages/db/src/auxiliary-dbs/**"
  - "packages/db/src/index.ts"
  - "packages/db/tests/**"
  - "packages/governor/src/vault/test-plaintext-store.ts"
status: "ready_for_integration"
commit_only_never_merged: true
---

# Task 255 handoff: harnessd durable single project (fusion M0, harnessd side)

Wave 2 / W2-2: plan section 8 H3, H4, H10, H12 and section 15 milestone M0 (E1 to E4).

## Exports Provided

- `apps/daemon/src/durable/*`: `RunClaimStore`, `OpDeduper`, `StartupRecovery`, `ThinkingCheckpointer`, `deriveApprovals`, `linksPut/linksGet`.
- New RPCs: `links.put {opencodeProjectId, opencodeSessionId, efProjectId, workItemId?, role?, replace?}` returns `{status: created|unchanged|conflict|replaced, link}`; `links.get {opencodeSessionId?, opencodeProjectId?, efProjectId?, role?}` returns `{links}`; `resume.status`, `resume.run`, `resume.exportContextBundle` (always on).
- `chat.send` now returns, in every phase and next to the old fields: `{reply, questionCard, approvals[], phase, turnId}`. A replay of a finished turn adds `replayed: true`.
- Every outbox event carries `projectId` (`events.batch` envelope; stored in the new `outbox_project` table, so payload shapes are unchanged).
- `@ef-harness/db`: `GlobalBrokerDb.putEfLink/getEfLinks`, types `EfLink*`.

## Shared Wiring Needs (Root / Index Barrels)

None. New RPC param schemas live in `apps/daemon/src/durable/links-rpc.ts` (shared-contracts index is frozen).

## Dependency Intents (New Packages Requested)

None.

## Contract Change Requests

- Schema (forward only): state v4 `chat_turns` gains `status`, `op_id`, `parent_turn`, `updated_at` (unique `(op_id, role)`), new `run_claims`, `outbox_project`; global v3 `ef_links`. Files: `packages/db/src/migrations/durable-turns.ts`. **Renumbering at integration:** the Brownfield B1 branch (task/270) also adds state v4 (and v5). Whoever lands second changes the two `version:` numbers in `durable-turns.ts`, the order in `production.ts`, and the version numbers asserted in `project-state-db.test.ts`, `forward-migration.test.ts`, `failure-isolation.test.ts`, `global-broker.test.ts` and `durable-turns.test.ts`.
- An older installed app refuses the upgraded `global.db` and `state.db` (forward-only). Tests use temp dirs only.
- `dev-resume/` is now `resume/`; the temporary flag is gone, checkpoints are always on. The `dev.*` RPCs (old names and `dev.clearCheckpoints`) only answer when the developer setting is on (`developer_mode` true in global.db settings, or `EF_HARNESS_DEVELOPER=1`). The renderer now calls `resume.run` and `resume.exportContextBundle`.
- Test-only seam in the vault: on non-Windows with `EF_HARNESS_TEST_PLAINTEXT_VAULT=1` the vault stores secrets as plain files so the real daemon runs on Linux. It refuses to exist on Windows (`packages/governor/src/vault/test-plaintext-store.ts`).

## Behaviour

- H3: `chat.send`, `discovery.answer`, `discovery.acceptRecommended`, `discovery.skipOrDefer`, `plan.approveStart` are safe to retry by `op_id`: a retry joins the running call (including one recovery restarted) or gets the stored result; the same id with different params gives RPC_OP_CONFLICT. Renderer per-launch counter ids (`chat-9001`, `plan-9002`, `ptf-9004`, `discovery-answer-9003`) are never deduped and get a fresh unique id. `chat.send` is answered from the finished turn rows (not the operations table).
- E1/E2: a write-ahead `run_claims` row and a `streaming` assistant row exist before any model work; the assistant row finishes as `complete` (also on failure, with the existing failure text). Live thinking (`model.thinking.delta`) is checkpointed into the streaming row every ~1 s or 2 KB.
- E3: on start the daemon reopens the project that was active (global setting `active_workspace_dir`) and on `project.open` recovers open claims: discovery/chat turn re-runs with the same op id (same two rows, one answer), steering turn completes from route history or re-runs, pipeline stage `resumeFromCheckpoint()`, build never auto-runs (claim released as `abandoned`, event `recovery.build_waiting`, welcome-back form handles it). 3 attempts, then an honest failure turn and event `recovery.gave_up`. Dispatch of chat/answer/plan/project/build calls waits for the recovery gate so a retry cannot start a second run.

## Exact Verification Commands & Results (Linux cloud)

- Build: `pnpm install --frozen-lockfile && pnpm exec tsc -b --pretty false && node scripts/copy-build-assets.mjs`.
- `cd apps/daemon && npx vitest run --config vitest.config.ts tests/durable` : durable suite, real harnessd process with SIGKILL, real SQLite, loopback OpenAI-protocol provider double. All pass.
- Full daemon suite: 11 failed on main @ 5dd0c42 and the identical 11 on this branch (Windows DPAPI/named pipes and a ZodError in `discovery-routing`); this branch adds 22 passing tests.
- `packages/db`: only the 2 CAS tests that fail on main also fail here (Windows). `packages/governor`, `apps/desktop`: all pass. `apps/renderer`: the same 3 failures as main (no browser in the container).

## Known Limitations / Follow-Ups

- Text checkpoints: the gateway has no text delta hook (K1 thread owns the gateway layout), so a streaming row keeps live thinking but its visible text is written at the end. Recovery re-runs the whole discovery step instead of "continue exactly after"; an additive gateway hook later enables the continuation instruction.
- E5 (`chat.send {resumeFrom:{turnId, offset}}`, cross-process offset) is M3, not done.
- `discovery.answer` and friends are deduped by op id but do not write run claims (their model work is short); a crash mid-answer re-runs the call on retry.
- Checkpoints still live in side files next to `state.db` (moving them into SQLite is optional).
- Not done here (M1): `projectId` on RPC params, `events.subscribe {projectIds}`, ProjectContextRegistry.
