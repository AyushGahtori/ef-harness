# Real-Model Proof Progress

## Status
- Branch: `feat/real-model-proof` in `C:\Users\Ayush\Desktop\ef-wt\real-model-proof`
- Initial `pnpm build`: PASSED (exit 0)
- Step 1 (`tools/real-model/relay.ts` and `tools/real-model/run.ts`): completed, added host-bridge mode (`--mode host`) to work around custom-provider coding relay bug (`548c35fb`, `5a484d04`).
- Step 3 Run A (v1 — before fixes): **DID NOT FINISH** — completed discovery -> planning -> `plan_preview` (37 calls, 212,176 in / 36,650 out tokens, 4 rejected answers), then failed coding on Wave 1 Task 1 (`task-sqlite-store`, calls #038–#047, +75,503 in / +2,504 out tokens; total 46 completed calls, 287,679 in / 39,154 out tokens).
  - Fatal blockers encountered in Run A (v1):
    1. Custom-provider coding relay bug (`apps/daemon/src/execution/build-coordinator-runtime.ts`, non-editable): `probeRuntime()` omits `customBaseUrl` so `ensureProviderRelay("custom", ...)` caches `https://api.openai.com/v1` and never updates it.
    2. Windows `MAX_PATH` checkout failure (`packages/planner/src/sequential-runner/git-workspace.ts`): `git worktree add` failed on 263-char path because `-c core.longpaths=true` was missing. **FIXED (`f7306307`)**.
    3. Dependency pool 5m 7s (306,741 ms) stall on Phase 0 stub `pnpm-lock.yaml` (`lockfileVersion: "9.0"` with `devDependencies` in `package.json`). **FIXED (`7ad5b5a8`)**.
    4. Stage 0 gate `R3_ROGUE_SQLITE_DRIVER_OUTSIDE_DB` deadlock (`packages/worker-loop/src/stage0/shift-left-gate.ts`): blocked `src/taskstorage/task-store.ts` even though no DB code module exists in the repo and write scope only allowed that file. **FIXED (`36140ed`)**.
    5. `harness.flag_blocked` + plain-prose infinite loop (`packages/worker-loop/src/executor/native-worker-loop.ts`): worker kept looping at ~10.9k tokens/turn after `harness_flag_blocked` because `native-worker-driver.ts` omitted `terminal` metadata and `consumeProse` had no cap. **FIXED (`36140ed`)**.
    6. Duplicate full tool-call `items [...]` serialization in `[zone:history]` (`packages/worker-loop/src/executor/context-builder.ts`). **FIXED (`36140ed`)**.
    7. Narrative doc false-positive `TODO/TBD` rejection (`packages/planner/src/design-docs/validate.ts`): rejected `todo-server` and `../tasks/013-todo-page-template.md`, wasting 3 retries (~44.6k in / 6.4k out tokens). **FIXED (`7ad5b5a8`)**.
- Step 4 remaining fixes in progress:
  - `packages/discovery/src/prompts/project-local-critic.ts`: remove doubled system prompt, 2x language line, and 2x transcript.
  - `apps/daemon/src/pipeline/spec-expansion-cells.ts`: fix `"shopper"` hardcoding, `"entity.entity."` double prefix, and `"cutoff_expired"` -> `"cu → ff_expired"` slicing bug.
  - Prompt clarity fixes (`domain-spec@1`, `system-architect@1`, `oracle-author@1`).
- Next:
  - Step 3 Run A (v2 — full repeat from start after fixes) -> build -> browser test on `127.0.0.1`.
  - Step 3 Run C (follow-up edits on finished Run A v2: `"Change the button text to Save"`, `"Add due dates to the tasks"`) -> browser test.
  - Step 3 Run B (`"An app for my shop"` — bakery cake orders) -> build -> browser test.
  - Final report (`docs/handoff/real-model-report.md`) & `docs/handoff/real-model-DONE.md`.

## Questions for the lead
- `apps/daemon/src/execution/build-coordinator-runtime.ts` (outside allowed edit paths) routes `custom` provider coding traffic to `https://api.openai.com/v1` because `probeRuntime()` omits `customBaseUrl` and `ensureProviderRelay()` caches solely by `provider`. Switched `tools/real-model/run.ts` default to `--mode host` (`host.register` + `host.request` -> local relay) so coding stays 100% local with zero external traffic, and will include the exact diff for `build-coordinator-runtime.ts` in Section 7 of the report.
- `apps/daemon/src/execution/native-worker-driver.ts` (outside allowed edit paths) omits `terminal: { type: "blocked", reason }` in `flagBlocked.flag()`. Added defensive termination in `packages/worker-loop/src/executor/native-worker-loop.ts` (`36140ed`) and will include the exact diff for `native-worker-driver.ts` in Section 7.
