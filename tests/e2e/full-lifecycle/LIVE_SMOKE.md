# Live smoke checklist (real DeepSeek key + real OpenCode)

The replay suite (`pnpm --filter @ef-harness/e2e test`) runs the whole lifecycle with scripted
models and `packages/runtime-adapters/tests/opencode/fake-opencode-acp.mjs`. This checklist is the
manual pass that proves the same path against the developer's real key and the installed
`opencode` CLI. Run it before calling a build "connected".

## Preconditions

- `opencode --version` prints `1.17.12` (or newer) and `opencode.cmd` is on `PATH`.
- A DeepSeek (or OpenAI/Anthropic) key is saved in **Connections** for the active project.
- `C:\Users\Ayush\Desktop\ef-harness` on branch `feat/connection-plan-fix`, tree clean.
- `pnpm build` has run, so `apps/daemon/dist` and `apps/renderer/dist` are current.

## 1. Boot and connect

1. Start the app: `pnpm desktop:start`.
2. Connections shows the saved provider key and **Probe coding runtime** reports
   `opencode <version>` with `conformance_verified` (no worker-loop fallback notice).
3. `harnessd.jsonl` records `harnessd listening` and the probe result.

## 2. Discovery (no code on turn 1)

1. Create a new project at an empty folder.
2. Send the *Horse Tinder* prompt from `connection_plan_fix.md`.
3. Expect an opening review summary plus question cards — **no `<!DOCTYPE` and no HTML**.
4. `Chosen for you` lists the stack/storage delegation with basis `delegated`.
5. Click **Accept all recommended** (or answer the cards) until readiness reports `canStart.ready`.

## 3. Spec expansion → plan preview

1. The pipeline runs automatically: spec expansion (Z3 contradiction check), research citations,
   architecture published to **Canvas**, master plan + feature plans exported as Markdown/Mermaid.
2. **Spec / Plan** shows the plan preview: crew counts, planned cost, wall clock, paperwork cap,
   and traceability `pass` with at least one exported file.
3. `plan.approveStart` has **not** run yet: `snapshot.get` reports
   `sections.planPreview.waitingForExplicitStart: true`, and `build.start` returns
   "first build waits for explicit Start build".

## 4. Start build (real OpenCode workers)

1. Click **Start build** in **Spec / Plan**.
2. `harnessd.jsonl` shows `OpenCodeRuntimeAdapter.probe()` and `startSession()` entries with real
   worktree paths; the child process receives the provider key in its environment only.
3. **Board** moves the task through `LEASED → CODING → STATIC_AUDIT → CLEAN_VERIFY → ACCEPTED`
   and shows the OpenCode session id plus the artifact diff.
4. A deliberately stubbed task is rejected by the completeness gate (the stub/leftover-work finding), retried,
   and only then verified — never accepted on the first attempt.
5. `CleanVerifierRunner` runs the pinned check in a clean checkout; the feature integrator merges
   the verified commit onto `harness/integration` (visible in `git log`).

## 5. Steering and reentry

1. While a task is running, send `How is it going?` in the composer: it answers from recorded state
   and does not interrupt the worker.
2. Send `Change the header copy to "Horse Tinder"`: only the affected task is held, and the hold
   reason appears on the Board/inbox.
3. Press **Pause**: the coordinator stops at the next safe tool boundary (no forced kill).
4. Quit and reopen the project: the welcome-back gate appears, the build stays paused, and nothing
   dispatches until **Resume** is clicked.

## 6. Verify the demo

1. Open **Preview** (or the project folder in a browser): Buttercup and Duke, swipe right on both →
   *"It's a match"* → short chat, all persisted in local storage, no payments or map.
2. `sections.plan` shows the plan approved and `sections.runtime.activeSessions` empty after the run.
3. Commit the run: `git status` is clean apart from the generated plan files and the app.

## Recording results

Note in the PR: `opencode --version`, the provider used, the daemon log path, the `harnessd.jsonl`
excerpt for the probe/startSession calls, and the integration commit sha from `git log
harness/integration -1 --format=%H`.
