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
  - "apps/daemon/tests/durable/**"
  - "packages/db/src/migrations/**"
  - "packages/db/src/auxiliary-dbs/**"
  - "packages/db/src/index.ts"
  - "packages/db/tests/**"
status: "in_progress"
commit_only_never_merged: true
---

# Task 255 handoff (WIP, no code yet; design only)

Wave 2 / W2-2: harnessd side of fusion Phase 1 (plan section 8 H3, H4; section 15 milestone M0).

## Exports Provided

None yet.

## Shared Wiring Needs (Root / Index Barrels)

None. New RPC param schemas should live in apps/daemon/src/durable/ (shared-contracts index is frozen).

## Dependency Intents (New Packages Requested)

None.

## Contract Change Requests

None.

## Exact Verification Commands & Results

Nothing implemented or run yet. pnpm install --frozen-lockfile succeeded in the worktree.
Test pattern to copy: apps/daemon/tests/chat/discovery-routing.test.ts (real in-process harnessd, real pipe, real SQLite, loopback HTTP provider double via EF_HARNESS_CHAT_BASE_URL). For kill -9 use startDaemon() in apps/daemon/tests/bootstrap/support.ts (spawns harnessd-main.ts) and kill the pid.

## Known Limitations / Follow-Ups

Design decided (implement next):
1. Schema: state v4 migration (packages/db/src/migrations/v4.ts, register in production.ts): CREATE TABLE IF NOT EXISTS chat_turns (old shape, because it is created at runtime today) then add columns status ('streaming'|'complete'|'interrupted', default 'complete'), op_id, parent_turn, updated_at, unique index on (op_id, role) where op_id not null; new table run_claims(id, project_id, kind discovery_turn|steering_turn|pipeline_stage|build_run, op_id, payload json of replay inputs, started_at, attempts, released_at, outcome). Global v3 migration: ef_links(opencode_project_id, opencode_session_id, ef_project_id, work_item_id, created_at, role primary|thread|gateway), PK (opencode_session_id, role); GlobalBrokerDb putEfLink/getEfLinks; RPCs links.put (returns created|unchanged|conflict, never overwrites without replace:true) and links.get. Update existing migration/version tests (v3 was the max before).
2. H3: dedupe chat.send, discovery.answer, acceptRecommended, skipOrDefer, plan.approveStart by op_id using the existing operations table, PLUS an in-flight map so a retry joins a running call, and recovery runs register in the same map. Do NOT make op_id mandatory and do NOT dedupe renderer ids: the renderer sends per-launch counters (chat-9001, plan-9002, discovery-answer-9003, ptf-9004) which restart every launch and would collide (apps/renderer/src/shell/shell.ts; a test pins chat-9001). Skip dedupe for ids matching /^(chat|plan|ptf|discovery-[a-z]+)-\d{4,}$/. Hash mismatch on a real id returns RPC_OP_CONFLICT.
3. H4: chat.send returns {reply, questionCard?, approvals?[], phase, turnId} in every phase (keep old fields for the renderer). Steering result today is {routed,reply,...} with no card; approvals can be derived from plan gate (phase plan_preview), welcomeBack.blockedUntilResume, open inbox_items.
4. Streaming turns: user turn id deterministic from op_id (idempotent insert); assistant row inserted as 'streaming' before the pipeline runs, finished as 'complete' (also on failure, with the existing failure text) instead of a new appendTurn. Touch points: project-runtime.ts appendTurn/readChatTurns, discovery-controller.ts handleUserMessage (L187, L277), daemon-server.ts sendChat fallthrough (L1339-1378), steering-handler.ts handleChatMessage (appends its own user/assistant turns, L372/L415). Live thinking: capture model.thinking.delta in daemon-server publishActivityEvent and checkpoint to the streaming row (every ~1 s or 2 KB). Real reply text is composed at the end for discovery (formatDiscoveryReply), and the gateway exposes no text delta hook, so text checkpoints need an additive gateway hook later (K1 thread owns gateway layout; describe in PR, do not edit).
5. Claims + recovery: write the claim before model work, release on success/failure/stop. On daemon start (active project from broker setting active_project_id) and on project.open: for each open claim, discovery_turn re-runs the same handler with the same op_id (discovery.send is already idempotent by opId), steering_turn completes from route history if present else re-runs, pipeline_stage uses resumeFromCheckpoint(), build_run never auto-runs (welcome-back Form). Max 3 attempts then complete the turn with an honest failure and emit an event. Dispatch must await a recovery-registered gate so a plugin retry cannot start a second run.
6. Productise dev-resume: rename apps/daemon/src/dev-resume to resume, drop the temporary flag, keep dev.* RPCs behind a developer setting.
7. Events: add projectId to the event envelope (take payload.projectId or active project; StoredEvent in daemon-server.ts, replay in eventsAfter). as_of_seq replay already exists (events.subscribe since_seq / stream_epoch, snapshot.get as_of_seq); add a test that a reconnect replays without loss or duplicates.
8. Exit tests (real harnessd + SQLite): kill -9 harnessd mid-reply then restart gives one complete assistant turn; killing the plugin-side client mid-reply and retrying the same op_id gives no duplicate turn; every answer lands in state.db.

Other notes: GlobalBrokerDb upgrades global.db and state.db forward only, so an older installed app will refuse the upgraded DBs; tests use temp dirs only. Do not touch the plugin package or NamedPipeClient (other thread). DeepSeek key file is local only, never commit.
Local-only things a cloud session cannot see: C:\Users\Ayush\Desktop\ef-wt\task-255-harnessd-m0 (this worktree, node_modules), C:\Users\Ayush\Desktop\ef-wt\.deepseek-key, Phase 0 spikes in the task-208 worktree (also on PR 14).
