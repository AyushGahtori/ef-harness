# 35: EF Harness Launch Playbook — 2-Person Parallel Plan (6 Self-Contained Tasks)

Written 2026-12-13 on `feat/coding-engine` (verified line-by-line against code on disk; no product code changed).

This document is written so **two engineers (or two coding agents / smaller models) with ZERO prior context** can work in parallel and take EF Harness from its current state to launch — **3 tasks each, zero cross-person dependencies, zero manual QA**.

---

## 0. Start Here: Zero-Context Orientation & Repo Survival Guide

### 0.1 What EF Harness Is (30-Second Mental Model)
EF Harness is a Windows desktop AI software-engineering workbench built as a customized OpenCode Electron app (`../ef-harness-app`) paired with a TypeScript monorepo (`ef-harness`):
1. **Chat / Discovery -> Spec -> Research -> Architecture -> Planning -> Coding -> Final Audit -> Land -> Ship** is orchestrated by a local Node.js background service (**`harnessd`**, in `apps/daemon`).
2. **The Desktop Window (`../ef-harness-app`)** hosts an OpenCode plugin (**`apps/opencode-plugin`**) that talks to `harnessd` over a Windows named pipe using JSON-RPC, shows interactive cards (`ActionForms`), and embeds live UI panels (**`apps/renderer`**) via `WebContentsView` + `MessagePort` (`EmbedPipeBridge`).
3. **Git Safety Rule:** Workers NEVER edit the user's checked-out branch (`main`). All coding happens in isolated Git worktrees and merges into `refs/heads/harness/integration`. The user's checkout is only updated by an explicit safe **Landing** step (never `git stash`, never `git reset --hard`, never `git checkout -f`).

### 0.2 Monorepo Map
| Directory | What Lives Here |
|---|---|
| `apps/daemon/src/` | `harnessd` background service: `bootstrap/daemon-server.ts` (RPC router), `execution/` (coding loop, worktrees, verification, merge, final audit), `pipeline/` (spec, research, architecture, planning), `canvas/session.ts`, `swarm/` (Reef event hub & mapper), `rpc/` (modular RPC handlers), `models/` (`ModelGateway`, spend caps). |
| `apps/opencode-plugin/src/` | Desktop plugin: `server/` (slash commands, `ActionForms` cards, progress feed, auto-open, `harnessd` supervisor) and `gui/` (SolidJS window slots, settings page, `EmbedPipeBridge`). |
| `apps/renderer/src/` | Embedded browser UI (React 19 + PixiJS 8 + `@xyflow/react` 13 + `elkjs` + `mermaid` 12): `app/` (`surfaces.ts`, `live-surfaces.ts`), `swarm/` (Reef stage + side panel), `canvas/` (Architecture DAG + Mermaid viewer), `cockpit/board/` (Board view), `office/` (Office view). |
| `packages/integrator/src/` | `landing/` (`ZeroStashLandingExecutor`, `SafeLandingPreFlightAnalyzer`, 4-option overlap dialog), `final-audit/` (`LiveRouteCrawler`), `feature-integrator/` (`wiring-task.ts`). |
| `packages/planner/src/` | Feature/system architecture schemas, `feature-plan/requirement-groups.ts`, `system-arch/mermaid-syntax.ts`, `views-export/mermaid.ts`. |
| `packages/verifier/src/` | `ui-contract/` (`UiInteractionContractVerifier`, `playwright-runtime.ts` real Chromium launcher). |
| `packages/governor/src/vault/` | `dpapi-store.ts` (Windows DPAPI + Credential Manager PowerShell bridge). |
| `packages/shared-contracts/src/` | Shared JSON/Zod contracts (`swarm-events.ts`, RPC packet types). |
| `scripts/packaging/` | Windows NSIS installer builder (`build-win-installer.ts`), signing (`lib/signing.mjs`), clean install verifier (`verify-win-install.ps1`). |
| `../ef-harness-app/` | Sibling patched OpenCode Electron fork (local branch `ef/main`). **WARNING:** its `origin` remote is upstream `anomalyco/opencode` — **NEVER push to `origin`**. |

### 0.3 Essential Windows PowerShell 5.1 Commands & Gotchas
This machine runs **Windows PowerShell 5.1** (NOT bash, NOT PowerShell 7):
- **Do NOT use `&&` or `||`.** Separate commands with `;` and check `$LASTEXITCODE`.
- **NEVER run `Get-ChildItem -Recurse` over the repo root** — pnpm workspace symlinks inside `node_modules` can loop for hours. Always use `git grep` or target specific `src/` / `tests/` folders.
- **Type-check & build commands:**
  ```powershell
  # Build all workspace packages (REQUIRED after editing anything under packages/* before running apps/* or bundled tests)
  pnpm exec tsc -b --pretty false

  # Build renderer bundle (emits apps/renderer/dist/app/app.js, app.css, mermaid-runtime.js, index.html)
  pnpm --filter @ef-harness/renderer build

  # Build plugin
  pnpm --filter @ef-harness/opencode-plugin build

  # Rebuild daemon bundle (apps/daemon/dist-bundle/harnessd.mjs) — OR run any single fast test
  pnpm --filter @ef-harness/daemon build
  ```
- **Vitest Test Tiers (`vitest.config.ts`) — CRITICAL NAMING RULE:**
  Vitest assigns every test to a tier **strictly by its filename**, and all three projects run in `environment: "node"` (NO `jsdom`/`happy-dom` — browser tests use real `playwright`):
  | Filename Pattern | Vitest Project | Timeout | Rules & Constraints |
  |---|---|---|---|
  | `*.test.ts(x\|mjs)` | `--project fast` | `5s` | **Spawning child processes (`git`, `node`, Playwright, `harnessd`) is BLOCKED by `fast-guard.ts`!** Pure unit/in-process fakes only. Also automatically rebuilds `apps/daemon/dist-bundle/harnessd.mjs`. |
  | `*.system.test.*` | `--project system` | `30s` | Real `git`, real daemon, real Playwright browser (`maxWorkers: 4`). |
  | `*.release.test.*` | `--project release` | `300s` | Full builds, worktrees, multi-step flows, `SIGKILL` recovery (`maxWorkers: 1`). |
  ```powershell
  # Example commands
  pnpm exec vitest run --project fast apps/daemon/tests/swarm/pre-coding-phases.test.ts
  pnpm exec vitest run --project system apps/renderer/tests/canvas/canvas-ui-visual.system.test.ts
  pnpm exec vitest run --project release apps/daemon/tests/execution/landing-rpc.release.test.ts
  ```
- **Daemon bundle gotcha (Handoff 33 #13):** Some `system`/`release` tests spawn the bundled `apps/daemon/dist-bundle/harnessd.mjs`. After changing `apps/daemon/src/`, run one `fast` test (or `pnpm --filter @ef-harness/daemon build`) before running `system`/`release` suites so you don't test stale code!
- **Modular RPC pattern (`apps/daemon/src/bootstrap/daemon-server.ts:1455-1460`):** Never dump hundreds of lines into `daemon-server.ts` (it is already 4,080 lines). Follow the existing `handleSwarmMethod(method, record, ctx)` pattern: put new RPC logic in a dedicated module (`apps/daemon/src/rpc/landing-rpc.ts`, `apps/daemon/src/rpc/preflight-rpc.ts`) and add only a 2-line dispatch call in `daemon-server.ts`.

### 0.4 Zero-Manual-Testing Standard (From Handoff 33)
> **Reference:** `docs/handoff/33-coding-pipeline-testing.md` and `docs/handoff/33-break-on-purpose.mjs`.

Every single task below MUST pass **three automated bars** so no human has to click through the UI to verify it:
1. **Keep Everything Real Except the Model:** Use real Git repos/worktrees, real SQLite `ProjectStateDb`, real JSON-RPC pipes, real `ZeroStashLandingExecutor`, real Playwright headless Chromium against real local HTTP fixtures. Replace only the LLM endpoint.
2. **Real DOM/Playwright Assertions for UI:** Assert exact DOM text, computed CSS, bounding boxes, SVG `<path d="M...C...">` curves, `scrollWidth <= clientWidth`, and PNG headers (`\x89PNG`) — never rely on eyeballing screenshots.
3. **Break-on-Purpose Mutation Gate (`33-break-on-purpose.mjs` pattern):** Every fix has explicit sabotage mutations in Section 7. The crash-safe runner writes `{ file, original }` to `test-results/break-undo.json` on disk (survives Windows BSODs), applies one surgical break, rebuilds `packages/` via `pnpm exec tsc -b` if needed, runs the paired Vitest test, and asserts exit code `!== 0` (`caught`). If a mutation stays green (`NOT CAUGHT`), **the test is fake-green and must be tightened before the task is done.**

---

## 1. Two-Person Parallel Split & Dependency Guarantee

### 1.1 Pre-Flight Gate (Owner / Either Person — 15 Minutes Before Branching)
The laptop has had **21 unexpected shutdowns / BSODs in 30 days** (including hardware `0x124`). Before either person starts editing, run this backup once from PowerShell:

```powershell
# 1. Offline full-repo git bundles (copy both .bundle files to cloud/USB)
git -C "C:\Users\Ayush\Desktop\ef harness\ef-harness" bundle create "C:\Users\Ayush\Desktop\ef-harness-backup.bundle" --all
git -C "C:\Users\Ayush\Desktop\ef harness\ef-harness-app" bundle create "C:\Users\Ayush\Desktop\ef-harness-app-backup.bundle" --all

# 2. Permanently lock out accidental push to upstream OpenCode
git -C "C:\Users\Ayush\Desktop\ef harness\ef-harness-app" remote set-url --push origin DISABLED_DO_NOT_PUSH_UPSTREAM

# 3. Commit current WIP on feat/coding-engine (verify zero secrets in git diff first!)
#    Then create two parallel branches from that exact base commit:
git -C "C:\Users\Ayush\Desktop\ef harness\ef-harness" branch track-a/core-pipeline feat/coding-engine
git -C "C:\Users\Ayush\Desktop\ef harness\ef-harness" branch track-b/ui-and-packaging feat/coding-engine
```

### 1.2 The 2-Person, 3+3 Task Assignment

```mermaid
flowchart TB
  Base["Shared Base Commit (Backup Complete)"]

  subgraph PersonA["Person A — Track A: Core Build-to-User Engine (Sequential: 1 -> 2 -> 3)"]
    T1["Task 1: Safe Landing, Ready Card, Auto-Preview, /ship Guard & Baseline Secret Scan"]
    T2["Task 2: Real Browser Verification (Layer B Playwright + Kill src/__checks__ Stubs)"]
    T3["Task 3: Planner Wiring, Spend-Cap UX, Mid-Task Deps, Sandbox/Crash Fixes & First Real Builds"]
    T1 --> T2 --> T3
  end

  subgraph PersonB["Person B — Track B: UI & Packaging (3 Independent Tasks: 4, 5, 6 in ANY order)"]
    T4["Task 4: Reef / Swarm / Office / Board Full Sync + Live Architecture & Planning Phases"]
    T5["Task 5: Architecture Canvas & .mmd Overhaul (Dark Dot-Grid Roadmap DAG)"]
    T6["Task 6: Clean-PC Windows Installer, Bundled Toolchain, DPAPI VaultSvc Fix & Docs"]
  end

  Merge["Final Merge (track-a + track-b) -> Final Installer Repack -> 36-Case Mutation Gate"]

  Base --> T1
  Base --> T4
  Base --> T5
  Base --> T6
  T3 --> Merge
  T4 --> Merge
  T5 --> Merge
  T6 --> Merge
```

### 1.3 Strict File-Ownership Boundary (Zero Merge Conflicts Between Person A and Person B)

| Person / Task | Exclusive File Ownership (Other Person MUST NOT Edit) | Shared Glue Files (Max 2–4 Lines Each, Different Regions) |
|---|---|---|
| **Person A — Task 1** | `packages/integrator/src/landing/*`, `apps/daemon/src/execution/project-setup.ts`, `apps/daemon/src/execution/build-coordinator-merge.ts`, `apps/daemon/src/rpc/landing-rpc.ts` *(new)*, `apps/daemon/src/rpc/ship-readiness.ts`, `apps/opencode-plugin/src/server/ready-land-flow.ts` *(new)*, `apps/opencode-plugin/src/server/progress.ts`, `apps/opencode-plugin/src/server/ship-flow.ts` | `daemon-server.ts` (`:1459` add `handleLandingMethod`, `:1905` `previewStartRpc`), `opencode-plugin/src/server/commands.ts` (add `/land`, `/run`), `opencode-plugin/src/server/index.ts` (wire `ready-land-flow`) |
| **Person A — Task 2** | `apps/daemon/src/execution/app-boot-port.ts` *(new)*, `apps/daemon/src/execution/playwright-browser-port.ts` *(new)*, `apps/daemon/src/execution/build-coordinator-final-audit.ts`, `apps/daemon/src/execution/acceptance-checks.ts`, `apps/daemon/src/execution/build-coordinator.ts` (`FinalAuditSummary`), `apps/daemon/src/prompts/feature-planning.ts` | None |
| **Person A — Task 3** | `apps/daemon/src/execution/build-coordinator-verify.ts`, `apps/daemon/src/execution/merge-agent.ts`, `apps/daemon/src/execution/host-sandbox.ts`, `apps/daemon/src/pipeline/pipeline-orchestrator-execute.ts` (`plan_preview`), `apps/daemon/src/models/model-gateway.ts`, `apps/opencode-plugin/src/server/plan-flow.ts`, `apps/opencode-plugin/src/server/harnessd/supervisor.ts`, `apps/daemon/src/durable/*`, `packages/integrator/src/feature-integrator/wiring-task.ts`, `packages/planner/src/feature-plan/requirement-groups.ts` | None |
| **Person B — Task 4** | `packages/shared-contracts/src/swarm-events.ts`, `apps/daemon/src/swarm/*`, `apps/daemon/src/execution/build-swarm-signals.ts`, `apps/renderer/src/swarm/*`, `apps/opencode-plugin/src/server/canvas-auto-open.ts`, `apps/opencode-plugin/src/server/live-wiring.ts`, `apps/opencode-plugin/src/gui/index.tsx` (header pill), `apps/daemon/src/pipeline/{architecture,research,spec-expansion}-stage.ts` (`onActivity` lines only) | `apps/renderer/src/app/surfaces.ts` (`:160-216` Office/Board stubs ONLY; leave `:268` to Task 5), `apps/daemon/src/execution/build-coordinator-task.ts` (`:299,:803` event payload fields only — coordinate or add optional fields cleanly) |
| **Person B — Task 5** | `apps/renderer/src/canvas/*`, `apps/renderer/src/app/live-surfaces.ts` (`mountCanvas`/`renderCanvas`), `apps/daemon/src/canvas/session.ts`, `packages/planner/src/views-export/mermaid.ts`, `packages/planner/src/system-arch/mermaid-syntax.ts` | `apps/renderer/src/app/surfaces.ts` (`:268` Canvas slot ONLY) |
| **Person B — Task 6** | `scripts/packaging/*`, `apps/daemon/src/bootstrap/bundled-tools.ts` *(new)*, `apps/daemon/src/rpc/preflight-rpc.ts` *(new)*, `packages/governor/src/vault/dpapi-store.ts`, `packages/providers/src/api-keys/*`, `README.md`, `LICENSE`, `docs/QUICKSTART.md` | `daemon-server.ts` (`:1459` add `handlePreflightMethod` + startup `prependBundledToolsToPath()`) |

> **Rule for Task 4 touching `build-coordinator-task.ts`:** Task 4 only needs `featureId`, `featureTitle`, `title`, and `filesChangedCount` in the `build.task_brief` (`:299`) and `build.task_accepted` (`:803`) event payloads — purely additive payload fields that do not collide with any Task 1/2/3 edits.

---

# TRACK A — PERSON A (Sequential: Task 1 -> Task 2 -> Task 3)

---

## Task 1 (Person A): Safe Landing, "Your App Is Ready" Card, Auto-Preview, `/ship` Guard & Baseline Secret Scan

- **Depends on:** Pre-flight backup only.
- **Unlocks:** Task 2 (reuses `.ef/project.yaml` `dev`/`build`/`start`/`port` parser and Ready Card screenshot display).
- **Do NOT touch:** `apps/renderer/*`, `apps/daemon/src/swarm/*`, `apps/daemon/src/canvas/*`, `scripts/packaging/*`.

### 1.1 Exact Problem (Zero-Context Summary)
Today, when a build succeeds:
1. All finished code sits on a hidden Git branch `refs/heads/harness/integration`. The user's actual folder (`main`) is **never updated**, and the chat only says `"Build complete"` (`progress.ts:72`).
2. Safe landing code ALREADY exists (`packages/integrator/src/landing/zero-stash-executor.ts`), but **nothing in `apps/daemon` calls it**, AND it has a nasty bug: lines `222`, `226`, and `248` write `landing-receipts.db`, `feature-branch-state.db`, and `landing-worktrees` into `path.dirname(repoPath)` — polluting the parent folder of the user's project (e.g., `Desktop/landing-receipts.db`)!
3. Clicking Preview calls `preview.start` (`daemon-server.ts:1905`), which returns `"no web preview target configured"` unless the caller passes `params.command`. Nothing passes one, and `.ef/project.yaml` (`project-setup.ts:35-50`) does not record `dev`, `build`, `start`, or `port`.
4. Running `/ship` (`ship-readiness.ts:70-104`) checks `origin` remote and `gh auth`, then pushes `HEAD` — **silently pushing the old pre-build code** without noticing `harness/integration` hasn't been landed!
5. At build start, `build-coordinator-merge.ts:504` and `:563` run bare `git add -A && git commit` on repos with no commits — **silently committing `.env` files and private keys** even though `workspace-inspect.ts:42` (`setUpGit`) already has `GitSafetyScanner`!

### 1.2 Files to Read First
- `packages/integrator/src/landing/zero-stash-executor.ts` (`:16-146, 220-249`)
- `packages/integrator/src/landing/four-option-dialog.ts` (`:1-63`)
- `apps/daemon/src/execution/project-setup.ts` (`:27-55`)
- `apps/daemon/src/execution/build-coordinator-merge.ts` (`:487-588`)
- `apps/daemon/src/project/workspace-inspect.ts` (`:41-72`)
- `apps/daemon/src/execution/build-coordinator-loop.ts` (`:478-525`)
- `apps/daemon/src/rpc/ship-readiness.ts` (`:1-104`)
- `apps/daemon/src/bootstrap/daemon-server.ts` (`:1455-1465, 1905-1938`)
- `apps/opencode-plugin/src/server/action-forms.ts` (`:1-113`), `progress.ts` (`:55-76`), `ship-flow.ts` (`:1-160`)

### 1.3 Step-by-Step Implementation Blueprint

#### Step 1A — Fix `ZeroStashLandingExecutor` path pollution (`packages/integrator/src/landing/`)
1. In `packages/integrator/src/landing/contracts.ts`, add `readonly dataDir?: string;` to `LandingDependencies`.
2. In `packages/integrator/src/landing/zero-stash-executor.ts`:
   - Line 60: replace `landingReceiptFile(input.repoPath)` with `landingReceiptFile(input.repoPath, this.deps.dataDir)` where:
     ```ts
     function landingReceiptFile(repoPath: string, dataDir?: string): string {
       const base = dataDir ?? path.dirname(repoPath);
       fs.mkdirSync(base, { recursive: true });
       return path.join(base, "landing-receipts.db");
     }
     ```
   - Lines 220–228 (`postLandingCleanup`): resolve `stateDb` and `worktreeRoot` inside `const base = this.deps.dataDir ?? path.dirname(repoPath)` instead of `path.dirname(repoPath)`.
3. Rebuild packages: `pnpm exec tsc -b --pretty false`.

#### Step 1B — Extend `.ef/project.yaml` with `dev`, `build`, `start`, `port` (`apps/daemon/src/execution/project-setup.ts`)
1. In `describeProject(pkg, manager)` (`:35-50`), add:
   - `dev`: `pkg.scripts?.dev ? `${manager} run dev` : framework === "nextjs" ? `${exec} next dev` : framework === "vite" ? `${exec} vite` : ""`
   - `build`: `pkg.scripts?.build ? `${manager} run build` : ""`
   - `start`: `pkg.scripts?.start ? `${manager} run start` : framework === "nextjs" ? `${exec} next start` : ""`
   - `port`: `framework === "vite" ? "5173" : "3000"`
2. Export a pure parser + reader:
   ```ts
   export interface ProjectYamlConfig {
     readonly framework: string;
     readonly packageManager: "pnpm" | "npm";
     readonly install?: string;
     readonly dev?: string;
     readonly build?: string;
     readonly start?: string;
     readonly test?: string;
     readonly typecheck?: string;
     readonly port?: number;
   }
   export function parseProjectYaml(text: string): ProjectYamlConfig { ... }
   export function readProjectConfig(repoPath: string, branchFallback = "harness/integration"): ProjectYamlConfig | null { ... }
   ```
   (`readProjectConfig` checks `path.join(repoPath, ".ef/project.yaml")` on disk first, then falls back to `git -C <repoPath> show <branchFallback>:.ef/project.yaml`.)

#### Step 1C — Plug the build-start secret leak (`apps/daemon/src/execution/build-coordinator-merge.ts`)
1. Import `setUpGit` from `../project/workspace-inspect.js`.
2. In `ensureGitIntegrationRepo` (`:536-587`) and `ensureIntegrationBranch` (`:488-534`), **delete both bare `git add -A` + `git commit` blocks** (`:497-508` and `:553-568`).
3. When `rev-parse --verify HEAD` fails (repo has no `.git` or 0 commits):
   - Ensure `README.md` exists if folder is empty.
   - Call `const { leftOut } = await setUpGit(repoPath);` (which runs `GitSafetyScanner`, generates `.gitignore`, strips `secretsNotCommitted` & `largeFiles` with `git rm --cached`, and creates the safe baseline commit).
   - If `leftOut.length > 0`, emit `{ type: "build.baseline_excluded", payload: { files: leftOut } }`.

#### Step 1D — Create modular Landing RPCs (`apps/daemon/src/rpc/landing-rpc.ts` *new*) + wire `daemon-server.ts`
Create `apps/daemon/src/rpc/landing-rpc.ts` exporting `handleLandingMethod(method, record, ctx)` handling 4 RPCs:
1. `landing.preflight`: runs `SafeLandingPreFlightAnalyzer.analyze({ repoPath, targetBranch, harnessIntegrationRef: "harness/integration" })` + returns `{ path: "A"|"B"|"C"|"D", targetBranch, headSha, harnessIntegrationSha, overlappingPaths, dirtyPaths, untrackedPaths, fourOptions: DIRTY_OVERLAP_FOUR_OPTIONS }`.
2. `landing.execute`: runs `new ZeroStashLandingExecutor({ dataDir: projectDataDirOf(runtime) }).execute({ repoPath, targetBranch, commitStyle, overlapChoice, featureSlug })`. On `ok: true`, sets project phase to `"landed"` and emits `build.landed` bus event.
3. `landing.undo`: reads latest receipt via `getLatestLandingReceiptForBranch(targetBranch, receiptFile)` and restores `preLandSha` via `LandingRollbackSafetyPoint` (refuses cleanly if working tree has dirty conflicts; NEVER uses `reset --hard` on dirty files).
4. `landing.status`: returns `{ unlandedCommits: number, integrationSha: string | null, headSha: string | null, lastReceipt }`.

In `apps/daemon/src/bootstrap/daemon-server.ts`:
- Line `:1460` (right below `handleSwarmMethod`): dispatch `handleLandingMethod(method, record, ...)`.
- Lines `:1905-1938` (`previewStartRpc`): if `params.command` is omitted, call `readProjectConfig(runtime.workspaceDir)`. Parse `cfg.dev ?? cfg.start` into `[cmd, ...args]` (on Windows map `pnpm` -> `pnpm.cmd`, `npm` -> `npm.cmd`), pick a free ephemeral loopback port via `net.createServer().listen(0, "127.0.0.1")` if the default port is busy, inject `PORT=<port>` into child env, and boot `LivePreviewDaemonRunner`.

#### Step 1E — Enrich `build.completed` (`apps/daemon/src/execution/build-coordinator-loop.ts:478-524`)
- When `finalPhaseStatus === "completed"`, set phase to `"ready_to_land"` (or keep `"complete"` + set `readyToLand: true` so existing phase checks don't break!).
- Include in `build.completed` payload: `acceptedTaskIds`, `failedTaskIds`, `heldTaskIds`, `unlandedFeatures`, `integrationCommits`, `finalAudit`, `totalSpentUsd`, `hasRunCommand: Boolean(readProjectConfig(runtime.workspaceDir)?.dev || readProjectConfig(runtime.workspaceDir)?.start)`.

#### Step 1F — Guard `/ship` against unlanded builds (`apps/daemon/src/rpc/ship-readiness.ts`)
1. Add `unlandedCommits(repoPath: string): Promise<number>` to `ShipGitPorts` (default: `git -C <repoPath> rev-list --count HEAD..refs/heads/harness/integration`, returning `0` if ref does not exist).
2. Add `"unlanded_build"` to `ShipBlocker["code"]`.
3. In `shipReadiness()`, if `unlandedCommits > 0`, push:
   ```ts
   {
     code: "unlanded_build",
     message: `Your finished build (${count} commit(s)) is still on harness/integration and has not been put into your folder yet.`,
     fix: "Choose 'Put it in my folder' on the ready card (or run /land), then run /ship again.",
   }
   ```

#### Step 1G — Build "Your app is ready" card + `/land` + `/run` (`apps/opencode-plugin/src/server/`)
1. Create `apps/opencode-plugin/src/server/ready-land-flow.ts` using `ActionForms`:
   - Triggered ONLY on live `build.completed` (`!client.catchingUp` — NEVER on replay!).
   - Calls `landing.preflight` to know whether Path A/B/C/D applies.
   - Opens an `ActionForms` card titled `"Your app is ready"` (or `"Build finished with issues"` if `failedTaskIds.length > 0`) showing:
     - Accepted count, failed tasks + reasons, final audit verdict (and screenshot count/paths when Task 2 populates them), spent USD.
     - Options: `land_and_run` (**"Put it in my folder and Run it"**), `land_only` (**"Put it in my folder"**), `run_only` (**"Run it in Preview"**), `keep_branch` (**"Keep on harness/integration for now"**).
   - If `preflight.path === "C"` and user chooses to land, chain a second `ActionForms` card presenting `DIRTY_OVERLAP_FOUR_OPTIONS` (`commit_first_then_land`, `land_separate_branch`, `side_by_side_diff`, `cancel`).
   - On `run_only` or `land_and_run`, call `preview.start` with `{}` and `host.openPanel("preview")`.
2. Update `progress.ts:71-72` so `build.completed` posts a clear human summary (e.g. `"Build complete: 8 tasks accepted, 0 failed. Opening your Ready card."` or `"Build finished with 2 failed tasks."`).
3. Register `/land` and `/run` commands in `apps/opencode-plugin/src/server/commands.ts` and wire `ready-land-flow.ts` in `apps/opencode-plugin/src/server/index.ts`.

### 1.4 Gotchas & Focus Points
- **Zero-stash invariant:** `ZeroStashLandingExecutor.verifyZeroForbiddenGitInvocations()` must remain `true` — NEVER run `git stash`, `reset --hard`, or `checkout -f`.
- **Nested secrets:** Verify `setUpGit` excludes `apps/web/.env.local` and `id_rsa`, not just root `.env`.
- **Double-open on reconnect:** Always check `!client.catchingUp` before opening the Ready card.

### 1.5 Required Automated Tests & Mutation Cases (Task 1)
- `packages/integrator/tests/landing/data-dir-isolation.test.ts` (`fast`): `dataDir` keeps all SQLite/worktree artifacts out of `path.dirname(repoPath)`.
- `apps/daemon/tests/execution/landing-rpc.release.test.ts` (`release`): Real git repo testing Path A (clean FF), Path B (non-overlapping dirty file survives byte-for-byte), Path C (overlap halts -> `land_separate_branch` creates `ef/<slug>`), and `landing.undo`.
- `apps/daemon/tests/execution/preview-from-project-yaml.release.test.ts` (`release`): `prepareProject` writes `dev`/`port`; `preview.start({})` boots a real local HTTP server and returns HTTP 200 URL.
- `apps/daemon/tests/execution/baseline-secret-scan.release.test.ts` (`release`): Repo with no commits + `.env` + `nested/.env.local` + `id_rsa` -> `ensureIntegrationBranch` commits normal code with ZERO secrets in `git ls-tree -r HEAD`.
- `apps/daemon/tests/rpc/ship-readiness.system.test.ts` (`system`): Unlanded commits on `harness/integration` -> `ready: false` (`unlanded_build`); after `landing.execute` -> `ready: true`.
- `apps/opencode-plugin/test/ready-land-flow.test.ts` (`fast`): Live `build.completed` opens Ready card; replying `land_and_run` calls `landing.execute` -> `preview.start` -> `openPanel("preview")`; replayed event opens 0 cards.
- **Must pass Section 7 mutations `#1–#7` and `#17`.**

---

## Task 2 (Person A, After Task 1): Real Browser Verification (Layer B Playwright Audit + Kill `src/__checks__` Stubs)

- **Depends on:** Task 1 (`readProjectConfig` from `.ef/project.yaml`, Ready Card displaying `finalAudit.screenshots`).
- **Unlocks:** Task 3 (real builds will be automatically verified in real Chromium!).
- **Do NOT touch:** `apps/renderer/*`, `apps/daemon/src/swarm/*`, `apps/daemon/src/canvas/*`, `scripts/packaging/*`.

### 2.1 Exact Problem (Zero-Context Summary)
1. **Fake UI checks:** `apps/daemon/src/execution/acceptance-checks.ts:159-212` (`classifyEntryPoint` + `deriveStubPath`) maps any browser/UI selector check (`role=`, `getByRole(...)`, `surface === "browser"`) to a dummy TypeScript file `src/__checks__/<checkId>.ts`! Workers pass UI checks by writing a fake `.ts` stub without ever rendering a page.
2. **Final Audit Layer B (Browser Crawl) is ALWAYS skipped:** `apps/daemon/src/execution/build-coordinator-final-audit.ts:448-459` returns `{ ran: false, skipped: true, reason: "no boot or browser port configured for Layer B" }` because nothing passes `options.finalAuditPorts.boot` or `.browser`!
3. **Real Playwright verifier already exists, unused:** `packages/verifier/src/ui-contract/playwright-runtime.ts` (`launchChromium()`, `isMissingChromiumError()`) and `verifier.ts` (`UiInteractionContractVerifier`) are already implemented and tested — they are simply never wired into `BuildCoordinator`.
4. **No visual evidence:** `FinalAuditSummary` (`build-coordinator.ts:274-296`) has no `screenshots` array, so the Ready Card cannot show captured screenshots.

### 2.2 Files to Read First
- `apps/daemon/src/execution/build-coordinator-final-audit.ts` (`:380-486`)
- `apps/daemon/src/execution/build-coordinator.ts` (`:213-218, 274-309`)
- `apps/daemon/src/execution/acceptance-checks.ts` (`:142-230`)
- `apps/daemon/src/prompts/feature-planning.ts` (`:1-56`)
- `packages/verifier/src/ui-contract/playwright-runtime.ts` (`:1-34`)
- `packages/verifier/src/ui-contract/verifier.ts` (`:87-145`)
- `packages/integrator/src/final-audit/live-route-crawler.ts` (`:1-60`) and `types.ts` (`AppBootPort`, `UiPlaywrightContractVerifierPort`, `PageInspection`)

### 2.3 Step-by-Step Implementation Blueprint

#### Step 2A — Create `apps/daemon/src/execution/app-boot-port.ts` *(new)*
Implement `createProjectAppBootPort({ worktreePath, jobs, projectConfig, timeoutMs = 30_000 }): AppBootPort`:
1. Pick a free loopback TCP port (`net.createServer().listen(0, "127.0.0.1")`).
2. Read `projectConfig` via Task 1's `readProjectConfig(worktreePath)`. If neither `start` nor `dev` exists, fail fast with `{ ok: false, error: "no dev/start script in .ef/project.yaml" }`.
3. If `projectConfig.build` and `projectConfig.start` exist, run `build` first (catches prod SSR/bundling errors!), then spawn `start`; otherwise spawn `dev`.
4. Inject `PORT=<port>`, `HOSTNAME=127.0.0.1`, `CI=1`. On Windows use `.cmd` shims (`pnpm.cmd` / `npm.cmd`) with `shell: true, windowsHide: true`.
5. Register child PID in `self.jobs` (`OsOpenCodeJob`) AND in `stop()` run `taskkill /PID <pid> /T /F` on Windows (`process.kill(-pid, "SIGKILL")` on POSIX) so Next.js/Vite nested children NEVER leak ports or cause `EBUSY` on worktree deletion!
6. Poll `http://127.0.0.1:<port>/` every 250ms until any HTTP response < 500 (up to `timeoutMs`). **Fail immediately** if the child exits early, returning the last 2,000 chars of captured stdout/stderr.

#### Step 2B — Create `apps/daemon/src/execution/playwright-browser-port.ts` *(new)*
Implement `createPlaywrightBrowserPort({ screenshotDir }): UiPlaywrightContractVerifierPort & { dispose(): Promise<void>; screenshots(): readonly AuditScreenshot[] }`:
1. Lazily call `launchChromium()` from `@ef-harness/verifier` once per audit run; reuse browser across routes/viewports, opening a fresh `BrowserContext({ viewport })` per check.
2. If `isMissingChromiumError(err)` -> throw/return structured finding `{ severity: "high", code: "missing_playwright_chromium", detail: "Playwright Chromium is not installed. Run: pnpm exec playwright install chromium" }` — NEVER silently skip!
3. On each `inspect({ url, viewport })`:
   - Attach `page.on("pageerror")`, `page.on("console")` (errors), `page.on("response")` (`status >= 400`).
   - Navigate with `waitUntil: "domcontentloaded"`, then bounded settle (`networkidle` raced with a 4,000ms timer so SSE/polling apps never hang!).
   - Run `page.evaluate(...)` to detect:
     - `brokenImages`: `img` elements with `!img.complete || img.naturalWidth === 0`.
     - `horizontalOverflow`: `document.documentElement.scrollWidth > window.innerWidth + 1`.
     - `axeViolations`: unlabeled `<button>`/`<input>` and `<img>` missing `alt`.
   - Save full-page PNG to `path.join(screenshotDir, `${slug(route)}-${viewport.width}.png`)` and record `{ route, viewport: viewport.width, path, ok }`.
4. Ensure `dispose()` always closes `browser` in a `finally` block.

#### Step 2C — Wire Layer B in `apps/daemon/src/execution/build-coordinator-final-audit.ts` (`:431-485`)
1. When `isUiProjectKind(kind)` is `true`:
   - If `options.finalAuditPorts?.boot` is omitted, auto-create `createProjectAppBootPort(...)` against the clean audit worktree (`slotPath`).
   - If `options.finalAuditPorts?.browser` is omitted, auto-create `createPlaywrightBrowserPort({ screenshotDir: path.join(projectDataDirOf(runtime), "audit-screenshots", runId) })`.
   - Extract all planned routes from architecture `requiredRouteFiles` + feature plans' UI check `entryPoint`s (deduplicated, always including `{ path: "/" }`), NOT just `[{ path: "/" }]`!
2. Run `LiveRouteCrawler.crawl(...)` (which checks both `1440` and `375` viewports) and execute any feature `journey_check`s via `UiInteractionContractVerifier`.
3. Any HTTP >= 400, `pageerror`, `console.error`, broken image, or failed journey becomes a blocking finding in `FinalAuditStore` -> `build-coordinator-loop.ts:474-476` flips `finalPhaseStatus = "failed"`.
4. Add `readonly screenshots?: readonly { readonly route: string; readonly viewport: number; readonly path: string; readonly ok: boolean }[]; readonly routesChecked?: number;` to `FinalAuditSummary` in `build-coordinator.ts:274-296`, and display screenshot paths + status in Task 1's Ready Card.

#### Step 2D — Kill the `src/__checks__` stub loophole
1. In `apps/daemon/src/execution/acceptance-checks.ts:202-212`: remove `return "src/__checks__/..."`. For `kind === "ui_selector"`, return `null` from `deriveStubPath` and route `surface === "browser"` checks to `UiInteractionContractVerifier` (or jsdom/Vitest component tests for unit-only checks).
2. In `apps/daemon/src/prompts/feature-planning.ts:25-31`: clarify that `kind: "ui"` checks must name a real route path (e.g. `"/books"`) + accessible locator (`getByRole(...)`) and NEVER reference `src/__checks__/`.

### 2.4 Required Automated Tests & Mutation Cases (Task 2)
- `apps/daemon/tests/execution/app-boot-port.release.test.ts` (`release`): Real local HTTP fixture server -> verifies readiness polling, early crash fails in < 2s with stderr, and `stop()` kills process & frees port on Windows.
- `apps/daemon/tests/execution/layer-b-browser-audit.release.test.ts` (`release`): Real headless Chromium against 4 local HTTP fixtures: (1) clean multi-route app passes + writes valid `\x89PNG` screenshots; (2) client `ReferenceError` fails build; (3) HTTP 500 or broken `<img src="/404.png">` fails build; (4) `375px` horizontal overflow flagged.
- `apps/daemon/tests/execution/ui-check-no-stub.test.ts` (`fast`): `deriveStubPath` for `surface: "browser"` NEVER returns `src/__checks__/...`.
- **Must pass Section 7 mutations `#8–#12`.**

---

## Task 3 (Person A, After Tasks 1 & 2): Planner Wiring, Spend-Cap UX, Mid-Task Deps, Safety/Crash Fixes & First Real Builds

- **Depends on:** Tasks 1 & 2 (so real builds run with Playwright Layer B verification + Ready Card landing!).
- **Do NOT touch:** `apps/renderer/*`, `apps/daemon/src/swarm/*`, `apps/daemon/src/canvas/*`, `scripts/packaging/*`.

### 3.1 Exact Problems (Zero-Context Summary)
1. **Spend cap cuts off first real build mid-way:** `apps/daemon/src/models/model-gateway.ts:86` sets `DEFAULT_PROJECT_BUDGET_CAP_MICRO_USD = 10_000_000` (`$10`). Handoff 33 puts a medium real build at `~$17`. Nothing warns the user or offers to raise the cap before Start Build.
2. **Placeholder wiring file writer:** `packages/integrator/src/feature-integrator/wiring-task.ts:132-215` generates fake placeholder `src/app.tsx` (`export function App(): string`) and `src/routes.ts` and is never fed real `wiring_needs` from the planner. Shared navigation/layout files aren't excluded from ordinary leaf tasks, so pages/menus can be missed.
3. **Mid-task package additions fail `tsc` (`31-coding-engine-report.md:58`):** New packages added to `package.json` by a task are only installed *after* the feature lands (`build-coordinator-loop.ts:456`), causing the task's own `typeErrors()` check to fail with `TS2307`.
4. **Plan 25 carryover bugs (`26-plan-25-audit-report.md:178`):**
   - `B5`: `packages/planner/src/feature-plan/requirement-groups.ts:33` keeps a module-global `groupsById` map shared across all projects in the same daemon process (`LEAFGROUP-001` collides across projects!).
   - `B9`: `requirement-groups.ts:17-18` caps `MAX_FOCUSED_REQUIREMENTS = 5` and tells the model `"Other requirements of this feature are owned by other tasks"` even when the dropped members belong to *this* task's group!
5. **No-sandbox network gap (`apps/daemon/src/execution/host-sandbox.ts:27-41`):** When Docker/WSL2/Hyper-V isn't available, Tier C (`TierCRestrictedTokenProvider`) has no OS-level outbound internet block, contradicting `architecture.md`.
6. **Two failing crash/reconnect tests on latest commit:**
   - `apps/daemon/tests/durable/durable.release.test.ts:611` (`"kill -9 of harnessd mid-reply, then a restart, gives one complete assistant turn and no duplicates"`).
   - `apps/opencode-plugin/test/commands.release.test.ts:58` (`"recovers when harnessd goes away: the next command relaunches it and reconnects"`).
7. **Zero real-model builds have ever been executed.**

### 3.2 Step-by-Step Implementation Blueprint

#### Step 3A — Pre-Start Cost Estimate vs Cap Warning
1. In `apps/daemon/src/pipeline/pipeline-orchestrator-execute.ts` (around `:865`, `pipeline.plan_preview`): include `estimatedBuildCostUsd`, `spentSoFarUsd`, `projectCapUsd`, and `willExceedCap: spentSoFarUsd + estimatedBuildCostUsd > projectCapUsd`.
2. In `apps/opencode-plugin/src/server/plan-flow.ts` & `progress.ts:46-50`: show `"Estimated build: ~$X.XX (spent $Y.YY / cap $Z.ZZ)"`. If `willExceedCap` is `true`, add a one-click option `"Raise cap to $<recommended> and start build"` calling existing `budget.setCap` RPC (`daemon-server.ts:1560`).

#### Step 3B — Real `wiring_needs` + Replace Placeholder `wiring-task.ts`
1. Extend the feature-planner output schema (`apps/daemon/src/prompts/feature-planning.ts` + `packages/planner/src/`) so tasks can declare `wiring_needs: [{ kind: "route" | "nav" | "export" | "provider", path, symbol }]`, and strip shared registry files (`layout.tsx`, `nav.tsx`, `routes.ts`) from leaf `write_scope`.
2. Replace `renderFiles()` placeholder generation in `packages/integrator/src/feature-integrator/wiring-task.ts:132-215` with a wiring invocation dispatched through `apps/daemon/src/execution/merge-agent.ts` restricted strictly to the declared shared files + export-preservation guard + post-wiring journey check. When `wiring_needs` is empty, make **0** model calls.

#### Step 3C — Refresh packages before `tsc` when a task edits `package.json`
In `apps/daemon/src/execution/build-coordinator-verify.ts`, before calling `typeErrors(...)`: check if `changedFiles` includes any `package.json` and `runtime.stateDb.getMeta(META_PACKAGE_INSTALL) === "allowed"`. If so, refresh the worktree's lockfile/packages in the shared store before running `tsc --noEmit`.

#### Step 3D — Fix Plan 25 Carryovers (`B5` & `B9`)
In `packages/planner/src/feature-plan/requirement-groups.ts`:
- `B5`: Thread an explicit `RequirementGroupRegistry` (or `readonly RequirementGroupRecord[]`) through `FeaturePlanningSession` and remove fallback reads from module-global `groupsById`.
- `B9`: Raise `MAX_FOCUSED_REQUIREMENTS` from `5` to `8`, and when truncated, list the remaining member IDs under `"Also covered by this task (see kb.get for details): ..."` instead of falsely claiming they are owned by other tasks.

#### Step 3E — Sandbox Network Gate + Crash/Reconnect Fixes
1. **Network isolation (`host-sandbox.ts`):** Audit if Tier C can wrap worker commands in a Windows AppContainer without `internetClient` capability (loopback exempted for local relay). If not enforceable on the host, expose `networkBlocked: false` in `sandbox.status`, show a clear warning + require explicit `project.setSandboxOptIn` (`daemon-server.ts:1486`) before first `/build`, and update `architecture.md` so EF never makes an unenforced promise.
2. **Fix the 2 failing crash/reconnect tests:**
   - Run `pnpm exec vitest run --project release apps/daemon/tests/durable/durable.release.test.ts -t "kill -9"` and `pnpm exec vitest run --project release apps/opencode-plugin/test/commands.release.test.ts -t "goes away"`.
   - Focus on stale `harnessd.ready.json` / `harnessd-spawn.lock` left after Windows `TerminateProcess`, PID liveness checks in `apps/opencode-plugin/src/server/harnessd/supervisor.ts`, and `discovery_turn` claim replay in `apps/daemon/src/durable/`.
   - Prove both pass **5/5 consecutive runs**.

#### Step 3F — Execute Two Real-Model Builds & Lock In Regressions
1. **Real Build #1 (Small, 1–2 features, ~$2–$4, cap `$8`):** e.g. "Reading List" (add/list/toggle books, 1 page + API/storage). Settings: `agents=1`, L1/L2 thinking `low`. Verify: planning completes, tasks build, Task 2 Playwright Layer B captures real PNGs and passes, Task 1 Ready Card lands onto `main` and boots Preview.
2. **Real Build #2 (Medium, 3–4 features, ~$12–$18, cap `$25`):** Multi-page app with shared nav + 2 interacting entities (exercises merge agent, `wiring_needs`, multi-route Playwright audit). Log Plan 25 `A7` metrics (`repairs`, `modelCalls`, `R0/R1/R2` counts per feature).
3. **For every snag hit during Real Builds #1 and #2:** fix the bug AND add a fake-model regression test + a break-on-purpose mutation case!

### 3.3 Required Automated Tests & Mutation Cases (Task 3)
- `apps/daemon/tests/execution/plan-cost-cap-preview.system.test.ts` (`system`): `$10` cap vs `$17` estimate sets `willExceedCap: true`; `budget.setCap` clears it.
- `apps/daemon/tests/execution/wiring-agent.release.test.ts` (`release`): Two features declare `wiring_needs` -> both pages appear in nav; resolver dropping Feature 1 is rejected; empty `wiring_needs` makes 0 model calls.
- `apps/daemon/tests/execution/new-dependency-mid-task.release.test.ts` (`release`): Task adds a package + imports it -> passes `tsc --noEmit` without `TS2307`.
- `apps/daemon/tests/pipeline/leaf-group-isolation.test.ts` (`fast`): Two projects with identical `LEAFGROUP-001` IDs do not collide.
- `apps/daemon/tests/execution/sandbox-network-guard.release.test.ts` (`release`): Verifies either kernel network block OR explicit opt-in refusal when `networkBlocked === false`.
- `apps/daemon/tests/durable/durable.release.test.ts` (`release`, `"kill -9"`) and `apps/opencode-plugin/test/commands.release.test.ts` (`release`, `"goes away"`): 5/5 green.
- **Must pass Section 7 mutations `#13–#16`, `#18–#19`.**

---

# TRACK B — PERSON B (3 INDEPENDENT Tasks: 4, 5, 6 — ZERO Dependency on Track A)

> Person B can execute **Task 4, Task 5, and Task 6 in ANY order** without waiting for Person A. Each task has its own test fixtures/simulators and does not rely on Task 1, 2, or 3.

---

## Task 4 (Person B — Independent): Reef / Swarm / Office / Board Full Sync + Live Architecture & Planning Phases

- **Depends on:** Nothing in Track A, Task 5, or Task 6.
- **Do NOT touch:** `apps/renderer/src/canvas/*`, `apps/renderer/src/app/live-surfaces.ts` (Canvas lines), `apps/renderer/src/app/surfaces.ts:268`, `packages/integrator/*`, `scripts/packaging/*`.

### 4.1 Exact Problems Confirmed in Code & Live Screenshot (Zero-Context Summary)
The user wants the live worker UI (**the Reef**, plus **Swarm**, **Office**, **Board**) to work seamlessly across **Discovery, Spec, Research, Architecture, Planning, AND Coding** — not just Coding — and to stay 100% synced with the backend. Today:

#### A. Why Reef Is Broken / Absent During Architecture & Planning
1. **Never auto-opens:** `apps/opencode-plugin/src/server/canvas-auto-open.ts:30-44` only opens `"canvas"` when `architecture` completes. Nothing auto-opens `"swarm"` (Reef) when `spec_expansion`, `research`, `architecture`, `planning`, or `coding` starts; users must manually type `/reef` (`commands.ts:198`).
2. **Parallel Architecture & Planning calls collide on ONE octopus:** `apps/daemon/src/swarm/bus-mapper.ts:379-418` (`mapThinkingStarted`/`mapThinkingCompleted`) keys all pre-coding model calls by `stageWorkerId(stage)` (`"stage:planning"`, `"stage:architecture"`, `"stage:research"`), ignoring `callId`, `role`, and `feature` that ALREADY exist on `LiveThinkingStarted` (`apps/daemon/src/diagnostics/live-activity.ts:31-41`)! When 4 feature planners + 4 oracle authors run in parallel, they overwrite each other, and the moment the *first* call completes, `mapThinkingCompleted` marks `"stage:planning"` as `"done"`!
3. **Hardcoded `0 of 1` progress:** `bus-mapper.ts:592-603` (`threadInfo`) hardcodes `done: 0, total: 1` for every phase except `build`.
4. **Pre-coding stages throw away `this.onActivity`:** Literally `void this.onActivity;` in `architecture-stage.ts:238`, `research-stage.ts:456`, and `spec-expansion-stage.ts:236`; and `bus-mapper.ts:93-136` completely ignores `pipeline.activity` and `pipeline.plan_preview`.
5. **Old stage workers never exit:** `worker.removed` is only emitted on `build.completed`/`paused`/`stopped`, never on `phase.completed`.

#### B. Backend <-> Plugin <-> Renderer Desyncs
1. **16 `feat/coding-engine` bus events ignored (`bus-mapper.ts:93-136`):** `build.phase0`, `build.project_prepared`, `build.install_needs_permission`, `build.install_failed`, `build.merge_started`, `build.merge_resolved`, `build.merge_rejected`, `build.typecheck_failed`, `build.feature_landed`, `build.feature_refused`, `build.permission_requested`, `build.permission_decided`, `build.task_red_before_green`, `build.task_audit`, `build.check_executed`, `build.runtime_degraded` all fall into `default: return []`.
2. **Merge agent tool calls silently dropped:** `merge-agent.ts:283` calls `onToolCall` -> `mapToolCall` (`bus-mapper.ts:140`), which returns `[]` because no merge worker was ever spawned!
3. **Blocked builders show wrong model (`"gpt-4o"`):** `build-coordinator-loop.ts:221` calls `plannedWorkerModel(blockedKeyInfo, task, 1)` (`build-swarm-signals.ts:6,14-23`), ignoring `self.crew` / Workers role model / subscription model.
4. **Cross-project event contamination:** `SwarmHub.observeBus` (`swarm-hub.ts:129-133`) routes every event to `this.options.resolveProject()` (foreground project) instead of `item.payload.projectId`.
5. **`Office` and `Board` are wired to dead NO-OP / IDLE stubs (`apps/renderer/src/app/surfaces.ts:160,173-216`):** `boardInspector = { open() {} }`, `boardActions = { perform() {} }`, `boardHealth = { signalsFor: () => [] }`, `office` uses `IdlePixiTicker` + `StillMedia`, hardcoded `shell.openInspector({ kind: "worker", id: "m1-worker" })`, frozen `BoardHealthSignalEngine({ liveClock: false })`, unsubscribed `CalmInboxPanel`.

#### C. 10 Visual / UI Bugs Observed in the Live Reef Screenshot
| # | Screenshot Defect | Exact Root Cause |
|---|---|---|
| V1 | Handles read `@@t-006`, `@@t-005` | `swarm-identity.ts:50` prepends `@` AND renderer prepends a second `@` in `WorkerChip.ts:15,17`, `GraphTab.ts:51-52`, `OverviewCards.ts:65`, `BoardTab.ts:59`, `SceneDirector.ts:103`! |
| V2 | Every task row titled `"Build"` | `selectors.ts:141-143` returns `threadTitle(...)` (`"Build"`) because `WorkerInfo` has no `taskTitle`! |
| V3 | Done rows say `"merged f5bbbbbbbbbb"` | `bus-mapper.ts:326` formats summary from commit SHA because `build.task_accepted` lacks `title`/`filesChangedCount`. |
| V4 | All 6 finished octopuses scream `TEST VERIFICATION PASSED` forever | `SceneDirector.ts:116-119, 540-548`: `doneBubble` is ephemeral and expires back to stale `lastAction` (`Test verification passed` from `bus-mapper.ts:313`)! |
| V5 | GOAL card prints the exact same text twice | `swarm-hub.ts:180` sets both `title` and `summary` to `purpose`; `OverviewCards.ts:18-19` renders both unconditionally. |
| V6 | Tab bar overflows horizontally (`Cor`) & stepper clips `Architect...` | `.swarm-tabs` padding/gap too wide for `320px–380px` panel width (`SwarmPanel.ts`, `swarm.css`). |
| V7 | Graph tab piles every builder onto one cluster | `bus-mapper.ts:242,299` assigns every builder to one `"phase:build"` thread instead of per-feature threads (`feature:${featureId}`). |
| V8 | Stage is tiny with giant dark margins | `scale.ts:38-58` (`computeStageFit`) only allows whole-number integer zoom (`1x`, `2x`), wasting >70% of a side panel. |
| V9 | Placeholder art (giant pink disc / blue bottle) | `apps/renderer/src/swarm/reef/atlas/*.ts` (spec §13 decision 5). |
| V10 | Only opens via `/reef` | No auto-open and no header toggle pill in `apps/opencode-plugin/src/gui/index.tsx`. |

### 4.2 Step-by-Step Implementation Blueprint

1. **Extend `packages/shared-contracts/src/swarm-events.ts`** (then run `pnpm exec tsc -b`):
   - Add optional `readonly taskTitle?: string;` to `WorkerInfo` (`:52-60`) and its Zod schema.
   - Add optional `readonly title?: string;` to `task.completed` (`:97`) and its Zod schema.
2. **Upgrade Pre-Coding & Coding Mapping in `apps/daemon/src/swarm/`:**
   - `swarm-identity.ts:50`: return raw `slug` WITHOUT leading `@` (and add `formatHandle(h) => "@" + h.replace(/^@+/, "")` in renderer so old persisted rows with `@` also render cleanly with one `@`!).
   - `swarm-hub.ts:129-137`: accept `projectId` from `BusItem.payload.projectId` and resolve that project's runtime instead of blindly using foreground project.
   - `swarm-hub.ts:175-183`: set `goal.title = projectName` and `goal.summary = purpose` (empty if same as title).
   - `bus-mapper.ts`:
     - Key pre-coding workers by `stageWorkerId(stage, role, feature)` (e.g. `plan:feature:F-Auth`, `plan:oracle:F-Auth`, `arch:system`, `research:<topic>`); track `activeCallsByWorker: Map<string, Set<string>>` in `SwarmRunState` so a worker only marks `"done"` when its *last* active `callId` finishes.
     - Emit real `done / total` thread counts during Architecture & Planning (`pipeline.activity`, `pipeline.plan_preview`, per-feature planning progress).
     - On `phase.completed`, emit `worker.removed` for that phase's stage workers so benches clear cleanly between Architecture -> Planning -> Coding.
     - Assign builders to per-feature threads (`feature:${featureId}`, `title: featureTitle`) instead of one `"phase:build"` thread.
     - Map all 16 coding-engine events (spawn `merge:${featureId}` on `build.merge_started` so `merge-agent.ts` `onToolCall` works; emit `question.pending` + `waiting.on: "user"` on `build.install_needs_permission` / `build.permission_requested`; post errors on `build.typecheck_failed` / `build.feature_refused`; report `"N files · checks passed"` instead of `"merged <sha>"` on `build.task_accepted`).
   - `build-swarm-signals.ts:14-23`: pass `self.crew` + `workerRoleModel(self)` into `plannedWorkerModel` so blocked builders show the real model (not `"gpt-4o"`).
   - `architecture-stage.ts:238`, `research-stage.ts:456`, `spec-expansion-stage.ts:236`: remove `void this.onActivity;` and emit `artifact.file_created` so the Context bottle fills in real time.
   - `build-coordinator-task.ts:299, 803`: include `featureId`, `featureTitle`, `title`, and `filesChangedCount` in `build.task_brief` / `build.task_accepted`.
3. **Auto-Open Reef & Add Header Pill (`apps/opencode-plugin/src/`):**
   - Extend `canvas-auto-open.ts` + `live-wiring.ts`: auto-open `"swarm"` once per work item on live `pipeline.stage` (`status: "started"`) for `spec_expansion`, `research`, `architecture`, `planning`, or `coding` (unless user explicitly closed it this run; ignore `catchingUp: true`). Keep Canvas auto-opening on `architecture` `complete`.
   - In `apps/opencode-plugin/src/gui/index.tsx`: add a compact clickable **Reef** status pill in `session.header` (e.g. `3 working · Plan` / `4 working · Build`) that focuses/opens `"swarm"`.
4. **Fix Reef Renderer & Wire Real Office/Board (`apps/renderer/src/`):**
   - `SceneDirector.ts:116-119, 540-548`: when `actor.truth.status === "done"`, clear `actor.bubble = null` after `doneBubble` expires — **NEVER revert to stale `lastAction`!**
   - `selectors.ts:141-143`: return `worker.taskTitle ?? threadTitle(model, worker.threadId) ?? ROLE_LABEL[worker.role]`.
   - `OverviewCards.ts:18-19`: hide summary `<p>` when `summary === "" || summary === title`.
   - `WorkerChip.ts`, `GraphTab.ts`, `OverviewCards.ts`, `BoardTab.ts`, `SceneDirector.ts`: use single `formatHandle()` helper (zero `@@`).
   - `swarm.css`: fit all 5 tabs (`Overview | Board | Members | Graph | Context`) cleanly at `320px` min-width with zero horizontal scrollbar; abbreviate `Architecture` -> `Arch` on narrow widths.
   - `scale.ts:38-58`: allow `0.5` step or DPR-aware crisp CSS fill scaling (`image-rendering: pixelated`) so the stage fills >= 75% of the side panel.
   - `surfaces.ts:160, 173-216` (**ONLY Office/Board lines — leave `:268` Canvas slot for Task 5!**): replace no-op `boardActions` (wire `build.holdTask`/`resumeTask`/`retryTask`/`pauseAll`/`stop` RPCs), `boardInspector` (select real worker, remove hardcoded `"m1-worker"`), `boardHealth` (`liveClock: true`), `OfficeView` (`requestAnimationFrame` ticker + real `matchMedia`), and subscribe `CalmInboxPanel` to live inbox events.
   - Upgrade placeholder Reef sprites in `apps/renderer/src/swarm/reef/atlas/*.ts`.

### 4.3 Required Automated Tests & Mutation Cases (Task 4)
- `apps/daemon/tests/swarm/pre-coding-phases.test.ts` (`fast`): Multi-feature parallel `LiveThinkingStarted`/`Completed` across Discovery -> Spec -> Research -> Architecture -> Planning -> Coding -> asserts distinct workers per feature/role, accurate `done/total`, no premature `"done"` while sibling `callId` is active, clean `worker.removed` on phase end.
- `apps/daemon/tests/swarm/coding-engine-sync.test.ts` (`fast`): Feeds all 16 coding-engine events + merge-agent tool calls + custom crew model on blocked task + 2 projects -> asserts merge worker spawns & logs actions, `install_needs_permission` sets `waiting.on: "user"`, no `"gpt-4o"` fallback, zero cross-project bleed.
- `apps/opencode-plugin/test/reef-auto-open.test.ts` (`fast`): Auto-opens `"swarm"` on `architecture`/`planning`/`coding` start; opens `"canvas"` on `architecture` complete; ignores `catchingUp: true`.
- `apps/renderer/tests/swarm/reef-ui-contracts.system.test.ts` (`system`, Playwright): Asserts zero `@@` in DOM, zero `"Build"` task titles, zero `/^merged [0-9a-f]{8}/` summaries, non-duplicate Goal card, `.swarm-tabs` `scrollWidth <= clientWidth` at `320px` & `380px`, done worker clears bubble after `EPHEMERAL_BUBBLE_MS`, Graph Hive >= 2 cluster centroids for 2 features, stage fills >= 70% width.
- `apps/renderer/tests/cockpit/office-board-live-wiring.system.test.ts` (`system`): Board **Hold**/**Retry** dispatches real RPC; clicking worker selects that ID (not `"m1-worker"`); Office ticker advances.
- **Must pass Section 7 mutations `#20–#27`.**

---

## Task 5 (Person B — Independent): Architecture Canvas & `.mmd` Pipeline Overhaul (Roadmap-Style Interactive DAG)

- **Depends on:** Nothing in Track A, Task 4, or Task 6.
- **Do NOT touch:** `apps/renderer/src/swarm/*`, `apps/renderer/src/app/surfaces.ts:160-216` (Office/Board), `apps/daemon/src/execution/*`, `scripts/packaging/*`.

### 5.1 Target Visual Aesthetic (NeetCode Roadmap Reference Screenshot)
- **Full-bleed matte dark charcoal background (`#141519`)** with a crisp, subtle fine dot grid (`BackgroundVariant.Dots`, `gap={22}`, `size={1.4}`, `color="#2c303a"`).
- **Clean top-to-bottom hierarchical DAG (`elk.direction: "DOWN"`, `NETWORK_SIMPLEX` centered symmetry)** with generous spacing so edges breathe.
- **Smooth cubic Bézier edges** (`type: "default"`, soft slate `#565c6b` stroke, `#7c86ff` highlight on hover/focus) connecting bottom-center of parent to top-center of child.
- **Rounded pill/card nodes (`borderRadius: 10px`)** with centered crisp sans-serif text (NO ugly Unicode glyphs `◼`/`▸`/`◎`), semantic fills (muted emerald `#1f6a52` for done/verified, slate-indigo `#3c4478` for planned/in-progress, amber `#6b4c1d` for needs-decision, crimson `#752528` for conflict/failed), and a **4px horizontal progress bar inset along the bottom edge of every card**.
- **Ultra-minimal floating chrome (ZERO top wall of buttons!):**
  - **Bottom-left:** compact vertical floating pill with `+`, `-`, and `Fit`.
  - **Top-left:** subtle segmented pill (`Map | Diagrams`).
  - **Top-right:** compact Search (`⌘K`) + Filter popover icon (Status, Layer, Level, Auto-arrange, Minimap — all actually wired!).
  - **Right slide-over Inspector** (opens only when a node is clicked, with `"Ask EF about this node"` wired to composer targeting).

### 5.2 All 10 Verified Root Causes in Current Code (Zero-Context Forensics)
1. **Default `zoom = 1.0` wipes out ALL architecture & diagram nodes on open!** `daemon-architecture-repo.ts:275` calls `setSemanticZoomPill(1)`, then `graph-projection.ts:28` immediately runs `applyViewportZoom(1.0)`. `types.ts:1-5` maps `0.85..1.35` -> **Level 3**, and `semantic-zoom.ts:61-68` filters Level 3 to ONLY `decision/requirement/rule/spec_item/conflict` — **dropping every `arch_node`, diagram, `feature`, `entity`, and `contract`!**
2. **Dual render + 16 dead unstyled buttons at the top:** `surfaces.ts:268` injects `canvasSlot.render()` (`renderToStaticMarkup(renderCanvasSurface(...))` in `daemon-architecture-repo.ts:303`), dumping `<input>` + **16 bare `<button>` tags with ZERO `onClick` handlers** (`canvas-surface.ts:41-78`) + a dead static list, AND THEN `live-surfaces.ts:150-172` mounts a *second* live React Flow inside a tiny hardcoded `height: "420px"` div below!
3. **`@xyflow/react/dist/style.css` is NEVER imported anywhere** in `apps/renderer/src/`.
4. **`FlowCanvasNode` (`react-flow-canvas-view.ts:67-85`, `canvas-node-component.ts`) renders ZERO `<Handle>` components** — so `@xyflow/react` v13 cannot anchor edges to nodes!
5. **Hardcoded `theme: "light"` + bare `<Background />` (`react-flow-canvas-view.ts:84,140`).**
6. **Broken manual `cullNodesToViewport` (`react-flow-canvas-view.ts:17,39-52`):** manually culls against a frozen `{ x: 0, y: 0, zoom: 1 }` viewport (because `live-surfaces.ts:157` never wires `onMoveEnd`), making nodes vanish on pan even though `onlyRenderVisibleElements: true` is already enabled!
7. **ELK never runs on live revisions & points `RIGHT` + `ORTHOGONAL`:** `daemon-architecture-repo.ts:262-292` never calls `canvas.refreshLayout()`, leaving nodes in naive column stacks (`80 + col * 280, 80 + rowIdx * 120` from `daemon/canvas/session.ts:243-244`), and `react-flow-config.ts:3` sets `fitView: false`.
8. **Canvas ignores `.harness/views/*.mmd`, `diagrams/*.mmd`, and feature `sequenceMermaid`/`stateMermaid`:** `graph-projection.ts:120` ONLY checks `arch_role === "diagram"`.
9. **Broken `.mmd` generator & sanitizer:** `views-export/mermaid.ts:10,23` generates ugly `flowchart LR` with raw `ARCH-001` IDs jammed into labels; `mermaid-syntax.ts:35-83` (`quoteFlowchartLabels`) skips `subgraph` titles, doubled shapes (`[[`, `((`, `{{`), `sequenceDiagram`, `stateDiagram-v2`, and `erDiagram` -> Mermaid v12 fails and drops to raw `<pre>` text.
10. **`MermaidView.tsx:38` permanently caches a failed `mermaid-runtime.js` load** for the page's lifetime, and renders diagrams unnavigably below the 420px canvas box.

### 5.3 Step-by-Step Implementation Blueprint

1. **Fix `.mmd` generation & unified discovery (Backend & Planner):**
   - `packages/planner/src/views-export/mermaid.ts`: switch `flowchart LR` -> `flowchart TD`; render clean human titles (no raw `ARCH-001` prefix); humanize edge labels; group into valid `subgraph <safeId>["<Title>"]`; escape all special chars (`"`, `<`, `>`, `(`, `)`, `[`, `]`, `{`, `}`, `;`, `:`, `|`).
   - `packages/planner/src/system-arch/mermaid-syntax.ts`: upgrade `quoteFlowchartLabels` -> `normalizeMermaidSource(source)` covering `flowchart`/`graph` (including `subgraph`, doubled shapes, numeric IDs), `sequenceDiagram`, `stateDiagram-v2`, and `erDiagram`; validate via `verifyMermaidSyntax` before saving.
   - `apps/daemon/src/canvas/session.ts`: add `diagrams: readonly CanvasDiagramArtifact[]` (`{ id, title, kind, source, sourcePath, featureId, parseOk, parseError }`) to `ArchitectureCanvasRevision`, collecting from ALL 4 sources: (1) `arch_role === "diagram"`, (2) feature `sequenceMermaid`/`stateMermaid`, (3) `.harness/views/**/*.mmd`, (4) workspace `diagrams/*.mmd`.
   - Rebuild packages: `pnpm exec tsc -b --pretty false`.
2. **Fix the Level-3 wipeout & ELK layout (`apps/renderer/src/canvas/graph/`):**
   - `graph-projection.ts:28` + `semantic-zoom.ts`: **STOP** letting `viewport.zoom === 1.0` overwrite explicit `level = 1`! Default to showing the full Overview/Architecture & Feature Roadmap (`arch_node`, `feature`, `entity`, `integration`, `scope`) at `zoom = 1.0`. Only change semantic level when the user explicitly selects a level in the Filter popover.
   - `elk-layout-math.ts:36-42`: switch to `"elk.direction": "DOWN"`, `"elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX"`, `"elk.layered.crossingMinimization.strategy": "LAYER_SWEEP"`, `"org.eclipse.elk.layered.spacing.nodeNodeBetweenLayers": "72"`, `"org.eclipse.elk.spacing.nodeNode": "36"`.
   - `daemon-architecture-repo.ts:262-295`: call `void canvas.refreshLayout()` whenever `revisionId` changes so ELK lays out every unpinned node cleanly.
3. **Eliminate dual render & rebuild React Flow Canvas (`apps/renderer/src/`):**
   - `apps/renderer/src/app/surfaces.ts:268`: **DELETE `${canvasSlot.render()}`**! Emit ONLY `<div data-preserve-slot="canvas-flow" data-canvas-mount="react-flow" style="width:100%;height:100%"></div>`.
   - Create `apps/renderer/src/canvas/canvas.css` importing `@xyflow/react/dist/style.css` + dark `#141519` dot-grid styling, floating zoom pill styles, card elevation, hover edge transitions, and slide-over inspector styles. (Verify `pnpm --filter @ef-harness/renderer build` bundles it into `dist/app/app.css` cleanly.)
   - `apps/renderer/src/canvas/graph/canvas-node-component.ts` & `visual-grammar.ts`:
     - Render `<Handle type="target" position={Position.Top} style={{ opacity: 0 }} />` and `<Handle type="source" position={Position.Bottom} style={{ opacity: 0 }} />` on every node!
     - Redesign node card to rounded pill/card (`borderRadius: 10`, clean centered label, semantic emerald/indigo/amber/crimson fills, bottom inner 4px progress bar driven by live `doneTasks / totalTasks` from `board` projection!).
   - `apps/renderer/src/canvas/graph/react-flow-canvas-view.ts`:
     - Remove `cullNodesToViewport` (React Flow's `onlyRenderVisibleElements: true` already handles culling cleanly).
     - Pass real `theme` (never hardcoded `"light"`).
     - Render `<Background variant={BackgroundVariant.Dots} gap={22} size={1.4} color={theme === "dark" ? "#2c303a" : "#cbd5e1"} bgColor={theme === "dark" ? "#141519" : "#f8fafc"} />`.
     - Use smooth cubic Bézier edges (`type: "default"`, `#565c6b` default stroke, `#7c86ff` on focus/hover).
     - Enable `fitView` (`fitViewOptions={{ padding: 0.16, maxZoom: 1.15 }}`) on revision load + add the compact **bottom-left floating `+` / `-` / `Fit` pill** (using `useReactFlow()`).
   - `apps/renderer/src/canvas/graph/canvas-surface.ts` & `apps/renderer/src/app/live-surfaces.ts:120-173`:
     - Mount ONE full-height (`100%`, NOT `420px`) `<ArchitectureCanvasApp />` with top-left `Map | Diagrams` pill, top-right collapsible Search & Filter popover (all controls wired to live state!), and right slide-over Node Inspector wired to `EMBED_CHANNELS.selectTarget`.
4. **Build `.mmd` Flowchart -> Interactive Graph Bridge & Fix `MermaidView`:**
   - Create `apps/renderer/src/canvas/mmd-to-graph.ts`: deterministic parser turning Mermaid `flowchart`/`graph` syntax (nodes, quoted/unquoted labels, edges, edge labels, subgraphs) into React Flow nodes/edges laid out by ELK `DOWN` — so even raw `.mmd` flowcharts render with the exact same NeetCode-style interactive cards and curves!
   - Update `apps/renderer/src/canvas/MermaidView.tsx`: reset `runtimePromise = null` on load error (so transient errors recover on retry), configure dark theme variables matching `#141519` / `#3c4478` / `#1f6a52`, and wrap non-flowchart diagrams (`sequenceDiagram`, `stateDiagram-v2`, `erDiagram`) in a pan/zoom container with diagram picker.

### 5.4 Required Automated Tests & Mutation Cases (Task 5)
- `packages/planner/tests/system-arch/mermaid-normalize.test.ts` (`fast`): Tricky LLM Mermaid (parens, colons, quotes, subgraphs, numeric IDs, sequence, state, ER) -> 100% valid parse + clean `flowchart TD` export labels.
- `apps/renderer/tests/canvas/mmd-to-graph.test.ts` (`fast`): Parses `.harness/views/architecture/overview.mmd`, `flowchart TD`/`LR`, subgraphs -> zero dropped nodes/edges + non-overlapping ELK `DOWN` (`y(child) > y(parent)`).
- `apps/renderer/tests/canvas/canvas-zoom-level-default.test.ts` (`fast`): Opening `createDaemonCanvasSlot` at default `zoom = 1.0` returns ALL `arch_node` and `feature` nodes (zero Level 3 wipeout!) and runs ELK layout.
- `apps/renderer/tests/canvas/canvas-ui-visual.system.test.ts` (`system`, Playwright): Asserts (1) `@xyflow/react` CSS loaded & `#141519` dark dot-grid bg, (2) single `.react-flow` root with ZERO dead top `<button>` wall, (3) `<Handle>` anchors present AND `.react-flow__edge-path` `<path d="M...C...">` curves have non-zero bounding boxes, (4) node progress bars reflect `done/total` and flip to emerald at `100%`, (5) bottom-left `+`/`-`/`Fit` controls work without nodes disappearing, (6) `Diagrams` mode renders SVGs (zero `<pre class="mermaid-fallback">`) across `context`, `data_flow`, `sequence`, and `state` `.mmd` sources, (7) zero overlapping node bounding boxes.
- **Must pass Section 7 mutations `#28–#35`.**

---

## Task 6 (Person B — Independent): Clean-PC Windows Installer, Bundled Toolchain, DPAPI `VaultSvc` Fix & Launch Docs

- **Depends on:** Nothing in Track A, Task 4, or Task 5! *(Only re-run `bun scripts/packaging/build-win-installer.ts` once at the very end after Track A + Track B merge to cut the final `.exe`.)*
- **Do NOT touch:** `apps/renderer/*`, `apps/daemon/src/execution/*`, `apps/daemon/src/swarm/*`, `apps/daemon/src/canvas/*`, `packages/integrator/*`.

### 6.1 Exact Problems Confirmed in Code (Zero-Context Summary)
1. **Stale installer:** `dist/win-installer/EF-Harness-Setup.exe` is from `2026-12-09` (before coding engine + launch fixes).
2. **Bundled MinGit / pnpm not on `PATH` (~61 bare `git` spawns):** `apps/daemon` and `packages/` call `spawnSync("git", ...)` and `project-setup.ts:132` spawns `pnpm.cmd`/`npm.cmd` from `PATH`. The installer bundles MinGit under `resources/bin/`, but **nothing puts it on `PATH`**, so a clean Windows PC without Git/pnpm preinstalled fails immediately.
3. **`VaultSvc` (Windows Credential Manager) breaks saved API keys on reboot/clean PCs (`packages/governor/src/vault/dpapi-store.ts:169-245`):**
   - Look at `dpapi-store.ts:169-194`! The existing DPAPI file-overflow store (`CryptProtectData` -> owner-only NTFS file `$overflow`, which does **NOT** need `VaultSvc` or Admin rights!) ALREADY EXISTS — **but `Test-StoreFull` (`:169-174`) ONLY catches `NativeErrorCode -eq 8` (store full)!**
   - When `VaultSvc` is stopped, `CredWrite`/`CredRead`/`CredDelete` throw Win32 error codes `1058`/`1062` (`SERVICE_NOT_ACTIVE`), `1312` (`NO_SUCH_LOGON_SESSION`), or `1722`/`1753` (`RPC_S_SERVER_UNAVAILABLE`), which `dpapi-store.ts:183,215,242` rethrows instead of falling back to `$overflow`!
4. **Unsigned PE binaries & unwired Azure/PFX signing:** `scripts/packaging/build-win-installer.ts:146-153` explicitly throws if `AZURE_TRUSTED_SIGNING_ACCOUNT` or `WINDOWS_SIGNING_CERTIFICATE_FILE` is set because `scripts/packaging/lib/signing.mjs` only supports `EF_CODE_SIGNING_CERT_THUMBPRINT`.
5. **No first-run preflight check RPC or clean-PATH install verification.**
6. **Stale docs & missing `LICENSE`:** `README.md:5` still says `**Status:** design phase. No code yet.`, there is no root `LICENSE`, and no user quickstart guide.

### 6.2 Step-by-Step Implementation Blueprint

#### Step 6A — Prepend Bundled MinGit + Node/pnpm to `PATH` at Daemon Startup
1. Create `apps/daemon/src/bootstrap/bundled-tools.ts`:
   - Inspect `process.env.EF_HARNESS_RESOURCES_DIR`, `process.resourcesPath`, and `<daemonDir>/..` for bundled `bin/mingit/cmd/git.exe` (and `bin/mingit/usr/bin`), bundled `node.exe`, and bundled `pnpm.cmd` / `corepack` shim.
   - Export `prependBundledToolsToPath(env = process.env): { gitPath: string | null; pnpmPath: string | null; addedDirs: string[] }`.
   - Call it at the very top of `daemon-server.ts` startup (before any worker, verifier, or `spawnSync("git", ...)` runs) — fixes all ~61 bare `git` spawns AND `project-setup.ts` in one clean place!
2. Verify `scripts/packaging/build-win-installer.ts` bundles MinGit + pnpm shim inside `resources/bin/` and lists them in `integrity-manifest.json`.

#### Step 6B — Fix `VaultSvc`-Stopped Fallback in `packages/governor/src/vault/dpapi-store.ts` (Surgical 20-Line Fix!)
1. In `packages/governor/src/vault/dpapi-store.ts:169-174`, replace `Test-StoreFull` with `Test-CredManagerUnavailable`:
   ```powershell
   function Test-CredManagerUnavailable($errorRecord) {
     $inner = $errorRecord.Exception
     if ($null -eq $inner) { return $false }
     while ($inner.InnerException) { $inner = $inner.InnerException }
     # 8=NOT_ENOUGH_MEMORY/FULL, 1058=SERVICE_DISABLED, 1062=SERVICE_NOT_ACTIVE, 1312=NO_SUCH_LOGON_SESSION, 1722=RPC_UNAVAILABLE, 1753=EPT_NOT_AVAILABLE
     return ($inner -is [ComponentModel.Win32Exception] -and @(8, 1058, 1062, 1312, 1722, 1753) -contains $inner.NativeErrorCode)
   }
   ```
2. In `Save-DpapiCipher` (`:183, 192`): use `Test-CredManagerUnavailable`. When unavailable, write DPAPI ciphertext to `$overflow` (already protected by `CryptProtectData` + owner-only NTFS ACL!) and succeed cleanly without failing on `Write-FilePointer`.
3. In `'get'` (`:215`): wrap `$blob = [EfVaultNative]::ReadCred($target)` in `try { ... } catch { if (-not (Test-CredManagerUnavailable $_)) { throw }; $blob = $null }` so it seamlessly falls through to `$overflow` on line `:218`!
4. In `'del'` (`:237-242`): wrap `ReadCred` & `DeleteCred` in the same `try/catch` so `Remove-Overflow $overflow` still runs cleanly.
5. Rebuild packages: `pnpm exec tsc -b --pretty false` and verify existing `packages/governor/tests/vault/dpapi-file-fallback.system.test.ts` passes!

#### Step 6C — Add First-Run Preflight RPC (`apps/daemon/src/rpc/preflight-rpc.ts` *new*)
- Handle `system.preflight` via `handlePreflightMethod` (2-line hook in `daemon-server.ts:1460`): checks (1) `git --version` (bundled vs host), (2) `node`/`pnpm`, (3) Playwright Chromium binary presence, (4) vault round-trip write/read (passes even with `VaultSvc` stopped!), (5) sandbox tier verdict, (6) connected model status. Returns plain-English `checks: [{ id, ok, detail, fix }]`.

#### Step 6D — Signing & Stripped-`PATH` Clean-PC Install Verifier
1. In `scripts/packaging/lib/signing.mjs`: wire `WINDOWS_SIGNING_CERTIFICATE_FILE` (+ `WINDOWS_SIGNING_CERTIFICATE_PASSWORD` via `signtool /f /p`) and `AZURE_TRUSTED_SIGNING_ACCOUNT` (via `TrustedSigning` / `signtool /dlib`) alongside existing `EF_CODE_SIGNING_CERT_THUMBPRINT`, and remove the guard error in `build-win-installer.ts:149-153`.
2. In `scripts/packaging/verify-win-install.ps1`: add a **stripped-`PATH` clean-PC check** that launches the installed `harnessd` with `$env:PATH = "C:\Windows\System32;C:\Windows"` (ZERO host git/node/pnpm!), calls `system.preflight`, asserts `git` & `pnpm` resolve from the install dir and `vault` passes, verifies Authenticode signature for `--release`, and verifies `/S` uninstall leaves zero running processes.

#### Step 6E — Public Launch Docs & License
1. Rewrite `README.md`: replace `"Status: design phase. No code yet."` with accurate product overview, Windows install instructions, screenshot/architecture links, and developer build commands.
2. Add root `LICENSE` file *(confirm license choice with owner: MIT / Apache-2.0 / proprietary)*.
3. Write `docs/QUICKSTART.md`: concise 1-page guide (Install -> Connect subscription or API key -> Start first project -> Watch Reef & Canvas -> `/build` -> **Put it in my folder** & **Run it** -> `/ship`).

### 6.3 Required Automated Tests & Mutation Cases (Task 6)
- `apps/daemon/tests/bootstrap/bundled-path-resolution.system.test.ts` (`system`): Spawns child with `PATH=C:\Windows\System32;C:\Windows` + mock `EF_HARNESS_RESOURCES_DIR` -> `prependBundledToolsToPath` resolves bundled `git` & `pnpm`, and `system.preflight` returns green.
- `packages/governor/tests/vault/dpapi-file-fallback.system.test.ts` (`system`): Extend to simulate Win32 error `1062` (`VaultSvc` stopped) on `CredWrite`/`CredRead`/`CredDelete` -> verifies DPAPI `$overflow` file round-trips across restart and rejects tampered bytes.
- `scripts/packaging/verify-win-install.ps1`: Silent install -> stripped-PATH preflight -> clean uninstall.
- **Must pass Section 7 mutations `#36–#37`.**

---

## 7. Complete 37-Case Break-on-Purpose Mutation Suite (Zero Fake-Green Tests)

Extend `docs/handoff/33-break-on-purpose.mjs` (reusing its crash-safe `test-results/break-undo.json` disk undo + `pnpm exec tsc -b` package rebuild). **Every case MUST print `caught` (non-zero Vitest exit).**

| # | Track / Task | Sabotage (What Is Intentionally Broken) | Target Source File | Test That MUST Go Red |
|---|---|---|---|---|
| 1 | A / T1 | Landing writes DB into parent dir of user repo | `packages/integrator/src/landing/zero-stash-executor.ts` | `data-dir-isolation.test.ts` |
| 2 | A / T1 | Landing skips Path C dirty-overlap halt | `packages/integrator/src/landing/zero-stash-executor.ts` | `landing-rpc.release.test.ts` |
| 3 | A / T1 | Landing skips pre-land safety point | `packages/integrator/src/landing/zero-stash-executor.ts` | `landing-rpc.release.test.ts` |
| 4 | A / T1 | `describeProject` omits `dev`/`port` in `.ef/project.yaml` | `apps/daemon/src/execution/project-setup.ts` | `preview-from-project-yaml.release.test.ts` |
| 5 | A / T1 | `preview.start` ignores `.ef/project.yaml` when `command` omitted | `apps/daemon/src/bootstrap/daemon-server.ts` | `preview-from-project-yaml.release.test.ts` |
| 6 | A / T1 | `/ship` readiness skips `unlanded_build` check | `apps/daemon/src/rpc/ship-readiness.ts` | `ship-readiness.system.test.ts` |
| 7 | A / T1 | Replayed `build.completed` opens duplicate Ready card | `apps/opencode-plugin/src/server/ready-land-flow.ts` | `ready-land-flow.test.ts` |
| 8 | A / T2 | UI check falls back to `src/__checks__/<id>.ts` stub | `apps/daemon/src/execution/acceptance-checks.ts` | `ui-check-no-stub.test.ts` |
| 9 | A / T2 | Layer B silently skips when `finalAuditPorts` omitted | `apps/daemon/src/execution/build-coordinator-final-audit.ts` | `layer-b-browser-audit.release.test.ts` |
| 10 | A / T2 | Layer B ignores client `pageerror` | `apps/daemon/src/execution/playwright-browser-port.ts` | `layer-b-browser-audit.release.test.ts` |
| 11 | A / T2 | Layer B skips screenshot capture | `apps/daemon/src/execution/playwright-browser-port.ts` | `layer-b-browser-audit.release.test.ts` |
| 12 | A / T2 | App boot leaks child process on `stop()` | `apps/daemon/src/execution/app-boot-port.ts` | `app-boot-port.release.test.ts` |
| 13 | A / T3 | Plan preview omits `willExceedCap` warning | `apps/daemon/src/pipeline/pipeline-orchestrator-execute.ts` | `plan-cost-cap-preview.system.test.ts` |
| 14 | A / T3 | Wiring agent allowed to drop Feature 1's route/nav | `apps/daemon/src/execution/merge-agent.ts` | `wiring-agent.release.test.ts` |
| 15 | A / T3 | New package in task `package.json` not installed before `tsc` | `apps/daemon/src/execution/build-coordinator-verify.ts` | `new-dependency-mid-task.release.test.ts` |
| 16 | A / T3 | `groupsById` falls back to process-global map | `packages/planner/src/feature-plan/requirement-groups.ts` | `leaf-group-isolation.test.ts` |
| 17 | A / T1 | Build-start commit uses bare `git add -A` (leaks `.env`) | `apps/daemon/src/execution/build-coordinator-merge.ts` | `baseline-secret-scan.release.test.ts` |
| 18 | A / T3 | Unsandboxed network allowed without opt-in | `apps/daemon/src/execution/host-sandbox.ts` | `sandbox-network-guard.release.test.ts` |
| 19 | A / T3 | Supervisor skips PID liveness check on stale `ready.json` | `apps/opencode-plugin/src/server/harnessd/supervisor.ts` | `commands.release.test.ts` |
| 20 | B / T4 | Pre-coding parallel calls collapse onto single `stage:planning` ID | `apps/daemon/src/swarm/bus-mapper.ts` | `pre-coding-phases.test.ts` |
| 21 | B / T4 | Reef does not auto-open on `architecture`/`planning` start | `apps/opencode-plugin/src/server/canvas-auto-open.ts` | `reef-auto-open.test.ts` |
| 22 | B / T4 | Merge agent tool calls dropped (no merge worker spawned) | `apps/daemon/src/swarm/bus-mapper.ts` | `coding-engine-sync.test.ts` |
| 23 | B / T4 | `SwarmHub.observeBus` writes to foreground project instead of event's `projectId` | `apps/daemon/src/swarm/swarm-hub.ts` | `coding-engine-sync.test.ts` |
| 24 | B / T4 | Double `@@` handle rendered in `WorkerChip` | `apps/renderer/src/swarm/panel/common/WorkerChip.ts` | `reef-ui-contracts.system.test.ts` |
| 25 | B / T4 | Done worker reverts to stale `lastAction` bubble after expiry | `apps/renderer/src/swarm/reef/director/SceneDirector.ts` | `reef-ui-contracts.system.test.ts` |
| 26 | B / T4 | Goal card repeats identical `title` as `summary` | `apps/daemon/src/swarm/swarm-hub.ts` | `reef-ui-contracts.system.test.ts` |
| 27 | B / T4 | `boardActions.perform` reverted to no-op stub | `apps/renderer/src/app/surfaces.ts` | `office-board-live-wiring.system.test.ts` |
| 28 | B / T5 | Default `zoom = 1.0` reverts to Level 3 (wipes out `arch_node`s) | `apps/renderer/src/canvas/graph/graph-projection.ts` | `canvas-zoom-level-default.test.ts` |
| 29 | B / T5 | Static dead HTML canvas slot re-injected above live React Flow | `apps/renderer/src/app/surfaces.ts` | `canvas-ui-visual.system.test.ts` |
| 30 | B / T5 | `<Handle>` anchors removed from custom `FlowCanvasNode` | `apps/renderer/src/canvas/graph/canvas-node-component.ts` | `canvas-ui-visual.system.test.ts` |
| 31 | B / T5 | `@xyflow/react/dist/style.css` import removed | `apps/renderer/src/canvas/canvas.css` | `canvas-ui-visual.system.test.ts` |
| 32 | B / T5 | Node theme hardcoded back to `"light"` in dark mode | `apps/renderer/src/canvas/graph/react-flow-canvas-view.ts` | `canvas-ui-visual.system.test.ts` |
| 33 | B / T5 | ELK layout direction reverted from `"DOWN"` to `"RIGHT"` | `apps/renderer/src/canvas/graph/elk-layout-math.ts` | `mmd-to-graph.test.ts` |
| 34 | B / T5 | Canvas stops loading `.harness/views/*.mmd` & feature `.mmd` | `apps/daemon/src/canvas/session.ts` | `canvas-ui-visual.system.test.ts` |
| 35 | B / T5 | `MermaidView` caches failed runtime load permanently | `apps/renderer/src/canvas/MermaidView.tsx` | `canvas-ui-visual.system.test.ts` |
| 36 | B / T6 | Daemon skips prepending bundled MinGit to `PATH` | `apps/daemon/src/bootstrap/bundled-tools.ts` | `bundled-path-resolution.system.test.ts` |
| 37 | B / T6 | `dpapi-store.ts` only catches error `8` (breaks when `VaultSvc` stopped) | `packages/governor/src/vault/dpapi-store.ts` | `dpapi-file-fallback.system.test.ts` |

---

## 8. Final Merge, Release Cut & Post-Launch Backlog

### 8.1 Integration Sign-Off Checklist (After Both People Finish)
1. Merge `track-a/core-pipeline` and `track-b/ui-and-packaging` into `feat/coding-engine` (verify the 2 shared glue regions in `daemon-server.ts` and `surfaces.ts`).
2. Rebuild all artifacts in order:
   ```powershell
   pnpm exec tsc -b --pretty false
   pnpm --filter @ef-harness/renderer build
   pnpm --filter @ef-harness/opencode-plugin build
   pnpm --filter @ef-harness/daemon build
   ```
3. Run all 37 break-on-purpose mutations + all new `fast` / `system` / `release` test suites -> verify **37/37 `caught`**, **0 failures**.
4. Cut the signed Windows installer (`bun scripts/packaging/build-win-installer.ts`) and run `scripts/packaging/verify-win-install.ps1` with stripped `PATH`.

### 8.2 Open Owner Decisions (Pick Before Launch)
- **License (`Task 6`):** MIT, Apache-2.0, or proprietary?
- **Windows Signing (`Task 6`):** Azure Trusted Signing (~$10/mo, instant SmartScreen reputation) vs OV PFX certificate?
- **G5 Completeness Leftovers (`Task 3`, from Handoff 26 `B3`):** Keep G5 hard-stopping until user clicks Accept, or make G5 non-blocking warnings?

### 8.3 Explicitly Post-Launch (Do Not Pull Into Tasks 1–6)
- Coding workers rendered as native OpenCode child sub-agent chats.
- Using a Gemini API key alongside a subscription model in the same run.
- Upgrading the OpenCode fork base past 2.4.5 (`2.4.6`/`2.5.x`).
- Voice dictation polish, deploy adapters beyond GitHub PR + deploy URL, multi-machine team sync.
