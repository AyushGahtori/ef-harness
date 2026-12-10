# EF Harness — "The Reef" Swarm View (Product Spec, owner-supplied)

> Source of truth for Vision §8. Supplied by the product owner on 2026-12-07.
> Planner decisions for the open questions are in §13 at the bottom.
> Path adaptation: this repo's renderer lives in `apps/renderer` (not `apps/desktop/src/renderer`).
> Swarm code goes in `apps/renderer/src/swarm/`. There is no zustand dependency: use a pure reducer plus a tiny
> subscribe/getState store (no new runtime deps unless unavoidable). React 19 and pixi.js 8 are already deps.

## 0. TL;DR

The EF Harness window has two parts:

- **The Reef** (stage, left/center): a pixel-art underwater room. A Head Octopus ("Inko") sits behind a front-facing 200° rounded table. He never moves; only his face changes with the pipeline's mood. Behind him stands the **Context Bottle**, a glass cylinder with a domed top, full of water, crackling electricity and drifting glyphs (`@ # $ % & * { } < >`). It shows the project context. Up to 10 Worker Octopi ("Octlings") swim between their own benches and the table. They ask for info, get a glowing message envelope with a cute hand-off animation, swim back and work. A small speech bubble above each one says what it is doing.
- **The Side Panel** (right): a near-copy of the Antigravity Swarm panel, with tabs Overview · Board · Members · Graph · Context. It is the source of truth: neat, readable, no clutter, and every fact readable at a glance.

**The scene is the feeling. The panel is the facts. Both read from the same event stream.**

## 1. What we copy from the Antigravity Swarm panel

| Quality | How Swarm does it | Rule for EF Harness |
|---|---|---|
| Neat | Each card holds one idea: Goal, Running, Tasks done, Threads, Team | One card = one concept. No card holds two lists. |
| No clusters | Vertical rhythm, 12px radius cards, 1px borders, padding | 16px card padding, 12px gap, 1px `#26262a` border |
| Readable first time | Bold title, one grey line, then "Now: Read state.sql" | Every row is Title → one-line summary → current action (verb + object) |
| Status at a glance | Colored dot + word, mini progress bar, spinner | Status = dot + word + bar. Never color alone. |
| Identity | Pixel avatar with its own hue and a @handle chip | Every worker gets an octopus avatar with a unique hue and a @handle chip |
| Calm truncation | Long text ends in … and expands on click | Single-line clamp everywhere, full text in expander/tooltip |
| Live but not noisy | One green "● Live" pill. Sleeping members show z | Same. Idle workers show z and are dimmed to 70%. |
| Replay | Timeline scrubber (⏮ ◀ ▶ ▶▶, "7 posts over 13m 17s", pacing, 1×) | The Reef gets the same scrubber |
| Cute | Pixel art on a serious dark UI | Pixel art only in avatars and the stage. Panel chrome clean and modern. |

Golden rule: the cute stuff never sits on top of information.

## 2. Window layout

```
┌───────────────────────────────────────────────────────────────────────────────┐
│ ◉ EF Harness  ▸ Project: my-app   Phase: Discovery ▸ Spec ▸ Arch ▸ Plan ▸ Build   ● Live  ⛶ ◧ │
├──────────────────────────────────────────────────────────┬────────────────────┤
│        THE REEF (pixel stage, integer-scaled)            │ Pipeline   ●Live    │
│   [bench]  [bench]        ┌──────┐        [bench] [bench]│ Overview Board ...  │
│      🐙       🐙          │BOTTLE│           🐙      🐙   │ GOAL card           │
│   [bench]                 └──────┘              [bench]  │ Running card        │
│      🐙                  (  HEAD  )               🐙     │ X of Y done card    │
│   [bench]          ╱   200° TABLE (front) ╲      [bench]  │ Threads             │
│  ⏮ ◀ ▶ ▶▶ ───────────────●──────── ● Live   1×  Even ▾   │ The team [avatars]  │
└──────────────────────────────────────────────────────────┴────────────────────┘
```

- Stage: fills remaining width, 16:9, letterboxed with background color.
- Side panel: 380px default, resizable 320–560px, collapsible (◧). When collapsed, stage gets a floating mini status pill.
- Fullscreen (⛶) hides app chrome.
- Narrow windows (< 900px): panel becomes a bottom drawer.

## 3. The Reef: scene specification

### 3.1 Rendering basics
- Internal resolution 480 × 270 logical px. Scale by largest integer factor that fits (×2/×3/×4), letterbox. Nearest-neighbor only. Round sprite positions to whole logical px every frame.
- One locked 32-color palette (deep-sea blues, coral accents, plus 10 worker hues).
- Layers back→front: background (gradient `#0a1424`→`#0f2238`, slow god-rays, kelp 4-frame sway) · ambient (bubbles ≤30 pooled, plankton) · Context Bottle · Head · far-row benches/workers · table (covers Head's lower body) · near-row workers + workers in transit · effects (envelopes, sparkles, ink puffs, link lines) · speech bubbles (always on top, collision-resolved) · selection ring + hover tooltip.

### 3.2 The table
- Front-facing 200° arc, open side away from viewer, Head in the middle.
- Coral/driftwood top, lighter rim highlight, soft shadow.
- Hand-off pad: glowing pad at front-center. 5 docking slots along the outer rim so workers can queue without overlap.
- Paper stack height = number of open tasks. Tiny shell "bell" rings when the user is needed.

### 3.3 Head Octopus ("Inko")
- 64×64. Never moves position. Only face layers change (eyes, brows, mouth, blush, sweat, emote). 2-frame blink every 3–6s random. Optional 1px breathing every 2s. Tiny captain hat/crown.

| Mood | Face | Extra | Trigger examples |
|---|---|---|---|
| neutral | soft eyes, small smile | — | default |
| focused | half-lidded, … emote | bottle electricity faster | ≥1 worker running |
| happy | ^ ^ eyes, open smile | — | task completed |
| joyful | sparkly eyes, big smile | confetti from bottle 2s | phase completed, all tests green |
| proud | closed-eye smile, blush | small star | whole pipeline done |
| curious | one raised brow, ? | — | user question needed |
| worried | wobbly mouth, sweat drop | — | retries, budget > 80%, slow worker |
| sad | droopy eyes, tiny tear | bottle dims | task failed, worker crashed |
| angry | puffed cheeks, red tint, 💢 | ink puff, red sparks | repeated failures, build broken, budget exceeded |
| sleepy | closed eyes, z z | bottle glow low | nothing for 2+ minutes |

All moods stay cute.

### 3.4 The Context Bottle
- Behind the Head, taller than him. Cylinder + dome, glass outline, 1px highlight, cork/metal cap.
- **Water level = context fill**: share of the project's knowledge budget filled (discovery answers, spec, architecture docs, decisions), normalized vs planned size. Rises with an easing wave over 600ms.
- **Electricity arcs**: rate tracks in-flight model calls. None → one faint arc every few seconds. Busy → several flicker.
- **Glyphs**: ~1/s near the bottom, float up, fade, wobble. Meaningful when tied to an event, random muted filler otherwise:

| Glyph | Meaning |
|---|---|
| @ | message/mention between agents |
| # | file read or written |
| $ | model call billed |
| % | progress changed |
| & | dependency/link added |
| { } | spec or contract updated |
| <> | code generated |
| ! | warning/error (red) |
| ? | open question |

- Glow color matches Head mood (blue normal, gold celebration, red sparks angry, dim sleepy). Click → Context tab.

### 3.5 Worker Octopi ("Octlings")
- 32×32, same species, smaller/rounder. Unique hue from 10 slots (teal, cobalt, coral, mint, violet, amber, rose, lime, sky, peach) + role accessory (goggles = tester, pencil = spec, hard hat = builder, magnifier = discovery, scroll = planner).
- Up to 10 benches in a symmetric fan: 3 far-left, 2 near-left, 3 far-right, 2 near-right. Bench = coral desk with color flag + tiny screen glowing while working. Screen 3-frame mini-anim per action: typing (code), page flip (read), test tube (test), gear (tool call).

State machine:
```
spawn → ARRIVING (swim in from top pipe, splash) → IDLE_AT_BENCH
IDLE_AT_BENCH --needs context--> SWIM_TO_TABLE → REQUESTING ("need: auth schema")
  → RECEIVING (hand-off §3.7) → SWIM_TO_BENCH (envelope above head) → WORKING
WORKING → DONE (✓ + confetti, then SLEEPING "z") | WAITING | ERROR → (retry) IDLE_AT_BENCH
DONE/SLEEPING --new task--> IDLE_AT_BENCH
removed → DESPAWN (waves, swims up and out)
```
- Movement: cubic béziers, ±2px sine bob, ~60 logical px/s, 2-frame squash-and-stretch. Route around table ends, never cross the Head.
- SLEEPING: z, colors dimmed to 70%. WAITING: dashed amber line to the worker it waits on. ERROR: ink puff, sweat drop, red ! bubble, wobble ×3. DONE: green ✓ bubble, 6 confetti px, bounce, then sleep.

### 3.6 Mood engine (pure function, evaluated each second, min hold 2.5s)
Priority, highest wins:
1. angry: ≥2 failures in last 60s, budget exceeded, or build broken
2. sad: 1 failure in last 30s
3. curious: user question pending
4. joyful: phase completed in last 4s
5. proud: pipeline complete
6. happy: task completed in last 4s
7. worried: retries in flight, budget > 80%, or worker over time estimate
8. focused: ≥1 worker running
9. sleepy: no events for 120s
10. neutral

Transitions: 2-frame cross-fade on face layer only.

### 3.7 Hand-off animation (~1.6s total, signature moment)
1. Worker docks at a table slot, raises tentacle. Bubble pops (scale 0→1.15→1, 180ms): "need: DB schema".
2. Head blinks and nods (face-only, eyes ^ ^ 1 frame).
3. Glowing orb rises from bottle, arcs over Head (bézier, 500ms), trails 3–4 glyphs matching info type (`{ }` spec, `#` files).
4. Orb lands on pad, folds into envelope/scroll (4-frame pop) + 6-px heart/sparkle burst.
5. Envelope snaps above worker's head, worker wiggles (2 frames), bubble → "got it ✨".
6. Worker swims back with envelope bobbing; at bench envelope opens (3 frames), bench screen turns on.
7. Bottle level dips 1px and refills (cosmetic).

Reverse (report back / [done]): worker swims to table, drops envelope on pad, envelope flies into bottle, water rises, Head goes happy.

### 3.8 Speech bubbles
- Rounded pixel 9-slice bubble, tail to speaker. Fill `#f4f1ea`, text `#1b1b22`, pixel font 8px logical.
- icon + ≤ 28 chars from worker's current action: `📖 Read state.sql`, `⌨ Write gateway.ts`, `🧪 Run tests 12/14`, `❓ need: auth schema`, `✓ Phase 1 done`.
- Lifetime: while action is current. Ephemeral ("got it ✨") 1.8s.
- Collision: vertical push-apart each frame, kept inside stage. >6 bubbles → low-priority collapse into a … dot, expand on hover.
- Hover worker → bubble becomes mini card: full text, task title, @handle.

### 3.9 Interaction
- Hover worker/bench: 1px hue ring + matching panel row highlights.
- Click worker: select; panel switches to Overview filtered to that worker.
- Click Head: coordinator detail (goal, phase, last instruction). Click bottle: Context tab. Click link line: opens Board message. Double-click empty stage: clear selection ("All").

## 4. The side panel (Swarm-style)

Header: project name (bold 16px), ● Live pill (green; grey "Paused" when replaying). Tabs: Overview, Board N, Members N, Graph, Context (counts grey).

### 4.1 Overview
- GOAL card: overline GOAL, bold title, one grey line.
- **Pipeline strip** (EF addition, under Goal): 5-step stepper Discovery → Spec → Architecture → Plan → Build.
- Running N card: blue dot + "Running". Rows: spinner, bold task title, current action grey, @worker chip + avatar right.
- "X of Y tasks done" card: ring progress icon, collapsible, "N threads open" right. Rows: green ✓, title (2 lines max), grey summary (1 line), worker chip.
- Threads (groups of work / pipeline phases): colored dot, bold title, status word (Moving blue, Done green, Waiting amber, Failed red), mini progress bar n/m, chevron. Expanded: description, Now line, running rows.
- The team: large coordinator card (Head avatar on hex tile + current instruction) + row of worker avatars. First avatar "All". Selecting filters Overview. Green dot active, z sleeping.

### 4.2 Board
Chronological feed of every agent message (coordinator briefs, [done] reports, user answers, errors). Row: avatar, `@from → @to`, `#n · 9:22 PM` right, body clamped 4 lines with fade; click expands to markdown (inline code chips). Search field + filter (member, type brief/report/question/error, phase). A new post triggers a scene link line sender→receiver.

### 4.3 Members
Search; coordinator row pinned/highlighted. Sections ACTIVE n, WAITING n, STANDING BY n, FAILED n. Row: avatar + status dot, @handle, status word, task title truncated, model name monospace right (`gpt-x · #7`), second line current action. Click → member drawer: owned files, task history, token/cost receipts (ModelGateway), last 20 actions.

### 4.4 Graph ("Reef Map")
Hex layout: coordinator hex center, one hex per thread/phase around it with that thread's worker avatars; border green when done. Legend: — Tasks done (green), — Message just sent (blue), - - → Waiting on (amber). Toggle Hive | Mentions (force graph of who messaged whom). Scrubber shared with the stage.

### 4.5 Context (what's in the bottle)
Bottle meter: fill % + breakdown bar (Discovery answers / Spec / Architecture / Decisions / Code index). Knowledge items: title, source, size in tokens, last updated, "used by" avatar stack. Recent hand-offs: "@discovery-wire took DB schema · 2m ago". Budget: tokens, cost, per-role spend from ModelGateway receipts; amber > 80%, red exceeded (same thresholds as mood engine).

## 5. Visual design tokens
```css
--bg:#0b0b0c; --surface:#141416; --surface-hover:#1b1b1e; --border:#26262a;
--text-1:#ececef; --text-2:#9a9aa2; --text-3:#6b6b73;
--blue:#3b82f6; --green:#7cc36b; --amber:#e0b44c; --red:#ef5b5b;
--radius-card:12px; --radius-chip:999px; --pad-card:16px; --gap:12px;
font-family: "Inter", system-ui;          /* UI 13–14px, titles 15–16px semibold */
font-family: "JetBrains Mono", monospace; /* model names, ids, paths */
font-family: "m5x7" / "Pixelify Sans";    /* scene bubbles only (bitmap font) */
```
Chips: 16px avatar + @handle on surface-hover, 1px border. Avatars: pixel art on hue-tinted tile, 12px rounded square, 28px lists / 48px team row. Panel motion: 150–200ms ease-out only.

## 6. Architecture & data flow

### 6.1 Truth vs theatre
- Store is truth; panel renders it immediately.
- Scene Director is theatre: state changes → ordered animation queue per actor (one per worker + global for Head/bottle).
- Bursts: coalesce — skip intermediate swims, "poof" teleport to latest state, merge repeated bubbles. Scene never > ~3s behind truth.
- Replay feeds stored events through the same reducer + director, DB timestamps, Even/Real pacing at 1×/2×/4×.

### 6.2 Event contract (`packages/shared-contracts/src/swarm-events.ts`)
```ts
export type WorkerId = string;
export type ThreadId = string;
export type SwarmEvent =
  | { t: 'swarm.started';   at: number; goal: { title: string; summary: string }; phases: PhaseInfo[] }
  | { t: 'thread.upserted'; at: number; thread: ThreadInfo }
  | { t: 'worker.spawned';  at: number; worker: WorkerInfo }   // hue slot, role, model, threadId
  | { t: 'worker.status';   at: number; id: WorkerId; status: WorkerStatus }
  | { t: 'worker.action';   at: number; id: WorkerId; verb: ActionVerb; object: string }
  | { t: 'context.request'; at: number; id: WorkerId; topic: string; requestId: string }
  | { t: 'context.deliver'; at: number; id: WorkerId; requestId: string; itemIds: string[]; kind: ContextKind }
  | { t: 'context.updated'; at: number; fill: number; items: ContextItemSummary[] }   // 0..1
  | { t: 'board.post';      at: number; post: BoardPost }    // from, to[], body(md), seq
  | { t: 'task.completed';  at: number; id: WorkerId; taskId: string; summary: string }
  | { t: 'task.failed';     at: number; id: WorkerId; taskId: string; error: string; retrying: boolean }
  | { t: 'waiting.on';      at: number; id: WorkerId; on: WorkerId | 'user'; reason: string }
  | { t: 'phase.completed'; at: number; phase: PipelinePhase }
  | { t: 'budget.updated';  at: number; usedUsd: number; limitUsd: number; tokens: number }
  | { t: 'question.pending';at: number; questionId: string; text: string }
  | { t: 'worker.removed';  at: number; id: WorkerId };
export type WorkerStatus = 'arriving'|'idle'|'working'|'waiting'|'done'|'error'|'sleeping';
export type ActionVerb   = 'Read'|'Write'|'Edit'|'Run'|'Test'|'Search'|'Think'|'Ask'|'Plan';
export type ContextKind  = 'discovery'|'spec'|'architecture'|'decision'|'code'|'file';
export type PipelinePhase= 'discovery'|'spec'|'architecture'|'planning'|'build';
```

### 6.3 Daemon mapping
| Daemon signal | SwarmEvent |
|---|---|
| Pipeline phase transition (ProjectRuntimeManager) | thread.upserted, phase.completed |
| Coordinator assigns work / spawns a runtime worker | worker.spawned + board.post (brief) |
| Runtime adapter tool call (read/write/run) | worker.action |
| Worker asks coordinator/context store | context.request → context.deliver |
| Discovery answers / spec / architecture persisted | context.updated |
| ModelGateway usage receipt | budget.updated (+ $ glyph) |
| Worker [done] report | board.post + task.completed |
| Errors / BudgetExceededError / test failure | task.failed |
| Discovery needs the user | question.pending (Head curious, bell rings) |

Throttle worker.action to ≤ 4/s per worker at the source.

## 7. Tech
Panel: React 19 (existing renderer stack). State: pure reducer `(state, SwarmEvent) → state` + tiny store. Scene: PixiJS v8, `TextureStyle.defaultOptions.scaleMode = 'nearest'`. Sprites: Aseprite JSON hash atlas (placeholder generated shapes first). Tweens: in-house tween + bézier util. Fonts: Inter, JetBrains Mono, one bitmap pixel font (Pixi BitmapText). Persistence: `swarm_events` table in project SQLite.

Perf: 60fps integrated GPU, < 3% CPU idle. Pause ticker when hidden/minimized. Pools: bubbles ≤ 30, glyphs ≤ 12, confetti ≤ 40. Cache BitmapText; redraw only on change.

## 8. Accessibility & comfort
Reduced motion (OS or app toggle): no swimming, teleport with fade, no confetti, static arcs; emotions still change. Stage `aria-hidden` + live region announcing important changes. Status never color-only. Sound optional, off by default (bubble pop on hand-off, chime on phase done, low bloop on error).

## 9. File structure (adapted to this repo)
```
apps/renderer/src/swarm/
  SwarmView.tsx            # stage + resizable panel
  store/{swarmStore.ts,reducer.ts,selectors.ts}
  mood/moodEngine.ts
  panel/{PanelHeader.tsx,Tabs.tsx}
  panel/overview/{GoalCard,RunningCard,TasksDoneCard,ThreadsList,TeamRow,PipelineStrip}.tsx
  panel/board/{BoardFeed,BoardPost}.tsx
  panel/members/{MembersList,MemberDrawer}.tsx
  panel/graph/{HiveGraph,MentionsGraph}.tsx
  panel/context/ContextTab.tsx
  panel/common/{WorkerChip,Avatar,StatusDot,MiniProgress,Clamp}.tsx
  reef/ReefCanvas.tsx
  reef/director/SceneDirector.ts
  reef/actors/{HeadOctopus,WorkerOctopus,ContextBottle,Table,Bench}.ts
  reef/fx/{Envelope,Bubbles,Particles,LinkLines,SpeechBubble}.ts
  reef/layout/slots.ts
  reef/paths/bezier.ts
  replay/{Timeline.tsx,replayController.ts}
  dev/SwarmSimulator.ts    # dev-only scripted run, named as a double
packages/shared-contracts/src/swarm-events.ts
apps/daemon/src/swarm/swarm-event-emitter.ts
```

## 10. Assets (placeholder generated shapes first; art swappable later)
Head body 64×64 (+2f breathe) · face layers 10 moods, blink 2f, nod 1f · Worker 32×32 idle 4f/swim 6f/work 4f/happy 3f/error 3f/sleep 2f/wave 4f, palette swap · accessories 16×16 ×5 · Bottle 48×80 (glass, cap, water mask, 4f wave, 3 arcs) · Table ~220×70 + pad 4f · Bench 40×32 (screen off/on, 4 anims ×3f) · Envelope 12×10 fold 4f/open 3f · Bubble 9-slice + tail · FX (bubbles, sparkles, hearts, confetti, ink puff 5f, ✓ ! ? z 💢) · Background 480×270 (gradient, 3 kelp layers 4f, rays) · Panel avatars 32×32.

## 11. Build phases (each shippable)
| # | Phase | Done when |
|---|---|---|
| 0 | Contract & emitter: swarm-events.ts, daemon emitter, IPC relay, swarm_events table | A scripted pipeline run produces a correct event log in SQLite |
| 1 | Store + panel (Overview, Members, Board) | Panel matches the Swarm layout, no scene yet |
| 2 | Static Reef: canvas, integer scaling, bg, table, Head neutral, bottle + glyphs, benches | Crisp at ×2/×3/×4; ~1 glyph/s |
| 3 | Living workers: state machine, swim paths, bench screens, bubbles | 10 simulated workers, no overlapping bubbles, 60fps |
| 4 | Hand-off & mood | Hand-off ≤ 1.6s; mood correct for every trigger in §3.6 |
| 5 | Graph + Replay | Scrubbing replays identically in stage and graph |
| 6 | Context tab + budget | Budget > 80% → worried, exceeded → angry; panel agrees |
| 7 | Polish: reduced motion, hover/selection sync, fullscreen, optional sound | A new user can tell what each worker does within 5s |

## 12. Edge cases (all must be handled)
- More than 10 workers: cap 10 active in the room; the rest queue as "Standing by" in a little line at the door; the panel shows all.
- Worker removed mid-animation: finish current swim quickly, wave, leave.
- Very long action text: clamp in bubble, full text in panel.
- App reopened mid-run: rebuild state from `swarm_events`, place workers at their current spot with no replay animation.
- No context yet: bottle nearly empty, few random glyphs, Head curious.
- Daemon disconnects: Live pill grey "Reconnecting…", Head sleepy with …, panel banner.
- Out-of-order / duplicate events (same seq) must be idempotent in the reducer.
- Unknown event `t` must be ignored safely (forward compatibility), never crash the panel.

## 13. Planner decisions on the open questions (defaults; owner may override)
1. Names: **Inko** (Head) and **Octlings** (workers).
2. Workers are tied to **pipeline roles** (discovery, spec, architect, planner, builder, tester) for the accessory; hue is assigned per worker slot (stable per worker id).
3. Sound: implemented, **off by default**.
4. Clicking a worker: **info only** in v1 (pause/retry/message stay in chat + slash commands).
5. Art: **generated placeholder sprites** in v1, drawn procedurally or as small PNG atlases; layout/timing independent of art.
6. Theme: **dark only** in v1.
