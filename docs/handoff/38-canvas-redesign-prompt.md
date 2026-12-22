# Task: rebuild the EF Harness Canvas to match the new designs, with everything working

## 0. What you are doing

EF Harness is a Windows desktop app (a fork of OpenCode plus a local service). The **Canvas** tab is the map of the design EF worked out before writing code: features, parts, data, pages, decisions and how they connect. Today it renders as unstyled HTML with dead buttons. Rebuild it so it looks **exactly** like the designs in `docs/handoff/38-canvas-designs/` and every visible control does what it says.

Open all ten images before writing code.

| File | Shows |
|---|---|
| `design-5-overview.webp` | **The base screen**: sidebar, both toolbar rows, grouped map, minimap |
| `design-1-inspector.webp` | A feature selected: focused map and the Node Inspector |
| `design-2-decisions.webp` | Decision filters on: conflicts, open decisions, delegated choices, seams |
| `design-3-data-flow.webp` | The data flow diagram as an interactive map |
| `design-4-context.webp` | The context (big picture) diagram as an interactive map |
| `old-1.png` to `old-5.png` | The broken screen being replaced |

## 1. Repo rules

- Work in `ef-harness` on branch `feat/coding-engine`. It holds a lot of uncommitted work: do not commit, push, reset, stash or switch branches.
- The Canvas is in `apps/renderer` (React 19, `@xyflow/react` 13, `elkjs`, `mermaid`). The service is `apps/daemon`.
- Never push `../ef-harness-app`; its `origin` is upstream OpenCode. You should not need to change it.
- Windows. Run tests with at most 2 workers; the laptop crashes under load.
- Add no dependency without asking. CSP is `default-src 'self'`: no CDN, web fonts or remote images. Draw icons as inline SVG.

## 2. Why it is broken (confirm, then fix)

1. React Flow's stylesheet is never imported and `app/shell.css` has no Canvas rules. Import `@xyflow/react/dist/style.css` and add `canvas/canvas.css` (the bundler already collects CSS into `app.css`).
2. `app/surfaces.ts` writes the Canvas as a static HTML string (`canvasSlot.render()` uses `renderToStaticMarkup`), then `app/live-surfaces.ts` mounts a second, live React Flow under it. So there is a dead toolbar, a dead minimap, diagrams stuck on "Rendering diagram…", and then live copies. **Keep one live React root that owns the whole screen.**
3. The buttons and search box in `canvas/graph/canvas-surface.ts` have no event handlers.
4. Filtering, zoom levels, search, popovers and intent actions exist in `canvas/graph`, `canvas/popovers` and `canvas/intents`, but the live screen does not use them. Reuse them; do not write them again.

## 3. Screen layout

The designs differ in their headers. Build **one** screen, using design 5 as the frame:

- **Header**: breadcrumb `<project> / Canvas`, then `> <view name>` inside a view. Status pill on the right.
- **Left sidebar** (about 300px, collapsible): search box, then category rows with icon and count, each expandable to its items.
- **Toolbar row 1**: All, Open / Needs Decision, Conflicts, Chosen For You (Delegated), Working, Held, Done; each with a count when above zero. Zoom −, percent, +, and fullscreen on the right.
- **Toolbar row 2**: Today | Change | Both; Level 1 to 4; Auto-arrange layout; Minimap switch.
- **Canvas**: fills the rest, dotted background, minimap bottom-left, zoom stack in design 1.
- **Node Inspector**: right panel, about 580px, only while a node is selected.

Do not draw window chrome (the macOS dots and tab strip in the mockups). The app draws its own.

The Canvas usually sits in a narrow side panel. Use the panel's width, not the window's. Below 1100px collapse the sidebar to a button and lay the inspector over the canvas; below 700px wrap or scroll the toolbars. Nothing may cause sideways page scrolling.

## 4. Visual style

Match the images; sample colours from them. Starting values: background `#0a0e17`, panel `#131a26`, card `#1b2332`, border `#2a3446`, text `#e6e9f0`, muted `#8a93a6`, purple `#7c6cf0`, teal `#2dd4bf`, amber `#f5b740`, red `#ff5a47`, blue `#5b9dff`, green `#34c77b`. Put them in CSS variables. System font stack. Card radius 8–10px, panel radius 12px, 1px borders, soft coloured glow on highlighted cards, dot grid 24px.

- **Cards**: icon, title, small subtitle (`Stored Data`, `Building Block`, `Event`, `Home Route`).
- **Selected card**: double gradient border (teal to purple), corner brackets, `[FEATURE]` chip, level and build state line.
- **Groups** (designs 2 and 5): tinted rounded containers with a capital title.
- **Pills**: pages blue, user actions amber, building blocks and data teal, events and tools purple.
- **Edges**: smooth curves, round handles, arrowheads, coloured by group, with a small label chip only when the edge has a real type. Conflict edges red with a warning badge; open-decision edges amber.
- **Motion**: 150–200ms on hover, selection and view changes; none under `prefers-reduced-motion`.
- The designs are dark. Keep the app's light theme readable with a second set of the same variables.

## 5. Views

One map, five states. Back/Escape returns to the overview.

1. **Overview** (design 5): groups for Pages & User Entry, Core Application Features, Building Blocks, Stored Data & Events, Tools & Deps, plus thumbnail cards for each diagram. Clicking a thumbnail opens that diagram view.
2. **Focus** (design 1): click a node. It moves to the centre; inputs (user actions, routes) on the left, everything it touches on the right, seams beyond them. Unrelated nodes hide. The inspector opens.
3. **Decisions** (design 2): when Open, Conflicts or Delegated is on. Red conflicts group, amber decisions group, teal delegated group, purple seams group, connected to the nodes they affect. A banner states the real counts.
4. **Data flow** (design 3): the `data_flow` diagram as React Flow cards with edge labels, plus the User Interactions card.
5. **Context** (design 4): the `context` diagram with large cards, their contents listed inside, Tools & Stack and Quality Promises cards.

Diagrams arrive as Mermaid `flowchart` text in `diagramSource`. Parse node ids, labels, edges and edge labels into React Flow. Match a box to a design node by name to fill its card with real details. If the text cannot be parsed, show the Mermaid rendering with the same frame and zoom controls; never a blank.

## 6. Data

The service sends `{revision: {nodes, edges, viewLevel}, layout, outline}` (`canvas.architecture.snapshot`; parsed in `canvas/graph/daemon-architecture-repo.ts`). Each node has `id, kind, title, text, fields`. Categorise by `kind` and `fields.arch_role`:

| Category | Source |
|---|---|
| Features | kind `feature`, role `feature` |
| Building Blocks | role `module` |
| Stored Data | role `entity`, `state_machine` |
| Events | role `event` |
| User Actions | role `flow` |
| Quality Promises | role `quality_target` |
| Unsettled Questions | role `open_question` |
| Pages | role `screen` |
| Seams | role `seam` |
| Tools | role `stack` |
| More (collapsed) | `adr`, `auth`, `convention`, `operations`, `risk`, `topology`, `product`, `app_area`, `doc_section` |

Verify these against `packages/planner/src/system-arch/persist-skeleton.ts`, which creates them. Show plain names (never `arch_node`, `seam:` prefixes or raw ids) with the raw id in a tooltip. Every node must be reachable from the sidebar, including any with an unknown role.

**Gaps you must close in the service**, because the screen cannot work without them:

- The published nodes carry no build state, so Working, Held and Done would always be empty. Add each node's task state (the mapping is in `canvas/graph/state-db-node.ts`) and update it live during a build.
- Conflicts, delegated choices and open decisions must come from the project's real records (`basis`, `fields.conflict`, open questions). Include them in the snapshot.
- Today / Change needs `fields.layer` or `basis`. Where a project has no existing code, disable the switch and say why.
- The service drops edges whose ends are not on the Canvas. Check that real connections (feature to data, event and page) survive. If the design records hold no link, do not invent one; show the node unconnected.

## 7. Every control

| Control | Behaviour |
|---|---|
| Search | Filters as you type over title and text; highlights matches, dims the rest, shows a count; Enter cycles and centres; Escape clears |
| Sidebar row | Expands; clicking an item centres and selects it |
| Status chips | One at a time; All resets; real counts |
| Today / Change / Both | Filters by layer |
| Level 1–4 | 1 features only; 2 adds building blocks; 3 adds data, events, pages; 4 adds everything. Zooming changes the level too, and the pill follows |
| Auto-arrange | ELK layout again for unpinned nodes (`canvas.layout.clearUnpinned`), animated, then fit |
| Minimap | Shows/hides; draggable to pan |
| Zoom −/%/+, fit, fullscreen | Work; percent is live |
| Drag node | Saved with `canvas.layout.upsert`; survives restart |
| Click / Ctrl-click | Select one / several; several shows Ask, Change, Explain combined impact, Clear |
| Ask EF Harness about this, and the bottom input | Sends to the chat with the selected node attached (`canvas.intent.ask`); the answer is visible |
| Change Feature, Add Child Node, Remove / Defer, Correct | Go through `canvas/intents`; show what will change and ask before changing |
| Explain Impact | `canvas.intent.impact`; affected nodes highlight and are listed |
| View Code | Only when the node has `filePath`; opens it at `line`. Otherwise disabled with "Nothing built yet" |
| Inspector sections | Stored Data, Events, Quality Promises, Seams, Related Decisions (Open/Resolved), each from real links; chips jump to the node; hide empty sections |
| Status pill | True state only: Loading, Up to date, Updating, Offline. Never "Verified" |
| Keyboard | Tab and arrows move between nodes, Enter opens, Escape closes, `/` searches, +/− zoom |

Keep a screen-reader list of nodes, visually hidden. Do not show it as page content.

The Canvas runs inside an embedded page. Check which calls it is allowed to send (`app/live-port.ts`, `app/embed.ts`) and wire each action end to end; a button that only logs is a failure.

## 8. Mockup content that must not be copied

The designs show **look and behaviour**, not facts.

- Never hard-code to-do app names, counts, conflicts or options. Everything comes from the open project.
- Invented or wrong in the images: "Auth & Session via local storage", "React 18", "100 char / 255 char", "Synced & Verified", the garbled Quality Promises sentences, the sparkle mark in the corner.
- A question with no stored options shows none. An open question is not a conflict.

## 9. States

Loading skeleton; "No design yet. Answer the questions in chat and the map appears here."; error with Retry; a project with one node; a project with 300 nodes (stays smooth: memoised nodes, `onlyRenderVisibleElements`); long titles truncate with a tooltip.

## 10. Order of work, and proof

1. One live root and stylesheets. 2. Card, edge and group styles. 3. Toolbar, sidebar, search, filters, levels, minimap, zoom. 4. Inspector and focus view. 5. Actions. 6. Service data. 7. Decisions, data flow and context views. 8. Narrow widths, light theme, keyboard.

After each step, open the screen with realistic data in a real browser, take a screenshot, and compare it side by side with the design. Never launch the app against the real user profile; use a throwaway one.

Tests (update `apps/renderer/tests/canvas-graph`, `canvas-intents`, `canvas-popovers`):

- Real Chromium: every control in section 7 changes what is on screen or sends the right call with the right arguments.
- Layout: no overlapping cards, no sideways scroll at 600, 1100 and 1900px; nodes have non-zero size and distinct positions.
- Screenshots of all five views, saved and reviewed by you.
- Each fix has a sabotage check: break it and confirm a test fails.
- Test with the built app's renderer bundle, not only source (`pnpm --filter @ef-harness/renderer build`).

## 11. Done means

All five views match their designs; no control is decorative; the data is the real project's; diagrams never stay on "Rendering"; typecheck, lint and canvas tests pass.

Report plainly: what matches, what differs from the designs and why, what you did not verify, and side-by-side screenshots.
