---
task_id: "Task-280"
branch: "claude/project-thread-caeaqn"
base_commit: "4a4191afd696b294fdbaf4a539bcef08c0956e49"
owned_paths:
  - "apps/daemon/src/bootstrap/daemon-server.ts"
  - "apps/daemon/src/project/project-scope.ts"
  - "apps/daemon/src/project/project-context-registry.ts"
  - "apps/daemon/src/project/projects-summary.ts"
  - "apps/daemon/src/project/project-runtime.ts"
  - "apps/daemon/src/models/role-model-settings.ts"
  - "apps/daemon/tests/durable/many-projects.test.ts"
  - "apps/renderer/src/app-entry.tsx"
  - "apps/renderer/src/app/embed.ts"
  - "apps/renderer/src/app/live-port.ts"
  - "apps/renderer/src/app/projects-surface.ts"
  - "apps/renderer/src/app/surfaces.ts"
  - "apps/renderer/src/shell/center-tabs.ts"
  - "apps/renderer/src/shell/embedded-view.ts"
  - "apps/renderer/src/shell/shell.ts"
  - "apps/renderer/src/shell/types.ts"
  - "apps/renderer/tests/app/embed-mode.test.ts"
  - "apps/opencode-plugin/**"
status: "ready_for_review"
commit_only_never_merged: true
---

# Task 280 handoff: Fusion Phase 2 (EF surfaces inside OpenCode) and §15 milestone M1 (many projects)

Implements Phase 2 and M1 of `unified-ef-opencode-fusion-plan.md` (§5 D2/D5/D8/D9, §7, §13 Phase 2, §15 A–C).

## Exports Provided

**harnessd (apps/daemon)**
- Per-project contexts: `ProjectContextRegistry` gives each open project its own DiscoveryController, PipelineOrchestrator, BuildCoordinator and SteeringHandler. `runInProject` / `scopedTo` (AsyncLocalStorage) keep every write of a call in its project.
- Optional `projectId` on every project-scoped RPC (`chat.*`, `discovery.*`, `plan.*`, `build.*`, `preview.*`, `canvas.*`, `resume.*`, `dev.*`, `snapshot.get`, `project.resetSession`, `project.setSandboxOptIn`, `diff.get`). Without it, the call uses the foreground project, so today's desktop renderer is unchanged.
- New RPCs: `projects.summary`, `projects.setForeground`, `models.roles.get`, `models.roles.set`. `daemon.status` now also returns `latestSeq`, `streamEpoch` and `anyBuildRunning`.
- `events.subscribe {projectIds}` filters a subscriber's events and keeps the seq range intact.
- One build at a time across projects (`assertSingleBuild`) until M2.
- The model gateway reads role models from global.db (`role_models`) on every call.

**Renderer (apps/renderer)**
- Embed mode: `index.html?embed=1&tab=<tab>&project=<id>&theme=<light|dark>` renders a single CENTER_TABS panel pinned to one project. It follows `{type:"ef-theme"}` messages.
- New `projects` tab ("All projects"): phase, workers, needs-you, spend, with Open / Pause / Resume.
- `LIVE_PROJECT` is removed. The snapshot project comes from `sections.project`.

**OpenCode plugin (apps/opencode-plugin)**
- `src/rpc.ts`, the `EfRpc` contract: status, snapshot, projects, setForeground, openPanel, roleModels, setRoleModels, saveKey, approvePlan and buildControl, plus the events status, milestone, needsYou and openPanel.
- Server part:
  - Pins each folder's calls to that folder's EF project.
  - Brings a session's project to the foreground.
  - Posts needs-you notices as synthetic messages and RPC events.
  - Opens `/office`, `/board`, `/canvas` and `/projects` as panels.
- GUI part (`dist/gui-experimental.cjs`, built with OpenCode's `gui()` preset):
  - `src/gui/main.ts` creates one WebContentsView per window, panel and project. It uses the desktop app's ef-port preload plus `efHost` and a theme bridge, and bridges the page's MessagePort to the harnessd pipe (`embed-bridge.ts`).
  - `src/gui/index.tsx` adds the side panels (Office, Board, Canvas, Spec / Plan, Preview, Ship, Diagnostics, All projects), the `session.header` status line, the model-team ComposerPill and the EF settings page (model per role, API key hand-off). It also raises needs-you desktop notifications and switches the foreground project when the session changes.
- TUI part (`dist/tui.js`): status line under the prompt (`prompt.footer.status`), needs-you toast and notification, and `/ef-models`.

## Shared Wiring Needs (Frozen Files)

Task branches cannot commit package manifests, so the plugin's manifest change ships as `apps/opencode-plugin/package.proposed.json`. To apply it:

1. `cp apps/opencode-plugin/package.proposed.json apps/opencode-plugin/package.json`
2. `pnpm install` (adds `electron` 45.3.4, `solid-js` ^1.9.20, `vite` 8.3.8 and `vite-plugin-solid` ^2.11.17 as devDependencies, and updates `pnpm-lock.yaml`)
3. `git rm apps/opencode-plugin/package.proposed.json`, then commit `package.json` and `pnpm-lock.yaml` together.

What the new manifest changes:

- **exports:** `./gui-experimental`, `./tui` and `./rpc`.
- **build:** also runs `vite build --config vite.gui.config.ts`.
- **typecheck:** also checks `tsconfig.gui.json` and `tsconfig.tui.json`.

`@opentui/*` is deliberately not a devDependency. `@opentui/core` requires Node >= 26.4, so it fails `engine-strict` installs on Node 22. The TUI uses only `createElement` and `insert`, which are typed in `src/tui/opentui.d.ts` and provided by OpenCode's terminal at runtime.

Everything else in this change, server typecheck and every test included, passes on the current manifest without the new devDependencies.

## Dependency Intents (New Packages Requested)

Dev-only, all for the GUI bundle:

- `solid-js`, `vite-plugin-solid` and `vite`: peers of `@opencode/plugin/gui/vite`.
- `electron`: types for the main part. It is the same version as apps/desktop.

## Contract Change Requests

None. All new RPCs are additive, and `projectId` is optional everywhere.

## Exact Verification Commands & Results

All commands were run in the cloud container (Linux, Node 22.23).

**Repo-wide checks**

| Command | Result |
| --- | --- |
| `node scripts/verify-harmony.mjs` | harmony ok |
| `pnpm typecheck` (tsc -b) | pass |
| `npx eslint apps/opencode-plugin apps/renderer/src apps/daemon/src …` | Only 2 errors, both in `apps/daemon/src/pipeline/planning-plan-views.ts`. They are already on main (c8589212) and this branch does not touch that file. |

**Plugin, with the proposed manifest installed**

| Command | Result |
| --- | --- |
| `pnpm --filter @ef-harness/opencode-plugin run typecheck` | pass |
| `pnpm --filter @ef-harness/opencode-plugin run build` | pass. Writes `dist/ef-harness.plugin.js`, `dist/tui.js` and `dist/gui-experimental.cjs`. |
| `pnpm --filter @ef-harness/opencode-plugin exec vitest run` | 41 passed, 9 skipped. The skipped tests need `OPENCODE_V245_EXE`. |

The GUI bundle's top-level requires are only the modules the app provides: `solid-js`, `solid-js/web`, `@opencode/plugin/gui` and `effect`. Electron and Node built-ins load lazily inside `main`.

**Plugin, with the current (frozen) manifest**

| Command | Result |
| --- | --- |
| `tsc -p apps/opencode-plugin/tsconfig.json --noEmit` | pass. Checked with `solid-js` and `@opentui` moved out of `node_modules`. |

**Daemon**

| Command | Result |
| --- | --- |
| `apps/daemon` `vitest run tests/durable/many-projects.test.ts` | pass |

What `many-projects.test.ts` covers:

- Five projects with 50 foreground switches during two held discovery turns: zero cross-project rows in each `state.db`, and both turns complete.
- The subscriber `projectIds` filter.
- Rejection of an unknown project.
- Role models.

A negative run with the scope disabled fails the test, as it should.

**Renderer**

| Command | Result |
| --- | --- |
| `apps/renderer` `vitest run tests/app/embed-mode.test.ts` | pass |

This test includes a live harnessd child process. A pinned panel shows a background project, only one tabpanel renders, and the foreground stays unchanged.

**Full-suite baselines**

These match main (checked against a clean `/tmp/ef-main` worktree):

- Daemon full suite: the same 11 failures as main.
- Renderer full suite: the same axe and composer-page bundling failures as main. `director-stress` is a timing flake that passes when run alone.

## Pending (needs the user's machine)

These checks can't run in the cloud. Running a downloaded OpenCode binary is not allowed here.

1. **Windows named pipe:** embeds and the plugin connect over `\\.\pipe\efharness-<user>`.
2. **Live OpenCode desktop:**
   - Load the plugin in OpenCode Desktop 2.4.5 using the global config.
   - Open every panel and check it shows live data. Close and reopen a panel: its state is kept.
   - Check the header status line, the pill, the settings page (role models and key save), a needs-you notification click, and the All projects Open button.
3. **Live OpenCode TUI:** the status line under the prompt and `/ef-models`. Also run the 9 skipped plugin tests with `OPENCODE_V245_EXE` set.
4. **axe and Lighthouse on embedded pages:** run the existing axe checks against `index.html?embed=1&tab=<each>`.
5. **Renderer location in a packaged app:** the main part looks for `resources/ef-renderer/index.html`, then `apps/renderer/dist/app/index.html`. Phase 3 (fork bundling) must copy the renderer there, or set the `rendererDir` plugin option.

## Known Limitations / Follow-Ups

- **Sidebar badges:** OpenCode 2.4.5 has no plugin slot in the session sidebar. Project status shows in the header slot, the pill colour, the All projects panel and notifications instead.
- **Notification click:** it opens the EF session through `attention.notify({session})`. The `ef-harness://` deep link waits for F9 (Phase 3 fork).
- **Concurrent builds:** one build at a time across projects until M2 (broker grants).
- **Panel embeds:** they stay alive when a panel tab closes, so reopening keeps state. Each window holds at most 12 pages, dropping the least recently used first. A window's pages close with it.
