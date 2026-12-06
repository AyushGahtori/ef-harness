---
task_id: "Task-260"
branch: "task/260-k1-prefix-tree"
base_commit: "4b578e913cdd5dcabde422aa4d76a9b427388504"
owned_paths:
  - "apps/daemon/src/models/prompt-layout.ts"
  - "apps/daemon/src/models/snapshot-epoch.ts"
  - "apps/daemon/src/models/cache-policy.ts"
  - ".agent-handoffs/task-260.md"
status: "done"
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
Run on Linux (cloud). `pnpm install --frozen-lockfile`, `npx tsc -b apps/daemon`, `node scripts/copy-build-assets.mjs`, then in `apps/daemon`: `npx vitest run --config vitest.config.ts`.
- Daemon suite: 339 passed, 11 failed in 9 files. The K0 branch (PR 13) fails the same 11 in the same 9 files here (Windows DPAPI, planner output text), so nothing new fails.
- `packages/worker-loop`: 164 passed. `packages/discovery`: 206 passed. eslint clean on every changed path.

## Done
- `model-gateway.ts`: every call through `completeRoleTurn` is laid out in the four tiers (preamble, snapshot, role message, history, volatile). Callers that pass loose parts (research, architecture, steering helpers, final audit, entailment, critic, chat) are converted with `layoutFromLegacy`; session callers keep their own layout. New input fields `stageGuide`, `globalPack`, `snapshot` ("project" or explicit) and `conversation`; new option `resolveProjectSnapshot`. Snapshot epochs are resolved after credentials (provider decides the cache lifetime). Entailment, critic and final audit do not ask for the snapshot, so they stay independent. A snapshot that cannot be read costs context, not the call. The volatile-text guard runs only for caller-built layouts (a decision value may contain a date).
- `daemon-server.ts` (small edit): `resolveProjectSnapshot` returns the settled decisions (`src/discovery/settled-snapshot.ts`); `chat.send` passes `snapshot: "project"`, `conversation: "chat"`.
- Discovery: `buildPromptEnvelope` now also returns `instruction` and `data`; `promptParts` carries `instruction`, which the gateway puts in the role message ahead of the transcript. The single-text `prompt` is unchanged.
- `openai-responses.ts` and `gemini-api.ts` no longer send a blank second system block.
- Tests: updated layout, gateway, session, prompt-cache, feature-session and architecture tests; new `snapshot-epoch.test.ts`, `prefix-tree-gateway.test.ts` (two roles share the system prefix, deltas appended after history, no snapshot for independent checks, lineage keys), `discovery-cache-replay.test.ts` with its own committed baseline (`cache-baseline-discovery.json`); planning baseline raised.

## Hit ratios (before = K0 branch, after = this branch)
| Check | Before | After |
|---|---|---|
| Discovery replay, 10 turns, decision settled each turn (simulated, whitespace tokens) | 15.1% | 80.9% |
| Planning replay, narrativeWriter | 57.3% | 71.7% |
| Planning replay, taskAuthor | 77.3% | 79.3% |
| Live DeepSeek, same discovery, 10 turns, after the first call | 6.2% | 55-62% |
| Live DeepSeek, second role (planner chat) first call, project already has settled decisions | n/a | 84% (1152 of 1370) |

Live runs: `NODE_USE_ENV_PROXY=1 node scripts/probe-k1-discovery.mjs [--turns=10] [--seed=30]` (works in a K0 checkout too). Live is lower than the replay because the replay counts whitespace words and the discovery prompt is JSON-heavy, so a word undercounts the tokens that follow the cached prefix.

## Known Limitations / Follow-Ups
- Discovery: the `<user>` transcript and the `turns` list both grow every turn, and only one of them can be a stable prefix, so the ratio falls as a discovery gets longer. Putting the turn list before the transcript measured +7 points live (62.3% vs 55.1%) but reverses the T08 transcript-first rule and a test pins it, so it was not done. Per-turn blocks or dropping the retraction fields from every turn would help more.
- DeepSeek does not serve a shared prefix shorter than about 256 tokens (measured: 199 tokens 0 hit, 409 tokens 256 hit). A new project's T0 plus a tiny snapshot is below that, so two roles only share cache once the baseline has some size.
- OpenAI and Anthropic live probes stay pending (no keys). `ProjectSnapshotEpochs.compact()` has no caller yet (compaction is K3). Epoch state is in memory, so the first call after a restart starts a new baseline.
- The two daemon discovery end-to-end tests cannot run on Linux (DPAPI); they read all request messages joined, so the moved instruction should not matter, but they were not run.
