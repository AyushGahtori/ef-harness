---
task_id: "Task-260"
branch: "task/260-k1-prefix-tree"
base_commit: "4b578e913cdd5dcabde422aa4d76a9b427388504"
owned_paths:
  - "apps/daemon/src/models/prompt-layout.ts"
  - "apps/daemon/src/models/snapshot-epoch.ts"
  - "apps/daemon/src/models/cache-policy.ts"
  - ".agent-handoffs/task-260.md"
status: "in_progress"
commit_only_never_merged: true
---

# Task 260 handoff (WIP): K1 prefix tree

Based on PR 13 (task/230-k0-prompt-caching). Nothing here is verified yet: no tests were run, the gateway is not wired, and existing prompt-layout tests still assert the old order.

## Exports Provided
`snapshot-epoch.ts` (ProjectSnapshotEpochs, diffSnapshots), `prompt-layout.ts` tier API, cache-policy lineage helpers. See Done below.

## Shared Wiring Needs (Root / Index Barrels)
None yet. Wanted later: small edit in daemon-server.ts where the gateway is created.

## Dependency Intents (New Packages Requested)
None.

## Contract Change Requests
None.

## Exact Verification Commands & Results
None run yet (WIP).

## Done (written, not tested)
- `prompt-layout.ts`: tiers T0 (EF preamble + globalPack, system block 1), T1 (snapshot at baseline, system block 2), T2 (role message, then history with deltas placed by atHistoryIndex), T3 volatile. `layerHashes` now maps t0/t1/t2 to the real tiers. `layoutFromLegacy` turns old (systemPrompt, zone2, messages) into a layout (last message = volatile).
- `snapshot-epoch.ts`: `ProjectSnapshotEpochs` (per-project baseline, per-stream deltas, re-baseline when cold, at compaction, or deltas > max(15% of baseline, 6000 chars)); deterministic `diffSnapshots` and `<snapshot_delta>` rendering.
- `cache-policy.ts`: `conversationLineageKey`, `waveLineageKey`, `cacheLifetimeMs`; conversation roles (discoveryPrimary, discoveryStrongerReviewer, planner) share one default lineage key per project.

## Known Limitations / Follow-Ups
See next steps; nothing verified.

## Next steps
1. Gateway (`model-gateway.ts`): add `GatewayTurnInput.snapshot` ("project" or explicit) and `conversation` stream id, option `projectSnapshot()`; tier every call in `completeRoleTurn` (legacy callers via `layoutFromLegacy`, role default text, JSON guide moves into stage guide); resolve epochs after credentials (needs provider + cache policy); stop adding a fallback guide as system zone 2 (zone2 is now T1, may be empty); record prefixHash and layer hashes for all calls.
2. Wire a project snapshot source (settled decisions as `{decisions:{criterion:value}}`) where the gateway is created in `daemon-server.ts` (small edit), used by discovery calls and `chat.send` (stage "chat"). Do not inject it into entailment, critic or final audit (independence).
3. Discovery prompts (`packages/discovery/src/prompts/ports.ts`, `types.ts`, orchestrator): move the static instruction (opening and batch, not clarify) from the volatile part into the stage guide so it is cached across turns; extend `promptParts` with `instruction`.
4. Fix `openai-responses.ts` blank zone2 join; update tests (`prompt-layout.test.ts`, `prompt-cache.test.ts` lineage defaults, replay baseline), add epoch tests and a discovery replay fixture (target >= 80%), a two-roles-share-T0+T1 test.
5. Live DeepSeek check via `scripts/probe-prompt-cache.mjs` with `EF_PROBE_DEEPSEEK_KEY_FILE` (key file stays outside the repo, never committed); report hit ratios before and after. OpenAI and Anthropic probes stay pending (no keys).
6. One final heavy gate against main baseline failures; open PR.

## Local only
`C:\Users\Ayush\Desktop\ef-wt\.deepseek-key` (secret, not in git). Worktree install log `..\pnpm-install-260.log`.
