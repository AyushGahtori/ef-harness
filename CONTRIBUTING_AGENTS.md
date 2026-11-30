# Working on an EF Harness task

Task 001 freezes this repository. Tasks 002 through 200 each commit on their own branch and never merge.

## Six steps

1. Create an isolated worktree from `harness/integration`:

   ```text
   node scripts/agent-worktree.mjs create 017 knowledge-graph
   ```

   That creates branch `task/017-knowledge-graph` at `../ef-wt/task-017-knowledge-graph` (override the parent with `EF_WT_ROOT` when Desktop is synced by a cloud folder).

2. Read the task's mandatory reference files and the types already exported from `@ef-harness/shared-contracts`.

3. Change only the task's owned write scope plus `.agent-handoffs/task-017.md`.

4. Fill in that handoff. Set `status` to `ready_for_integration`, list `owned_paths`, and record the commands you ran. New dependencies, barrel exports, and schema changes go in the handoff sections, not in the root manifest or `packages/shared-contracts/src/index.ts`.

5. From the worktree, run:

   ```text
   node scripts/verify-harmony.mjs --task 017
   ```

6. Commit on the task branch:

   ```text
   node scripts/agent-worktree.mjs commit 017 "describe why this change exists"
   ```

   The commit carries `EF-Task-ID`, `EF-Commit-Only: true`, and `EF-Never-Merge: true`. Do not merge, rebase, push, or check out `main` or `harness/integration`.

`node scripts/agent-worktree.mjs commit` refuses those branches. The `pre-commit` hook does too, unless the integration maintainer sets `EF_HARNESS_MAINTAINER=1`.

## Layout

There are 28 library packages under `packages/`, plus `apps/daemon`, `apps/desktop`, `apps/renderer`, `spikes`, `corpus`, `benchmarks`, and `tests/e2e`. Imports may only point at a strictly lower layer, and only through each package's `src/index.ts` barrel.

`packages/shared-contracts` is the canonical home for schema and spec paths. Later tasks add hashing, packets, prompts, and vocabularies under their own subfolders and request barrel wiring in the handoff. `packages/db`, `packages/ipc`, and `packages/sim` split the kernel. `packages/worker-loop` is the native worker. `packages/shared-observability` is the logger and secret redactor.

## Checks

`pnpm verify:env` checks Node, `node:sqlite`, the 67 schema scenarios, pnpm 10, git long paths, OpenCode, and free disk space. `pnpm typecheck`, `pnpm lint`, and `pnpm test` cover the workspace. `pnpm verify:diagrams` reruns `tools/merge-diagrams.js` and fails if the merged diagram changes.

## No fake connections (standing rule)

**Nothing in this repository may be simulated where a real connection is possible.** Every wire, socket,
process, database, model call, git ref, sandbox and UI surface that ships must be the real one. A test may
use a *test double* only when the real dependency cannot exist in CI (a paid provider, a physical GPU), and
that double must:

1. speak the real protocol (real ACP JSON-RPC framing, real MCP streamable HTTP, real git objects),
2. be exercised by at least one **live** test or probe that is not skipped when credentials and hardware
   are present, and
3. be named as a double in the code (`fake-opencode-acp.mjs`, `MemoryCas`, `RecordingLadder`) — never
   disguised as production code.

Concretely, the following are forbidden and are treated as defects, not shortcuts:

- an in-process callback writing files where a worker, sandbox command, or git operation should have
  (`taskExecutor` file writes in an end-to-end journey, `writeFileSync` standing in for a merged candidate);
- an idle/`null` port answering a leased tool (`idleAttemptDependencies()` in a shipped lease), or a stub
  that returns success without touching the real dependency;
- a hardcoded verdict: `checkStatus: "pass"`, `accessibilityClean: true`, `layoutClean: true`, a fabricated
  landing receipt, a fixed `paperworkPct(n, m)`, a `gate0Result` that never ran, or a "journey" that was
  never executed;
- `skipPhase0`, `disableZ3Wasm`, `expectedFiles`, `**` appended to a write scope, or a file-existence
  acceptance check on a non-smoke task;
- a provider key that is not the vault's real key, a relay that is not really forwarding, or a socket that
  reports `connected` before the peer accepted it;
- catching a connection error and reporting success (`catch { return { ok: true } }`), retrying a connect
  without surfacing the failure, or a timeout raised so far that the real failure disappears.

Verification must prove the connection is real: the assertion reads the peer's response (artifact bytes,
ACP `session/update`, git object, SQLite row), not a local flag. When a suite cannot reach the real
dependency, it **fails or skips with a reason** — it never silently passes.

Where a live check needs credentials, read them from the environment or the profile vault at run time
(`DEEPSEEK_API_KEY`, `EF_HARNESS_PROFILE`); never commit them, never place them in prompts, worktrees,
`opencode.json`, or `harnessd.jsonl`.
