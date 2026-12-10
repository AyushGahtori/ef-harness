# Prompt: fix the "missing_visible_check" planning failure, plus a full session handoff

Paste everything below the line into the agent.

---

You are continuing work on **EF Harness**. The repo is at `C:\Users\Ayush\Desktop\ef harness\ef-harness`. It runs on Windows 11, and the path has a space in it, so always quote it. Read this whole prompt first. Fix **section 2** first; the rest is context.

## 1. Rules (unchanged, all agents follow them)

- **No git writes** (no commit, checkout, restore, reset or stash). Nothing is committed. About 1,900 files are uncommitted, and they hold all the work. The owner commits.
- **Never write to `%LOCALAPPDATA%\EFHarness-dev`.** That is the owner's live profile. To experiment, copy it to `%TEMP%` and set `EF_HARNESS_PROFILE` plus a unique `EF_HARNESS_PIPE`.
- **No real model calls in tests.** Use fake models.
- **Don't print keys.**
- **Kill only processes you started**, and only after checking the command line. The owner's app may be running.
- **Edit files only with Edit.** No scripts that rewrite source files. Keep the CRLF line endings where a file has them.
- Re-read shared files before editing them (`apps/daemon/src/bootstrap/daemon-server.ts`, `models/model-gateway.ts`), and keep edits small.
- After changes, build:
  - `npx tsc -b` from the repo root. It must exit 0.
  - The plugin: `pnpm --filter @ef-harness/opencode-plugin run build`.
- The owner launches the app with `ef` from the repo root.
- Full fix-wave rules: `docs/handoff/17-fix-wave-agent-rules.md`.

## 2. THE BUG TO FIX NOW: planning fails with `missing_visible_check`

**What happened (live run, project `proj-779bd7685ef0af59`, Desktop folder, 2026-12-10):**
- Planning ran for 896 s, cost $0.58, then stopped with reason `feature_plans_failed`:
  > Could not plan: Product catalog, images, tags, city availability, admin CRUD, Onboarding profile, city, tag likes/dislikes, fixed budget — press Retry
- The failed features were `F-Catalog` and `F-Profiles`.
- The log (`%LOCALAPPDATA%\EFHarness-dev\logs\harnessd.jsonl`, read only) repeated this warning until the retries ran out:
  `planning.feature_model.validation_failed role=feature-planner@1 featureId=F-Profiles error="tasks[1].checks needs at least one visible check (missing_visible_check)"`

**Root cause (found by the previous agent just before it was stopped):**
- The feature-plan **schema/validator demands at least one visible check in every task's `checks`**.
- A task that owns **no requirements** (setup, data, glue) legitimately has nothing visible to check. The model returns `checks: []` for it, or only non-visible checks.
- The schema rejects that, the repair loop can't satisfy it, and the whole feature fails.
- The real quality rule is **per requirement**: every requirement must be covered by a visible check, counted from the tasks that own that requirement. Keep that rule. It is the quality bar (spec `docs/handoff/16-planning-10of10-build-spec.md`, WP16, WP8 G5).

**Files to change:**
- `packages/planner/src/feature-plan/validate-plan.ts`: the validator. It has the `requireLeafRequirements` option added in this wave.
- The feature-plan schema in `packages/planner/src/feature-plan/`: grep `missing_visible_check` and `checks` min-length.
- `apps/daemon/src/pipeline/feature-plan-guard.ts` and `apps/daemon/src/pipeline/planning-feature-model.ts`: they call the validator and build the retry/repair prompt.
- The feature-planner prompt and schema guide in `packages/planner/src/prompts/`. If you change prompt text, bump that prompt's version and regenerate `packages/planner/tests/prompts/prompt-hashes.json` with the repo's own script; don't hand-edit it.

**The previous agent may have left half-done edits.** It was stopped mid-edit, just after it said it was "starting with the planner edits (schema and clearer validator message)". First run `git diff -- packages/planner/src/feature-plan apps/daemon/src/pipeline` and finish or clean up whatever is there.

**Fix:**
1. A task with **no requirements** may have `checks: []`, or only non-visible checks, without failing.
2. Keep the per-requirement rule: each requirement needs at least one visible check, counted across its owning tasks. A visible check is a route (`METHOD /path`), a page (`/path` or `/path role=…`), or a name a task exports.
3. The validator message names the failing requirement and how to fix it, in plain words. The repair prompt quotes it.
4. State the rule in the feature-planner prompt, with one example.
5. Optional safety net: if after the last retry the only error left is a missing visible check, attach a generated module check from that task's exports instead of failing the feature.
6. Tests:
   - the exact failing shape (a task with no requirements and `checks: []`) passes;
   - a requirement with no visible check across its tasks still fails, with the new message;
   - the existing `feature-plan`, `planning-feature-model.fallback-policy`, `planning-gate-repair` and `planning-plan-gate` tests stay green.
7. Typecheck, then `npx tsc -b`. Report: root cause, files changed, tests run.

## 3. What this fix wave did (2026-12-10). All uncommitted, all built

The source plans:
- `docs/EF_HARNESS_BUG_REVIEW.md` (BUG-001..050, FR-01..15);
- `docs/handoff/15-planning-quality-fix-plan.md`;
- `docs/handoff/16-planning-10of10-build-spec.md` (WP1..WP17, the 10-check scorecard).

Five Haiku agents (A–E) did the work under an Opus orchestrator:
- **A, launch and connection:**
  - One daemon at a time (`spawn-guard.ts`); "pipe in use" means join, not respawn.
  - Heartbeat survives 3 misses.
  - DPAPI warm start.
  - Async git in the bootstrap paths.
  - `ef.mjs`: stale-build guard, compile cache, a daemon bundle that is opt-in only (`EF_DAEMON_BUNDLED=1`, because it measured 2× slower on warm starts). The plugin's `config.ts` follows the same rule.
  - Oversized snapshots are trimmed to fit the 4 MiB frame (`snapshot-frame-fit.ts`).
  - **A8, the freeze fix:**
    - Opening a folder ran the brownfield L0 scan synchronously on the main loop. Desktop stalled the loop 23 s, 147 s and 40 s.
    - Opening now never scans.
    - A crowded folder gets a project subfolder (`project/workspace-choice.ts`).
    - The scan runs only on request, through the `workspace.scan` RPC, on a worker thread (`bootstrap/l0-scan-runner.ts`, `l0-scan-worker.ts`), skipping `node_modules`, `.git` and build output, with caps of 20k files and 10 s.
    - The daemon logs `rpc.slow` above 250 ms.
    - The supervisor treats a busy daemon as "wait", and kills it only after it has been hung for 120 s.
- **B, visibility (the plugin, `apps/opencode-plugin`):**
  - Live thinking and step lines during architecture and planning (`thinking.ts`, `live-progress.ts`, `live-wiring.ts`).
  - No raw JSON in Thinking.
  - The Canvas opens automatically.
  - The Retry card; the "Planning stopped · Retry" header.
  - **B6/B7, the startup hang:** plugin setup used to await host hooks before registering its RPCs. Setup now logs `setup.enter` first, registers RPCs immediately, starts the daemon at init, and gives every status sub-call a 3 s limit. The GUI retries status (`gui/status-retry.ts`).
  - **B8:** Resume posts the plan form once (`forms.ts` showPlan); the saved-plan check uses `plan.get {noWait}`; the header says "EF backend busy…"; `chat.send` retries for 60 s with the same op_id (the daemon dedupes it).
- **C, pipeline (`apps/daemon/src/pipeline`):**
  - The `pipeline.activity` events.
  - No silent template fallback.
  - Real cancel of a stalled run.
  - A `stopped` phase, and watchdogs on every stage.
  - The plan completeness gate is wired into planning (`planning-plan-gate.ts`, rules G1–G8, targeted repair).
  - Real task dependencies (WP9).
  - Contradiction checks (WP13).
  - Tuning: provider slots 6, at most 3 retries per call, deadline = max(30 min, tasks × 45 s).
  - An optional second-model review (`planning.secondModelReview`, off by default).
- **D, plan documents (`packages/planner`):**
  - Gold-plan renderers: `ARCHITECTURE.md` order, `schema.sql` UNIQUE/CHECK, DECISIONS by topic, one file per task under `tasks/NNN-*.md`, docs split at 500 lines or less, no ids in prose.
  - The completeness gate `graph-compiler/plan-completeness-gate.ts`.
  - The architect now records the product, screens, quality targets, operations and open questions (WP14).
  - A Next.js-aware Phase 0 (WP15).
  - Journey scripts that really run (WP16, `feature-plan/journey-script.ts`).
  - The scorecard: `node --import tsx scripts/plan-score.mjs <plansFolder> <stateDbFolder>`.
- **E, discovery and Canvas:**
  - Turns are thread-scoped (DB migration v9, `turns.thread_id`).
  - Brief detection: a "read docs/x and do it" message is never taken as the product.
  - Answers paired with the right questions in Q&A; no more "Choice N".
  - Mermaid drawn in the Canvas, as a separate lazy `mermaid-runtime.js`, proven under the strict CSP with `htmlLabels: false`.
  - **E6/E7:** an opt-in question, "This folder already has files: read them or start fresh?" (`packages/discovery/src/core/existing-code.ts`, `apps/daemon/src/discovery/discovery-existing-code.ts`). It calls `workspace.scan`. The summary feeds the architect as the "existing-code" research fact.

Logs of the last bad run: `C:\Users\Ayush\Desktop\ef harness\run-logs-2026-12-10-2240\`.

## 4. Codebase insights (read before editing)

- **Packages and builds:** a pnpm monorepo built with TypeScript project references (`tsc -b`). Packages import each other via `dist/`, so **rebuild a package before type-checking anything that depends on it**; stale dist produces fake type errors.
  - `packages/shared-contracts` exposes deep imports through the `"./*.js"` export rule (added in this wave).
  - The renderer config includes `src/canvas/MermaidView.tsx` and has `jsx: react-jsx` turned on.
- **Processes:** the desktop app is the OpenCode fork `ef-harness-app`, changed only via `scripts/opencode-fork/patches.mjs`. It runs `ef-cli.exe serve` (Bun), which loads **our plugin** from `apps/opencode-plugin/dist/server/index.js`. The plugin supervises **harnessd**, the daemon in `apps/daemon`, a JSON-RPC server on the named pipe `\\.\pipe\efharness-dev-<user>`. The frame cap is 4 MiB.
- **Where logs are:**
  - plugin: `<profile>\logs\plugin.jsonl` (its first line per folder is `setup.enter`);
  - daemon: `harnessd.jsonl` (`loop.stall`, `rpc.slow`, `pipeline.stage.failed`);
  - host: `~\.local\share\ef-harness\log\opencode-local.log` (`loading plugin`, RPC HTTP statuses);
  - desktop: `%APPDATA%\com.efharness.desktop.dev\logs\<run>\`.
  - **Windows doesn't update a log's modified time while the file is open. Read the timestamps inside the log, not the file time.**
- **One folder is one project.** A new chat in the same folder continues that project. Discovery turns are scoped to each chat thread.
- **Planning pipeline:**
  1. discovery;
  2. spec expansion;
  3. research;
  4. architecture: one architect call, `architecture-stage.ts`;
  5. planning: `planning-stage-run.ts`. Feature planner calls run in parallel, then the validator (`feature-plan-guard`), the task author, the oracle author, then compile, the completeness gate and repair;
  6. render the gold plans into `<workspace>\.ef-harness\plans`.

  Failures go to the `stopped` phase with Retry; resume keeps finished work.
- **Validators are where runs die.** Whenever a new rule is added to a schema or validator, also update:
  - the model's prompt, with the rule and an example;
  - the repair message, quoting the exact failure;
  - a test with the real model's output shape.

  The `missing_visible_check` failure is exactly what happens when a validator is stricter than the prompt.
- **Known open items:**
  - About 25 `spawnSync` git calls in `apps/daemon/src/execution/build-coordinator*.ts` still block the loop during builds.
  - `@ef-harness/test-kit` isn't linked into the plugin or daemon tests, so some test files can't load. This was already the case before.
  - The vault tests fail with `win32=8`; also pre-existing (see `docs/handoff/20-test-migration-worktree-prompt.md`).
  - Nothing is committed (`docs/handoff/20` needs a commit to base its worktree on).
  - The cost audit prompt: `docs/handoff/18-token-cost-audit-prompt.md`.
  - The owner checklist: `docs/handoff/21-owner-test-checklist.md`.
- **Backup of the tree from before the wave:** `C:\Users\Ayush\Desktop\ef harness\wip-backup-2026-12-10\`.

## 5. Report format

Give the root cause, the files changed, the tests (one file per run, with pass counts), the typecheck and build exit codes, and anything not done. Then stop. Don't launch the owner's app; the owner retries planning.
