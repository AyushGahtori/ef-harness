# Coding stage: what to build next

Branch: `feat/coding-engine`. Written 2026-12-13. Nothing in this document is built yet.

## 1. Problems found while planning

I found these by reading the code. None of them has been reproduced by a run yet, so step 1 of each fix is a test that shows the problem.

| # | Problem | What it means for you | Where |
|---|---|---|---|
| A | Coding agents cannot run on a "Host subscription" model. The relay returns text only, so the agent can never call a tool, so it can never write a file. | Picking your subscription for coding would fail every task. | `apps/daemon/src/models/provider-relay.ts`, `forwardToHostBridge` |
| B | The build takes its connection only from a saved API key. | With a subscription and no API key, the coding agents have no model to reach. | `build-coordinator-runtime.ts`, `providerConnection` |
| C | The **Workers** model in EF settings is ignored by the build. | Choosing it has no effect on which model the coding agents use. | `build-coordinator-task.ts` never reads `role_models` |
| D | Your answer to an agent's question is not saved. The item is marked "answered" and the text is dropped. It also picks the newest open item, which may not be the one you meant. | Later agents never learn what you decided. | `steering-handler.ts`, `resolveInboxQuestion` |
| E | The wiring step exists but is never fed, and it writes placeholder files (a list of routes, an `app.tsx` that returns a string). | It would not connect pages in a real Next.js app. | `packages/integrator/src/feature-integrator/wiring-task.ts` |
| F | 18 source files of your app changes exist only as uncommitted files in `ef-harness-app`. They are not in the patch kit. | A reinstall, a reset or a careless update loses them. | list in section 6 |

## 2. Order of work

| Step | What | Why this position |
|---|---|---|
| 0 | Save the app changes (problem F) | Small, and everything after it is safer |
| 1 | Coding agents as sub-agents inside the app | Fixes A and B and gives you the sub-agent window |
| 2 | Merge and wiring agent | Needed for any project with more than one feature |
| 3 | Project file and package install | Makes the checks real instead of syntax-only |
| 4 | Your answers reach later agents | Fixes D |
| 5 | Shorter task briefs | Saves money on every run; measure first |
| 6 | Build settings in the window | Fixes C; most useful once 1 works |

One paid run after step 3 and one after step 6. Everything else is tested with a fake model.

---

## 3. Step 1: coding agents as sub-agents in the app

**Idea.** The background service stays in charge: it picks tasks, makes worktrees, checks results and merges. Only "run this one agent" moves into the app, which opens a child chat session for it.

```
service: task ready -> worktree made
      -> asks the app plugin: "run this brief in this folder with this model"
app:  child session under your chat (visible in the sub-agent window)
      -> the agent works with your subscription or key -> goes idle
service: same checks as today -> commit -> merge
```

The pieces that already exist: a request channel from the service to the plugin (used today for planning model calls), and `session.create` with a parent session in the plugin API.

**Must be proven first (small prototype, fake model):**
1. A child session can work in its own worktree. A child copies its parent's folder. The app's session service accepts a separate working folder (`cwd`), but the plugin API does not pass it through, so this likely needs one new patch in the patch kit.
2. File tools really stay inside that folder.
3. The plugin can tell the service when the agent has finished, failed or been stopped.

If 1 or 2 cannot be made to work, stop and keep the current in-service workers.

**Build:** a new driver next to the current worker loop; the plugin handler; EF tools (search, ask owner, flag, run checks) exposed to the child session; stop/pause forwarded. The current worker loop stays as the fallback for API keys.

**Done when:** with a fake provider, two agents run at once in two child sessions, each writes only in its own worktree, and the existing checks accept or reject them exactly as now.

## 4. Step 2: merge and wiring agent

**Where conflicts happen today**

| Moment | Today | Change |
|---|---|---|
| Preparing a task that depends on another feature | task fails with `dependency_merge_conflict` | call the merge agent |
| Landing a feature onto `harness/integration` | feature refused | call the merge agent |
| Pages, routes and menus that no single task owns | not connected | call the merge agent after the feature's tasks finish |

**How it fits the pipe.** It is an ordinary agent attempt with the same worktree, tools and checks. It runs only when there is a conflict or a wiring need, so a project with neither pays nothing.

It always commits **on the feature branch**, after merging `harness/integration` into it. The existing merge queue then merges cleanly, so the queue does not change.

```
tasks done -> feature branch
  -> merge integration into it
       conflict?            -> merge agent resolves
       declared wiring?     -> merge agent connects the real framework files
  -> feature checks + earlier features' checks
  -> existing merge queue -> integration
```

**Its limits (enforced by code, not by the prompt)**
- May write only the conflicted files and the declared shared files.
- No conflict markers may remain.
- Exported names from **both** sides must still exist (the integrator already has this check).
- Both features' checks must pass.
- Two attempts, then the feature is parked and you get a question.

**Planning change:** each task declares what needs connecting (`route /settings`, `menu entry`, `export`), and shared files are removed from every ordinary task's write scope. The placeholder file writer (problem E) is replaced.

**Tests with a fake model:** two features edit one file and both behaviours survive; a resolver that drops one side is refused; a resolver that edits another file is refused; two pages both appear in the menu; with no conflict and no wiring the agent is never called.

## 5. Steps 3 to 6

### Step 3: project file and install
`.ef/project.yaml`, written once at the start and read by every later step:

```yaml
framework: nextjs
packageManager: pnpm
install: pnpm install
test: pnpm exec vitest run
typecheck: pnpm exec tsc --noEmit
```

- Run `install` once after the foundation files are written, and again only when `package.json` changes.
- Worktrees share the installed packages so each agent does not install again.
- Installing downloads code from the internet and can run package scripts. It asks you once per project, and install scripts stay off unless you allow them.
- **Done when:** a generated project's typecheck fails on a real type error, not only a syntax error.

### Step 4: your answers reach later agents
1. Show open questions with numbers; answer one by number.
2. Save the answer text with the question, and as a decision the search tool can find.
3. Add "Decisions from the owner" to the brief of every later attempt in that feature.
4. Put a task that was waiting on the answer back in the queue.
- **Done when:** a test answers a question and a later fake agent receives that text.

### Step 5: shorter task briefs
1. Measure first: record the size of each brief, section by section.
2. Keep in the brief: the goal, the files it may write, the checks, and the interfaces it must match. Everything else is looked up with search.
3. Replace the hard-coded "TypeScript workspace" in the fallback brief with the project's real stack.
4. A test fails if a brief grows past the chosen size.

### Step 6: build settings in the window
A **Build** section on the EF settings page:

| Control | Values |
|---|---|
| Agents at once | Auto, 1 to 8 |
| L1, L2, L3 model | any connected model |
| L1, L2, L3 thinking | default, off, low, high, max |

It saves to the same `build_crew` setting that `/build` uses. Order of precedence: words typed after `/build`, then this section, then the **Workers** model (fixes problem C), then the default. No app patch is needed; the page is in the plugin.

---

## 6. Updating OpenCode

**Three different things**

| Thing | Version | Used for |
|---|---|---|
| Your EF app (`ef-harness-app`, patched) | 2.4.5 | the window you use |
| EF's own built command, `C:\efc\staging\resources\ef-cli.exe` | 2.4.5 | accepted by EF's version check (verified) |
| The global `opencode` command on your PC | 1.19.6 | what the background service finds, and rejects |

So **no update is needed for the version check.** Pointing the service at `ef-cli.exe` would pass it, but that switches coding to a route that has never been rehearsed, runs agents in a separate process (not your sub-agent window) and still needs an API key. Leave it until step 1 is decided.

**Moving to a newer OpenCode** (2.4.6, 2.5.0 and 2.5.1 exist upstream and are not downloaded) is possible without losing changes, in this order:
1. Commit the current app state locally on `ef/main`. Never push it.
2. Download the new upstream tag.
3. Merge it into a new branch and resolve conflicts.
4. Run the patch kit's verify script and the app tests, then try the app.

Do not re-apply the patch kit to a fresh copy instead: it would lose these 18 files.

```
packages/app/src/runtime/plugin/module.ts
packages/app/src/runtime/plugin/module.test.ts
packages/app/src/runtime/plugin/plugin-gui-machine.ts
packages/app/src/runtime/plugin/plugin-gui-machine.test.ts
packages/app/src/runtime/plugin/plugins.tsx
packages/desktop/script/dev.ts
packages/desktop/src/main/lifecycle/index.ts
packages/desktop/src/main/lifecycle/ef-exit.ts
packages/desktop/src/main/lifecycle/ef-exit.test.ts
packages/desktop/src/main/lifecycle/ef-exit-wiring.ts
packages/desktop/src/main/service/keep-running.ts
packages/gui-plugins/src/context/export.ts
packages/gui-plugins/src/context/export.test.ts
packages/gui-plugins/src/context/format.ts
packages/gui-plugins/src/context/machine.ts
packages/gui-plugins/src/context/machine.test.ts
packages/gui-plugins/src/context/renderer.tsx
packages/gui-plugins/src/context/tab.tsx
```
