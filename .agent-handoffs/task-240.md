---
task_id: "Task-240"
branch: "task/240-opencode-plugin-bridge"
base_commit: "4e298bb9d32ea8d6831e5313c3f798319ea7411a"
owned_paths:
  - "packages/ipc/src/transport/json-rpc.ts"
  - "packages/ipc/src/transport/named-pipe-client.ts"
  - "packages/ipc/src/transport/named-pipe-server.ts"
  - "packages/ipc/src/transport/index.ts"
  - "packages/ipc/tests/transport/hello-shapes.test.ts"
  - "apps/opencode-plugin/**"
status: "in_progress"
commit_only_never_merged: true
---

# Task 240 handoff: Fusion Phase 1 plugin bridge (cloud session, Linux)

## Exports Provided

- `apps/opencode-plugin` (`@ef-harness/opencode-plugin`): the server plugin. `src/server/index.ts` is the
  `Plugin.define({ id: "ef-harness" })` entry; `scripts/bundle.mjs` builds `dist/ef-harness.plugin.js`, one ESM file
  that stock OpenCode loads from `<global config>/opencode/plugins/` (or a project's `.opencode/plugins/`).
- `@ef-harness/ipc`: `NamedPipeClient` now completes `session.hello` against harnessd, emits `notification` and
  `events` for `events.batch` pushes, writes `op_id` into params when the new `opIdInParams` option is on (off by default: the
  session-protocol router in this package validates params strictly), and `request()` takes an optional per-call timeout.

## Shared Wiring Needs (Root / Index Barrels)

Frozen paths cannot be committed from a task branch, so the new package ships its manifests under proposed names.
**The integration maintainer must rename these three files** (and run `pnpm install` to update `pnpm-lock.yaml`):

- `apps/opencode-plugin/package.proposed.json` -> `apps/opencode-plugin/package.json`
- `apps/opencode-plugin/tsconfig.proposed.json` -> `apps/opencode-plugin/tsconfig.json`
- `apps/opencode-plugin/vitest.proposed.config.ts` -> `apps/opencode-plugin/vitest.config.ts`
- root `tsconfig.json`: add `{ "path": "apps/opencode-plugin" }` to `references`
- `scripts/layers.mjs`: add `opencode-plugin` as a layer-5 app (`["opencode-plugin", 5, "apps/opencode-plugin"]`) and a `DAG_RANK` entry after `ipc`
- `pnpm-workspace.yaml` already covers `apps/*`

For local work, `node apps/opencode-plugin/scripts/wire-local.mjs` copies the three files to their real names and lists them
in `.git/info/exclude` so they cannot be committed by accident.

## Dependency Intents (New Packages Requested)

- `@opencode/plugin@2.4.5` and `effect@4.1.0` (dev, types only; OpenCode provides both at runtime, the bundle keeps them external)
- `esbuild` (dev, already in the workspace) for `scripts/bundle.mjs`
- `@ef-harness/ipc` (workspace) bundled into the plugin; `scripts/bundle.mjs` stubs `@ef-harness/db` (a transitive import of the ipc barrel) so the Bun sidecar never loads `node:sqlite`

## Contract Change Requests

None to shared-contracts. Requests to the harnessd owners (not done here, other threads own them):

- H3: add `chat.send`, `discovery.answer`, `discovery.acceptRecommended`, `discovery.skipOrDefer` and `plan.approveStart` to `MUTATING`. The plugin already sends a stable `op_id` (and caches outcomes itself so a retried model call is a no-op on the plugin side).
- H4: one structured `chat.send` shape in every phase. The plugin tolerates today's two shapes.
- Key vault on non-Windows: `connections.saveKey` throws "Windows DPAPI is only available on Windows" on Linux, so a Linux daemon cannot hold a provider key. See the PR for what that means for live runs.

## Exact Verification Commands & Results

(filled in before the PR is opened)

## Known Limitations / Follow-Ups

(filled in before the PR is opened)
