# 38: EF Harness Canvas Rebuild — Progress Log

Branch: `feat/coding-engine` (uncommitted work preserved; no git mutations)
Reference designs: `docs/handoff/38-canvas-designs/` (`design-1-inspector` through `design-5-overview`, `old-1` through `old-5`)

## Phase Checklist

- [x] **Phase 0 — Discovery & Implementation Plan** *(2026-12-15)*
- [x] **Phase 1 — Single live React root, stylesheets & theme tokens** *(2026-12-15)*
  - Removed duplicate static `canvasSlot.render()` HTML from `apps/renderer/src/app/surfaces.ts`; only `<div data-preserve-slot="canvas-flow">` mounts.
  - Created `apps/renderer/src/canvas/canvas.css` importing `@xyflow/react/dist/style.css`, dark + light theme CSS variables, 24px dot grid, responsive container rules, and `prefers-reduced-motion` support; imported in `apps/renderer/src/app-entry.tsx` so `esbuild` emits it into `dist/app/app.css`.
  - Created `apps/renderer/src/canvas/icons.tsx` (100% inline SVG, CSP-safe).
  - Updated `apps/renderer/src/app/shell.css` for full-height Canvas flex layout (`100vh` in embed mode, zero outer scroll).
- [x] **Phase 2 — Node cards, group containers, edges & plain-name categorization** *(2026-12-15)*
  - Created `apps/renderer/src/canvas/categories.ts` mapping all 11 categories + fallback, plain titles (raw ID in tooltip), subtitles, semantic zoom levels 1–4, and conflict vs open-decision separation.
  - Created memoized `apps/renderer/src/canvas/nodes.tsx` (`DesignCardNode` with double gradient selected border + corner brackets + `[KIND]` chip, `GroupContainerNode`, `DiagramThumbNode`, `ContextLargeNode`).
  - Created `apps/renderer/src/canvas/edges.tsx` (`DesignEdge` smooth curves, arrowheads, real-type label chips, red conflict warning badges, amber open-decision edges).
- [x] **Phase 3 — Unified screen frame: header, collapsible sidebar, dual toolbars, search, filters, levels, minimap, zoom** *(2026-12-15)*
  - Created `apps/renderer/src/canvas/CanvasApp.tsx` with header breadcrumbs, honest status pill (`Loading`/`Up to date`/`Updating`/`Offline`), collapsible 300px sidebar with live search + category accordions, dual toolbars, mutually exclusive status chips with real counts, `Today | Change | Both` (disabled with explanation on greenfield), two-way synced Level 1–4 + zoom, ELK `Auto-arrange layout`, bottom-left pannable/zoomable `MiniMap`, drag persistence (`canvas.layout.upsert`), loading/empty/error states, and `.ef-canvas-sr-only` accessible list.
- [x] **Phase 4 — Focus view (design 1), Node Inspector & multi-select** *(2026-12-15)*
  - Built `buildFocusView()` in `apps/renderer/src/canvas/view-builders.ts` (centered selected node, inputs left, touched items right, seams beyond, unrelated hidden, bottom-left zoom stack).
  - Created `apps/renderer/src/canvas/NodeInspector.tsx` (~580px right panel) with real linked sections (empty sections hidden, clickable jump pills), disabled `View Code (Nothing built yet)` when no `filePath`, stored options only, and bottom chat input.
  - Added Ctrl/Meta multi-select floating bar (`Ask`, `Change`, `Explain combined impact`, `Clear`).
- [x] **Phase 5 — End-to-end intent actions & embed bridge** *(2026-12-15)*
  - Updated `apps/renderer/src/app/live-surfaces.ts` and `apps/renderer/src/app/bind-page.tsx` to mount `<CanvasApp />` directly and forward all `canvas.*` RPC replies back into the live Canvas.
  - Wired `Ask EF Harness`, `Explain Impact` (highlighting + affected list), confirmation preview modal for `Change` / `Add Child Node` / `Remove / Defer` / `Correct`, and `View Code`.
  - Updated `apps/renderer/src/app/architecture-refresh.ts` to refresh Canvas live on `task.state_changed`, `task.updated`, `build.progress`, and `build.completed`.
- [x] **Phase 6 — Daemon service data gaps** *(2026-12-15)*
  - Updated `apps/daemon/src/canvas/session.ts` (`architectureSnapshot()`): enriches nodes with live `task_runtime` build states, includes real `decision` / `conflict` / `open_question` records from `state.db`, exposes `hasExistingCode` for greenfield vs brownfield layer toggle, and preserves all real `state.db` edges whose ends are on the Canvas without inventing edges.
  - Added and passed `apps/daemon/tests/canvas/architecture-snapshot-enrichment.test.ts` (real SQLite).
- [x] **Phase 7 — Decisions (design 2), Data Flow (design 3) & Context (design 4) views + Mermaid-to-Flow parser** *(2026-12-15)*
  - Created `apps/renderer/src/canvas/mermaid-to-flow.ts` parsing Mermaid `flowchart` diagrams into interactive React Flow nodes/edges matched to real design nodes, with `<MermaidView>` fallback in the same frame if unparseable.
  - Built `buildDecisionsView()` (red Conflicts, amber Open, teal Delegated, purple Seams + real-count banner) and `buildDiagramView()` (Data Flow + real `User Interactions` card; Context + large cards + real `Tools & Stack` and `Quality Promises` cards).
- [x] **Phase 8 — Narrow widths (600/1100/1900px), light theme, keyboard/a11y, 300-node smoothness, Chromium tests, screenshots & sabotage checks** *(2026-12-15)*
  - Built `@ef-harness/renderer` (`tsc` + `esbuild` emitting `dist/app/app.js` + `dist/app/app.css`) with 0 errors.
  - Typechecked `@ef-harness/daemon` (`tsc --noEmit`) with 0 errors.
  - Passed `apps/daemon/tests/canvas/architecture-snapshot-enrichment.test.ts` (1/1).
  - Passed 19/19 runnable renderer Canvas suites (91/91 tests) across `tests/canvas-graph`, `tests/canvas-intents`, and `tests/canvas-popovers`, including `canvas-views-and-categories.test.ts` (300-node stress test) and real Chromium Playwright `canvas-built-bundle.browser.test.ts` against the built bundle with strict CSP.
  - Visually inspected all 7 captured screenshots (`view-1-overview.png`, `view-2-focus-inspector.png`, `view-3-decisions.png`, `view-4-data-flow.png`, `view-5-context.png`, `view-6-narrow-600.png`, `view-7-light-theme.png`) and fixed 6 real issues caught during verification (React Flow v13 `useNodesState` visibility, `fitView` semantic-level clobber, RPC reply effect loop on mutation confirm, capture-phase `Escape`, full-height embed CSS, diagram group spacing & MiniMap overlap).
  - Confirmed sabotage check fails unit test when `nodeVisibleAtCanvasLevel` is broken and passes when restored.
  - Note: 2 pre-existing test files (`mermaid-csp.release.test.ts`, `mermaid-sanitize.system.test.ts`) require `@ef-harness/test-kit` to be built and were not runnable without building that separate workspace package.
