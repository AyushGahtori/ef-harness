# EF Harness — Vision-to-Final-Product Audit & Execution Plan

**Snapshot audited:** `ef-harness` `main` @ `2cb1953` (post Waves 1–6)  
**Purpose:** Map every part of the 12-section product vision against the **real codebase today** — what already works, what is only partially wired, and what does not exist yet — followed by a **strictly prioritized, dependency-ordered execution plan** that takes `ef-harness` from today's backend + plugin state to the finished single-app desktop product.

---

## 1. Executive Reality Check: Where the Vision Stands Today

`ef-harness` already has **28 workspace packages** implementing the deep backend brain (`harnessd`, SQLite knowledge/runtime graph, discovery, spec expansion, research, planner, brownfield X-Ray, worker loop, 7 runtime adapters, sandbox, verifier, completeness gate, merge queue, Wave 6 combination engine, steering, undo, ship-deploy, portability, governor, dictation, meta-lab) plus the **OpenCode v2 plugin bridge** (`apps/opencode-plugin`) and **EF's original Electron renderer** (`apps/desktop` + `apps/renderer`).

**What is still missing to match the vision:**
1. **The actual fused outer desktop app does not exist yet.** Today `pnpm start` opens EF's *old* standalone Electron shell (`apps/desktop`), not the rebranded OpenCode v2.4.5 Desktop GUI. `bun` is not installed on this PC, the installed `opencode` CLI is **`1.19.6` (v1 — incompatible with `@opencode/plugin@2.4.5`)**, and the fork repo (`AyushGahtori/ef-harness-app`) has never been cloned, genuinely patched, or compiled.
2. **The fork patch kit (`F1`–`F10`) in `scripts/opencode-fork/patches.mjs` is scaffolding-level**, tested only via synthetic `--self-check` fixtures — not wired into real upstream OpenCode v2.4.5 call sites yet.
3. **Zero live visual/E2E runs inside a real OpenCode v2.4.5 Desktop window** have happened yet (question forms, `WebContentsView` side panels, settings page, model relay, tray icon, startup recovery).
4. **Several signature UX surfaces from the vision are 0% built or not yet bridged into OpenCode:**
   - **The Reef** (`Inko`, Context Bottle, 10 colored `Octlings`, 1.6s envelope hand-offs, speech bubbles, cartoon **Replay Scrubber**) — **0% built** (only the earlier **Office** view exists).
   - **Antigravity-style Swarm Side Panel** (`Overview` + 5-stage stepper, `Board`, `Members`, `Graph` hex map, `Context` bottle) — **0% built**.
   - **Interactive Canvas/Preview → OpenCode Chat bridge** (clicking a box on the Canvas or Live Preview and injecting it into OpenCode's center chat bar) — **not built**.
   - **Voice dictation inside OpenCode's center composer** (`packages/dictation` is only wired to the old `apps/renderer` composer) — **not bridged**.
   - **Missing OpenCode plugin panels & controls**: Wave 6 `combination` panel, Brownfield `xray` panel, Project Stage selector (`Prototype`/`MVP`/`Production`), one-click `Accept all recommended` / `Autopilot` buttons, sidebar project badges, `"Restored from … · reconnecting"` + `Retry` banner, first-launch `"Connect a model to start"` gate, tray icon in the fork, welcome-back `Resume` modal on reopen, and `ef` CLI command.

---

## 2. Full 12-Section Vision Matrix (Codebase Audit)

| Vision Section | Target Experience | Built & Verified Today | Missing / Not True Today | Readiness |
| :--- | :--- | :--- | :--- | :---: |
| **1. Opening the App** | Double-click `EF Harness` icon or run `ef`; splash `"EF Harness"`; instant cached state (`"Restored from 10:42 · reconnecting"`); `Retry` button on failure; rebranded OpenCode GUI in center, no terminal needed | `apps/opencode-plugin/src/server/harnessd/launch.ts` auto-starts `harnessd`; `view-model.ts` renders `"EF · starting backend…"` → `"EF · ready"`; `scripts/packaging/stage-fusion-bundle.mjs` stages daemon/renderer/plugin | No `ef` CLI binary; no cloned/built OpenCode v2.4.5 fork (`AyushGahtori/ef-harness-app`); `pnpm start` opens old EF Electron app; no splash screen, no cached `"Restored from …"` paint, no `Retry` button in OpenCode GUI; `F1`–`F10` patches not wired to real upstream v2.4.5 call sites | **25%** |
| **2. Connecting AI Models** | First launch `"Connect a model to start"` via OpenCode Connect screens; API keys + ChatGPT/Copilot/Cursor/Gemini/local + Claude API; EF Settings assigns models to roles; `$` + allowance budgets; park-on-exhaustion | `packages/providers` (`api-keys`, `siwc`, `copilot-cursor-auth`, `openrouter-local`, `pacing/allowance-pacing-controller.ts`, `policy`, `fallback-guard`); `packages/governor/src/vault` (DPAPI); `apps/opencode-plugin/src/server/models.ts` (`HostModelGateway`); `apps/opencode-plugin/src/gui/index.tsx` (`SettingsView` per-role picker + API key save via `connections.saveKey`) | No first-launch `"Connect a model to start"` gate inside OpenCode GUI; Settings page not visually tested in live OpenCode v2.4.5; allowance/budget park banner & quick model-switch prompt not surfaced directly in OpenCode's header/composer | **75%** |
| **3. Projects, Folders & Chats** | OpenCode sidebar lists projects (folders) with multiple chats; per-project badge (phase, workers, needs-you); instant non-pausing switch; multi-project concurrency; local SQLite; crash-safe mid-sentence resume; safe folder/repo init | Multi-project `harnessd` (`projects.summary`, `projects.setForeground`, `ProjectMap`); `M2` concurrent builds; `M3` `resumeFrom` mid-sentence continuation (`turn.ts` + `daemon-server.ts`); `packages/git-engine/src/snapshots/` (read-only snapshot never touches user checkout); `ProjectsSurface` (`All projects` panel) | No per-project EF badges injected onto OpenCode's native left sidebar rows (only shown in active header + `All projects` embed); empty-folder auto-`git init` vs existing-repo onboarding flow needs live E2E verification from OpenCode's folder picker | **80%** |
| **4. Saying Your Idea (Discovery)** | Type or dictate (pause never sends); 5 opening questions; nice native forms with recommended first; `Accept all recommended` + `Autopilot` (stops for must-ask); honest readiness (`"8 of 20 decisions settled"`); Prototype/MVP/Production stage; Brownfield X-Ray | `packages/discovery` (5 prompts, adaptive selector, `AutopilotDelegationEngine`, readiness scoring, stages); `packages/brownfield` (L1/L2 scan, X-Ray, intent, reconciliation, isolated test health); `packages/dictation` (STT + stability stream + GPU arbiter); `question-bridge.ts` (`cardToQuestion` → OpenCode `question` tool); `/accept`, `/autopilot`, `/defer` slash commands | **No dictation** in OpenCode's center chat bar; no 5-question starter UI or `Prototype`/`MVP`/`Production` stage picker in OpenCode GUI; no one-click `Accept all recommended` / `Autopilot` buttons on question cards (slash commands only); Brownfield `xray` tab (`apps/renderer/src/app/xray-surface.ts`) not exposed in `apps/opencode-plugin` `PANELS` or auto-opened on existing repos | **70%** |
| **5. Architecture & Planning** | Auto spec expansion + contradiction check; risk-triggered cited research; system architecture; **live clickable Canvas beside chat** (`"make this use Postgres"`); master/feature/task plans; Phase 0 foundation; Plan preview with `Start build` click gate | `packages/spec-expansion`, `packages/research-engine`, `packages/planner` (system arch, master/feature/task plans, Phase 0 recipes, graph compile checks); `ApprovalGateStore`; `apps/opencode-plugin/src/server/forms.ts` (`Start build?` native OpenCode form + retry form); `apps/renderer/src/canvas/` (React Flow canvas embedded in `canvas` side panel) | **No Canvas → OpenCode composer bridge:** clicking a node in the embedded Canvas `WebContentsView` cannot inject a targeted prompt into OpenCode's center chat bar (`gui/main.ts` only forwards `openProject` IPC); live visual verification of `PlanForms` & Canvas embed inside OpenCode v2.4.5 not done | **80%** |
| **6. Building with an AI Team** | Self-contained task briefs; isolated git worktrees + OS-enforced sandbox (no direct internet); native `worker-loop` + 6 adapters (OpenCode, Codex, Claude Code, Copilot, Cursor, Gemini); wave crew sizing + Junior/Mid/Senior/Manager levels; batched owner questions | `packages/worker-loop`; `packages/runtime-adapters` (`opencode`, `codex`, `claude-code`, `copilot`, `cursor`, `gemini-cli`, `acp`); `packages/sandbox` (`tier-a-mxc`, `tier-b-users`, `tier-c-d-selector`, `job-objects`, `proxy`, `doc-fetcher`, `harness-run`); `apps/daemon/src/execution/build-coordinator.ts`; `packages/mcp-server` | Bundled OpenCode v2 worker binary (`ef-cli.exe`) not compiled or live-conformance-tested (local `opencode` is `1.19.6`); `harnessd-main.ts` defaults `sandboxTier` to `"C"` unless Tier A/B OS sandboxing is provisioned by installer | **80%** |
| **7. Checking the Work** | Tests written before code (red-before-green); blind independent verifier; static audit (no stubs/TODOs/dead buttons); feature integrator + Playwright journeys + `ProjectMergeQueue`; hint ladder; investigations | `packages/verifier` (blind verifier, hint ladder); `packages/completeness-gate` (static audit); `packages/integrator` (`merge-queue`, `final-audit`, `ui-checks`, Wave 6 combination engine & Phase 9 certifier); `packages/investigations` | Wave 6 `combination` panel not wired into `apps/opencode-plugin` `PANELS`; needs live full-app E2E proof run from prompt → built/tested web app inside the fused desktop app | **90%** |
| **8. Watching the Build: The Reef & Swarm Panel** | **The Reef** (left/center): pixel-art underwater room, `Inko` behind 200° curved table (mood faces), Context Bottle (water level, electricity arcs, floating `# $ ? <>` glyphs), up to 10 colored `Octlings` with role accessories + 1.6s glowing envelope hand-off + speech bubbles, **Replay Scrubber**; **Swarm panel** (right): Antigravity-style `Overview` (+ 5-stage stepper), `Board`, `Members`, `Graph` hex map, `Context`; comfort settings (reduced motion, non-color status, optional sounds off by default); Board & Office as alt views | Earlier **Office** view (`apps/renderer/src/office/`: PixiJS viewport, Tiled floorplan, sprite atlas, A* pathfinder, `office-reduced-motion-adapter.ts`, `high-contrast-mode.ts`, `optional-soft-chimes-controller.ts`, `office-board-toggle.ts`); `BoardCockpitView`; `CalmInboxPanel`; `WorkerInspectorPanel`; `office` & `board` panels in `apps/opencode-plugin` | **0% built:** The Reef scene (`Inko`, 200° table, mood system, Context Bottle, 10 Octlings + accessories, 1.6s envelope hand-off, speech bubbles), **Replay Scrubber** (event-stream timeline playback), **Swarm side panel** (`Overview` + 5-stage stepper, `Board` inter-agent messages, `Members` with model/cost, `Graph` hex map + who-messaged-whom, `Context` bottle + hand-offs + budget per role), and Reef/Swarm panel entry in `apps/opencode-plugin` | **25%** *(Office/Board/a11y exist; Reef + Swarm + Replay are 0%)* |
| **9. Steering While Building** | Live chat routes mid-build changes to feature owner, holds only affected tasks; `/pause` & `/stop` bypass LLM; VS Code edits never overwritten + `"I fixed it myself"`; safe Undo | `packages/steering` (`SteeringHandler`, `reentry`, `budget-stops`); `packages/integrator` (`human-fix`, `undo-engine`); `/pause`, `/stop`, `/resume` direct RPCs in `apps/opencode-plugin/src/server/commands.ts` | Missing OpenCode plugin shortcuts/forms for `/undo`, `"I fixed it myself"` trigger/re-verify action, and mid-build change-summary confirmation cards inside OpenCode chat | **80%** |
| **10. Leaving & Coming Back** | Closing window never stops build (tray icon); returning days later shows welcome-back summary and waits for **Resume**; background project needs-you raises desktop notification jumping straight to question | `apps/desktop/src/lifecycle/` (`system-tray-controller.ts`, `window-close-policy.ts`, `power-monitor-sleep-reconciler.ts`); `packages/steering/src/reentry/cold-open-reconciler.ts`; `apps/renderer/src/app/plan-surface.ts` (`renderWelcomeBackPanel`); `apps/opencode-plugin/src/gui/index.tsx` (`NeedsYouWatcher` → `ctx.attention.notify` with session jump) | Tray icon + close-to-tray policy only exist in old `apps/desktop`, **not in the OpenCode v2.4.5 fork**; welcome-back summary + explicit **Resume** form is not yet auto-surfaced inside OpenCode's chat on cold reopen | **65%** |
| **11. Shipping** | Push branches, open PRs, bounded CI repair loop, deploy via host adapters, expand-then-contract DB migrations, rollback; approved effects + OS vault; `harness-state` orphan branch | `packages/ship-deploy` (`github`, `ci-loop`, `deploy-adapters`, `live-migrations`, `post-deploy`, `effects`); `packages/portability` (`harness-state` + `harness/audit-and-handoff` + age encryption); `packages/governor/src/vault`; `ship` panel in `apps/opencode-plugin` | Missing OpenCode slash/form UX for `/ship` approvals and rollback confirmations; needs live E2E verification of Ship panel inside OpenCode v2.4.5 Desktop | **85%** |
| **12. Principles & Release** | Single source of truth (`harnessd` SQLite); typed artifact validation; K0–K3 prompt caching everywhere; 16 GB laptop governor; frozen benchmarks; signed installer + winget + update feed | `packages/db` (single-writer SQLite); `K0`–`K3` caching + replay gate; `packages/governor` (16 GB RAM pressure hysteresis); `packages/meta-lab` + `benchmarks/` (including Brownfield B5 & Wave 6 suites); `scripts/packaging/` (branding scan, NSIS/winget/feed scripts) | Installer has never been built into a real `EF-Harness-Setup.exe` yet (blocked on fork build + `bun` + Windows code signing for public distribution) | **85%** |

---

## 3. Strictly Prioritized Roadmap to the Final Product

The order below is **dependency-driven**: do NOT spend weeks on visual polish or packaging before the real OpenCode v2.4.5 Desktop host boots and runs `apps/opencode-plugin` live. Every milestone has a hard exit gate.

---

### PRIORITY 0 (P0) — Boot the Real Fused App on One Command (CRITICAL PATH)
> **Why first:** Nothing in the OpenCode GUI (`apps/opencode-plugin`) can be truly verified until OpenCode v2.4.5 Desktop actually boots with our plugin loaded. Everything else depends on having a live, runnable fused window.

#### Step P0.1 — Toolchain & Upstream OpenCode v2.4.5 Fork Bootstrap
- **Actions:**
  1. Install **Bun** on Windows (`powershell -c "irm bun.sh/install.ps1 | iex"` or `winget install Oven-sh.Bun`) and verify `bun --version` on `PATH`.
  2. Fork & clone upstream OpenCode pinned to **`v2.4.5`** into a sibling repo (e.g., `C:\Users\Ayush\Desktop\ef-harness-app` tracking `AyushGahtori/ef-harness-app`).
  3. Confirm a clean stock `v2.4.5` desktop dev build launches on Windows before applying any EF patches.
- **Exit gate:** Stock OpenCode v2.4.5 Desktop window opens locally from `ef-harness-app`.

#### Step P0.2 — Replace Scaffolding Patches (`F1`–`F10`) with Real Upstream v2.4.5 Integration
- **Gap being closed:** Today [scripts/opencode-fork/patches.mjs](file:///c:/Users/Ayush/Desktop/ef%20harness/ef-harness/scripts/opencode-fork/patches.mjs) writes standalone helper files (`F2`, `F5`, `F9`, `F10`) and appends exports (`F3`) instead of wiring into upstream v2.4.5's real files.
- **Actions:**
  1. Map each patch (`F1`–`F10`) onto the **real** OpenCode v2.4.5 source files in `ef-harness-app`:
     - `F1`: Global app ID `"ef-harness"` (isolated `%LOCALAPPDATA%\ef-harness`, zero collision with stock OpenCode).
     - `F2`: Window title, app icon, splash screen (`"EF Harness"`), app ID `com.efharness.desktop`, `EFHarness.Desktop`.
     - `F3`: Merge `electronFuses` (`RunAsNode: false`) and `extraResources` (`harnessd/`, `ef-renderer/`, `plugins/ef-harness/`, `THIRD_PARTY_LICENSES.md`) into the actual `electron-builder` config object.
     - `F4`: Build bundled CLI binary as `ef-cli.exe` (and user-facing `ef` / `ef.cmd` launcher shim).
     - `F5`: Seed default global config in OpenCode's real config loader so `resources/plugins/ef-harness` is loaded automatically and `default_agent` is `"ef-company"`.
     - `F6`: Register `ef-harness://` deep-link scheme in Electron main.
     - `F7`: Wire `apps/desktop/build/nsis/uninstall-preserve-repos.nsh` into the real NSIS config.
     - `F8`: Surface `THIRD_PARTY_LICENSES.md` (OpenCode MIT notice) in the About dialog.
     - `F9`: Inject `EF_HARNESS_NODE` (`resources/harnessd/node.exe`) and `EF_HARNESS_RENDERER_DIR` (`resources/ef-renderer`) in Electron main before launching the OpenCode sidecar.
     - `F10`: Hook `session.revert.stage` pre-hook in OpenCode's real session revert flow.
     - **`F11` (New — from Vision §§1, 10):** Port `SystemTrayController` + close-to-tray policy (`apps/desktop/src/lifecycle/system-tray-controller.ts`, `window-close-policy.ts`) into `ef-harness-app`'s Electron main process so closing the window keeps `harnessd` & active builds alive with a tray icon.
  2. Update `scripts/opencode-fork/patches.mjs` and `verify-patches.mjs` so they match the real upstream diff cleanly and pass CI.
- **Exit gate:** `node scripts/packaging/stage-fusion-bundle.mjs` + `node scripts/opencode-fork/verify-patches.mjs --target <ef-harness-app>` + `node scripts/packaging/branding-scan.mjs` all exit `0`.

#### Step P0.3 — Single Launch Command (`ef` & `pnpm fused:start`) + Startup Resilience UX
- **Gap being closed:** Vision §1 ("double-click EF Harness icon or type `ef`", no blank connecting screen, `"Restored from 10:42 · reconnecting"`, Retry button on failure).
- **Actions:**
  1. Add a root script (`pnpm fused:start`) in `ef-harness/package.json` AND a compiled `ef` launcher shim (`ef` / `ef [dir]`) that launches the fused `EF Harness` Electron app directly in one command (never opening the old `apps/desktop` shell).
  2. Cache the last known `EfStatus` + project summary locally in the GUI plugin (`apps/opencode-plugin/src/gui/index.tsx` + `view-model.ts`) so the header paints `"Restored from HH:MM · reconnecting"` immediately before `harnessd` finishes its 1–2s cold boot.
  3. Add an explicit startup-failure banner/toast with a **Retry** button (`EfRpc.retryDaemon`) in `apps/opencode-plugin` when `harnessd` fails to start.
- **Exit gate:** Running `ef` (or `pnpm fused:start`) opens ONE branded `EF Harness` window showing OpenCode's center chat UI, with `"EF · starting backend…"` → `"EF · ready"` in ≤2s and zero blank connecting screen.

#### Step P0.4 — First Live Smoke Test of `apps/opencode-plugin` Inside Real OpenCode v2.4.5
- **Actions:**
  1. Launch the fused app, open an empty folder, enter an API key in **Settings → EF Harness** (or sign in via OpenCode Connect), type `"I want to build a lunch ordering app"`, and walk through discovery questions → `"Start build?"` form → Canvas / Board / Office side panels.
  2. Fix every real runtime discrepancy discovered in `@opencode/plugin@2.4.5` experimental GUI APIs (`ctx.embeds.create`, `session.form.create`, `form.replied`, `question` tool output parsing, `HostModelGateway`, `WebContentsView` resizing/theme sync).
- **Exit gate:** Full interactive prompt → discovery question cards → plan preview → embedded Canvas/Board/Office side panels verified live with screenshots on Windows.

---

### PRIORITY 1 (P1) — Close Every Core UX & Workflow Gap Inside the Fused OpenCode GUI
> **Why second:** Once the fused app boots and passes live smoke testing, close all the concrete wiring gaps between our existing backend packages and the OpenCode GUI so the core "describe → interview → architecture → build → steer → ship" loop feels 100% seamless and unified.

#### Step P1.1 — First-Launch Onboarding, Models & Budget Surfaces (Vision §2)
- **Files:** `apps/opencode-plugin/src/gui/index.tsx`, `apps/opencode-plugin/src/server/rpc-handlers.ts`, `apps/opencode-plugin/src/rpc.ts`
- **Actions:**
  1. Detect unconfigured provider state (`models.roles` + `connections.list` + OpenCode host models empty) and show a clean **"Connect a model to start"** prompt that opens OpenCode's native Connect Provider screen (or EF's API key vault section).
  2. Expose live budget / allowance status (dollars spent vs limit, subscription allowance pacing %, parked-for-budget state) in `EfStatus`, the ComposerPill popover, and a dedicated "Parked: add budget / switch model / wait for reset" action form (`session.form.create`).

#### Step P1.2 — Discovery Polish: 5 Prompts, Stage Picker, One-Click Shortcuts, Dictation & Brownfield X-Ray (Vision §4)
- **Files:** `apps/opencode-plugin/src/server/{question-bridge.ts,forms.ts,commands.ts,index.ts}`, `apps/opencode-plugin/src/gui/index.tsx`, `apps/opencode-plugin/src/rpc.ts`, `packages/dictation/`
- **Actions:**
  1. **Add missing panels to `apps/opencode-plugin`:** Add `"xray"` (Brownfield X-Ray) and `"combination"` (Wave 6 Combination) to `PANELS`, `PANEL_ICONS`, `PANEL_TITLES`, and slash commands (`/xray`, `/combination`).
  2. **Discovery shortcuts as UI actions (not just slash commands):** Add an **"Accept all recommended"** action and an **"Autopilot (stop on must-ask)"** toggle directly into the discovery form / composer pill, plus a **Project Stage selector (`Prototype` / `MVP` / `Production`)** in the header/composer pill wired to `harnessd`.
  3. **5-Opening-Questions starter & Brownfield auto-X-Ray:** On a brand-new empty folder, present a clean, lightweight 5-prompt guide card (or accept one long story directly). On an existing Git repo, automatically run `packages/brownfield` L1/L2 + isolated test health and open the **X-Ray** panel + `"Here's what your repo does today — what do you want to change?"` opening turn.
  4. **Local Voice Dictation in OpenCode's Composer:** Bridge `packages/dictation` (`EditableDictationDraftController` + Whisper GPU priority arbiter) via an `EfRpc` microphone control / ComposerPill button that streams interim transcript into OpenCode's chat draft **without ever auto-sending on pause**.

#### Step P1.3 — Bidirectional Interactive Canvas & Live Preview → OpenCode Chat Bridge (Vision §5)
- **Files:** `apps/opencode-plugin/src/gui/{contract.ts,preload.ts,main.ts,index.tsx}`, `apps/renderer/src/app/{embed.ts,surfaces.ts}`, `apps/renderer/src/canvas/`
- **Gap being closed:** Vision §5 ("You can click a box and talk about it (`make this use Postgres`), like pointing at something in a browser preview").
- **Actions:**
  1. Extend `EMBED_CHANNELS` (`apps/opencode-plugin/src/gui/preload.ts`) and `EfEmbeds` (`contract.ts` / `main.ts`) with a `selectTarget` IPC channel carrying `{ kind: "canvas_node" | "preview_element", nodeId, label, filePath?, selector? }`.
  2. In `apps/opencode-plugin/src/gui/index.tsx`, when `selectTarget` fires from an embedded Canvas or Preview `WebContentsView`, display an active target chip above/in OpenCode's composer and attach `target` metadata to the next `chat.send` call so `harnessd` routes the edit straight to that component/feature owner.

#### Step P1.4 — Multi-Project Sidebar Badges, Welcome-Back Resume & Steering/Ship Commands (Vision §§3, 9, 10, 11)
- **Files:** `apps/opencode-plugin/src/gui/index.tsx`, `apps/opencode-plugin/src/server/{commands.ts,forms.ts,needs-you.ts}`
- **Actions:**
  1. **Sidebar project badges:** Render each folder's phase, active worker count, and needs-you count directly in OpenCode's sidebar slot (if supported by `@opencode/plugin/gui` sidebar API, or via a lightweight fork patch `F12` in `ef-harness-app`).
  2. **Cold-open Welcome-Back + Resume form:** When reopening a project with prior state (`cold-open-reconciler.ts`), surface the reconciled welcome-back summary inside OpenCode via `session.form.create` with explicit **Resume** / **Inspect changes first** actions — running zero worker tasks until clicked.
  3. **Steering, Human-Fix, Undo & Ship actions:** Add `/undo`, `/fix-myself` (`"I fixed it myself"` verification trigger), and `/ship` commands + native confirmation forms (change-summary acceptance, undo confirmation, PR/deploy approval) in `apps/opencode-plugin`.

---

### PRIORITY 2 (P2) — Build "The Reef" + Antigravity-Style "Swarm Panel" + Replay Scrubber (Vision §8)
> **Why third:** Section 8 is the product's signature visual differentiator, and **currently 0% built** (only the earlier Office view and Board exist). Building it *after* P0/P1 guarantees it plugs cleanly into the real live `harnessd` outbox stream and renders directly inside the fused OpenCode Desktop window.

#### Step P2.1 — Shared Event Projection & Replay Timeline Store
- **New module:** `apps/renderer/src/reef/store/` (zero `node:*` imports; pure browser/renderer TypeScript)
- **Actions:**
  1. Build a deterministic `ReefSwarmProjector` that consumes the **exact same `harnessd` event stream** (and persisted outbox history for replay) to produce a single canonical view model shared by **both** The Reef scene and the Swarm side panel (guaranteeing the vision rule: *"the scene is the feeling and the panel is the facts; both read the same event stream, so they always agree"*).
  2. Implement `ReplayTimelineController` supporting scrub/play/pause/speed (`0.5x`–`4x`) over recorded event sequences (`seq 1..N`) without mutating live daemon state.

#### Step P2.2 — The Reef Stage (PixiJS Pixel-Art Underwater Scene)
- **New module:** `apps/renderer/src/reef/stage/` + pixel-art sprite assets in `apps/renderer/assets/reef/`
- **Actions:**
  1. **Scene layout (left/center):** Pixel-art underwater room rendered in PixiJS 8 (reusing frame-budget monitoring, visibility pause, and theme palette architecture from `apps/renderer/src/office/renderer/`).
  2. **Head Octopus ("Inko"):** Stationary behind a curved 200° central table; expressive mood-face state machine driven strictly by pipeline state (`focused`, `happy`, `worried`, `sad`, `angry`, `sleepy`, `proud`, `idle`).
  3. **Context Bottle (behind Inko):**
     - Water fill level = project knowledge readiness / context fill percentage.
     - Electricity arcs triggered by live model-call start/token events.
     - Floating event glyphs (`#` file read/write, `$` cost/spend tick, `?` open question, `<>` code edit/commit).
  4. **Up to 10 Worker Octopi ("Octlings"):**
     - Distinct color per active worker slot + role accessory sprite (`goggles` = tester/verifier, `hard hat` = builder, `magnifier` = discovery/research, `clipboard` = planner/integrator).
     - Pathing from work bench → 200° table when requesting context/contracts → **1.6-second glowing envelope hand-off** from Inko → swim back to bench.
     - Crisp, collision-avoiding speech bubbles showing deterministic one-line activity (`"📖 Read state.sql"`, `"🧪 Run tests 12/14"`), capped so art never obscures facts.
  5. **Replay Scrubber bar:** Docked below the Reef stage to scrub backward/forward and rewatch any run as a cartoon.
  6. **Comfort & Accessibility (reusing `apps/renderer/src/office/a11y/`):**
     - Reduced-motion mode (static poses + instant state indicators, no swimming/bobbing).
     - Status never shown by color alone (icons + text labels + ARIA live mirror).
     - Optional underwater/hand-off soft chimes (**off by default**).

#### Step P2.3 — Antigravity-Style Swarm Side Panel (Right)
- **New module:** `apps/renderer/src/reef/swarm-panel/`
- **Actions:**
  Build the 5-tab factual inspection panel docked on the right side of the Reef (and independently mountable):
  1. **Overview:** Project goal, running tasks, tasks done, threads per phase, active team roster, and horizontal **`Discovery → Spec → Architecture → Plan → Build`** live stepper.
  2. **Board:** Chronological stream of every typed inter-agent message / hand-off / question / verification receipt (with filters by agent/phase).
  3. **Members:** Live status cards (`working`, `waiting`, `standing by`, `failed`, `parked`) showing role, assigned model ID, tokens, and `$`/allowance cost per member.
  4. **Graph:** Hex-map visualization of threads/work-items plus directed who-messaged-whom edges (clickable to highlight the corresponding Octling and Board messages).
  5. **Context:** What is currently in the Context Bottle (settled decisions, active contracts, loaded slices), recent hand-offs, and budget/allowance breakdown per role.

#### Step P2.4 — Mount Reef + Swarm + View Switcher Inside Fused App
- **Files:** `apps/renderer/src/shell/types.ts`, `apps/renderer/src/app/surfaces.ts`, `apps/opencode-plugin/src/{rpc.ts,gui/index.tsx,gui/view-model.ts,server/commands.ts}`
- **Actions:**
  1. Add `"reef"` (split stage + Swarm side panel) as the default visual build monitor tab, with a one-click view switcher between **Reef**, **Board**, and the earlier **Office** view — all backed by the same live event store.
  2. Expose `/reef` and the `EF Reef` side panel (and wide split layout) inside `apps/opencode-plugin`.
- **Exit gate:** Live build run shows Inko mood shifts, Context Bottle fill/arcs/glyphs, Octling 1.6s envelope hand-offs, synchronized Swarm panel tabs (`Overview`/`Board`/`Members`/`Graph`/`Context`), working Replay Scrubber, and passing accessibility/reduced-motion tests.

---

### PRIORITY 3 (P3) — Bundled v2 Engine Conformance, OS Sandbox & Full Live E2E Certification
> **Why fourth:** Before shipping an installer to other people's PCs, prove that the bundled OpenCode v2 engine (`ef-cli.exe`), OS sandbox, caching, and end-to-end build/verify/ship flows work reliably on a real Windows machine with zero mocks.

#### Step P3.1 — Bundled `ef-cli.exe` (OpenCode v2.4.5) Worker Conformance
- **Files:** `packages/runtime-adapters/src/opencode/`, `scripts/packaging/lib/fusion-staging.mjs`
- **Actions:**
  1. Compile `ef-cli.exe` from the `ef-harness-app` v2.4.5 fork and stage it into `resources/bin/ef-cli.exe`.
  2. Update `probeOpenCodeBinary()` to prefer bundled `ef-cli.exe` first (zero separate OpenCode install required).
  3. Run the **full 10-method `AgentRuntimeAdapter` conformance suite** (`packages/runtime-adapters/src/conformance/`) live against the real compiled `ef-cli.exe` (closing `START-HERE.md`'s #3 risk: v1.19.6 → v2.4.5 engine port).

#### Step P3.2 — Windows OS Sandbox & 16 GB Laptop Governor Live Proof
- **Files:** `packages/sandbox/`, `apps/daemon/src/bootstrap/harnessd-main.ts`, `scripts/packaging/build-win-nsis.mjs`
- **Actions:**
  1. Wire sandbox tier auto-detection on Windows startup (preferring Tier A MXC / Tier B Sandbox Users / Tier D WSL2 when provisioned, falling back cleanly to Tier C stripped mode with clear Diagnostics explanation instead of hardcoding `"C"`).
  2. Run a live 16 GB memory-pressure drill verifying the governor throttles worker concurrency and switches Reef/Office gracefully under Orange/Red pressure without freezing the UI.

#### Step P3.3 — End-to-End "Zero-Mock" Golden Product Certification
- **Actions:**
  Run and record 3 full live scenarios inside the fused `EF Harness` desktop app on Windows:
  1. **Greenfield App:** Empty folder → connect model → describe idea → answer native question cards → approve `"Start build?"` → watch Reef/Swarm + Canvas/Board → independent verifier + Playwright journey pass → live Preview + point-to-fix → `/ship` PR creation.
  2. **Semi-Built Brownfield Repo:** Existing messy repo → X-Ray panel opens → describe change → baseline-aware gates ignore pre-existing debt and block only new regressions → verified merge.
  3. **Crash / Close / Resume & Multi-Project:** Close window mid-build (tray stays alive) → kill `harnessd` mid-stream → reopen → `"Restored from …"` + mid-sentence resume + welcome-back `Resume` prompt + second concurrent project notification jump.

---

### PRIORITY 4 (P4) — Production Installer, Signing & Public Release
> **Why last:** Package and sign only after P0–P3 are green and visually verified.

#### Step P4.1 — Production Build & NSIS Installer (`EF-Harness-Setup.exe`)
- **Actions:**
  1. Run `node scripts/packaging/stage-fusion-bundle.mjs --release` (bundling Node 24, `harnessd`, `ef-renderer`, `apps/opencode-plugin`, `ef-cli.exe`, `THIRD_PARTY_LICENSES.md`).
  2. Build `EF-Harness-Setup.exe` via `ef-harness-app`'s patched `electron-builder` + `uninstall-preserve-repos.nsh`.
  3. Run `node scripts/packaging/audit-asar.mjs`, `audit-fusion.mjs`, `branding-scan.mjs`, and `verify-upstream-sync.mjs`.
  4. Verify clean install + double-click launch + `ef` CLI in fresh terminal + uninstall (confirming user Git repos are untouched) on a **clean Windows VM / second PC** with no Node, no Bun, and no prior OpenCode installed.

#### Step P4.2 — Code Signing, Auto-Update Feed & Winget Distribution
- **Actions:**
  1. Sign `EF Harness.exe`, `ef-cli.exe`, and `EF-Harness-Setup.exe` with an Authenticode code-signing certificate (eliminating Windows SmartScreen warnings for other users).
  2. Generate update feed (`scripts/packaging/generate-update-feed.mjs`) and winget manifest (`scripts/packaging/generate-winget-manifest.mjs`), publish to GitHub Releases, and verify park-first auto-update end-to-end.

---

## 4. Quick Checklist to Track Completion

- [ ] **P0.1** Install `bun` + clone stock OpenCode `v2.4.5` fork (`AyushGahtori/ef-harness-app`)
- [ ] **P0.2** Wire real `F1`–`F11` patches into upstream v2.4.5 (branding, fuses, resources, tray icon, default `ef-company` agent)
- [ ] **P0.3** Single launch command (`ef` / `pnpm fused:start`) + instant cached paint (`"Restored from …"`) + `Retry` banner
- [ ] **P0.4** Live smoke test of `apps/opencode-plugin` inside real OpenCode v2.4.5 Desktop (fix all runtime quirks)
- [ ] **P1.1** First-launch `"Connect a model to start"` gate + live budget/allowance park banner in OpenCode GUI
- [ ] **P1.2** Discovery UX parity: `xray` + `combination` panels, `Accept all recommended` / `Autopilot` buttons, stage picker, 5-prompt starter, local voice dictation in OpenCode composer
- [ ] **P1.3** Bidirectional Canvas & Live Preview → OpenCode center chat target bridge
- [ ] **P1.4** Sidebar project badges + cold-open Welcome-Back `Resume` form + `/undo`, `/fix-myself`, `/ship` UX
- [ ] **P2.1** Canonical `ReefSwarmProjector` + `ReplayTimelineController`
- [ ] **P2.2** **The Reef** PixiJS scene (`Inko`, 200° table, Context Bottle, 10 Octlings, 1.6s hand-offs, speech bubbles, Replay Scrubber, comfort/a11y)
- [ ] **P2.3** **Antigravity-style Swarm Side Panel** (`Overview` + stepper, `Board`, `Members`, `Graph` hex map, `Context`)
- [ ] **P2.4** Mount Reef + Swarm + Board/Office switcher inside fused app
- [ ] **P3.1** Live conformance pass of `OpenCodeRuntimeAdapter` on compiled bundled `ef-cli.exe` (v2.4.5)
- [ ] **P3.2** Windows OS Sandbox auto-detection + 16 GB laptop pressure drill
- [ ] **P3.3** Full zero-mock E2E certification (Greenfield + Brownfield + Crash/Tray/Multi-Project)
- [ ] **P4.1** Clean-PC `EF-Harness-Setup.exe` install/launch/uninstall verification
- [ ] **P4.2** Authenticode signing, GitHub Releases update feed, and `winget` submission
