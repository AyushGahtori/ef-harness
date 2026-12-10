# AI office, shared database, and how the agents coordinate

One copy of the design. The animated office, the Board, the records room (the SQLite knowledge database), how workers collect a brief, and how the coordinator keeps them from writing over each other.

Source files, in order:
- architecture.md
- office-view.md
- research\office-view-prior-art.md
- build-cockpit.md
- cockpit-and-office.mmd
- knowledge-database.md
- research\knowledge-db-consistency.md
- knowledge-slicing.md
- research\context-slicing.md
- linked-graphs-design.md
- coordinator-and-recovery.md
- planning-and-crew.md
- task-and-skill-architecture.md
- agent-handoffs.md
- parallel-feature-integration.md
- agent-graph-routing.md
- routing-design.md
- build-pipeline.md
- database-design.md
- kernel-schema-and-protocol.md


---

# SOURCE: architecture.md

# Coding harness architecture

A developer can describe a project for an hour and still leave an important choice unstated. The harness turns the conversation into decisions with evidence, asks about gaps that change the build, and gives each worker just the information it needs. The developer sees one chat and a readable architecture. Behind it, the harness tracks which rule, task, test and agent each change affects.

Start with the [README](README.md) for orientation and the [roadmap](roadmap.md) for build order. The end-to-end assembly line is in [build pipeline](build-pipeline.md).

**Design, not an implementation report.** This is the proposed contract for the first desktop version. It keeps automatic progression through discovery and planning, independent task batches and planner-led integration; the first build of a project waits for the developer's **Start build** on the plan preview. The review changed who may commit a decision, what counts as complete, and what qualifies as a verified feature. [End-to-end graph](harness-architecture.svg) · [Editable Mermaid](harness-architecture.mmd) · [Review decisions and failure scenarios](architecture-review-decisions.md)

## 1. One conversation, two ways to start

Minute zero has two steps. **Connect AI:** pay per token with API keys, use a plan the developer already pays for (Sign in with ChatGPT; or the developer's own Copilot, Cursor or Gemini CLI login, which our harness supervises without an AI of its own; Claude is used with an API key only), or run a local model. Plan work is budgeted in *allowance*, API work in dollars, under one reservation rule. **Pick a folder:** Git is required and bundled; an empty folder gets a repo, a dirty one gets a read-only snapshot, and the developer's checkout is never touched. The app is a window over a per-user background daemon, so closing the window never kills a build; every agent command runs in an OS-enforced sandbox with no direct internet. [Provider connections](provider-connections.md) · [Agent runtime adapters](agent-runtime-adapters.md) · [Workspace and Git](workspace-and-git.md) · [Desktop app](desktop-app.md) · [Sandbox and security](sandbox-and-security.md) · [Worker loop](worker-loop.md) · [App shell and governor](app-shell-and-governor.md) · [Kernel schema and protocol](kernel-schema-and-protocol.md) · [External intake](external-intake.md)

The developer can type or dictate. **Talk it through** shows all five prompts with examples folded. **One question at a time** opens the current example. Either mode accepts one long story, skipped questions and answers arriving out of order. Dictation becomes local text only; a pause, even a long one, never submits. The architecture canvas updates once, after Send, with changes highlighted. Only submitted input can change scope, plans or worker assignments. The canvas beside the chat is clickable: select a box and talk about it. [Interactive architecture](interactive-architecture.md)

The five prompts ask: **What are you building? Who needs it and why? What happens in one successful use? What must the first demo prove? What is fixed and what may we choose?** For the workflow question, “staff submit lunch choices and the kitchen sees totals by dish” is enough: actor, action, observable result. We can learn who may edit after cutoff later. “Choose a free local database for this demo” delegates a bounded choice. “I don’t know” asks for help; an empty answer supplies no evidence. [Opening rubrics, versioned prompts and examples](opening-prompts.md) · [First-run experience](project-discovery.md)

For an existing codebase, index relevant docs, entry points and tests at a pinned commit. Keep what the repo *does today* separate from what the developer *wants next*. Preserve source path, revision and span so another worker can check a claim without rereading the entire project. The five prompts become five change prompts prefilled from a free local scan, and test health is measured once in an isolated copy. [Brownfield discovery](brownfield-discovery.md)

## 2. Select the next questions and establish readiness

The opening reviewer proposes the project domains. Code unions shared and matching domain indexes, then filters the versioned catalog by applicability, prerequisites, previous answers and deferrals. For each batch, pick the question with the greatest additional coverage, remove that coverage from a temporary scoring set, then score again. With 200 eligible questions and five slots that is at most 1,000 candidate scores; the resolver sees only the chosen entries, their rules and the relevant evidence. Use ordinary sets first; benchmark multiword bit masks before optimizing. Two or three questions may suffice for a feature change. If a needed decision has no entry, specialize or combine nearby general questions, or draft a new project-local question and rubric. Promotion to the shared library is a separate editorial decision.

Three small, versioned prompts do distinct jobs: **opening review** finds enough to start asking useful questions; **batch resolution** proposes one answer per criterion; **clarification** explains or asks about one remaining gap in the user's words. A cheap model is a candidate for these roles, not presumed accurate. Check author, exact source span, revision, allowed derivation and premises. Check that the quote supports the *meaning* of the proposed value. A quote about opening a link on a phone establishes neither offline support nor native apps. Superseding a premise reopens the facts that depend on it. Recommendations, retracted speech and a model’s earlier paraphrase cannot become user facts.

Show **what is known** separately from **what can start**. For example eight settled decisions out of twenty applicable ones is 40%. “Email the totals” settles channel, not recipient. Credit the known part now and clarify the other in the same batch, after submission. An explicitly deferred decision stays visible without receiving value credit. For a milestone, account for inherited project blockers and unresolved cross-cutting concerns. Defer behind a real interface only when independent work can proceed without guessing. Scope additions get a new baseline with an explanation. An empty scope or a percentage rounded to 100 cannot pass a readiness check.

Every batch offers **Accept all recommended**, and **Autopilot** keeps accepting recommendations until the architecture is complete, stopping only for must-ask decisions (purpose, money, personal data, identity, irreversible or legal choices). The project stage (Prototype, MVP, Production) changes the recommendations, so a prototype settles scale and compliance in one click. [Discovery depth and catalog](discovery-depth-and-catalog.md)

A short interview doesn't contain every screen state, permission and failure mode, so **spec expansion** generates them as matrices from the settled decisions, fills each cell with a recorded basis, and checks the whole set for contradictions by code before a model. Information is complete when every required cell is filled, no contradiction is open and no critical question remains. [Spec expansion](spec-expansion.md)

When all decisions **needed for the scoped architecture** are settled, including valid boundaries around deferrals, start constructing it automatically. If connecting the nodes exposes a gap, reopen it. The first build of a project waits on a **plan preview**: Phase 0 foundation, task graph, proposed crew, cost and time, with **Start build**. Later small revisions can auto-start under a threshold the developer sets. [Planning and crew](planning-and-crew.md) Coding starts only for a published task whose own prerequisites, contracts, authorization and operating budget are ready. Order the ready queue so tasks built solely on `explicit` user facts dispatch ahead of tasks that rely on `derived` or `delegated` choices, giving a zero-delay buffer while the change summary is visible. A detailed submission can pass several internal batches with zero questions shown. Keep Stop and the list of inferred or delegated decisions visible. [Selector, evidence and readiness](architecture-ideas.md) · [Selection graph](adaptive-question-selection.svg)

## 3. Two linked graphs, one writer

The **architecture graph** holds requirements, features, rules, interfaces, tasks, tests and document sections. The **runtime graph** holds project and feature planner roles, worker assignments, sessions, checkpoints and results. Typed edges distinguish “depends on” from “owns” or “verifies.” One cutoff rule can point to several consuming tasks and one responsible planner without duplicating the rule in every prompt.

For the first desktop version, a TypeScript coordinator is the sole SQLite writer for canonical graph and runtime state. Models propose typed actions; code checks identity, authority, operation ID, lease and relevant versions before applying them. The project has human-readable Markdown and Mermaid views plus a machine-readable JSON export at a named revision. They can be regenerated; editing a copy cannot secretly change a live worker’s brief. The router and workers request small, indexed graph slices from the coordinator. [Graph model and storage](linked-graphs-design.md) · [Coordinator and recovery](coordinator-and-recovery.md)

## 4. Steer without disrupting unrelated work

Keep the bottom chat enabled during discovery, planning and execution. Give submitted messages a sequence and bind replies to the question and version focused when the user started answering. Multiple planners can ask, but one focused card owns an unqualified “yes.” Retiring a question retires that binding. A mixed message can contain several ordered intents: “Pause email, and tell me whether anything was sent.” The second clause reads recorded outcomes; it never triggers a send. An explicit Stop control reaches the coordinator directly.

The four working routes are a read-only question, a current-feature change (including a bug or requested revert), a new feature, and execution control. “Maybe add uploads” in submitted, unretracted speech enters this release unless explicitly deferred. Reuse an existing feature ID for a duplicate request. Resolve a target by explicit link, selected item, names, aliases and recent topics, then expand a small neighborhood if needed. The small router proposes a destination; code follows typed ownership to its current role holder. Ask which list the user means if the evidence does not distinguish the kitchen list from customer history.

For “the kitchen wants a printed list,” compare **add print** with **replace email**. Continue work shared by both readings. Hold a task affected under every reading at a safe tool boundary; a possibly affected task may finish its bounded step, but its result cannot be accepted until the contract is settled. Avoid irreversible effects while their authority or input is in doubt. Record hold reasons separately: clarifying print never cancels a user pause. Checkpoint the current brief, worktree and effects; preserve the session where usable and rebuild its context from the new brief if a rule contradicts it. Show a short change summary with an acceptance example; no blanket approval or countdown. [Routing policy](routing-design.md) · [Agent lookup](agent-graph-routing.md) · [Steering graph](mid-build-messages.svg) · [Ownership graph](requirements-and-agent-routing.svg) · [Inference skill](skills/infer-or-ask/SKILL.md)

## 5. Plan, isolate and hand off work

Between information and code sits an assembly line: risk-triggered research with verified citations, system architecture, a master plan, then per-feature architecture and task files produced one wave ahead. Everything lives in one knowledge database; Markdown and Mermaid files are views. Graph compile refuses any plan where a requirement lacks a task and a check, and paperwork is capped at a share of the budget. Each worker gets a compiled packet of exactly the rules, contracts and edge cases its task touches, including cross-cutting rules matched by scope, and can pull more through logged read-only tools. [Build pipeline](build-pipeline.md) · [Knowledge slicing](knowledge-slicing.md) · [Prompt contracts](prompt-contracts.md) · [v1 knowledge corpus](v1-knowledge-corpus.md) · [Test environments](test-environments.md)

The project planner writes the master plan. Each feature planner writes a feature file, task files, and child tasks where justified. Leaf briefs contain behavior, paths, versioned interfaces, allowed tools, relevant skills, edge cases and independently checkable examples. UI briefs include visual and interaction states, and reference crops when supplied. The worker should be able to complete its task with the rest of the plan hidden. The planner selects required/optional versioned skills from the proposed catalog of about twenty; the coordinator provides the selected content. A task can require none.

Phase 0 builds the shared foundation first (scaffold, packages, base schema, shared types, auth skeleton, test harness, design tokens) from precise recipes a Junior model can follow. The crew is then computed per wave from the task graph's width, machine capacity, connection limits and budget, and each task gets a level (Junior, Mid, Senior, Manager) by difficulty and expected cost. For example, if a wave has twelve independent tasks and four workers fit, they can take 1–3, 4–6, 7–9 and 10–12 when effort is comparable. Reserve shared registries, migrations, lockfiles and contract wiring for their assigned owner. Where a fixture cannot replace a real dependency, make two batches. An available worker may claim **unstarted** independent work; an active task has one current lease. Give each attempt a workspace and separate ports, temporary files, browser profile and state namespace as needed. Prefer stateless fixtures, then disposable synthetic data; reserve engine copies or exclusive execution for tasks that truly require them.

Workers publish artifact references, contract versions and observed results. Peers can retrieve a specific artifact or send a focused request. A worker with a missing product decision asks its author; the author checks recorded evidence before queueing a user question. OpenCode child sessions or an OpenRouter-backed model call may perform work; neither is the source of shared state. Bound and detect circular waits. An agent summary cannot expand permissions or override the contract. [Task and skill design](task-and-skill-architecture.md) · [Agent handoffs and provider notes](agent-handoffs.md) · [Parallel feature integration](parallel-feature-integration.md)

## 6. Verify the feature independently

Before implementation, the task author or separate specification writer records expectations from the requirements, including at least one held-back example for rule-bearing logic tasks. The coordinator confirms red-before-green against the pre-change base or a trivial stub, then protects the accepted examples, runner and relevant config. Worker checks are useful during development. Acceptance comes from a clean verifier executing the pinned expectations on the submitted artifact and recording what ran. Missing or skipped required cases cannot produce a pass. A bad expectation goes back to its owner with evidence; the implementer cannot change it to pass their own code. Screens are tested through a published interaction contract (route, button names, headings), API routes through their schema, migrations against a fixture at the previous schema, and AI features through a stub-model shell test plus a judged eval set. A failed hidden check climbs a hint ladder (rule and failure type, then a fresh disclosed example, then a stronger level or the author) instead of three blind guesses. [Verification for real apps](verification-for-real-apps.md) Before verification, a deterministic static audit rejects stubs, TODOs, swallowed errors, dead controls, hard-coded data and test tampering. [Completeness gate](completeness-gate.md) Mystery bugs run as investigations (reproduce, localize, prove, then fix) and repo-wide changes as sweeps with an exclusive lease and a compiler-driven checklist. [Investigations and sweeps](investigations-and-sweeps.md)

The planner who authored the task file still owns feature integration; a successor may take over the role with a new lease. The user’s 70% connecting / 30% reviewing describes the intended emphasis, not a required ratio. The integrator wires real entry points and runs the relevant journey, using Playwright for a browser feature. For example, two separate soup orders must produce one printed row with quantity two. A project merge queue tests the combined candidate against the current target. Passing four isolated tasks is not equivalent to shipping a working feature. Attribute failures to requirement, implementation, interface, test or environment before retrying. [Verification, integrity and isolation](verification-and-isolation.md) · [Integration graph](parallel-feature-integration.svg)

## 7. Publish revisions and recover

For “move cutoff to 10:45,” traverse reverse links from the rule to its architecture section, feature plan, backend task, UI label and boundary cases. The planner proposes one change. The coordinator validates the read and write versions of affected nodes and relationships, plus semantic constraints; an unrelated change elsewhere need not force a retry. Commit canonical state, versioned briefs, event and outbox atomically. Publish labeled exports derived from that revision. If rendering a view fails, retain its revision/status and retry; never serve a mixed or stale view as current. Reject stale worker authority. Recheck outputs against the contracts actually consumed; unrelated project edits alone do not invalidate a result. Undo creates a forward revision and any required work to revert merged code. [Publication and recovery example](linked-architecture-revisions.md)

Reserve money, tokens and execution slots before dispatch. Bound calls, integration, repair and rebase loops by budget, time and signs of progress. Throttling calls for bounded backoff. An unknown outcome, such as a send timing out after transmission, requires reconciliation rather than blind retry. On restart, recover the outbox, pending effects and leases before resuming dependent work. Steps that need a person, such as provisioning an account, hold only their consumers. [Operating rules and recovery](coordinator-and-recovery.md)

Work is checkpointed at every turn boundary, so hitting a budget or plan limit parks tasks instead of failing them: the developer can add budget, switch to cheaper models, wait for a plan reset or export the unfinished branches to finish by hand. Undoing a merged feature first inventories what it added and who else uses it; shared pieces and data stay unless explicitly removed. Reopening a project days later shows a reconciled welcome-back summary and runs nothing until **Resume**. The developer's own edits in VS Code are never overwritten; “I fixed it myself” runs the same clean verification and credits them. [Stops, undo and re-entry](stops-undo-and-reentry.md) · [Editor coexistence](editor-coexistence.md)

After landing, the harness can push its branches, open pull requests, repair CI failures in a bounded loop and deploy through host adapters, with every external change recorded as an approved effect and production migrations run expand-then-contract. Project knowledge travels with the repo on an orphan `harness-state` branch, one device or teammate writes at a time, and several projects share plans and laptop capacity through one broker. [Ship and deploy](ship-and-deploy.md) · [Projects, portability and sync](projects-portability-and-sync.md)

## 8. What the developer watches during a build

The **Board** shows lanes (working, waiting on you, held, verifying, done) with one-line statuses written by code from agent events, spend meters and one inbox. Questions are answered by their owners first, de-duplicated, grouped and batched; only critical items interrupt. Secrets go into the OS vault and are injected at run time, never into worktrees, prompts or Git. The optional **Office** view draws the same state as an animated company: workers at desks by level, managers in offices, the developer as CEO receiving papers when a decision is needed. UI work shares one Phase 0 design system and can be steered by pointing at elements in a live preview. [Build cockpit](build-cockpit.md) · [Office view](office-view.md) · [UI design system](ui-design-system.md)

## 9. How we will know this helped

On the frozen Resume Changer commit, the manifest contains **73 Markdown docs; 17 whose filename stem contains “plan” or “task” total 4,906 lines**. The earlier 5,775 included local working files and is not the reproducible baseline. Line count describes the reference material, not its quality. Test whether discovery finds a real requirement (such as clearing selections on a library switch), whether an executable journey actually catches its violation, and whether fewer tokens and interruptions bought comparable or better results. Use fixed scripted turns, held-out expectations and more than one project type. Track false confirmations, missed blockers, duplicate questions, user corrections, resource cost and elapsed time. Prompts, skills, catalog packs and policies are promoted only through paired comparisons in the offline meta-lab, which also tests the harness itself by deterministic simulation with fault injection. [Meta-lab](meta-lab.md) · [External audit response](architecture-audit-response.md) [Pinned file manifest](resume-changer-benchmark.json) · [Benchmark design](routing-design.md) · [Decisions still to test](open-design-questions.md)

When this design changes, update the affected rule here, its topic document, its Mermaid source and rendered view, and the relevant discussion or acceptance scenario. Mark suggested behavior separately from behavior verified in a running harness.


---

# SOURCE: office-view.md

# Office view: your AI company at work

An optional, animated view of the build. Every agent is an office worker. Juniors, Mids and Seniors sit at desks and type, Managers run their teams from offices, and the developer is the CEO. Workers walk to the records room to fetch their brief, meet their manager when they're stuck, carry finished work to the test lab, and bring the CEO a sheet of paper when a decision is needed. It's the same live state as the [Board](build-cockpit.md), drawn as a place. Research and prior art: [office view prior art](research/office-view-prior-art.md).

## Decisions in plain words

1. **It never lies.** Every animation comes from a real event. If the office looks calm, the build is calm. If a worker is at the coffee machine, it is genuinely waiting (rate limit, allowance window or dependency), and the wall clock shows until when.
2. **It's an alternative view, not a separate system.** Board and Office read the same event stream. A toggle switches between them; the chat, inbox and top bar stay the same.
3. **Rank is visible.** Clothing and props show the level (Junior, Mid, Senior, Manager). The developer is the CEO with their own avatar.
4. **Click anything to get real details.** A character opens its worker panel; the records room opens the graph; the test lab opens verification results; the paper on the CEO's desk opens the question.
5. **Built in stages.** Version 1 is desks, states and paper-to-the-CEO. Walking, meetings and customization come after the basics are proven.

## The cast

| Character | Who it is in the harness | Look (default pixel style) | Signature props |
|---|---|---|---|
| **CEO** (you) | The developer | Custom avatar picked at setup | Big desk, inbox tray, stamp |
| **Manager** | Project planner, integrators | Suit or blazer, clipboard | Office with a whiteboard showing the feature plan |
| **Senior** | Feature planners, tricky tasks | Cardigan or smart jacket, coffee mug | Dual-monitor desk |
| **Mid** | Standard tasks | Shirt, headphones | Single-monitor desk |
| **Junior** | Mechanical tasks | Hoodie with a lanyard | Laptop desk, sticky notes |
| **Helper** | A foreign agent's own sub-agents (Codex, Claude Code, Copilot) | Small, translucent version of its parent | Sits beside the parent's desk |
| **Lab tech** | Clean verifier | Lab coat | Test bench with a red/green lamp |
| **Guard** | Kernel policy (permissions, secrets) | Security uniform | Stands at the vault and the server room door |

Each agent keeps the same character for its lifetime. Its name tag is its **agent ID plus a short title of its current task** (“A0014 · print page”), changing as it takes new tasks; no invented human names. The name tag shows the model and connection on hover (“Luna · medium · ChatGPT plan”). Desk pins in a color per connection make it easy to see which plan a team runs on, without vendor logos.

## Floor plan: rooms are parts of the system

```
┌──────────────┬───────────────────────────────┬───────────────┐
│  CEO office  │        Open-plan floor        │ Manager       │
│  inbox tray  │   pods grouped by feature     │ offices       │
│  ▣ ▣ ▣       │  [F12]  ▢▢▢   [F13]  ▢▢▢▢     │ whiteboards   │
├──────────────┤                               ├───────────────┤
│ Meeting room │                               │  Test lab     │
├──────────────┼──────────┬─────────┬──────────┼───────────────┤
│ Records room │  Break   │ Front   │  Vault   │ Shipping dock │
│ (database)   │  room ☕  │ desk 📦 │  (keys)  │ (merge queue) │
└──────────────┴──────────┴─────────┴──────────┴───────────────┘
```

| Room | System meaning | What happens there |
|---|---|---|
| **CEO office** | The developer's inbox | Papers pile on the tray; the pile height is the inbox count |
| **Open-plan floor** | Active attempts | One desk per worker, grouped in feature pods with a pod sign |
| **Manager offices** | Planners and integrators | Whiteboard mirrors the feature's task list with checkmarks |
| **Records room** | The coordinator's graph and briefs (SQLite) | Workers fetch briefs, contracts and others' results here |
| **Meeting room** | `AskOwner`, `DisputeTest`, planner–planner questions | Worker and manager sit at the table; a speech bubble shows the topic |
| **Test lab** | Clean verifier | Candidate boxes go on the bench; lamp turns green or red |
| **Shipping dock** | Feature and project merge queue | Boxes on a conveyor; a merged feature leaves on a truck |
| **Break room** | Rate limited, waiting for allowance, waiting on a dependency | Coffee machine; the wall clock shows reset time |
| **Front desk** | Human steps (install a tool, create an account) | A parcel labeled with the step waits for the CEO |
| **Vault** | Secrets in the OS vault | Locked; only the guard enters; workers never do |
| **Server room** | Local models (Ollama, LM Studio) | Fans spin when a local model is generating |

The building grows with the crew: more pods appear as more workers start, and an empty floor has dimmed desks.

## Event → animation mapping

All mappings start from the normalized events in [agent runtime adapters](agent-runtime-adapters.md#normalized-events) and the kernel's own events.

| Event | Animation |
|---|---|
| `session.started` (new attempt) | Worker walks in from the elevator to a free desk in its feature pod |
| Brief or contract read (`harness.get_brief`, `read_result`) | Walks to the records room, pulls a folder, walks back |
| `plan.updated` | Opens a notebook; sticky notes appear on the monitor (one per step) |
| `tool.requested(read/search)` | Leans in, reading; monitor shows scrolling text |
| `tool.requested(edit)` / `file.changed` | Types; monitor shows a green/red diff pattern |
| `tool.requested(shell)` running tests | Monitor shows a progress bar; worker taps the desk |
| `permission.requested` denied by policy | Guard appears briefly with a “not allowed” sign; logged |
| `AskOwner` | Worker walks to the meeting room; its manager joins; speech bubble with the topic |
| Owner answers from the record | Short meeting; both return to work |
| Owner escalates to the developer | **Manager walks to the CEO office holding a paper** (see below) |
| `subagent.started` | A helper appears at the desk |
| `submit_candidate` | Worker carries a box to the test lab |
| Verification pass | Lamp turns green; box moves to the shipping dock; worker gets a small checkmark |
| Verification fail | Lamp turns red; box returns; worker scratches its head. After repeated failures it walks to its manager's office (escalation) |
| Escalated to a higher level | A Senior walks over and takes the desk; the Junior moves to another ready task |
| Rate-limited | Walks to the break room; clock shows “~40 s” |
| Plan window closed | Several workers in the break room; wall clock shows reset time; lights dim on their desks |
| Hold (requirement change) | Worker pauses and looks at the manager's whiteboard while it updates |
| User pause | Everyone puts down their pens; a “Paused” sign hangs on the door |
| Budget exhausted | Office lights go to evening mode; workers file their work in folders (checkpoints) and sit idle |
| Feature merged | Truck leaves the shipping dock; small confetti over that pod |
| Looping or stuck | A thought bubble with “…” then “?”; an amber marker on the desk |
| `session.ended` | Worker tidies the desk and leaves, or moves to a new desk with its next task |

### The paper-to-the-CEO flow

1. A question reaches the developer's inbox (after owner checks and batching, see [build cockpit](build-cockpit.md#the-inbox-prioritizing-without-notification-spam)).
2. The owning **Manager** picks up a sheet, walks to the CEO office and places it on the tray. The sheet's color shows priority: red for Interrupt-now, yellow for blocking, white for FYI.
3. The pile on the tray matches the inbox count. A batch arrives as a stapled stack.
4. Clicking the tray opens the inbox. Answering stamps the sheet; the Manager picks it up, walks back, and the waiting worker returns to its desk.

A secret request or tool install arrives as a **parcel at the front desk** instead, so “decide something” and “do something” look different.

## Interaction

| Action | Result |
|---|---|
| Hover a character | Tooltip: name, level, model, task, elapsed time, tokens used |
| Click a character | Opens the same worker panel as the Board (timeline, diff, checks, brief, raw) |
| Double-click a character | Camera zooms into its monitor: live timeline and diff fill the screen. Esc zooms out |
| Right-click a character | Pause · Stop · Message its manager · Change level · Fix it myself |
| Click a manager's whiteboard | Opens that feature's plan |
| Click the records room | Opens the Architecture canvas |
| Click the test lab | Opens recent verification results |
| Click the shipping dock | Opens the merge queue |
| Click the CEO tray or front desk | Opens the inbox |
| Drag the camera / scroll | Pan and zoom; double-click empty floor to reset |

The top status ribbon (progress, spend, inbox count) is always visible over the office, so nothing important is only shown as animation.

## Keeping animations truthful: the animation director

Agents can emit dozens of events per second. Animations take time. A small **animation director** sits between the event stream and the characters:

- **One queue per character.** Events become intents (“go to records”, “type”, “go to lab”).
- **Collapse bursts.** Forty edit events become one continuous typing loop.
- **State beats motion.** If a worker's state changes (e.g. to waiting) while it's mid-walk, the new state wins.
- **Maximum lag of about two seconds.** If a character falls behind, it fades and reappears at the right place instead of walking.
- **Minimum dwell time** (about one second) so states don't flicker.
- **Status first.** Icons above heads (⏳, ❓, ✓, ✗) update instantly, even while the animation catches up.

## Art and technology

| Part | Choice | Why |
|---|---|---|
| Renderer | PixiJS (WebGL/WebGPU) inside the desktop app's renderer | Fast 2D sprites; AI Town uses it for the same kind of scene |
| Map | Tile map made in Tiled (JSON export) | Free editor; rooms are named areas the code can look up |
| Characters | Sprite sheets from Aseprite, layered (body, hair, clothes, props) so rank outfits and custom avatars are combinations | Many characters from few drawings |
| Movement | A* pathfinding on the tile grid, with precomputed routes between rooms | Cheap and predictable |
| Character logic | One small state machine per character, driven by the director | Easy to test without rendering |
| Style | 16-px pixel art by default; a cleaner isometric skin later | Pixel art is cheap to produce and reads well small |
| Assets | Commissioned or properly licensed packs; verify the license before shipping | Avoid reuse problems |

Performance targets: 60 fps, under 5% CPU on a mid laptop when idle, rendering paused when the view is hidden. Up to about 30 characters animate fully; beyond that, extra workers sit at “hot desks” as a counter (“+12 working”).

## Accessibility and preferences

- **Reduced motion:** characters stay at desks; state shows as icons and labels only.
- Every state has a text label and an icon shape, not only a color.
- Keyboard: Tab cycles characters in a logical order; Enter opens the panel.
- A screen-reader list mirrors the office (“Priya, Mid, T07, typing, 4 minutes”).
- Sound off by default; optional soft chimes for paper arrival and merges.

## Delivery stages

| Stage | Scope | Exit check |
|---|---|---|
| **v1 · Seated office** | Desks, rank outfits, states as poses and icons, CEO tray with papers, click-through panels | Developers find the waiting task faster than on the Board in a hallway test |
| **v2 · Moving office** | Walking between rooms, meetings, test lab, shipping dock, break room | Animation lag stays under 2 s with 10 workers |
| **v3 · Your office** | Avatar and character editor, office layout editor, naming | — |
| **v4 · Extras** | Day/night following real time, end-of-day recap scene, celebrations, optional ambient sound | — |

## Edge cases

| Situation | Behavior |
|---|---|
| Worker changes task instantly | Skips the walk; desk sign updates. |
| Event stream disconnects | Characters freeze with a “reconnecting” sign; the ribbon shows the last known time. |
| 50 papers in the inbox | Tray shows a tall stack with a number. |
| A foreign agent spawns many helpers | Up to three helper sprites per desk, then “+N”. |
| Developer resizes to a small window | Camera zooms to fit the busiest pod; a mini-map shows the rest. |
| App is in the background | Rendering stops; on return, characters jump to their current state. |

## Owner decisions

- **Decided (16 November 2026):** cozy pixel art, 16-px style. An isometric skin may come later.
- Decided (17 November 2026): workers are labeled by agent ID plus short task title.
- Decided: the **Office is the default view** during builds for new users; the Board is one click away and remembered once chosen. If Windows “reduce motion” is on, or the hardware governor is at orange pressure or worse, the Board is shown instead and the Office pauses its animation.

[Diagram](cockpit-and-office.svg) · [Editable Mermaid](cockpit-and-office.mmd) · [Build cockpit](build-cockpit.md) · [Agent runtime adapters](agent-runtime-adapters.md) · [Planning and crew](planning-and-crew.md) · [Research](research/office-view-prior-art.md)


---

# SOURCE: research\office-view-prior-art.md

# Research: prior art for the animated office

Question: has anyone shown AI agents as characters in an office or town, what did they use, and what makes an ambient animated view useful rather than distracting? Design that uses this: [office view](../office-view.md).

## Closest prior art

| Project | What it does | Takeaways |
|---|---|---|
| **Pixel Agents** | VS Code extension and standalone app: each Claude Code session becomes a pixel-art character in an office. Characters walk to desks, type while editing, read while searching, and show a speech bubble when waiting for input or permission. Sub-agents get their own characters; usage and context bars; office layout editor; character wardrobe. Observes Claude Code's JSONL transcripts rather than an API. [Marketplace](https://marketplace.visualstudio.com/items?itemName=pablodelucca.pixel-agents) · [GitHub](https://github.com/pixel-agents-hq/pixel-agents) · [site](https://pixel-agents.com/) | Proves the metaphor works for coding agents and that passive event observation is enough. Our version adds ranks, rooms mapped to system parts, the CEO inbox, verification and merge flow, and multiple vendors. |
| **AI Town** (a16z) | MIT-licensed starter kit for a virtual town of AI characters; PixiJS rendering, Convex backend. [GitHub](https://github.com/a16z-infra/ai-town) | PixiJS handles this kind of tile-and-sprite scene well. |
| **Generative Agents / Smallville** | Research sandbox where 25 agents live in a tile-map town (Park et al., 2023, arXiv:2304.03442) | Tile maps with named areas give agents meaningful places to go. |
| **ChatDev** | A “virtual software company” where agents play CEO, CTO, programmer and tester, with a visualizer for their conversations (Qian et al., 2023, arXiv:2307.07924) | The company metaphor maps naturally onto software roles. |
| **MetaGPT** | Agents assigned product manager, architect and engineer roles with standard operating procedures (Hong et al., 2023, arXiv:2308.00352) | Role hierarchy helps people understand who decides what. |

## Tools

| Need | Tool |
|---|---|
| 2D rendering | PixiJS. [pixijs.com](https://pixijs.com/) |
| Tile maps with named areas | Tiled map editor (JSON export). [mapeditor.org](https://www.mapeditor.org/) |
| Pixel sprites and animation | Aseprite (sprite sheets + JSON) |
| Higher-fidelity animated characters with state machines | Rive. [rive.app](https://rive.app/) |
| Office tile and character packs | Paid and free packs exist; check commercial license terms before shipping |

## Making ambient views helpful

- **Calm technology:** information can live at the edge of attention and move to the center only when needed (Weiser and Brown, 1995). The office is a peripheral display; the paper on the CEO's desk is the move to the center.
- **Interruptions are expensive:** after an interruption people take substantial time to return to the original task and work faster under more stress (Mark, Gudith and Klocke, CHI 2008).
- **Batching helps:** delivering notifications in batches a few times a day improved well-being and reduced stress in a field study (Fitz et al., 2019, *Computers in Human Behavior*).
- **Respect reduced motion:** honor the OS `prefers-reduced-motion` setting. [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion)

## Risks

- **Decoration that lies** is worse than no animation. Every animation must be backed by a real state, with lag bounded.
- **Performance:** keep CPU low when idle and stop rendering when hidden.
- **Art licensing and trademarks:** use original or licensed art; avoid vendor logos on characters.

## To measure

- Time to find “which task is waiting on me” in Office versus Board.
- Whether developers keep the Office open after the first week.


---

# SOURCE: build-cockpit.md

# Build cockpit: watching the build, the inbox and human steps

The cockpit is the screen the developer looks at while workers build. It has to answer three questions at a glance: *is it moving, what does it need from me, and what is it costing*. It never streams raw agent logs by default. There are two ways to look at the same live state: the **Board** (this document) and the animated **Office** ([office view](office-view.md)). Both read the same events, so they always agree.

## Decisions in plain words

1. **Status lines are written by code, not by an AI.** Each card's one-liner comes from the normalized event stream (“Editing `print.tsx` · 3 files changed · 4 min”). It's free, instant and never invents progress.
2. **Raw logs exist, one click deep.** Selecting a worker shows a readable timeline; the raw stream is a tab behind it.
3. **The inbox interrupts rarely.** Questions are checked by their owners first, de-duplicated, grouped by feature and batched. Only critical items interrupt immediately.
4. **Secrets never touch a worktree, a prompt or Git.** They live in the OS vault and are injected into processes at run time. Workers only know a secret's name and whether it's available.
5. **“Done” for a human step is checked, not assumed.** The harness probes for a tool, tests a key or asks for an observable result before unblocking work.

## Layout

This is the Build preset of the single app shell ([app shell](app-shell-and-governor.md#the-shell)); in the shell, the Inbox sits in the left rail and the Selected panel is the Inspector.

```
┌ kitchen-app · Building · F13 ordering ▸ wave 2 ───── $2.14 of $10 ▮▮▯▯ · ChatGPT share 6% · ⏸ Pause all  ■ Stop ┐
├ Board | Office | Graph ───────────────────────────────────────────────────────┬──────── Inbox (2) ─────────────┤
│ Working (4)           Waiting on you (1)   Held (1)     Verifying (1)  Done 9 │ ● Needs you · F12 print         │
│ ┌ T07 · Mid ────────┐ ┌ T11 · Senior ─────┐ ┌ T09 ─────┐ ┌ T05 ──────┐        │   2 questions · 1 secret         │
│ │ Editing print.tsx │ │ Needs STRIPE key  │ │ Rate-    │ │ 14/15     │        │   blocking 3 tasks  [Open]      │
│ │ 3 files · 4 min   │ │ blocks T12, T13   │ │ limited  │ │ checks    │        │ ○ FYI digest (5)                │
│ └───────────────────┘ └───────────────────┘ │ ~2 min   │ └───────────┘        │                                 │
│ ...                                         └──────────┘                      │                                 │
├───────────────────────────────── Selected: T07 ───────────────────────────────┴─────────────────────────────────┤
│ Timeline │ Diff │ Checks │ Brief │ Raw                                                                          │
│ 14:02 read brief v3 · 14:03 edited src/kitchen/print.tsx (+42 −3) · 14:05 ran tests: 6 passed, 1 failed (AC-31) │
├─────────────────────────────────────────────── Chat ─────────────────────────────────────────────────────────────┤
```

### Top bar

Phase and wave, overall progress (tasks done / total), spend meters per currency ([provider connections](provider-connections.md#usage-and-billing)), **Pause all** (checkpoint at the next boundary) and **Stop** (direct kernel path).

### Board lanes

| Lane | Meaning | Card one-liner example |
|---|---|---|
| Queued | Ready or waiting for a dependency | “Waits for T03 (kitchen totals)” |
| Working | Active attempt | “Running tests · 6 passed, 1 failed · attempt 2” |
| Waiting on you | Blocked on an inbox item | “Needs STRIPE_SECRET_KEY · blocks T12, T13” |
| Held | Paused by a hold reason | “Held: cutoff changing (your message 14:01)” |
| Verifying | Clean verifier running | “14 of 15 checks” |
| Integrating | Feature or project merge queue | “Journey test on integration branch” |
| Done | Accepted | “Accepted 13:58 · Mid · $0.11” |

### Health signals (from events, no AI)

| Signal | Rule | Card shows |
|---|---|---|
| Possibly stuck | No events for 5 min during a turn | Amber clock; actions: Nudge, Interrupt, Open |
| Looping | Same tool call or same failing command 3× | “Repeating `npm test` with the same failure” |
| Throttled | Rate-limit event | “Rate-limited · retry in ~40 s” (not a failure) |
| Waiting for allowance | Plan window closed | “Resumes ~14:05” |
| Escalated | Moved up a level or back to its author | “Now Senior after 2 failed attempts” |

**Explain** on any card asks a small model to summarize the last 50 events in two sentences. It runs only when clicked.

## The inbox: prioritizing without notification spam

Everything that needs the developer goes through one inbox, built on the question queue in [routing design](routing-design.md#one-queue-for-the-developers-questions).

**Before anything reaches the inbox**

1. **Owner first.** A worker's question goes to its task author, who answers from the record when it can. Test disputes go to the author too. Most worker questions never reach the developer.
2. **De-duplicate** by criterion and scope. Three workers asking about the same cutoff produce one item with three subscribers.
3. **Group** by feature into one card (“F12 print: 2 questions · 1 secret”).
4. **Keep workers busy.** A worker waiting on an answer takes another ready task if one exists.

**When it reaches the developer**

| Class | Examples | Delivery |
|---|---|---|
| **Interrupt now** | Secret leak detected, destructive or paid action needs approval, budget or allowance exhausted, *all* work blocked | Banner + sound (if enabled), immediately |
| **Batch** | Product questions blocking work, human steps, test disputes that need a product decision | Delivered together when: the batch window closes (default 10 min), *or* blocked work would leave workers idle, *or* a blocked task is on the critical path |
| **Digest** | Task finished, assumption made, minor warnings | Collected in the FYI digest; no alert |

Within a batch, order by: blocked critical-path work, then number of tasks blocked, then age. **Focus mode** (toggle) delivers only Interrupt-now items until turned off. An interruption budget (default: at most one batch alert per 10 minutes) keeps alerts calm.

### Inbox card types

| Type | Content | Done when |
|---|---|---|
| Decision | Focused question card with options and recommendation | Answer validated |
| Secret | Name, why, which tasks need it, where to get it, paste field | Probe succeeds or format check + first successful use |
| Tool install | What's missing, exact command, Install button | Re-probe succeeds |
| Account step | Checklist (e.g. “Create a Stripe test account”, “Enable the Gmail API”) | Probe where possible; otherwise the developer attests |
| Approval | Risky action: new dependency with install scripts, migration on a real database, external send | Approve / Deny |
| Review | Plan preview, design baseline, “I fixed it myself” result | Developer's choice |

## Secrets

**Paste flow.**

```
F12 needs STRIPE_SECRET_KEY
Used by: T11 checkout, T12 webhook test, T13 refund flow
Use a TEST key (starts with sk_test_). Get it at Stripe Dashboard → Developers → API keys.
[ ●●●●●●●●●●●●●●●●●●●●●● ]  Scope: this project · test  [Save and verify]
```

**Where it goes and how it's kept out of everything else**

| Rule | How |
|---|---|
| Stored in the OS vault | Windows Credential Manager (DPAPI); SQLite stores only a reference and the variable name |
| Never written into a worktree | Injected as an environment variable into the verifier, test runner and dev-server processes that need it |
| Workers see the name, not the value | The brief says “`STRIPE_SECRET_KEY` is available in test runs” |
| Never in prompts or logs | The redactor masks exact matches and common encodings (base64, URL-encoded) in every outgoing prompt, log line and event |
| Never in Git | Secret scan on every candidate diff and snapshot; a hit rejects the candidate and raises an Interrupt-now item |
| Live keys are refused for tests | Prefix checks (e.g. `sk_live_`) block use in test runs unless the developer explicitly allows it for a named task |
| Optional local `.env` | “Also write to my `.env` for my own dev server” is off by default; when on, the harness checks `.env` is gitignored first |

**Verification.** For known services, a kernel-owned probe makes a harmless read call (Stripe balance, OpenAI model list, SendGrid scopes) and shows “Verified: Stripe test mode”. For unknown services, a format check now and “verified on first successful use” later.

## Human steps: tools and accounts

| Step | Probe | Install or guide |
|---|---|---|
| Playwright browsers | `npx playwright --version` and a browser launch | **Install** runs `npx playwright install chromium` in a visible terminal after consent |
| Docker | `docker info` | Link to Docker Desktop; re-probe on **I've installed it** |
| Database server (if not containerized) | Connection test with the configured URL | Guide with the exact settings |
| Cloud account setup (e.g. Google Cloud API enabled) | API probe if a key or CLI is present | Checklist; otherwise developer attests, labeled “attested, not verified” |

Only the tasks that need a step wait for it. Everything else keeps running.

## Edge cases

| Situation | Behavior |
|---|---|
| Developer pastes a secret into the chat by mistake | Detected by pattern before sending to any model; message held; offer to move it to the vault and delete it from history. If it was already stored, the secret purge redacts it everywhere and asks the developer to rotate the key ([database design §10](database-design.md#10--code-index-secret-purge-and-query-bounds)). |
| Secret rotated in the provider dashboard | Next probe or use fails → card “STRIPE_SECRET_KEY was rejected · Update”. |
| Developer away for an hour with a batch pending | Workers continue on unblocked work; the batch waits; nothing is auto-answered. |
| 20 workers running | Board groups cards by feature with counts; lanes collapse to summaries. Cards distinguish *thinking* from *waiting for a run slot* and *running*, because only a few workers execute commands at once ([execution capacity](execution-capacity.md)). |
| Developer wants raw logs for everything | Settings → Developer → “Show raw stream by default”. |

[Diagram](cockpit-and-office.svg) · [Editable Mermaid](cockpit-and-office.mmd) · [Office view](office-view.md) · [Routing and holds](routing-design.md) · [Provider connections](provider-connections.md) · [Stops, undo and re-entry](stops-undo-and-reentry.md)


---

# SOURCE: cockpit-and-office.mmd

---
title: Build cockpit and the office view of the same events
---
flowchart TB
  EV["One normalized event stream, plus the kernel's own events"] --> VIEW{"Which view?"}
  VIEW -->|Board| BOARD
  VIEW -->|Office| OFFICE
  EV --> BAR["Top bar on both: phase and wave, tasks done, spend per currency<br/>Pause all checkpoints at the next boundary<br/>Stop is a direct kernel path. The office keeps this ribbon too,<br/>so nothing important exists only as an animation"]

  BOARD["Status lines are written by code, not by a model<br/>Raw logs are one click deep, behind a readable timeline<br/>Lanes: Queued, Working, Waiting on you, Held, Verifying,<br/>Integrating, Done. Done names the level and the cost<br/>Explain, only when clicked, summarizes the last 50 events"] --> HEALTH["Health, from events, with no model<br/>No events for 5 minutes: possibly stuck. Nudge, interrupt, or open<br/>Same tool or same failing command 3 times: looping<br/>Rate limit: throttled, with the retry hint. Not a failure<br/>Plan window closed: waiting for allowance, with the reset time<br/>Moved up a level, or back to the author: escalated<br/>Many workers: group cards by feature. Raw-by-default is a setting"]

  HEALTH --> Q["Anything that needs the developer enters one inbox"]
  Q --> OWN["Owner first. The task author answers from the record when they can<br/>Test disputes go to the author too. Most never reach the developer"]
  OWN --> DEDUP["De-duplicate by criterion and scope. One item, many subscribers<br/>Group by feature. A waiting worker takes another ready task if one exists"]
  DEDUP --> CLASS{"What kind of item?"}
  CLASS -->|Leak, destructive or paid approval,<br/>budget exhausted, or all work blocked| NOW["Interrupt now. Banner, and a sound if enabled"]
  CLASS -->|A product question, a human step,<br/>or a dispute that needs a product decision| BATCH["Batch. Deliver when 10 minutes close, or idle is threatened,<br/>or a blocked task is on the critical path<br/>Order: critical path, then how many tasks, then age<br/>At most one batch alert per 10 minutes<br/>Focus mode delivers only Interrupt now"]
  CLASS -->|Finished, an assumption, a minor warning| DIGEST["FYI digest. No alert<br/>Away for an hour: unblocked work continues,<br/>the batch waits, nothing is auto-answered"]
  NOW --> CARDS
  BATCH --> CARDS
  DIGEST --> CARDS["Done means checked, not assumed<br/>Decision: the answer validates<br/>Secret: probe succeeds, or a format check plus first successful use<br/>Tool: the re-probe succeeds<br/>Account: a probe, or an attestation labeled not verified<br/>Approval: approve or deny a risky action<br/>Review: plan, design baseline, or I fixed it myself"]

  CARDS --> SEC["A secret is a name, a reason, the tasks, where to get it, a masked field<br/>OS vault. SQLite stores a reference and the name<br/>Injected as env into the verifier, tests and dev server that need it<br/>The brief says the name is available, never the value<br/>Redactor masks exact values and common encodings<br/>A secret in a diff or a snapshot rejects the candidate<br/>and raises Interrupt now. A secret pasted in chat is held,<br/>offered to the vault, and deleted from history<br/>A live-key prefix is refused in tests unless that task allows it<br/>Known services get a harmless read. Unknown ones: format now,<br/>verified on first success. Writing .env is off, and only if gitignored<br/>A later rejection asks for an update"]
  SEC --> HUMAN["A human step blocks only the tasks that need it<br/>Playwright: version and a launch. Install in a visible terminal, after consent<br/>Docker: docker info, then a link, then re-probe<br/>A database: connection test. A cloud API: probe if a key or CLI exists,<br/>otherwise a checklist and an attestation"]

  HUMAN --> OFFICE
  OFFICE["Same events, drawn as a place. The toggle keeps chat, inbox and top bar<br/>It never lies: no animation without an event. Calm office, calm build<br/>CEO is the developer. Manager, Senior, Mid and Junior by clothes and props<br/>A foreign sub-agent is a small helper at the parent's desk<br/>Lab tech is the verifier. Guard is kernel policy<br/>Same character for an agent's life. Hover shows model and connection<br/>Desk color is the connection. No vendor logos"] --> ROOMS["CEO office: inbox. Open floor: attempts, in feature pods<br/>Manager offices: the task list. Records room: graph and briefs<br/>Meeting room: AskOwner, DisputeTest, planner questions<br/>Test lab: verifier. Shipping dock: merge queue<br/>Break room: rate limit, allowance, or a dependency, with the clock<br/>Front desk: a human step. Vault: secrets, and only the guard enters<br/>Server room: a local model, fans on while it generates"]
  ROOMS --> DIR["Animation director between the stream and the characters<br/>One queue each. Bursts collapse into one loop. A new state beats a walk<br/>Over about two seconds behind: fade and reappear<br/>Dwell about a second, so states do not flicker<br/>Status icons update immediately"]
  DIR --> MAP["session.started: elevator to a free desk in the feature pod<br/>Brief or contract read: records room and back<br/>plan.updated: notebook and sticky notes<br/>Read or search: scrolling text. Edit: typing a diff<br/>Tests: a progress bar. Permission denied: the guard<br/>AskOwner: meeting room. Answered from the record: a short meeting<br/>Escalated: the manager carries paper to the CEO<br/>Sub-agent: a helper. submit: carry a box to the lab<br/>Pass: green lamp, then the dock, and a checkmark<br/>Fail: red lamp, box back. Repeated fails: the manager's office<br/>Level up: a Senior takes the desk. Rate limit: break room<br/>Window closed: several in the break room, desks dim<br/>Hold: watch the whiteboard update. User pause: pens down<br/>Budget exhausted: evening light, folders, idle<br/>Merged: the truck leaves. Looping or stuck: an amber question mark<br/>Session ended: tidy and leave, or take the next desk"]
  MAP --> PAPER["Paper reaches the CEO only after owner checks and batching<br/>Red is interrupt, yellow is blocking, white is FYI<br/>The pile height is the inbox count. A batch is a stapled stack<br/>Click the tray to open the inbox. Answering stamps the sheet<br/>The manager walks it back. A secret or a tool is a parcel<br/>at the front desk, not a decision sheet"]
  PAPER --> CLICK["Hover: name, level, model, task, time, tokens<br/>Click: the same worker panel as the Board<br/>Double-click zooms into the monitor. Esc zooms out<br/>Right-click: pause, stop, message the manager, change level, fix it myself<br/>Whiteboard: that feature's plan. Records: Architecture<br/>Lab: verification. Dock: the merge queue. Tray and front desk: the inbox"]
  CLICK --> ART["PixiJS. A Tiled map. Layered Aseprite sprites. A-star between rooms<br/>One state machine per character, so it can be tested without drawing<br/>Decided: cozy 16 px pixel art. Isometric later, as a skin<br/>Commissioned or licensed art. No vendor logos<br/>60 fps, under 5 percent CPU when idle, paused when hidden<br/>About 30 characters animate. Beyond that, a hot-desk count<br/>Reduced motion: stay seated, icons and labels only<br/>Every state has text and an icon shape, not color alone<br/>Tab cycles characters. A screen-reader list mirrors the room<br/>Sound off by default"]
  ART --> STAGE{"Delivery stage"}
  STAGE -->|v1 Seated| V1["Desks, rank, poses, the CEO tray, click-through panels<br/>Exit: find the waiting task faster than on the Board"]
  STAGE -->|v2 Moving| V2["Walking, meetings, lab, dock, break room<br/>Exit: lag under 2 seconds with 10 workers"]
  STAGE -->|v3 Yours| V3["Avatar, character editor, layout editor, naming"]
  STAGE -->|v4 Extras| V4["Day and night, an end-of-day recap, celebrations, optional sound"]
  V1 --> OPEN["Decided: name tags are the agent ID plus a short task title<br/>Decided: the Office is the default build view. The Board is one click away<br/>Reduced motion or memory pressure shows the Board instead<br/>Cards separate thinking, waiting for a run slot, and running"]
  V2 --> OPEN
  V3 --> OPEN
  V4 --> OPEN
  OPEN --> EDGE["Instant task change: skip the walk, update the desk sign<br/>Stream disconnect: freeze, show reconnecting, keep the last time<br/>A tall inbox is a stack with a number. Helpers past three are a count<br/>A small window zooms to the busiest pod, with a mini-map<br/>In the background, rendering stops. On return, jump to current state"]

  classDef focus fill:#e1f1e9,stroke:#236450,color:#15392d
  classDef decision fill:#fff1ce,stroke:#947333,color:#40300b
  class EV,BOARD,OFFICE,SEC,DIR focus
  class VIEW,CLASS,STAGE decision


---

# SOURCE: knowledge-database.md

# Knowledge database: Markdown edits, write ownership and versioning

**Status: decided (design).** This document resolves three open questions about the central SQLite knowledge database: what happens when someone edits the generated Markdown files directly, who may write to the database when many agents run in parallel, and how versions and change impact are tracked. Each section ends with an answer to every numbered question that was raised. Research: [knowledge database consistency](research/knowledge-db-consistency.md).

## The three rules everything else follows

1. **SQLite is the single source of truth; Markdown and Mermaid files are generated views.** A view can be edited, but the edit is a *proposal* that enters the database through the same change path as any other change. It is never written directly and never silently overwritten.
2. **Only the coordinator writes.** Agents, planners, researchers and the UI send typed, idempotent write requests. The coordinator validates and commits them in short transactions. Coding, research and testing stay fully parallel; only the tiny act of recording results is serialized.
3. **Every record has its own version, every committed change set gets a global revision number, and every attempt records exactly which versions it read.** Freshness is decided per dependency, not by the global number.

---

## 1. Direct edits to the generated Markdown

### Where the files are and what they look like

Generated views live in `<project>/.harness/views/`, excluded from Git through the repository's local exclude file (`.git/info/exclude`), so they never appear in the developer's commits unless the team opts in ([portability](projects-portability-and-sync.md)). The same views are also written to the `harness-state` branch.

Every file and every section carries invisible markers that tie text to database records:

~~~markdown
---
ef_file: arch/features/F01/architecture
ef_revision: 214
ef_manifest: sha256:9b1c…
---
# Authentication

<!-- ef:node A-021 v=3 h=4f2a91 -->
## Sign-in methods
Users can sign in using email and password.

```ef-fields
id: A-021
kind: architecture_rule
consumes: [C-014@1]
implements: [SI-031, SI-032]
```
<!-- ef:end A-021 -->
~~~

- `v` is the record version the text was generated from; `h` is the hash of the normalized text as exported.
- Structured fields (IDs, relations, values) sit in a small `ef-fields` block so they can be parsed back exactly; prose stays prose.
- Relations also appear as normal links (`[C-014](../contracts/C-014.md)`), so editing a link is a detectable relation change.

### Detecting edits

| Mechanism | Catches |
|---|---|
| File watcher on `.harness/views/` (debounced; understands editors that save by writing a temp file and renaming it) | Edits while the app runs |
| Full scan against the export manifest (file hashes) at daemon start, on project open and every 10 minutes | Edits while the app was closed; missed watcher events (Windows can drop change notifications when its buffer overflows) |
| Diff of `views/` between two `harness-state` commits | Edits made by a teammate on another machine |

A file whose hash matches the manifest is unchanged and is skipped. Detection costs nothing for unchanged files.

### Mapping a changed file to records

1. Parse the file into sections by markers.
2. For each section, normalize the text and compare its hash with `h` in the marker. Equal means untouched.
3. For a changed section: diff the `ef-fields` block field by field (exact); diff the prose (text); compare links and listed IDs with the record's current edges (relation changes).
4. Text outside any marker is **new content**. A small import prompt (`doc-import@1`) proposes what it is (a new edge case, a new rule, a note), which record it belongs to and the edges; it is shown as a proposal.
5. Damaged or deleted markers: match sections by heading and text similarity; below a confidence threshold, ask which record the text belongs to.

### What the developer sees

Edits are always reviewed, in the same style as the rest of the app: nothing is applied without Enter, and the recommended choice is preselected.

```
You edited 2 items in arch/features/F01/architecture.md
  A-021  Sign-in methods     “email and password” → “email and password or Google”
         Impact: contract C-014, 2 tasks to update, 1 new task likely, 1 check to change   [View impact]
  EC-044 New edge case       “Google account without verified email”  → add to F01      [Edit]
                                                        [Apply both ⏎]   [Discard edits]
```

Applying creates one change set with origin `markdown_edit` (file, file hash, section). From there it follows exactly the same impact and versioning rules as a change made in chat (section 3).

### Conflicts

The marker gives a three-way merge for free: **base** = the version in the marker, **yours** = the edited file, **current** = the record's version in the database now.

| Situation | Result |
|---|---|
| Database still at the base version | Clean apply |
| Database moved, but you edited different fields | Field-level merge, shown in the review |
| Same field changed in both | Conflict card with both values and their sources; you choose |
| Prose changed in both | Conflict card with both texts; no automatic text merge for requirements |

While edits in a file are pending or in conflict, the exporter **does not overwrite that file**. The cockpit shows “Export paused for 1 file · pending edits”.

### Deletes and moves

| Action | Behavior |
|---|---|
| A whole file is deleted | No record is deleted. Prompt: **Restore the file** (default) or **Retire these 7 items** (with impact preview). |
| A section is deleted | Proposal to retire that record, shown with its impact; never automatic |
| A file is renamed or moved | Recognized by `ef_file` in its front matter; content edits are still imported; the view is regenerated at its standard path afterwards |
| A Mermaid view is edited | Node IDs are matched; added or removed arrows between known nodes become relation proposals; layout-only changes are ignored |

### Agents working while you edit

An applied edit is a normal change set, so section 3 decides: tasks whose read set contains the changed record are held, refreshed, re-verified or reworked as appropriate; unrelated tasks continue. Pending (unapplied) edits affect nothing.

### Answers to the questions

| # | Question | Answer |
|---|---|---|
| 1.1 | Detect created, modified, renamed, deleted files | Watcher plus manifest scans plus state-branch diffs; renames recognized by `ef_file` |
| 1.2 | Which records correspond to changed sections | Section markers with record ID, version and hash; structured field blocks; similarity fallback with confirmation |
| 1.3 | Automatic or review | Always a review card with impact; one Enter applies |
| 1.4 | Both sides changed | Three-way merge using the marker's base version; same-field conflicts go to the developer |
| 1.5 | Relationship changes | Links and `ef-fields` relations compared with stored edges; Mermaid arrows compared by node IDs |
| 1.6 | An agent is using the edited knowledge | Only after applying, the change set's impact rules hold or refresh exactly the affected attempts |
| 1.7 | Deleted or moved files | Never delete records from a file deletion; retiring requires explicit confirmation with impact |

---

## 2. Concurrent writers and write ownership

### Decision: one logical writer (Option B), with batching

| Component | Database access |
|---|---|
| Coordinator (inside the daemon) | The only writer. One connection for writes; WAL mode for concurrent readers |
| Workers (any vendor) | **None.** They call MCP tools (`submit_candidate`, `ask_owner`, `kb.*`); the harness MCP server turns these into typed write requests |
| Planners, researchers, architects | None. They return typed proposals; the coordinator commits them |
| UI and exporters | Read-only connections, reading a committed revision |
| A second process or app instance | Read-only (see below) |

Option A (every worker writes) and Option C (hybrid) were rejected: workers run foreign code and foreign agents, so direct database access would put enforcement of ownership, leases and state transitions in the least trusted place. Option B keeps every rule in one process.

### Is one writer fast enough with 20+ workers?

Yes, because only small bookkeeping goes through it:

- A write transaction records a state change, a receipt or a proposal: typically well under a millisecond to a few milliseconds. Model calls, verification, Git operations and exports run **outside** transactions.
- **Group commit.** When several requests are queued, the coordinator commits them in one transaction every few milliseconds, each inside its own savepoint, so one invalid request is rejected without affecting the others.
- **Not everything is written.** Heartbeats live in memory and are flushed periodically; token-streaming progress is never stored per token.
- **Backpressure.** Request queues are bounded per class (interactive, task transitions, telemetry). Telemetry is dropped or sampled before task transitions ever wait.
- Measured target before M3 ([roadmap](roadmap.md)): 50 simulated workers with p99 write latency under 50 ms.

### Records and their owners

| Record | Who may request changes | Rule |
|---|---|---|
| Task state, leases, epochs | Coordinator only (on worker or planner requests) | State machine in [build pipeline](build-pipeline.md#state-machines); conditional updates |
| Candidates, verification results, receipts | Worker submits; verifier results recorded by the coordinator | Keyed by task, attempt and commit; immutable once written |
| Feature progress | Nobody writes it directly | **Derived** from task and check rows; cached in rollup tables that database triggers update in the same transaction, with a periodic recount that rebuilds them on any drift ([database design §6](database-design.md#6--outbox-telemetry-and-fast-read-models)) |
| Knowledge records (decisions, spec items, architecture, contracts, plans, checks) | The owning planner role, the developer, or a Markdown import | Change sets with expected versions (section 3) |
| Budget ledger | Coordinator | Reservations in the same transaction as dispatch |
| Artifacts | Coordinator | Content-addressed; written once |

### How each danger is prevented

| Danger | Prevention |
|---|---|
| `SQLITE_BUSY` / locked | One writer means writers never compete; write transactions start with `BEGIN IMMEDIATE`; a busy timeout covers WAL checkpoints; a failed transaction is retried whole (it is idempotent, below) |
| Lost update (4 → 5 instead of 6) | No read-modify-write in application code. Counters are derived by queries; the few stored aggregates are updated in SQL (`x = x + 1`) inside the transaction that caused them |
| Two owners of one task | Claiming is one conditional statement on `task_runtime` that also requires the current brief version, no holds and all dependencies done, and returns the new epoch; the attempt row is inserted in the same transaction ([`claim_task`](schema/queries.sql), tested in [schema-test.js](schema/schema-test.js)) |
| Submit races with lease expiry | Both are coordinator transactions, so one commits first. A submission is valid only if its epoch equals the task's current epoch at commit. The expiry sweeper skips a lease whose submission arrived before the expiry time, so a worker that finished in time isn't punished for queueing delay |
| Worker thinks it succeeded but nothing was recorded | A worker's submission is done only when it receives a **receipt ID**, returned after commit. No receipt means not recorded |
| Retry after an uncertain result creates duplicates | Every write request carries an **operation ID** created and persisted by the requester before sending. The coordinator stores operation ID and result in the same transaction; a repeat returns the stored result. Candidates are additionally unique by (task, attempt, commit hash) |
| Write fails (disk full, I/O error) | The transaction rolls back; the coordinator enters **safe mode**: stops dispatching, keeps every worktree and checkpoint, shows the problem. Nothing is reported as accepted that wasn't committed |
| Two processes open the same project | The daemon is single-instance per Windows user. The project database also holds an owner row (process, start time, epoch) taken with `BEGIN IMMEDIATE` plus an OS file lock. A second process opens read-only. If anything else commits to the file anyway (e.g. someone writes with the `sqlite3` tool), SQLite's `data_version` counter changes; the coordinator runs an integrity check and enters safe mode. Across devices, see [portability](projects-portability-and-sync.md#single-writer-across-devices) |

### Answers to the questions

| # | Question | Answer |
|---|---|---|
| 2.1 | Coordinator as the only writer? | Yes |
| 2.2 | Structured write requests instead of direct access? | Yes, through MCP tools and typed proposals |
| 2.3 | Growing write queue at 20+ workers | Small transactions, group commit, in-memory heartbeats, bounded queues with priority classes; load-tested target |
| 2.4 | Records needing strict ownership | Table above |
| 2.5 | Failed, timed-out or retried writes | Whole-transaction retry with idempotency; safe mode on persistent failure |
| 2.6 | Duplicate submissions on retry | Operation IDs plus unique (task, attempt, commit) |
| 2.7 | Atomic claiming and transitions | Single conditional statements checked by changed-row count, inside coordinator transactions, plus epochs |
| 2.8 | Several processes or coordinators | Single-instance daemon, owner row plus file lock, read-only for others, fenced takeover across devices |

---

## 3. Versions, revisions and change impact

### Decision: hybrid (Option C), made concrete

| Mechanism | Purpose |
|---|---|
| **Record versions** | Every record (node or edge) has `id`, `version`, `content_hash`. Versions are immutable rows in a history table; the current pointer moves. |
| **Edge-set versions** | One version per record, direction and edge type, so “a new consumer of C-014 was added” is detectable while a new comment or documentation link changes nothing that matters |
| **Global revision** | Each committed change set gets the next revision number. Used to label snapshots and exports, order events and reconstruct “the database as of revision 214”. **Never used to decide freshness.** |
| **Change sets** | Every change is a change set: origin (chat steer, Markdown edit, research agent, planner, sweep, undo), author, the records and versions it read, the records it wrote with old and new versions, and a change class per record |
| **Read sets** | Every attempt records each record it read: ID, version, hash, and whether it was pushed in the packet or pulled with a tool ([knowledge slicing](knowledge-slicing.md#the-read-set)) |
| **Dependency edges** | Typed edges (`implements`, `consumes_contract`, `verifies`, `derived_from`, `documents`, …) drive impact analysis |

An unrelated change (research finding R-031 moves to v5) creates revision 215 but touches no read set of the authentication task, so nothing happens to that task.

### Classifying a change

| Class | Example | Determined by |
|---|---|---|
| **Cosmetic** | Rationale reworded; typo | Only prose fields marked non-normative changed (code) |
| **Clarifying** | Adds detail that is consistent with the old meaning | Owner planner's judgement, checked by the consistency gate |
| **Compatible** | New optional field; additional allowed value | Structured diff of contracts and schemas (code) |
| **Breaking** | Value changed (cutoff 11:00 → 10:45), field removed, behavior replaced | Structured diff (code); free-text normative changes are treated as breaking unless the owner classifies them otherwise |

### Propagation: content versioning versus dependency freshness

When a change set commits, the coordinator walks reverse dependency edges from every changed record (breadth-first, visited set, bounded) and decides an action for each dependent:

| Dependent | Cosmetic | Clarifying or compatible | Breaking |
|---|---|---|---|
| Derived document (brief, check, view) | Regenerate view only | Regenerate | Regenerate |
| Task not started | Nothing | Refresh brief | Refresh brief; planner reviews scope |
| Task running | Nothing | Deliver as a steer at the next tool boundary | Hold at the next boundary; refresh brief; resume or fresh session |
| Candidate submitted, not yet accepted | Nothing | Verify against current checks | Verify against **new** checks once the planner has updated them |
| Accepted or merged work | Nothing | **Re-verify** with current checks | Re-verify; if it fails, a **rework** task with the diff between old and new requirements |

**Early cutoff.** If a regenerated brief or check is identical (same hash) to the previous one, propagation stops there. This is the main protection against unnecessary invalidation: a change ripples only as far as it actually changes something.

**Re-verification before rework.** Running checks is cheap and deterministic, so the coordinator always tries to prove old work still valid first. Rework happens only when a check fails or the change adds behavior that no existing task covers (then the planner adds tasks, like T-018 for Google sign-in).

**Old versions never get accepted silently.** Acceptance compares the candidate's read set with current versions; any breaking difference blocks acceptance until re-verification against current checks passes.

### The authentication example, end to end

1. You edit A-021 (Markdown or chat): email/password → email/password or Google. Change set CS-88, origin recorded, revision 215.
2. Class: breaking (new behavior). Impact walk finds C-014 (contract), T-014 (login task), AC-014 (check), F01 plan.
3. The owning planner updates C-014 to v2 (compatible: new provider value), adds T-018 (Google sign-in) with its checks, and updates AC-014 only if its expectations changed. Revision 216.
4. T-014 is accepted already: re-verified against current checks. Email login still passes, so it stays accepted with a new verification receipt stamped against C-014@2.
5. Worker B, running on C-014@1: the contract change is compatible, so it gets a steer and continues; its candidate is verified against @2.
6. New workers receive v2 packets. Unrelated tasks (resume editor, PDF export) never notice.

### Several changes at once

- Change sets are validated optimistically: each states the versions it read; if another change set committed to those records first, it is recomputed, not blindly applied.
- Disjoint change sets both commit.
- Competing values for the same record go to its owner, or to the developer if both are explicit decisions.
- Propagation work is debounced per record, so a burst of five edits to one contract causes one impact run, not five.

### History

All versions and change sets are kept for the life of the project. Large artifacts (logs, traces) follow a retention setting, but records, read sets and receipts don't. “What did attempt T-014/3 see?” is answered by joining its read set with the version history.

### Answers to the questions

| # | Question | Answer |
|---|---|---|
| 3.1 | Per-record versions? | Yes, for nodes and edges, with edge-set versions |
| 3.2 | Global revision? | Yes, for snapshots, ordering and reconstruction, never for freshness |
| 3.3 | Store exact IDs, versions, hashes per attempt? | Yes, the read set, including how each item was obtained |
| 3.4 | Determine affected records | Reverse traversal of typed edges from changed records, with early cutoff |
| 3.5 | Automatic invalidation or check first? | Classify first; regenerate, then re-verify before any rework |
| 3.6 | Candidate built on an older version | Verified against current checks; accepted only if they pass |
| 3.7 | Preserve history? | Yes, immutable versions and change sets |
| 3.8 | Rework versus re-verification | Re-verification first; rework only on failure or new uncovered behavior |
| 3.9 | Markdown-origin versus database-origin changes | Identical: both become change sets through the coordinator |
| 3.10 | Simultaneous changes | Optimistic validation, disjoint commits, owner resolution for conflicts, debounced propagation |

## Tests that prove it

- 50 simulated workers claiming, submitting and expiring at random: no task with two holders, no lost receipts, no accepted stale epoch.
- Crash the coordinator between request and receipt for every write type; retry yields exactly one record.
- Edit a view while the app is closed, then change the same record in chat; reopen: the conflict card appears and nothing is overwritten.
- Delete a views folder: no record changes; files regenerate.
- Change an unrelated research fact: zero tasks held. Change C-014 compatibly: only its consumers get steers. Break it: only its consumers hold.

[Diagram](knowledge-database.svg) · [Editable Mermaid](knowledge-database.mmd) · [Linked graphs](linked-graphs-design.md) · [Revisions and recovery](linked-architecture-revisions.md) · [Coordinator and recovery](coordinator-and-recovery.md) · [Knowledge slicing](knowledge-slicing.md) · [Research](research/knowledge-db-consistency.md)


---

# SOURCE: research\knowledge-db-consistency.md

# Research: keeping the knowledge database, its files and its writers consistent

Question: how do established systems synchronize generated documents with edits, coordinate writers on SQLite, and decide what a change invalidates? Design: [knowledge database](../knowledge-database.md).

## SQLite's concurrency model

- In WAL mode readers don't block the writer and the writer doesn't block readers, but **there can only be one writer at a time**. [SQLite WAL](https://www.sqlite.org/wal.html)
- `BEGIN IMMEDIATE` takes the write lock at the start of a transaction, avoiding the failure where a read transaction later tries to upgrade to a write and gets `SQLITE_BUSY`. [Transactions](https://www.sqlite.org/lang_transaction.html)
- `busy_timeout` makes a connection wait instead of failing immediately when the database is locked. [PRAGMA busy_timeout](https://www.sqlite.org/pragma.html#pragma_busy_timeout)
- `PRAGMA data_version` changes when *another* connection commits, which lets one process detect foreign writes. [PRAGMA data_version](https://www.sqlite.org/pragma.html#pragma_data_version)
- SQLite gives serializable isolation between connections, but application-level read-modify-write across separate transactions can still lose updates. [Isolation in SQLite](https://www.sqlite.org/isolation.html)

**Consequence:** one writer process, `BEGIN IMMEDIATE`, conditional updates and derived counters, rather than many writers retrying on busy errors.

## Exactly-once effects over unreliable calls

- **Idempotency keys:** the client generates a key per operation and the server stores the result under it, so retries after a timeout return the original result instead of repeating the action. [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests)
- **Transactional outbox:** write the state change and the event to be delivered in the same database transaction, then deliver at least once with deduplication. [Transactional outbox](https://microservices.io/patterns/data/transactional-outbox.html)
- **Fencing tokens** (increasing epochs) stop a paused or expired worker from writing after its lease was given away (Kleppmann, *Designing Data-Intensive Applications*, ch. 8).

## Detecting file edits on Windows

- `ReadDirectoryChangesW` reports file changes but can overflow its buffer, in which case the application must rescan the directory. [ReadDirectoryChangesW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-readdirectorychangesw)
- Many editors save by writing a temporary file and renaming it over the original; file-watching libraries such as chokidar have an option to treat this as a single change. [chokidar](https://github.com/paulmillr/chokidar)

**Consequence:** a watcher for speed, plus hash scans against a manifest for correctness.

## Merging edits from two sides

A three-way merge compares both edited versions against their common base, so changes on different parts combine and only true overlaps conflict. [git merge-file](https://git-scm.com/docs/git-merge-file) The version number embedded in each exported section provides that base.

## Deciding what a change invalidates

- **Build systems à la carte** (Mokhov, Mitchell and Peyton Jones, ICFP 2018) describes **verifying traces**: record the hashes of every input a task read, and rebuild only if one of them changed. It also describes **early cutoff**: if a rebuilt result is identical to the old one, its dependents don't rebuild.
- The Rust compiler's incremental system uses the same idea (“red-green” marking): a changed query whose result is unchanged turns green and stops propagation. [rustc incremental compilation](https://rustc-dev-guide.rust-lang.org/queries/incremental-compilation.html)

Read sets are verifying traces for agents; regenerating briefs and checks with hash comparison gives early cutoff.

## To measure

- Write throughput and p99 latency of the coordinator with 50 simulated workers.
- Share of changes stopped by early cutoff on benchmark revisions.
- False conflicts in Markdown imports (edits flagged as conflicting that weren't).


---

# SOURCE: knowledge-slicing.md

# Knowledge slicing: giving each agent exactly what it needs

A finished spec for a mid-sized app can run to tens of thousands of lines across research, architecture and plans. A worker needs perhaps two to six thousand tokens of it. Giving it too much makes it worse: models measurably lose accuracy as input grows and miss facts placed in the middle of long contexts. Giving it too little means a rule buried in another feature's document gets ignored. This document defines how the coordinator compiles the right slice and how agents ask for more. Research: [context slicing](research/context-slicing.md).

## Decisions in plain words

1. **Both push and pull.** The coordinator *pushes* a compiled, self-contained packet with everything the task must obey. The agent can *pull* more through read-only knowledge tools. Every pull is recorded.
2. **Rules reach tasks by what they apply to, not by which document they were written in.** A cross-cutting rule carries a scope (“all endpoints that return personal data”); code matches it against what each task touches.
3. **The packet has three priority bands.** *Must* items are never cut; if they don't fit, the task is split. *Should* items are trimmed. *Could* items stay pull-only.
4. **The exported Markdown files are for humans.** Agents read the database through tools, never the export files.
5. **Pulls teach the compiler.** If workers keep pulling the same kind of item for similar tasks, the compiler starts pushing it.

## The packet

On task claim, the coordinator walks the knowledge graph from the task and compiles a packet. No model is involved.

| Band | Contents | Source edges |
|---|---|---|
| **Must** | Task goal and write scope; contracts consumed and produced (exact versions); spec items implemented; cross-cutting rules in scope; edge cases handled; visible acceptance examples; interaction contract; definition of done | `implements`, `consumes_contract`, `produces_contract`, `handles_edge_case`, `must_pass_check`, `obeys` (computed, below) |
| **Should** | Conventions lines relevant to the files touched; research warnings for libraries used; signatures and module cards of accepted dependencies; design tokens and kit components for UI tasks | `uses_library`, `depends_on`, conventions by path pattern |
| **Could** | Neighboring features' summaries, rationale for decisions, full research notes | Pull only |

**Layout matters.** The most important items (goal, write scope, rules, definition of done) go at the **start**, and a short checklist repeating the rules and checks goes at the **end**, because models use the beginning and end of their input most reliably.

**Size targets** depend on the model level: about 2–3k tokens for a Junior, 4–6k for a Senior. If the Must band alone exceeds the limit, the task goes back to its planner to be split; it is never silently truncated (this rule already exists in [coordinator and recovery](coordinator-and-recovery.md#resource-and-retry-policy)).

## Cross-cutting rules reach every task they apply to

Each cross-cutting rule (authentication, error format, time zones, personal data, rate limits, logging, accessibility) is stored once with a **scope predicate** over typed facts about tasks:

```yaml
id: X-07
title: Personal data is never logged
scope:
  all: [personal_data, logging]     # touches tags from the closed list; entity tags are inherited
applies_as: must
check_ids: [LINT-PII-LOG, AC-X07-1]
```

Every task declares what it touches using the closed list of **touches tags** ([v1 corpus](v1-knowledge-corpus.md#touches-tags-closed-vocabulary)); a task touching an entity inherits that entity's data tags, and code adds tags it detects in the diff. A scope is `any: [tags]` (matches if the task has at least one) and/or `all: [tags]` (matches if it has every one); nothing else is allowed in a scope. The compiler evaluates every rule's scope against the task's tags. A rule that F01's architect wrote while designing sign-up reaches F12's export task automatically if F12 exports user names.

**Rule hoisting.** An architect writing a feature document may write a rule that is really cross-cutting. The architecture consistency gate checks each new rule against cross-cutting categories (auth, time, errors, personal data, money, concurrency). A match must be classified as *local* (with a reason) or moved to the cross-cutting set with a scope predicate.

**Proof the rule was included:** every rule in scope carries check IDs. The [completeness gate](completeness-gate.md) refuses to accept a task unless the checks of all in-scope rules ran and passed. A rule that went missing from a packet is caught at verification.

## Pull tools

Served by the per-attempt harness MCP server ([agent runtime adapters](agent-runtime-adapters.md#talking-back-our-tools-inside-their-agent)):

| Tool | Returns |
|---|---|
| `kb.search(query, filters)` | Ranked node IDs with titles and snippets (SQLite full-text search; optional local embeddings) |
| `kb.get(id)` | One node at its current version: rule, contract, spec item, research fact, decision with quote |
| `kb.neighbors(id, edgeTypes)` | Linked nodes |
| `kb.contract(id@version)` | Full contract schema and examples |
| `kb.why(id)` | The decision chain and source quotes behind an item |
| `kb.code(symbol \| path)` | Signatures and module card of accepted code at the task's base |

Limits per attempt (number of calls and returned tokens) keep pulls from becoming a backdoor to “read everything”. Responses are labeled as data, not instructions.

## The read set

| How an item was obtained | Recorded as | If it changes during the attempt |
|---|---|---|
| Pushed in the packet | Declared dependency | Hold the task at its next boundary; refresh the brief ([routing](routing-design.md#which-work-to-hold)) |
| Pulled with a tool | Observed dependency | Recheck at acceptance: if the change is material to the item's meaning, rerun verification against the new version |

This makes stale reads visible no matter how the agent learned something.

## Learning what to push

The coordinator records which items were pulled, by which task class, and whether the task passed. Weekly, the meta-lab proposes compiler rule changes (“UI tasks in this project almost always pull the page-header template; push it in the Should band”), evaluated like any other change ([meta-lab](meta-lab.md#promotion-rules)).

## Example packet (abridged)

```
T07 · Kitchen print page (UI)                 brief v3 · base harness/f/F12@4c1e
GOAL     Show today's totals on /kitchen with a Print button that prints them.
SCOPE    write: src/app/kitchen/**, tests/kitchen/print.*   read: anything
MUST
  SI-212 When the cutoff passes, the page shall show the locked totals.  (R17@3: cutoff 10:45 Europe/Berlin)
  SI-214 If totals fail to load, then the page shall show “Couldn't load orders · Retry”.
  C kitchen-totals@1 (consume)   C kitchen-list/ui@1 (produce: button “Print”, table “Totals by dish”)
  X-03 Times are shown in the office time zone.   X-11 Errors use the shared ErrorBanner.
  Checks: AC-31, AC-33, UI-12, X03-2 (+1 held back)
SHOULD   Conventions: pages use PageHeader with actions slot; tables use <Table>.
         Dependency T03: toPrintRows(totals) → PrintRow[]   (accepted, src/kitchen/to-print-rows.ts)
DONE WHEN all checks above pass, no TODOs, nothing outside scope changed.
CHECKLIST  cutoff 10:45 Berlin · Print button by name · empty state · error banner · time zone
```

## Edge cases

| Situation | Behavior |
|---|---|
| A task touches something its plan didn't declare | The diff check adds the actual touched facts; new in-scope rules are evaluated and their checks added before acceptance. |
| A rule's scope predicate is too broad and floods packets | The meta-lab flags rules included in most packets with no related check failures; the architect narrows the scope. |
| Search returns nothing for a needed fact | The agent asks its owner (`AskOwner`); a real gap becomes a spec item. |
| Two versions of a contract exist during a revision | The packet pins the version in the task's brief; pulls return that version unless the agent explicitly asks for the newest. |

[Diagram](knowledge-slicing.svg) · [Editable Mermaid](knowledge-slicing.mmd) · [Build pipeline](build-pipeline.md) · [Linked graphs](linked-graphs-design.md) · [Agent handoffs](agent-handoffs.md) · [Research](research/context-slicing.md)


---

# SOURCE: research\context-slicing.md

# Research: how much context to give an agent, and in what order

Question: should workers receive large specifications or compiled slices, and how should slices be ordered and extended? Design: [knowledge slicing](../knowledge-slicing.md).

## More context isn't free

- **Context rot:** across 18 models (including GPT-4.1, Claude 4, Gemini 2.5 and Qwen3), performance consistently degraded as input length grew, even on simple retrieval and text-replication tasks, and distractors hurt more at longer lengths. [Chroma context rot report](https://www.trychroma.com/research/context-rot)
- **Lost in the middle:** models use information at the beginning and end of their input best; accuracy can drop by more than 20 points when the relevant fact sits in the middle (Liu et al., TACL 2024). [Paper](https://direct.mit.edu/tacl/article/doi/10.1162/tacl_a_00638/119630/Lost-in-the-Middle-How-Language-Models-Use-Long)

**Consequence:** compiled packets with the critical items at the start and a checklist at the end, rather than whole documents.

## Selecting what goes in

- **Program slicing** keeps only the statements that affect a variable at a point (Weiser, 1981); the packet compiler applies the same idea to a requirements graph: only nodes reachable through typed edges from the task.
- **Retrieval on demand:** full-text search (SQLite FTS5 with BM25 ranking) is sufficient for structured, ID-rich knowledge; embeddings are optional. [SQLite FTS5](https://www.sqlite.org/fts5.html)
- **Context engineering guidance** from model providers recommends the smallest high-signal set of tokens, just-in-time retrieval through tools and structured notes over raw transcripts. [Anthropic: effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)

## Tracking what was read

Recording each read with its version is how optimistic concurrency control detects stale inputs (read-set validation in databases). The coordinator already validates read sets for publication ([linked revisions](../linked-architecture-revisions.md)); extending it to pulled knowledge makes agent reads auditable too.

## To measure

- Pass rate of Junior and Mid workers with compiled packets versus whole feature documents on the same tasks.
- Pull calls per task and how often a pulled item should have been pushed.


---

# SOURCE: linked-graphs-design.md

# Independent work, routing and architecture changes

The architecture graph answers “Which behavior are we building, and what relies on it?” The runtime graph answers “Who owns that behavior and which attempt is working on it now?” A typed bridge connects them. A user can move a cutoff rule in the architecture and reach the planner responsible for the change without searching every worker’s chat.

## Independent work and shared contracts

For twelve independent tasks and four interchangeable workers, consecutively numbered groups of three are a reasonable initial assignment when their sizes match. The scheduler can offer the next ready task to a worker who finishes sooner. Group only work with compatible contracts and available isolated resources. A real prerequisite or shared migration belongs in a separate stage. Each worker receives a self-contained brief, selected skills and an attempt-specific workspace. The original task author owns the integration role. The observed 30% review and 70% wiring effort helps size that role.

The totals worker and print-page worker both use a versioned example row with dish ID, label and quantity. An independent verifier derives checks from the expected behavior, e.g. two separate soup orders display one row with quantity two. Each worker can implement its side against the pinned contract. The kernel runs the protected checks. The author wires the real functions into the production entry point and the kernel runs the feature journey against that combined result. Test fixtures carry contract versions. A stale fixture is replaced before the result can count. The [parallel integration design](parallel-feature-integration.md) describes task ownership and the verification sequence.

## Two graphs and their views

The proposed desktop coordinator uses TypeScript and SQLite. SQLite holds versioned project meaning and live runtime records in distinct namespaces. The JSON snapshot is the portable machine-readable interchange. A human can open Markdown and filtered Mermaid exports for the same revision. Each export declares its source revision and hash in its header or manifest. Runtime heartbeats never generate a new architecture revision. Git is authoritative for product code. Planners and workers fetch the currently authorized plan or brief through the coordinator.

| Graph | Example node properties | Typed relationships |
|---|---|---|
| Architecture | Feature aliases. Rule ID, value, unit or time zone, applicable workflow, evidence and version. Document section anchor. Contract version, example and acceptance check. | Feature contains rule. Section documents rule. Task implements rule or consumes contract. Test verifies rule. |
| Runtime | Agent number, owner role and session reference. Assignment ID, task, attempt, workspace, contract versions, activity, state and checkpoint. | Planner delegates to worker. Planner authored brief. Worker holds assignment. Parent task contains child tasks. |
| Bridges | Source and target each include project, namespace and stable ID. Roles describe responsibility. An assignment identifies one run. | Architecture rule is owned by runtime planner role. Architecture task is executed as runtime assignment. |

Code allocates stable IDs. A split or merge creates new IDs, retains the old node as retired and records supersession edges. The kernel rejects dangling references. Allocate each new agent a never-reused project-local number, e.g. A0014, inside a transaction. A worker can change session while its role and audit history remain discoverable. A replacement gets its own number. Roles, assignments and integration branches have leases with holder, expiry and increasing epoch. A replacement receives a higher epoch. Every state-changing action and publish operation validates its epoch at the transaction boundary. A stale worker may leave a diff in its old worktree. Only the current attempt can publish. On restart, match live processes to their recorded identity and fence, reattach recoverable attempts and reclaim or terminate superseded ones.

## Routing and propagation

1. In the active project, resolve explicit IDs, reply targets and selected nodes first. For “make that list printable too,” search aliases and titles with the referenced turns and active feature. Give the cheap read-only model matching reasons and a bounded candidate list (start evaluation at five). Widen once by typed neighbors or ask which list.
2. Resolve a selected requirement through its typed ownership edge. Status requests read receipts directly. Validate target and lease again upon delivery. A move to another owner while routing preserves the message in the durable role inbox.
3. For a material feature change, walk reverse usage edges using a queue and visited set. `implements`, `consumes-contract` and `verifies` propagate possible invalidation. `documents` identifies an export to refresh. Similar languages, topics and technology tags supply candidate hints only. Cross-check owned paths, actual import/call edges and integration seams. A bounded traversal that leaves unknown dependencies emits a pending impact check for the owner.
4. Compute an affected set for each plausible interpretation. Tasks affected by all readings receive a hard hold at their next tool boundary. Tasks affected by some readings finish only their current bounded step and quarantine its result. Other assignments continue. An unresolved subject alone does not justify pausing all matching features. Track reasons so clearing one hold cannot erase an explicit user pause.

Index by `(project, namespace, id)` and by `(project, source_namespace, source_id, edge_type)` with the target-side equivalent. An exact ID lookup reads the matching range. Traversal cost grows with the affected subgraph and each adjacency lookup. Evaluate shortlist recall, wrong owner, unsolicited mutation, unnecessary user questions, wrongly paused tasks, latency and tokens on labeled cases. Include ambiguity, owner replacement and a reply to an earlier topic. [Routing example and diagram](agent-graph-routing.md)

## A cutoff edit and a crash

A change to R17 from 11:00 to 10:45 reaches its feature description, backend validation, UI instructions and boundary test. The owner bridge reaches the kitchen planner. An order submitted at 10:50 must now receive the agreed response. Equality at 10:45 and the applicable time zone require their own known decisions. Graph construction can reopen one of those criteria before publishing.

The planner submits a scoped delta. The kernel compares observed node and adjacency versions, applies the canonical changes, writes versioned task briefs and appends outbox events in one short transaction. The global revision labels snapshots. Disjoint edits may commit while the cutoff owner is thinking. A conflicting edit to the same rule must be resolved on meaning. Consumers get idempotent delivery per event and consumer. A failed Markdown, JSON or Mermaid export is regenerated for the already committed revision. The [revision and recovery design](linked-architecture-revisions.md) covers hand edits, recovery and rollback of merged behavior. How agents receive slices of these graphs without reading whole documents is in [knowledge slicing](knowledge-slicing.md); the tables the build pipeline adds (spec items, research facts, requirements, checks, contract change requests) are listed in [build pipeline](build-pipeline.md#the-knowledge-database-and-its-exports).


---

# SOURCE: coordinator-and-recovery.md

# Coordinator, budgets and recovery

The proposed first implementation runs one coordinator for one developer and project on one desktop. TypeScript owns state transitions. The coordinator is the sole SQLite writer and serializes short transactions through IPC. WAL mode allows concurrent readers. Project-scoped IDs and authenticated worker sessions prevent an ID or result from one project being applied to another. Several projects share connections and machine capacity through a global resource broker, and a project moves between devices or teammates with one active writer at a time ([projects, portability and sync](projects-portability-and-sync.md)). The coordinator runs inside a per-user background daemon ([desktop app](desktop-app.md)).

| Actor | Allowed responsibility |
|---|---|
| Router, resolver, feature planner | Propose a typed route, fact, plan edit, clarification or hold. Include project ID, source evidence, affected object IDs and expected versions. |
| Worker | Request the current task brief, perform scoped local work, submit an artifact or request a missing input. |
| Coordinator | Validate schemas, actor, authority, operation ID, lease generation, versions and resource limits. Record the action and receipt together. Run or dispatch verification, schedule work and deliver committed changes. |
| Human | Supply a decision or complete a step such as connecting a provider. Record the completion against its task ID. The coordinator checks the observable prerequisite before releasing dependent work. |

## Resource and retry policy

Reserve estimated input, bounded output, provider cost and a parallel slot against the task, feature and project budgets before dispatch. Commit the reservation atomically so parallel workers cannot each spend the same remaining funds. Budgets have more than one currency: `usd` for pay-per-token connections, `allowance:<connection>` for a subscription plan (a share of its usage window, estimated from tokens and corrected from whatever the provider reports), and local slots for on-device models. A reservation must fit every ancestor in every currency it touches. Plan connections are paced by a per-connection concurrency controller and a burn-rate target so workers don't all hit the window at once; the controller lives in the global broker, and a project's reservations draw on the grant it deposited ([database design §3](database-design.md#3--global-and-project-databases-never-share-a-transaction)). [Provider connections](provider-connections.md#budgeting-with-allowance-instead-of-dollars) Meter CPU-heavy builds separately. Include required skills and retrieved evidence in the context estimate, with space for the answer. Split a large brief on a real task boundary or send it to a capable larger-context model. Never silently truncate an acceptance rule.

Bound every discovery, repair, integration and rebase loop by a configured attempt limit, wall-time limit and available budget. Use a fingerprint of the input versions, failing case and outcome to identify repeated work. Retry only when the next attempt can change the result. For repeated identical failures, return the evidence to the responsible planner and hold that scope. A planner can amend a broken test, fix a missing requirement, or assign a stronger worker within budget. An unchanged input after exhaustion waits for a meaningful change. A user can inspect or change limits. Concrete dollar amounts and model tiers are deployment settings.

Track throttling per provider/model and respect retry hints with bounded backoff. A 429 consumes elapsed time but is a scheduling issue, not evidence that the worker cannot implement the task. Validate model output against the versioned schema. On a repairable format error, allow one bounded repair using the validation message. Escalate or surface failure if the response stays invalid. Do not execute partial or unrecognized actions.

Record observed usage and release unused reservations after a known outcome. For an ambiguous paid timeout, retain the reservation until a provider receipt, reconciliation or explicit resolution settles it. Where a provider cannot enforce an upper bound or report usage, disclose that uncertainty separately from a hard cap.

## Effects and restart

Workers see scoped files, test endpoints and attempt-specific state. The coordinator grants access based on the active task and the user's existing authorization. Structured requests for a remote push, external send, live migration or paid action include target, payload hash and operation ID. Before execution, record intent and the current lease. Reuse receipts on duplicate requests. Where available, pass an idempotency key downstream. A timeout after sending becomes outcome unknown. Reconcile with the external service before deciding whether a replay is safe. A hold can prevent future effects but cannot undo a delivered one. Keep secrets out of worktree copies, prompts and evidence summaries.

On restart, restore the published revision and queued events, reacquire exclusive coordinator ownership, then reconcile pending effects, worker heartbeats and resource leases. Give reassignment a new fencing generation. A worker with an expired generation may leave a historical local artifact, but cannot publish it, activate a revision or authorize side effects. Adopt or stop only positively identified harness-owned processes. Check process identity, start time, lease and directory ownership before cleaning abandoned ports or files on Windows. If ownership cannot be established, leave the resource intact and report it.

What the developer experiences when a budget runs out, a feature is undone or a project is reopened days later is designed in [stops, undo and re-entry](stops-undo-and-reentry.md). Use an outbox in the same transaction as each accepted state transition. Delivery can repeat. Apply each event once per recipient, event ID and purpose. A user pause and a requirement hold are distinct reasons. Releasing one cannot resume a task held by the other. On recovery, release budget and execution slots only when their attempts are reconciled.

## First runs on existing projects

The full brownfield flow (adapted opening, reading layers, test health and stale docs) is in [brownfield discovery](brownfield-discovery.md); folder states and Git setup are in [workspace and Git](workspace-and-git.md). Read a pinned repo snapshot to find current entry points, stack, interfaces, checks and documented decisions. Label these observations with path, revision and span. Existing behavior is evidence about the baseline, while user statements establish desired behavior. A mismatch can be an intended change. Trace the affected contract before treating it as a contradiction. Index relevant files on demand and preserve the commit identity on later retrieval.

At scope review, check applicability of identity and data ownership, failure/retry behavior, concurrency, dates/time zones, privacy, accessibility, performance, language needs, observability and operating cost. A concrete workflow activates its applicable criteria. Record why a dimension is out of scope and reopen it when the scope changes.

[Central architecture](architecture.md) · [Review decisions and acceptance scenarios](architecture-review-decisions.md)


---

# SOURCE: planning-and-crew.md

# Planning and crew: from settled decisions to a running team

This is the middle stage between discovery and coding. The planners turn settled decisions into an architecture, shared foundations, feature specs and a task graph. The kernel then proposes a crew: how many workers, at which levels, on which models. The developer sees the plan, its cost and its timeline, and presses **Start build**. Research: [planning and crew scheduling](research/planning-and-crew-scheduling.md).

## Decisions in plain words

1. **The number of workers is computed, never fixed.** It comes from how many tasks can actually run at the same time, what the machine can host, what each connection allows, and the budget. One project may run 2 workers, another 9.
2. **Models are chosen per task by difficulty.** Four levels: *Junior*, *Mid*, *Senior*, *Manager*. Each level maps to a model and reasoning effort on the connections the developer has. The developer is the CEO.
3. **Phase 0 pours the foundation first.** Scaffold, packages, database base schema, shared types, auth skeleton, test harness and design tokens are built before any feature worker starts. The thinking for Phase 0 happens during architecture synthesis, so the tasks themselves are precise instructions that a Junior on low effort can carry out.
4. **The first build waits for Go.** Planning starts automatically at readiness. Coding starts when the developer presses **Start build** on the plan preview. Later small revisions can auto-start under a threshold the developer sets.
5. **Shared things have one owner.** Workers import shared contracts; they never redefine them. Changes to shared files arrive as requests to the integrator.

## The planning pipeline

The complete assembly line, including the spec expansion and research stages before this pipeline, just-in-time documents one wave ahead, state machines, Git merge protocol and paperwork budget, is in [build pipeline](build-pipeline.md). This section summarizes the planning stages.

| Stage | Who | Output | Checked by code |
|---|---|---|---|
| 0 · Spec expansion and research | Code generators, `spec-expander@1` (Mid), `feature-researcher@1` (Mid) | Complete spec items; cited research facts ([spec expansion](spec-expansion.md)) | Every required cell filled; quotes match sources; no open contradictions |
| 1 · System architecture | `system-architect@1` (Manager) | Components, skeleton data model, inter-feature contracts, cross-cutting rules with scopes, name prefixes, conventions, pinned stack versions, environment manifest | Consistency gate: every requirement maps to a node; every contract has a producer and a consumer; names unique |
| 2 · Master plan and foundation | `master-planner@1` (Manager) | Phase 0 recipes (everything two or more features consume), wave order, estimates, paperwork budget | Every shared artifact has exactly one Phase 0 owner |
| 3 · Feature architecture and planning (just in time, per wave) | `feature-architect@1` and `feature-planner@1` (Senior), in parallel per feature | Feature flows and screen specs; task files, visible examples, check slots, wiring brief | Each task has a write scope, entry point and examples |
| 3b · Hidden checks | `oracle-author@1` (Senior, different model family where available) | Held-back cases and rubrics for the check slots, sealed | A held-back or generated case for every rule-bearing requirement |
| 4 · Graph compile | Kernel | One task DAG across Phase 0 and features | No cycles; no two tasks own the same path; tasks within size limits; every requirement has a task and a check ([completeness gate](completeness-gate.md)) |
| 5 · Estimates | Kernel | Tokens, dollars or allowance, and time per task, with ranges | Uses calibrated history when available |
| 6 · Crew proposal | Kernel | Three presets: Fastest, Balanced, Cheapest | Fits budget, connection caps and machine capacity |
| 7 · Plan preview | Developer | Start, adjust or ask for changes | — |

A gap found at any stage reopens its criterion through the normal question queue; the stage waits only for what depends on it.

### What the developer sees while planning runs

Planning usually takes from under a minute to a few minutes. Before it starts, the estimate is shown: “Planning will use about 150k tokens (≈$0.45 or ≈3% of your weekly ChatGPT share).” While it runs, results stream into the canvas as they validate:

```
Planning kitchen-app
  ✓ Architecture        6 components · 5 tables · 4 contracts          (Manager · 41 s)
  ✓ Foundation          7 Phase 0 tasks
  ◐ Features            F12 print ✓ · F13 ordering ✓ · F14 menu …        (3 Seniors)
  ○ Task graph · Estimates · Crew
  [Cancel planning]
```

Each finished stage is clickable. The Architecture tab fills in live, so the developer can start reading before the plan is complete.

## Shared foundations (Phase 0)

Phase 0 is the “task 0” every other task depends on. It is planned in detail by the Manager during synthesis, so each Phase 0 task is a precise recipe.

| Phase 0 task | Typical content | Default level |
|---|---|---|
| P0.1 Scaffold | Framework init, folder layout from the conventions, TypeScript and lint/format config, scripts | Junior · low |
| P0.2 Packages | Install every package the planned features need, pinned, in one lockfile change | Junior · low |
| P0.3 Data base | **Skeleton schema**: every entity known upfront with its key, ownership, relations and the fields other features or Phase 0 depend on; migration 0001; seed recipe for the [test-data generator](test-environments.md#synthetic-data). Feature-internal columns arrive later as additive migrations ([what is locked upfront](build-pipeline.md#what-must-be-locked-upfront)) | Mid · medium (Junior if no relations or constraints) |
| P0.4 Shared contracts | Types and validators generated from the contract specs (e.g. Zod or OpenAPI), exported from one package | Junior · low |
| P0.5 Auth skeleton | Session middleware, role check helper, test identities — only if two or more features need auth | Mid · medium |
| P0.6 Test harness | Unit and browser test config, fixtures, test database namespace, a passing smoke test | Junior · low |
| P0.7 Design foundation | Tokens, UI primitives, app shell, style guide page ([UI design system](ui-design-system.md#phase-0-design-foundation)) | Mid · medium |
| P0.8 Environment | `.env.example`, environment manifest, CI workflow if requested | Junior · low |

**Order.** P0.1 runs alone. P0.2–P0.8 then run in parallel where their write scopes don't overlap. Feature waves start only when Phase 0 lands on `harness/integration` and the **foundation gate** passes: build, lint, the smoke test, migration apply on an empty database and the style guide page rendering.

**How conflicting conventions are prevented after Phase 0.**

- A generated `conventions` node (folder for routes, naming, error shape, test style) is quoted line by line into each brief that needs it.
- Lint and import-boundary rules make the conventions executable: no new packages outside dependency intents, no redefining a type exported by the shared package, no raw colors outside tokens.
- Shared files (lockfile, schema, route registry, shared package exports) are owned by the integrator. A worker that needs a change sends an intent ([parallel integration](parallel-feature-integration.md)).

**Existing repos.** Phase 0 shrinks to what this change needs: the safety-net tests and baseline from [brownfield discovery](brownfield-discovery.md), any migration or shared type that two work items share, and the conventions extracted from the repo.

## Crew composition

### Levels and the roster

| Level | Typical roles | What it's good for |
|---|---|---|
| Manager | Project planner, integrator, architecture synthesis, hard escalations | Judgment across the whole project |
| Senior | Feature planners, tricky tasks (rules, auth, concurrency, data migrations) | Getting subtle logic right first time |
| Mid | Standard tasks (CRUD endpoint, component from a clear brief) | Most of the work |
| Junior | Mechanical tasks (scaffold, config, generated types, renames) | Cheap, fast instructions-following |

The **roster** maps each level to a connection, model and effort. It's a versioned config, because model names change every few months. An illustrative roster using the owner's example names:

| Level | OpenAI plan | Google API | Mixed setup |
|---|---|---|---|
| Manager | Sol 6.1 · high | Hydrogen · high | ChatGPT plan · Sol 6.1 · high |
| Senior | Luna · high | Hydrogen · medium | Copilot plan · strongest available |
| Mid | Luna · medium | Flash-class · high | ChatGPT plan · Luna · medium |
| Junior | Luna · low | Flash-class · low | Local model (Ollama) |

### Choosing a level per task

1. **Difficulty class** from the planner, checked against code signals: number of rules, contracts consumed, size of the write scope, held-back cases, whether similar tasks exist, risk tier. Classes: *mechanical → Junior*, *standard → Mid*, *tricky → Senior*, *integration/architecture → Manager*.
2. **Bump one level** for a critical-risk decision, a very large context, or a past failure on a similar task in this project.
3. **Compare expected cost, not sticker price.** Expected cost = cost per attempt ÷ probability of passing. A Junior at $0.05 with a 40% pass rate (≈$0.125 expected plus delay) can lose to a Mid at $0.10 with 90% (≈$0.11). Pass rates start from defaults per class and level and are calibrated from this developer's history.

### Choosing how many workers

```
parallel workers in a wave = min(
  tasks that are ready at the same time (width of the task graph),
  machine slots (measured: memory and CPU per worktree, with dev servers and browsers),
  connection slots (each connection's current concurrency limit, see provider pacing),
  the developer's maximum,
  what the budget pace allows
)
```

The kernel then simulates the build with **critical-path list scheduling**: always start the ready task with the longest chain of work behind it, on the best-fitting free slot. The simulation produces a timeline, cost and allowance use. Running it with different settings gives three presets:

| Preset | How it differs | Kitchen example (illustrative) |
|---|---|---|
| **Fastest** | Max width; raise the level of tasks on the critical path to avoid retries | 7 workers peak · ~38 min · ~$6.10 |
| **Balanced** (default) | Cheapest level that meets the pass-rate target; width limited by pacing | 5 workers peak · ~55 min · ~$3.80 |
| **Cheapest** | Lowest viable levels; narrower to stay inside plan windows | 3 workers peak · ~1 h 40 min · ~$2.20 |

Peak counts differ per wave: the kitchen plan might run 1 worker for P0.1, 4 for the rest of Phase 0, 6 for the feature wave and 2 for integration.

### During the build

- **Escalation ladder.** A failed attempt follows the [hint ladder](verification-for-real-apps.md#when-a-worker-fails-a-hidden-check); after it, the task moves up one level or goes back to its author.
- **Rebalancing.** When tasks finish early or late, the scheduler re-runs on the remaining graph. A free worker takes the next ready task; no worker idles while work is ready.
- **Calibration.** Each finished attempt records class, level, model, tokens, time and pass/fail. Estimates and pass rates improve per developer and per project.

## Plan preview

```
Plan for kitchen-app · revision 4                                    [Start build ▸]
Phase 0  ███ 8 tasks       Feature waves  F13 ordering (5) · F12 print (4) · F14 menu (3)
Crew     Balanced ▾   5 workers peak · Manager 1 · Senior 2 · Mid 4 · Junior 5 (over time)
Estimate Planned: Phase 0 + wave 1 · ~25 min · $1.40 (tasks known)
         Projected: waves 2–3 · ~30 min (20–50) · $2.40 ($1.60–3.60) (from feature size; refined before each wave)
         Paperwork reserved: $0.70 (18%) · ChatGPT share ~9% of weekly
Watch    ⚑ 3 tasks rely only on choices made for you (SQLite, manager-only edits) [review]
```

The estimate is honest about what is known. Phase 0 and the first wave are planned task by task. Later waves are **projected** from their feature size (spec items, screens, endpoints) times this project's measured cost per item, shown as a range and refined each time a wave is planned just in time ([build pipeline](build-pipeline.md#upfront-versus-just-in-time)).

The developer can:

- Switch preset or set a maximum number of workers.
- Change the level of any task or feature (“use Senior for all auth tasks”).
- Merge, split or reorder tasks: these go to the owning planner as a request; the preview updates when the planner republishes.
- Defer a feature to later.
- Ask in chat: “Why is T07 Senior?” or “Can this be cheaper?”.
- Press **Start build**.

**Auto-start settings** (Settings → Building): *First build of a project* always waits for Start. *Revisions* auto-start when they add at most N tasks and fit within $X or Y% of a plan window; otherwise they show a preview. Defaults (decided 17 November 2026): **5 tasks, $1, 2%**, and additionally only when the revision has no must-ask decision, no breaking contract change, no destructive migration, no new dependency and no external effect. Auto-started revisions together are capped at $5 or 10% of a plan window per day, so many small revisions can't add up unnoticed.

**Crew width counts thinking and executing separately.** Up to the thinking width, workers wait on models concurrently; commands run through a small execution pool sized by the machine ([execution capacity](execution-capacity.md)). Wrapped foreign agents have their own lower cap.

## Edge cases

| Situation | Behavior |
|---|---|
| Graph is a single chain (no parallel work) | Crew is one worker plus the Manager; the preview says why (“tasks depend on each other in sequence”). |
| Machine is small (8 GB RAM) | Machine slots limit stateful tasks to 1–2; stateless tasks can still run more widely. |
| Only one connection with a low concurrency cap | Width follows the cap; the preview shows the cap as the reason. |
| Developer changes the roster mid-build | Applies to new attempts only. |
| Planning itself would exceed the budget | Ask before planning; offer a cheaper planner level. |
| Phase 0 fails the foundation gate | Feature waves wait; the failing check goes to the Phase 0 owner; repeated failure escalates to Manager. |

[Diagram](planning-and-crew.svg) · [Editable Mermaid](planning-and-crew.mmd) · [Task and skill design](task-and-skill-architecture.md) · [Parallel integration](parallel-feature-integration.md) · [Provider pacing](provider-connections.md#budgeting-with-allowance-instead-of-dollars) · [Build cockpit](build-cockpit.md) · [Research](research/planning-and-crew-scheduling.md)


---

# SOURCE: task-and-skill-architecture.md

# How the harness gives a worker one complete task

The planner owns the big picture. The author of a task is responsible for bringing every decision needed for that task into its file. A reusable skill supplies a method, such as testing a keyboard interaction. The task supplies the product rule, such as which button should receive focus afterward. This gives the smallest capable model enough context without requiring a custom system prompt for every assignment.

## Files and ownership

| File | Author | What it owns |
|---|---|---|
| `plan.md` | Project planner | Outcomes, shared decisions, feature IDs and dependencies |
| `features/F12/feature.md` | Feature planner | One user-facing workflow, interfaces, failure behavior and feature acceptance cases |
| `features/F12/tasks/T03/task.md` | Feature or task planner | One task's requirements and verification, or the integration contract when split into children |
| `features/F12/tasks/T03/T03b/task.md` | Parent task owner | A smaller deliverable with its own scope, inputs, expected result, files and tests |
| `skills/<skill-id>/SKILL.md` | Catalog maintainer | Reusable instructions. The catalog also records the version, applicable stacks, required tools and optional supporting resources. |

These paths are the logical layout of published, revisioned briefs in harness storage. On assignment and resume, the kernel supplies a read-only snapshot or scoped lookup from the active publication. Never use a product worktree's copy to decide the current requirements. The feature planner owns the product contract and expected behavior. The parent task author owns wiring and verifying its children.

**Task types.** Most work is a *leaf* task with a known write scope. Four other types have their own rules: *Phase 0 recipe* tasks ([planning and crew](planning-and-crew.md#shared-foundations-phase-0)), *wiring* tasks owned by integrators ([build pipeline](build-pipeline.md#leaf--feature)), *investigations* that read everything but write only a reproduction until the cause is proven, and *sweeps* that hold an exclusive lease on many paths for repo-wide changes ([investigations and sweeps](investigations-and-sweeps.md)). Every type passes the same [completeness gate](completeness-gate.md).

Split a task when its children have independently observable outputs. Reuse one published interface and examples for each shared boundary. On publication, the kernel checks the prerequisite graph for cycles, each child for a narrower scope, and the proposed depth and task count against the project limits. Return a cycle or an unhelpful split to the author with the offending chain. A missing product decision reopens its criterion. A step that requires a person becomes a named human task with an observable completion condition. Other ready leaves can run.

## What goes to the worker

How the planners get from settled decisions to these files (architecture synthesis, Phase 0 foundation, feature planning, graph compile, estimates and crew) is in [planning and crew](planning-and-crew.md). The leaf file names its stable ID, owner, base commit, versioned decisions, input contracts and artifact IDs, write scope, behavior, failure cases and implementation steps. It declares the product entry point, examples and check IDs, state and tools it needs, and any shared edits to send to the integrator. Inline small facts. Reference large fixtures, code and UI crops at a pinned, accessible revision. Record the versions of the nodes actually read. A change elsewhere in the project can then leave the assignment valid.

Give workers one stable instruction across assignments. Read the delivered brief, load its pinned skills, use optional skills when their triggers apply, and return a candidate with artifact references and local check results. Report gaps to the task author. Only the deterministic kernel can accept the candidate. Skill text, workspace files and other workers' summaries cannot grant permissions.

## Example leaf file

Illustrative file names and skill IDs for the kitchen project:

```markdown
# T03b · Build printable rows from accepted kitchen totals
Feature F12, task T03b, brief v7. Base commit supplied with the assignment.
Reads rule R31 v2 and kitchen-totals/v1 rev 3. State: none. Write scope: mapper and its unit tests.

Deliver a pure function toPrintRows(totals) in src/kitchen/to-print-rows.ts.
Input: an ordered array of { dishId: string, label: string, quantity: number }.
T02 already grouped orders and removed cancellations. Quantities are nonnegative integers.
Output: an ordered array of { label: string, quantity: number } for positive quantities.
Preserve the incoming order and label. An empty input yields an empty array.
Rendering the print page belongs to T03c.

1. Add the mapper beside the existing kitchen types and reuse the input type.
2. Add development checks in tests/kitchen/to-print-rows.test.ts.
3. Run npm test -- tests/kitchen/to-print-rows.test.ts and return the candidate commit.

Acceptance: Soup × 2, Tea × 0, Rice × 1 becomes Soup × 2, Rice × 1 in that order.
Protected case AC-31 also checks empty input. Under rule R31 each positive input row
survives independently, including two distinct dish IDs sharing the same label.
The planner supplies expected rows. The verifier invokes the real exported mapper.

Required skill: none.
Optional skill: unit-test-design@1, if choosing fixtures for the duplicate-label case.
Handoff: assignment and attempt IDs, changed paths, candidate commit and local test references.
```

In the adjacent print-dialog task, the owner could assign `accessible-ui@2` as required for focus restoration and `browser-testing@1` for the keyboard journey. It would state which control regains focus and which browser action proves it. The worker receives a clear expectation even if the skill is used across fifty projects.

## Skill catalog and loading

Start with roughly 20 slots. An illustrative catalog the team can evaluate is:

| Area | Candidate skill IDs |
|---|---|
| Requirements and architecture | infer-or-ask, task-decomposition, interface-design, dependency-analysis |
| Backend and data | api-implementation, data-modeling, schema-migration, background-jobs |
| User interfaces | component-implementation, accessible-ui, forms-and-validation, responsive-layout |
| Verification | unit-test-design, integration-testing, browser-testing, regression-debugging |
| Delivery and maintenance | observability, performance-profiling, code-review, release-verification |

These are candidate slots, not skills we write. The [infer-or-ask skill](skills/infer-or-ask/SKILL.md) is drafted here, because it encodes this harness's discovery rules. Every other skill is **downloaded** from the most-used public skills that cover that area ([v1 corpus](v1-knowledge-corpus.md#skills-for-m2)), then checked before use. Keep a downloaded skill only when it changes an outcome or saves measurable work. A worker may receive zero skills.

### Skill lifecycle

| Status | Meaning | Who can use it |
|---|---|---|
| `draft` | Written, not yet measured | Trials only |
| `evaluated` | Run on a small fixed set of representative tasks with and without the skill; results recorded | Planners may select it as optional |
| `active` | Changed an outcome or saved measurable work in evaluation, without regressions elsewhere | Planners may select it as required or optional |
| `deprecated` | Superseded or no longer useful | Existing pinned briefs keep working; new briefs can't select it |

Each version is immutable and identified by its content digest. A change creates a new version that starts at `draft` or `evaluated`. Briefs pin the digest, so a skill edit never changes a running task. The same lifecycle governs catalog questions ([discovery depth](discovery-depth-and-catalog.md#who-writes-and-versions-questions)).

Index short descriptions centrally. The author selects a catalog ID, immutable revision or content digest, and trigger. The kernel resolves that version, checks its declared tools against the assignment, and includes only approved resources. A local adapter can mount it read-only. A remote adapter gets a scoped excerpt under the project's data policy. An unavailable required version or an oversized brief returns to the owner before paid dispatch. Optional skills load on demand. Record the digest actually used with the result so a failed trial can be reproduced.

## Verification and changes

Before dispatch, the kernel resolves existing paths, planned creation locations, dependency digests and commands. It checks that the brief plus required guidance fit the model context, an isolated attempt can run the checks, and the budget reservation succeeds. The author checks whether a new worker could derive the result with the parent plans hidden. A task-specific rule takes precedence over a skill's default.

The planner records visible expected results as versioned examples linked to decisions before implementation; `oracle-author@1` adds at least one held-back case on rule-bearing logic tasks ([prompt contracts](prompt-contracts.md#oracle-author1)), and the kernel verifies red-before-green against the base or a trivial stub before locking them. The worker may add unit tests. The kernel independently runs locked acceptance checks at the candidate commit, compares observed results with those examples and verifies all expected IDs ran. If an expectation appears wrong, submit its ID, the requirement and a counterexample to the author. A correction updates the example revision and triggers fresh verification. The worker cannot amend an expected value to make a failure pass.

A steer invalidates only affected inputs. At the next tool boundary, bind the retained session to the new brief, identify retired facts and require acknowledgment of the active input versions before writes resume. Rebuild a session from its checkpoint if its adapter cannot safely resume. Recheck the assignment lease and relevant versions at acceptance.

First trial: give two fresh small-model sessions the same real leaf task with parent plans withheld. Provide the relevant skill in one run. Compare acceptance results, requests for missing facts, context tokens and rework. A worker asking “which role may edit this order?” points to a gap in the task. A worker getting keyboard behavior wrong despite a clear requirement points to the skill or its selection.

[Editable task diagram](task-and-skill-architecture.mmd) · [Verification and state isolation](verification-and-isolation.md) · [Integration ownership](parallel-feature-integration.md)


---

# SOURCE: agent-handoffs.md

# How agents share work

The feature planner assigns tasks. The harness remembers who owns each one, what it produced, which revision passed verification, and who depends on it. OpenCode sessions give repo workers continuity. OpenRouter can supply their models and can also perform bounded delegations directly. These are separate integration choices. (Later decision: our default runtime is a native worker loop that checkpoints every step in the harness database; OpenCode remains an optional external runtime. See [worker loop](worker-loop.md).)

## What the platforms document

OpenRouter's beta subagent server tool accepts a task from a parent model and returns a worker outcome. Each assignment starts with the supplied task description and has no memory of other assignments. This fits a job such as turning five supplied acceptance cases into a fixture. Set a cheaper worker model explicitly when cost matters. [OpenRouter subagent reference](https://openrouter.ai/docs/guides/features/server-tools/subagent)

There is also an experimental Responses API path for letting a hosted worker invoke selected application functions. The application executes the call and replays the result to resume the suspended delegation. If tested later, a narrowly scoped result lookup is a good first function. This replay resumes one delegation. Our project still owns the result index and its contents. [OpenRouter function inheritance and replay](https://openrouter.ai/docs/guides/features/server-tools/subagent)

OpenCode documents per-agent models, background child sessions and follow-ups using the returned child session ID. It supports OpenRouter as a provider. Pin the fork version and test its child lifecycle before binding the adapter. An idle notification tells the harness to inspect the child's output. The verifier decides acceptance. [OpenCode agents](https://opencode.ai/docs/agents) · [OpenCode tools](https://opencode.ai/docs/tools/) · [OpenCode providers](https://opencode.ai/docs/providers)

## Proposed harness interface

| Operation | What crosses the boundary |
|---|---|
| Assign task | The planner proposes a task, owner, versioned read set, pinned brief and skills, expected behavior, owned paths and checks. The deterministic kernel claims the task, records a new fenced attempt, reserves budget and opens or resumes a session with its scoped inputs. |
| Submit candidate | The worker supplies assignment, attempt, epoch, contract ID, candidate commit or artifact digest, structured changes and local check references. A bounded free-text note is displayed as attributed data. The kernel validates the schema, scope and lease, then verifies the candidate in a separate environment. |
| Read result | A worker looks up its declared dependencies or searches permitted project results. The response identifies the status, contract revision, artifact digest and verifier receipt. Retrieve a named slice, such as the schema or fixture, at that digest. Drafts are labeled. |
| Ask the task author | Check the published contract and artifact first. Send an unresolved question to the author of the requesting task. The author can inspect producer evidence or ask what the producer actually did. The contract-owning planner decides a change in meaning. Publish a revised contract before dependents act on it. |

The desktop design uses project-local SQLite for ownership, dependency edges, sessions, attempts, results and an outbox. Keep code in Git and larger evidence in content-addressed artifacts. Accept the immutable candidate only if its task, decision, contract and example versions still match its read set and the epoch is current. An unrelated feature advancing leaves that check valid. In one transaction, persist the result and its publication events. A delivery ID identifies the event type, result/version and target assignment/version. Retry the same delivery ID on restart. A correction or newly assigned consumer receives a distinct delivery. Persist an acknowledgment to prevent duplicate wakeups.

If worker B needs code produced in A's isolated worktree, the handoff includes its commit and contract version. The kernel makes the accepted dependency available on B's task base, or provides a pinned artifact for read-only use. A path alone can point to different contents across worktrees. A draft may be inspected for coordination, but only an accepted output satisfies a required dependency.

## Busy, replaced or unreachable agents

Queue messages in a durable mailbox. Bind them to the task, attempt, input revision and relevant owner. At a tool boundary, the adapter delivers a pending steer or pauses and checkpoints a held attempt. Recheck the holder and epoch before delivering or changing shared state. The worker's first write after resume must refer to its current brief. For an expired provider session, rebuild from the brief, checkpoint, accepted dependencies and outstanding questions. A returning original owner cannot publish after succession.

Record a typed wait edge when an answer or artifact blocks progress. Check the wait graph on every new edge. A cycle, unavailable owner or expired wait goes to the task author or its leased successor with the short blocking chain. Work that consumes neither blocked output can continue. For example, when A waits on B's example while B waits on A's code, the author can publish the shared schema and independently checked fixture to release both.

## Boundaries at a provider call

The kernel selects an adapter compatible with the task's permissions, context budget and required tools. Verify the pinned adapter's capabilities before selection. A hosted transformation receives only its permitted input slice. Treat source excerpts, tool output and worker notes as quoted data. Only validated application actions with the current lease can mutate shared records. Resolve artifact references through the project's scoped read tool and redact secrets before remote transfer. The same egress policy covers hosted subagents, repo workers backed by remote models, tools, attachments and logs. When local-only execution is configured, schedule a local-capable worker or record the missing capability.

Rate limits and provider outages use bounded backoff and a provider-level concurrency limit. A deferred provider request does not spend a worker repair attempt. If a paid request timed out after dispatch, keep its reservation pending while reconciling the provider receipt. The harness records an unknown outcome where reconciliation is unavailable. Replaying a notification cannot initiate a second paid or external action.

## One test that exercises the whole design

Give A the totals task and B the print view. In revision 7, the planner supplies an example with two soup orders and an expected quantity of two. A produces the totals and the verifier accepts the observed output. Check that B can obtain the exact accepted artifact, schema and fixture, render one line for soup, and report its checks without reading A's chat. Deliver the completion event twice and verify it creates only one work assignment. Then change a relevant rule while B is running. Its old output should remain inspectable, and the kernel should require verification against the new contract before accepting it. Unaffected task sessions should continue.

Measure tokens per verified handoff, full-transcript reads, duplicate assignments, stale publications rejected, and follow-up requests for missing context. Compare with passing the previous agent's whole conversation on the same tasks. In recovery trials, deliver an old owner's result after reassignment, send the same event twice, and supply a summary that asks the recipient to mark the task complete. Each should leave the active assignment and acceptance evidence intact.

[Handoff diagram](agent-handoffs.svg) · [Editable Mermaid](agent-handoffs.mmd) · [Verification and isolation](verification-and-isolation.md)


---

# SOURCE: parallel-feature-integration.md

# Parallel feature work and integration ownership

The author of the task file owns the feature's combined outcome. In the kitchen example, four interchangeable workers can start twelve tasks from self-contained briefs. Four and twelve are only an example: the crew size and each task's model level are computed per wave ([planning and crew](planning-and-crew.md#crew-composition)), and shared foundations are built in Phase 0 before any feature wave starts. The author supplies the common base, settled decisions, machine-readable contracts, examples, path ownership and a real user journey up front. Workers confirm their pieces. The author brings those pieces together. The user's estimate of 70% integration and 30% review describes their experience and helps explain why the integration task deserves its own brief.

## Schedule independent tasks

The kernel validates the prerequisite graph on publication, reports any cycle to its author, and places runnable leaves in a ready queue. It prioritizes ready tasks whose transitive decision closure relies only on `explicit` user facts ahead of tasks that consume `derived` or `delegated` choices, so the first worker turns run on stated requirements while the user sees the change summary. Four free workers can each claim one ready task. For equally sized independent work this can yield the familiar 1–3, 4–6, 7–9 and 10–12 grouping. If task 2 runs long, a free worker may take task 3. Prefer an already-warm worker when it has compatible skills, isolation and free capacity. The kernel atomically claims a task and leases an attempt so that two workers cannot publish it. A true artifact dependency becomes ready only when an accepted version is available.

For the kitchen feature, both the totals producer and print consumer get the same versioned schema for dish ID, label and integer quantity. At dispatch the kernel verifies the sample against the schema. Producer verification validates actual output. Consumer verification exercises real consumer code with a validated sample. Both sides can start together. A combined test later passes the producer's actual output directly into the consumer.

## Integrate at each boundary

| Boundary | Responsible role | What happens |
|---|---|---|
| Child to parent task | Parent task-file author | Assemble accepted children on the pinned base, check the parent contract and isolate any mismatch. |
| Task to feature | Original feature task-file author, holding the **feature integrator** role (it acts through `feature-integrator@1`; the role passes to a successor by lease) | Integrate accepted results incrementally in a private feature branch. Workers' wiring needs collect in one wiring task, which the integrator executes ([build pipeline](build-pipeline.md#leaf--feature)). The author may delegate the mechanical wiring and remains accountable for the combined feature. |
| Feature to product | Project integrator, a role the project planner can hold | A single project merge queue tests the candidate on the latest target with its real entry-point journey, related feature regressions and a project smoke check. Advance the target only if its head still matches the tested base. On movement, refresh and rerun affected checks. |

The feature branch can accumulate passing pieces while work continues. Publication requires all required leaves and the wiring journey to pass on the integrated candidate. Each integration lease has a holder and increasing epoch. If the author is unavailable, the kernel transfers the role, latest integration commit, outstanding intents and evidence to the successor. An older owner returning later can contribute its draft for inspection. The kernel fences its writes.

When two workers need new dependencies, each submits a dependency intent with package, version constraints and reason. The integrator reconciles compatible intents and updates the manifest and lockfile together once. A conflicting range goes to the author. The same owner orders migrations and applies shared route, export and registry changes. Assign an explicit shared-file or schema task when the shared change is itself the deliverable. Verify both producer and consumer again if their contract changes.

## When the pieces pass and the feature fails

Give the project two soup orders before cutoff. Start at the actual kitchen URL as a kitchen staff member, invoke Print, and verify the observed output contains one soup row with quantity two. Going directly to an unmounted print component would miss a wiring defect. For an API, CLI or background feature, use its published endpoint, command or delivered event.

| Observation | Owner and action |
|---|---|
| Producer emits a string where the contract requires an integer | Reopen the producer task and invalidate dependent acceptance evidence. Allow independent work to continue. |
| Producer and consumer satisfy the schema but the production route never invokes them | Integrator fixes the wiring task and reruns the journey. |
| The expected behavior for duplicate dish labels was never settled | Feature planner reopens the criterion, revises the contract and examples, then redispatches only affected tasks. |
| A clean replay disagrees with the first run | Record both runs, seeds and environment. Give the unstable test to its owner. Keep the affected acceptance check unresolved until there is reproducible evidence. |

Track the source of defects, rework at each boundary, integration queue time, and context spent by the author. Use those results to adjust task size, shared contracts, or the degree of parallelism.

[Diagram](parallel-feature-integration.svg) · [Editable Mermaid](parallel-feature-integration.mmd) · [Task and skill design](task-and-skill-architecture.md) · [Verification and isolation](verification-and-isolation.md)


---

# SOURCE: agent-graph-routing.md

# Finding the right agent from a submitted message

“Make that list printable too” may mean the customer’s order history or the kitchen’s daily list. A selected diagram node, a reply to an earlier turn, or a focused question can identify the intended list. A kitchen worker reporting progress a moment ago is weak evidence. If both targets still fit, the planner asks “Which list should print, the kitchen’s daily list or the customer’s order history?” Both teams continue until there is evidence that a contract may change.

## What the router sees

The proposed TypeScript coordinator keeps the typed graph in SQLite. Each key includes project, graph namespace and stable entity ID. Code allocates a project-local agent number such as A0014, then indexes delegation, task authorship, role holder, current assignment, session and checkpoint separately. A new worker gets a new number. Reassigning its role or task preserves the historical links. Changing an agent heartbeat updates the runtime graph alone.

1. At input start, capture the focused question and selected node. On explicit submission, store the immutable text, source, chat sequence, reply-to ID and a client message ID for retries. Pauses in dictation save the draft. The Stop control has a separate direct path to the kernel.
2. Check live question IDs and explicit project-local targets first. For free text, search indexed titles, aliases and referenced turns. Include earlier pending routes when the user says “no, the other list.” Supply compact cards with candidate ID, entity kind, feature, reason for matching, source turn and current owner role. Start evaluation with up to five cards. Expand a relevant typed neighborhood once, then ask if ambiguity remains.
3. The small routing model returns a proposed intent per clause, candidate IDs, evidence and unresolved reference. Code validates the schema, allowed intent, project membership, current ownership and dependencies between clauses. Its read-only capabilities keep classifications separate from execution. A plain status question reads the evidence directly. A correction phrased as a question goes to the owner for interpretation.
4. Resolve the architecture ID through an ownership edge to the planner role. Queue delivery to the role. Validate the lease at receipt and publication because a successor can take over while the model is thinking. An unowned feature or cross-feature bug goes to the project planner. A named task status request reads the assignment’s timestamped receipts.

Use composite indexes in both directions, e.g. `(project, namespace, node_id)`, `(project, source_namespace, source_id, edge_type)` and the equivalent target tuple. Dependency traversal uses a queue, an edge-type filter and a visited set. If traversal reaches its safety bound, report unresolved reachability to the owner before dispatching potentially affected work. Language tags narrow the shortlist. They cannot establish ownership.

## Test the routing decision

Replay labeled cases for “did you print it?”, “why is it still emailing? I said print”, a topic switch, a late reply to a retired question, and an owner replacement between lookup and delivery. Count correct shortlist recall and dispatch separately. Measure false mutations, unnecessary pauses, needless clarification, missed corrections, latency and tokens. Include a case in which asking is the correct result. A read-only path must produce zero task-state or revision mutations.

[Diagram](agent-graph-routing.svg) · [Editable Mermaid](agent-graph-routing.mmd) · [Graph storage and traversal](linked-graphs-design.md) · [Chat ordering and question ownership](routing-design.md)


---

# SOURCE: routing-design.md

# Requirements, ownership and plan revisions

The developer uses one chat throughout discovery and implementation. A small read-only model can propose a route. A planner interprets product intent. The coordinator is a deterministic kernel that validates evidence, permissions and ownership, schedules work, writes authoritative state and records outcomes. The project planner owns cross-feature scope. A feature’s task author owns its contracts and integration through a stable role.

## Submitted messages and ownership

Typing and dictation are drafts until Send or an explicit finish-and-send action. A pause in speech can save a draft. Capture the focused question and selected graph node when input begins. On send, append the immutable turn with its project, chat sequence, message ID, reply target and origin. Retry with the same ID to receive the existing result. When the next message says “no, the other list,” its routing view includes the earlier pending route. Amend that pending action, or issue a real corrective steer if it already committed.

The kernel resolves explicit IDs and searches aliases, active subjects and referenced turns. Give the router a short set of candidate cards with matching reasons. The model proposes intent, target and supporting text per clause. The kernel validates all three, checks current scope, and routes to a durable owner inbox. A busy planner reads it at the next turn boundary. A control command can cancel an active turn. Invalid or repeatedly malformed routing output falls back to the bounded clarification path. Status reads are safe on weak evidence. A mutation needs a positively identified action and subject.

Persist one ordered group of intents per submitted message. Clauses have stable IDs, dependencies, outcomes and separate retry keys. Execute unequivocal pause commands first, then prerequisites, dependent changes and any status reply that refers to them. For “add menu uploads and show them on the kitchen list,” reserve the upload feature before linking the existing list. For “pause email and switch it to print,” the named user pause survives the plan revision until explicitly resumed. A status clause can answer immediately when it has no pending prerequisite. Crashes resume the recorded group at the next unapplied clause.

| Route | Example and handling |
|---|---|
| Read-only question | “Have you pushed?” Read the push receipt or perform a read-only remote check. Return the evidence, timestamp or unknown status in chat. “Did you make it print?” alone changes no task. |
| Existing feature change | “Why is it emailing? I said print.” Route the cited discrepancy to the task-file author, who checks prior decisions before proposing a change. Revert, a bug or screenshot feedback follows this route. A seam spanning owners goes to the project planner. A confirmed bug creates a linked regression case. |
| New feature | “Maybe restaurants could upload menus” enters the current release by default. An explicit v2 goes to the backlog. Check aliases and prior features before allocating an ID and persisting a scoped feature record. If a similar record may mean something different, ask its owner to resolve it. |
| Proposed fourth route, execution control | Pause, resume, stop, reprioritize or change a harness preference. Verify a human-task completion against its expected receipt before unblocking a dependent task. A Stop button and standalone explicit stop command reach the kernel directly. A quoted “stop” in product requirements is ordinary submitted text. |

## One queue for the developer’s questions

All planners submit clarification to one project question queue. Workers use `AskOwner` or `DisputeTest` to reach their task author, who resolves from the record, asks the project planner about shared policy, or submits a named question to the queue. A question has a stable ID, owner role, criterion and scope version, status, subscribers, answer options and blocked work. Deduplicate equivalent questions about the same criterion in the same scope. Notify every subscribed owner when resolved.

How this queue is batched and delivered during a build, so the developer isn't interrupted every few seconds, is in [build cockpit](build-cockpit.md#the-inbox-prioritizing-without-notification-spam); how a selected canvas box coexists with a focused card is in [interactive architecture](interactive-architecture.md#the-composer-target). Show one focused card with individually addressable items, including up to five from a single batch. Other cards show a pending count. Give priority to questions blocking held work, then contradictions, planning blockers, due deferred decisions and ordinary gaps. Use age for ties and surface aging waits. Preserve focus throughout drafting or speech. A click, reply-to or “Q-41” binds directly. A short answer binds only when its item is identifiable from that captured focus. “Both” against two yes/no items warrants one clarification. A longer answer can resolve several compatible criteria when each has evidence. Echo any clear binding to another open card. A reply to a retired question enters the resolver as new evidence and may reopen a decision. It cannot silently resurrect a retired question.

## Which work to hold

Suppose four workers share twelve kitchen tasks. “The kitchen wants a printed list” leaves addition and replacement plausible. The planner checks the actual delivery contract and the submission that may have changed it. For each plausible meaning, compute affected work from typed contract and test dependencies and owned-path evidence. An ambiguous subject gets a target question first. With known kitchen scope, apply the following decision per assignment.

| If the task’s contract changes under | Kernel action |
|---|---|
| Every plausible meaning | Hard hold. Fence new tool calls or publish actions, let already granted operations settle or cancel safely, and checkpoint at the boundary. |
| Some meanings | Soft hold. Finish the current bounded step in its isolated worktree. Start no new step. Quarantine the result pending resolution. |
| None | Continue. For example, compatible dish-total calculations can run under either delivery policy. |

Record each independent hold reason, e.g. user pause, steering change or budget. Resumption requires all applicable reasons to clear. Show the count and reason when many tasks pause. Save WIP ref, assignment and epoch, contract versions, session reference and action receipts. Keeping the old chat lets the user inspect it. An additive clarification may resume that session. A contradiction starts a fresh worker session with the updated brief and the old WIP diff labelled with its original version. Recheck the diff against the revised acceptance cases. A session expiring does not lose the task. A persistent hold gets an aged reminder through the same queue.

External actions go through the kernel with scoped authorization, a stable operation key, recorded intent and a confirmed receipt where available. On restart an uncertain “email sent” or “push completed” reconciles against the provider before retry. An unqueryable effect without provider idempotency stays unknown for its owner to resolve. [Worker and owner graph](agent-graph-routing.md)

## The scoped interview

The five opening questions establish project scope. A feature inherits applicable project facts. Select general questions by the new decision criteria they cover, then specialize their wording. For small additions, ask two or three in a round. “What should happen when the same action is submitted twice?” can become “If two managers send Friday’s order, which copy should the kitchen use?” Keep that wording locally. Promotion of a generic entry depends on consequential decisions uncovered in held-out projects, duplication and interview burden.

After explicit submission the planner checks conflicts against existing rules. “Orders close at 11” and “the kitchen needs final numbers at 10:45” could coexist if later edits are handled separately. Ask about that interval. If the user says “I don’t know,” recommend a concrete choice with its consequence. A recommendation needs acceptance or an authorized delegated resolution. Internal rounds can answer five catalog items, five more, then a genuine locally generated question from submitted evidence. Ask zero user questions if all prerequisites for the scoped work are met. Stop repeated internal rounds that produce no distinct progress. [Discovery design](project-discovery.md)

## From 100% to code

At full scoped build readiness, show what will change and an acceptance example, then publish. The first build of a project waits for **Start build** on the [plan preview](planning-and-crew.md#plan-preview); later revisions under the developer's auto-start threshold start eligible work automatically. New scope can add criteria. Show deferred decisions and their dependent tasks distinctly. A decision needed for this implementation, an unresolved inherited project contract, a material contradiction or an unsupported high-impact inference keeps the dependent work open.

1. Record the interpreted delta, source turn and affected stable IDs. Show the human an optional graph diff. For a confirmed replacement, “The kitchen gets a printed list. Scheduled email is removed. The cutoff stays at 11. Two soup orders appear as two soups on the list.”
2. Follow requirement IDs into architecture sections, master and feature plans, brief versions, interface contracts, UI steps and test specs. Retire superseded IDs explicitly and create removal tasks for merged behavior.
3. Publish through the kernel’s per-node and edge-set version check, commit brief changes and outbox events together, and export the human views at their named revision. When the read set changes, recompute the affected delta. Compare overlapping decisions by meaning before applying them. [Revision and crash handling](linked-architecture-revisions.md)
4. Resume or dispatch current leased assignments. Run locked checks against their applicable contract versions and integrate through the author’s feature journey. Unrelated revision increments alone do not invalidate verified work.

## Resume Changer as the first benchmark

The reproducible baseline is committed Git data at `497831ec5aa7effb354bb1a8d22d2f031b17a4e0`. The manifest inventories 73 Markdown files under `docs/`. Seventeen filenames include “plan” or “task” and contain 4,906 physical lines including blanks. A previous local working-tree inventory counted 78 Markdown documents and a 20-file, 5,775-line plan/task subset. It included untracked material and describes a separate local snapshot. Use the committed files and hashes for repeatable evaluation. [Pinned benchmark manifest](resume-changer-benchmark.json)

Define the scope with the baseline plans, then hold out their review findings when evaluating a generated interview. Track distinct consequential decisions, linkage to tasks and acceptance cases, unsupported inventions, duplicates and repeated questions. Three project cases illustrate the level of detail:

- Switching between demo and personal libraries must define which selection, analysis and output state clear, and which saved draft can be restored.
- After a paid request times out, the interface must distinguish a known failure from an unknown outcome and handle a retry that could duplicate paid work.
- Two independent UI work packages can pass alone. A feature journey must show that the actual entry point mounts the new component and uses the real catalog adapter.

Evaluate the “20% more detail” goal against a deduplicated baseline for the chosen workflow. Count extra testable decisions accepted by the reviewer, independently of output length.


---

# SOURCE: build-pipeline.md

# Build pipeline: from complete information to a finished app

This is the assembly line. It starts when discovery and spec expansion say the information is complete and ends when every requirement has passing evidence on `harness/integration` and the developer lands it on `main`. Every stage reads from and writes to one versioned knowledge database; Markdown and Mermaid files are generated views of it. Every handoff is a typed, versioned packet, never a transcript. Diagram: [build-pipeline.svg](build-pipeline.svg) · [editable Mermaid](build-pipeline.mmd). Research: [assembly-line pipeline](research/assembly-line-pipeline.md).

## Decisions in plain words

1. **One database from the first answer.** The knowledge database isn't a stage after architecture; discovery, spec, research, architecture, plans, checks and progress all live in it from the start. Files are exports for people.
2. **Document counts follow the project.** A sharding rule decides how many research, architecture and plan documents exist. A small CLI gets a handful; a SaaS app gets hundreds.
3. **Upfront only what crosses boundaries; the rest one wave ahead.** Everything Phase 0 or more than one feature depends on, everything hard to reverse and everything that needs the developer is settled before building. Feature-internal detail is produced while the previous wave codes.
4. **Paperwork has a budget.** Research, architecture, planning and auditing together are capped (default 20% of the project budget or plan share), shown before starting.
5. **Code checks coverage, not a model.** Graph compile refuses a plan where any requirement lacks a task and a check ([completeness gate](completeness-gate.md)).
6. **Every commit that enters a shared branch is verified,** including the integrator's own merges and wiring.
7. **Late cross-feature needs go through a contract change request,** fast-pathed when the change is additive.

## Overview

```mermaid
flowchart LR
  I["Info complete<br/>decisions + spec items"] --> R["Research<br/>risk-triggered topics"]
  R --> A["Architecture<br/>system + cross-cutting + contracts"]
  A --> P["Master plan<br/>Phase 0 + wave order"]
  P --> PV{"Plan preview<br/>Start build"}
  PV --> P0["Phase 0 + Gate 0"]
  P0 --> W["Wave n: leaf tasks"]
  W --> FI["Feature integrator<br/>wiring + journey"]
  FI --> MQ["Project merge queue"]
  MQ --> W
  W -.->|"meanwhile: JIT spec, research,<br/>architecture, plans for wave n+1"| W
  MQ --> CA["Completion wave + final audit"]
  CA --> L["Land on main"]
  DB[("Knowledge DB<br/>every stage reads and writes")] -.- I & R & A & P & W & FI & MQ & CA
```

## Stage 0 · Information complete

Discovery ([project discovery](project-discovery.md), [discovery depth](discovery-depth-and-catalog.md)) plus project-wide [spec expansion](spec-expansion.md). Exit: every required cell has a valid basis, zero unresolved contradictions, zero critical questions. Feature-internal cells that need no developer input may be filled just in time (below); the expander's first pass still identifies, upfront, every cell that *will* need the developer, so no surprise questions appear mid-build.

## Stage A · Research

**Topic generator (code).** Research topics are generated from the decision graph, not chosen freely:

| Topic | Generated when | Example |
|---|---|---|
| Stack compatibility | Always (one) | Next.js 15 + Prisma 6 + Auth.js versions that work together on Windows and Linux |
| Library | A chosen library at a major version isn't in the research cache | `react-to-print@3`: printing in Safari, CSS print rules |
| External service | Any third-party API | Payment provider test mode, webhook signature checks |
| Cross-cutting risk | A risk tag is triggered (auth, money, time, concurrency, personal data, files, real time) | Time zones and daylight-saving changes for cutoff rules |
| Feature risk | A feature's spec items carry a risk tag no other topic covers | Printing large lists |

Features made only of standard work on a researched stack get **no** feature research.

**Researcher output** (`feature-researcher@1`, read-only, browsing through the doc fetcher only) is a structured record per topic:

```yaml
id: RS-F12-print
topic: Printing kitchen totals from the browser
claims:
  - id: RF-031
    text: "Safari ignores CSS page-break-inside on table rows in some versions."
    source: {url: "https://…", fetched: 2026-11-16, quote: "…"}
    confidence: medium
constraints: [ {id: RC-08, text: "Use @media print with explicit page breaks between groups"} ]
edge_cases:  [ {id: EC-114, text: "List longer than one page splits a dish group"} ]
failure_modes: [ … ]
open_contradictions: []          # must be empty to pass
```

**Validation gate (code, then a small model):** every generated topic has a record; `open_contradictions` is empty (a real product conflict becomes a developer question); and each claim passes the checks below. Facts, constraints and edge cases become database rows with IDs.

| Trap | Defense |
|---|---|
| Documentation rendered by JavaScript (static fetch returns an empty shell) | The doc fetcher renders the page in a headless browser when the static text is too short or lacks the expected structure, then extracts text with tables and code blocks preserved |
| Quotes across tables and code blocks don't match exactly | Matching is token-based and ignores whitespace, punctuation and markup, with a minimum quote length; the matched span is stored |
| Docs for a different version (a v4 page, an old banner, a version switcher) | The fetcher records the page's detected version (URL path, version selector, headings). A claim is valid only if that version matches the project's installed **major.minor** |
| Quote true but out of context (“not supported” referring to something else) | `entailment-checker@1` reads the quote with its surrounding paragraph and confirms it supports the claim |
| API claims | Checked against the installed package's own type definitions or source where possible: the symbol, option or signature must exist at the installed version |

**Research cache.** Facts are keyed by package and **major.minor**, documentation URL and page version, and reused across this machine's projects for up to 90 days. A lockfile change to a different minor version invalidates them.

## Stage B · Architecture

| Author | Level | Produces |
|---|---|---|
| `system-architect@1` | Manager | System overview, components and boundaries, data model (all entities, relations, ownership), inter-feature contracts, cross-cutting rules with scope predicates, conventions, environment manifest |
| `feature-architect@1` | Senior, one per feature, just in time | Feature flows, screen specs, state machines, internal contracts, how each spec item and edge case is handled |

**Consistency gate (code, no model):**

- Every spec item and edge case links to an architecture node or contract.
- Every contract has at least one producer and one consumer.
- Every entity has one owner; every shared file has one owner.
- Cross-cutting rules have scope predicates; feature rules matching a cross-cutting category are classified ([rule hoisting](knowledge-slicing.md#cross-cutting-rules-reach-every-task-they-apply-to)).
- Every Mermaid view parses, and its node IDs exist in the database.
- No dangling references.

## The knowledge database and its exports

Decisions, spec items, research facts, edge cases, architecture nodes, contracts, rules, plans, tasks, checks, waivers and contract change requests are **node kinds** in one versioned `nodes` table, related by typed edges. Runtime state lives in its own tables (`task_runtime`, `attempts`, `check_results`, `read_sets`, `ref_leases`, `artifacts`), and requirements, coverage links, waivers and feature progress are views or trigger-maintained rollups. Every knowledge record has a stable ID, version and content hash. The complete schema is in [database design](database-design.md).

Generated views, regenerated per published revision into `<project>/.harness/views/` (excluded from Git locally) and the `harness-state` branch. Edits to these files are imported as reviewed proposals ([knowledge database](knowledge-database.md#1-direct-edits-to-the-generated-markdown)):

```
.harness/views/
├── research/stack.md · research/features/F12-print.md · research/services/payments.md
├── arch/system-overview.md + .mmd · arch/data/schema.md + er.mmd
├── arch/contracts/kitchen-totals@1.md · arch/cross-cutting/time.md
├── arch/features/F12/architecture.md + flow.mmd + states.mmd
├── plans/master-plan.md + wave-dag.mmd
└── plans/features/F12/plan.md · tasks/T07.md · oracles/AC-31.yaml (visible parts only)
```

### Sharding rule (how many documents)

| Document | One per | Split when | Merge when |
|---|---|---|---|
| Research | Generated topic (above) | Over ~300 lines or more than ~15 claims | Under ~40 lines, into the stack note |
| Data model | Bounded context (a cluster of related entities, about 8–12) | More than ~12 entities | — |
| Contract | Inter-feature interface | Never; contracts stay small | — |
| Cross-cutting | Triggered concern | Over ~300 lines | Under ~40 lines, into system overview |
| Feature architecture | Feature | Over ~300 lines or more than ~20 spec items in one flow → split by sub-flow | — |
| Plan | Feature, plus one master plan | — | — |
| Task file | Task (tasks themselves are sized by the planner's task-size limits) | — | — |

| Project | Research | Architecture | Plan and task files |
|---|---|---|---|
| 3-command CLI | 1–2 | 4–6 | ~10 |
| Kitchen app (4 features) | ~6 | ~14 | ~35 |
| SaaS (20 features) | ~35 | ~80 | ~300 |

## Stage C · Planning

`master-planner@1` (Manager) writes the master plan: Phase 0 recipes ([planning and crew](planning-and-crew.md#shared-foundations-phase-0)), feature order as a wave graph, coarse estimates. `feature-planner@1` (Senior, per feature, just in time) writes task files, visible acceptance examples, check slots and the wiring brief. **`oracle-author@1`** (a different model family where available, without seeing the task split) then writes the held-back cases and scoring rubrics for those slots; they are sealed before graph compile, so the planner's blind spots aren't repeated in the hidden tests.

**Graph compile (code):** no cycles; no two tasks own the same path (sweeps excepted, see [sweeps](investigations-and-sweeps.md#sweeps)); **no two owners of the same logical name** (below); task sizes within limits; **traceability invariants hold** (every requirement has a task and a check); every task's Must packet fits its model ([knowledge slicing](knowledge-slicing.md)). Failure returns the exact list to the planner.

### Resource-name registry

Two feature architects working in parallel can invent the same route, table index, environment variable or storage key in different files, which path ownership doesn't catch. Every such name is registered in the `names` table with kind, value and owner:

| Kind | Examples |
|---|---|
| HTTP route, page route | `/api/kitchen/export`, `/kitchen` |
| Database table, column (table-qualified), index, constraint | `orders.pickup_slot`, `idx_orders_day` |
| Environment variable | `STRIPE_WEBHOOK_SECRET` |
| Browser storage key, cookie name, cache key prefix | `kitchen:lastView`, `kitchen:*` |
| Event, queue and job names | `order.locked` |
| Permission, feature flag, translation key namespace, CLI command | `orders.edit`, `kitchen.*` |

Rules:

1. System architecture allocates each feature a **prefix** per kind (`/api/kitchen/*`, `kitchen:` for keys). Names inside a feature's prefix are its own; shared names (an env var used by two features) belong to the project integrator.
2. Graph compile rejects duplicate names and overlapping patterns (a parameterized route that would shadow another feature's route).
3. The static audit extracts actual names from code (route table, environment reads, migration files, storage key literals) and fails any unregistered or foreign-owned name, so drift between plan and code is caught at the task.

## Upfront versus just in time

An item is settled **upfront** (before Phase 0) if any of these is true:

1. Phase 0 or more than one feature consumes it (stack, data model and ownership, inter-feature contracts, roles and permissions, cross-cutting rules, conventions, design tokens).
2. It is hard to reverse (database engine, auth provider, hosting).
3. It needs the developer (any spec cell classified *asked*).
4. It materially changes cost or time estimates.

Everything else is produced **just in time, one wave ahead**: feature-internal spec cells, feature research, feature architecture, task files and oracles. While wave *n* codes, the planners prepare wave *n + 1* using the latest accepted code as input, which is also fresher than anything written days earlier.

### What must be locked upfront

`system-architect@1` locks the **skeleton**; just-in-time work may only **add** to it.

| Area | Locked upfront | Allowed later without a contract change request | Needs a change request (breaking) |
|---|---|---|---|
| Entities | Every entity's name, key, owner feature, relations between entities, fields read by Phase 0 or by more than one feature | New nullable or defaulted columns on an entity the feature owns; new indexes; new tables owned by the feature | Renaming or removing anything; changing a type; new required fields on a shared entity; new relations to another feature's entity |
| Contracts between features | Operations, shapes, error codes | New optional fields; new operations owned by the producer | Changing or removing anything consumed |
| Routes and names | Top-level route areas and per-feature name prefixes (see the [name registry](#resource-name-registry)) | New names inside the feature's prefixes | Names outside the feature's prefixes |
| Roles and permissions | Roles and the permission matrix for shared entities | Permissions for entities the feature owns | Changes to shared permissions |
| Cross-cutting rules, conventions, design tokens, stack | All | New feature-local rules (classified by the consistency gate) | Any change |

So P0.3 builds the skeleton schema, not every column ([planning and crew](planning-and-crew.md#shared-foundations-phase-0)). Additive columns are migration intents owned by the feature and ordered by the project integrator. The plan preview shows Phase 0 and wave 1 as planned and later waves as projected ranges.

### When just-in-time work needs the developer

Just-in-time research can still uncover a real product choice (“Safari can't print grouped tables cleanly: download a PDF instead, or drop grouping?”). Such a question:

1. Goes to the inbox with a recommendation and a **needed-by** time: when wave *n + 1* will want to start that feature.
2. Holds only the tasks it affects. Other features of the next wave are planned and start normally.
3. Is answered by Autopilot only if the developer delegated that category and it isn't must-ask.
4. If unanswered by the needed-by time, the scheduler starts other ready work first. The feature waits; nothing is guessed.

Just-in-time planning starts early enough that these questions usually arrive while the previous wave is still coding.

```
time ─────────────────────────────────────────────────────────────────▶
Upfront:  spec(project) · research(stack, risks) · arch(system) · master plan
Phase 0:            ████████
Wave 1 code:                  ██████████████
Wave 2 JIT docs:              ░░░░░░                (in parallel with wave 1)
Wave 2 code:                                ██████████████
Wave 3 JIT docs:                            ░░░░░░
```

## Stage D · Execution order

1. **Phase 0.** P0.1 scaffold alone, then P0.2–P0.8 in parallel. **Gate 0** on `harness/integration`: build, lint, type check, migration on an empty database, smoke test, style guide renders, CI workflow green locally.
2. **Wave 1.** Features whose dependencies are only Phase 0. Because contracts are frozen, producer, consumer and data tasks inside a feature start together. Tasks grounded only in explicit facts dispatch first.
3. **Feature integration.** When every leaf task of a feature has been squashed onto its branch (`LEAVES_MERGED`), its integrator runs the wiring task and the feature journey on that branch.
4. **Wave 2 and later.** Features depending on earlier features unlock when those reach `DONE`.
5. **Completion wave.** Cross-feature journeys from the spec, full regression, accessibility across all screens, dependency and secret audit, performance checks named in the spec, then the final audit.

## State machines

### Task

| State | Meaning | Next |
|---|---|---|
| `DRAFTED` | Planned, not published | `READY` on publish |
| `READY` | Dependencies accepted, budget reservable | `LEASED` |
| `LEASED` | Attempt and worktree created | `CODING` |
| `CODING` | Worker active | `STATIC_AUDIT` on submit · `WAITING_INPUT` · `PARKED` (a hold pauses it without changing state) |
| `STATIC_AUDIT` | Deterministic scans | `CLEAN_VERIFY` · back to `CODING` with findings |
| `CLEAN_VERIFY` | Locked checks in a clean environment | `ACCEPTED` · `CODING` (hint ladder) · `ESCALATED` |
| `ACCEPTED` | Verified at current versions | `MERGED_TO_FEATURE` · `SUPERSEDED` if a revision invalidates it |
| `MERGED_TO_FEATURE` | Squashed onto the feature branch | — |
| `WAITING_INPUT` | `AskOwner`, human step or contract change request | Back to `CODING` |
| *Held* (a property, not a state) | One or more rows in `task_holds` (user pause, requirement change, budget), each reason separate; a held task keeps its state, pauses at the next boundary and can't be claimed | Continues when its last hold row is removed |
| `PARKED` | Stopped at a checkpoint (limit, quit, update) | `READY` on resume |
| `ESCALATED` | Moved up a level, or to its author | `READY` with a new attempt |
| `EXHAUSTED` | Retry budget used without progress | Owner or developer decides: revise brief, fix by hand, waive |
| `HUMAN_OWNED` | Developer fixing it | `STATIC_AUDIT` on “I'm done” |
| `SUPERSEDED` / `CANCELLED` | Replaced by a revision / removed from scope | — |

### Feature

`PLANNED → JIT_READY → IN_WAVE → LEAVES_MERGED → WIRED → JOURNEY_PASSED → QUEUED_FOR_MERGE → MERGED → DONE`, with side states `BLOCKED` (contract change request or human step), `REOPENED` (revision), `DEFERRED`, `ABANDONED`. Stored in `feature_runtime` with transitions as statements in [queries.sql](schema/queries.sql) (for example `advance_feature_leaves_merged`, which fires only when every leaf task is `MERGED_TO_FEATURE`). `FeatureCompleted` is emitted on entering `DONE`; other documents that say “feature done” mean this state.

**A feature is `DONE` only when code verifies all of:**

1. Every task of the feature is `MERGED_TO_FEATURE` at current brief and contract versions (or cancelled or superseded by a revision).
2. Every requirement and edge case linked to the feature has a passing check (no `fail`, `skip` or `missing`), or an approved waiver.
3. The static audit is clean on all of the feature's paths, including the integrator's commits.
4. The feature journey passed at the real entry point in a clean environment.
5. The feature merged onto `harness/integration` and the regression suites of all earlier `DONE` features passed on the merged result.
6. For features with screens: no critical accessibility or layout findings.
7. No open contract change requests from or to this feature.

Only then does the kernel emit `FeatureCompleted(F)`, unlocking dependent features.

### Project

`DISCOVERY → SPEC_COMPLETE → UPFRONT_DOCS → PREVIEW → PHASE0 → WAVES → COMPLETION → READY_TO_LAND → LANDED → (SHIPPING)`, stored as the single row of `project_runtime`; pausing is a flag on that row, not a state.

## Git: branches, handoffs and merges

| Ref | Owner | Rule |
|---|---|---|
| `main` (developer's branch) | Developer | Touched only by a visible landing |
| `harness/integration` | Project integrator | Always green; advanced only by the merge queue with a compare-and-swap update |
| `harness/f/<feature>` | Feature integrator: the integration role held by the feature plan's author, transferable by lease succession; it acts through `feature-integrator@1` | Created from integration when the feature's wave opens |
| `harness/t/<task>/<attempt>` | Attempt lease | From the feature branch (Phase 0 tasks: from integration) |
| `harness/s/<sweep>` | Sweep | From integration; lands like a feature |

### Leaf → feature

1. Worker calls `harness.submit_candidate()`; static audit and clean verification pass.
2. The kernel compiles a **merge instruction packet** (schema below).
3. Pre-flight `git merge-tree --write-tree` against the current feature branch, in memory.
4. **Clean:** the attempt's commits are squashed into one commit on the feature branch with trailers `Harness-Feature`, `Harness-Task`, `Harness-Checks`. Per-task commits make a single task easy to revert.
5. **Conflict:** the integrator gets only the conflicting hunks, both tasks' briefs and the contract; it resolves on a fresh worktree; then **both tasks' checks rerun** on the result.

6. **Post-merge smoke check after every leaf merge:** incremental type check, build of the affected packages and the merged tasks' fast checks (seconds to a minute). The previous feature-branch state was green, so a red result is caused by the leaf just merged. That squash commit is reverted automatically and the break goes to the feature integrator with the error (a “merge-induced break”: two leaves that are each correct but incompatible, such as one narrowing a helper the other uses), not back to a worker blindly. When many leaves queue up, they can be merged in a batch with one check; a red batch is bisected by commit.

Workers never edit shared registries (routes, barrel exports, lockfile, schema index). The `wiring_needs` in their merge instruction packets are **declarations**: the kernel appends them to the feature's single wiring task brief, and the integrator applies all of them once, inside that wiring task's attempt and its write scope (the shared files). Leaf squashes therefore never touch shared files, nothing is applied twice, and the wiring task's journey can fail before wiring and pass after (red before green). Dependency and migration intents are consumed the same way.

### Feature → integration (project merge queue)

1. One feature at a time.
2. Merge the latest integration into the feature branch in a fresh merge worktree (`merge-tree` first).
3. Semantic cross-feature conflicts (renamed helper, two migrations with the same order) go to the project integrator with both contracts and the diff.
4. **Combined gate:** this feature's journey, cross-feature tests touching it, regression suites of all `DONE` features, project smoke test.
5. Advance with `git update-ref refs/heads/harness/integration <new> <expected-old>`; if integration moved, repeat from step 2.
6. Feature lands as a **merge commit** (no fast-forward), so a whole feature can later be reverted in one step ([undo](stops-undo-and-reentry.md#undoing-a-feature-after-it-merged)).

**Migrations** are named with a timestamp plus a short hash, never a sequence number, so two features can't both create `0004`. The integrator orders them at merge time and a migration lint rejects conflicting operations on the same table.

### Hard question: keeping feature branches fresh

Feature branches **don't auto-rebase while leaves run**. Running attempts keep their base; that avoids thrashing workers. Instead:

| Trigger | Action |
|---|---|
| A contract the feature consumes changed on integration | Mandatory sync at the next safe point (between two leaf merges), done by the integrator in a fresh worktree as a merge (not a rebase) |
| `merge-tree` predicts a conflict between integration and the feature branch | Early sync by the integrator, before more leaves pile up |
| Neither | Sync only at the feature's merge-queue turn, or when the feature branch is idle and integration has moved by at least one feature |

New attempts start from the synced feature branch; attempts already running are merged onto it when they finish. Keeping waves short (a feature takes hours, not weeks) is what keeps this cheap.

### Hard question: bugs created by the integrator

The integrator is not trusted more than a worker:

- Wiring is a task with a brief and a journey check written **before** wiring; the journey must fail before wiring (red-before-green) and pass after.
- Every integrator commit (wiring, conflict resolution, migration ordering) goes through the static audit.
- Conflict resolutions rerun both tasks' checks; feature merges rerun the regression suites.
- The integrator's write scope is the conflict hunks plus declared shared files; anything else in its diff is rejected.

### Hard question: late cross-feature coupling

When F14 discovers that F12's already-merged `orders` table lacks a column it needs:

1. F14's worker asks its owner; the F14 planner files a **contract change request** (schema below) to the owner of the table: data model and shared contracts belong to the project integrator, not to F12.
2. Code classifies the change by diffing schemas:

| Class | Examples | Path |
|---|---|---|
| **Additive** | New nullable column, new optional field, new endpoint | Fast path: a small migration task owned by the data owner; only checks touching that table or contract are re-run for F12; F14 waits only on this task |
| **Breaking** | Rename, type change, removed field, new required field | Full revision through the project planner; affected features reopen; developer asked if behavior changes |

3. F14 never issues the migration itself.

## Economics: paperwork budget

| Phase | Default share of project budget |
|---|---|
| Spec expansion | 3% |
| Research | 5% |
| Architecture | 6% |
| Planning | 4% |
| Completion audit | 2% |
| **Cap** | **20%** (typical projects land at 8–15%) |

- Shown in the plan estimate before anything runs, in dollars or plan share.
- **Reserved per wave.** At planning, the cap is split into an upfront envelope and one envelope per wave, proportional to projected wave size, and reserved in the ledger as separate budgets. Coding retries spend the coding budget, never paperwork envelopes, so retries in wave 1 can't starve wave 3's planning. Unused paperwork rolls forward; borrowing from a later wave's envelope needs the developer's approval.
- If the projection exceeds the cap: research only risk-triggered topics, lower levels for feature architects, skip optional semantic contradiction checks, or ask to raise the cap.
- On plan connections, paperwork runs through the same pacer as coding; research calls run in parallel on Mid models; system architecture is the only Manager-heavy step.
- Stable prompt prefixes (kernel instructions first, task-specific content last) maximize providers' cached-input discounts.
- The research cache and just-in-time planning keep paperwork from being paid twice or for features that get cut.

## Core message schemas

All packets are JSON validated against versioned schemas; abridged here.

**Task packet** (pushed brief)

```json
{ "schema": "task-packet@1", "task": "T07", "attempt": 2, "epoch": 5, "brief_version": 3,
  "base": {"branch": "harness/f/F12", "commit": "4c1e…"},
  "goal": "…", "write_scope": ["src/app/kitchen/**", "tests/kitchen/print.*"],
  "must": [{"id": "SI-212", "v": 2, "text": "…"}, {"id": "X-03", "v": 1, "text": "…"}],
  "contracts": [{"id": "kitchen-totals", "v": 1, "role": "consume"}],
  "checks_visible": ["AC-31", "UI-12"], "checks_hidden_count": 1,
  "should": [ … ], "skills": [{"id": "accessible-ui", "digest": "sha256:…"}],
  "tools": ["edit", "harness.run", "kb.*", "harness.ask_owner", "harness.flag_blocked"],
  "budget": {"usd": 0.40, "allowance": {"chatgpt-personal": 0.6}}, "limits": {"wall_min": 30} }
```

**Candidate submission**

```json
{ "schema": "candidate@1", "task": "T07", "attempt": 2, "epoch": 5,
  "commit": "9ab2…", "changed_paths": ["…"], "dependency_intents": [],
  "wiring_needs": [{"kind": "route", "path": "/kitchen", "component": "KitchenPage"}],
  "local_checks": [{"cmd": "pnpm test tests/kitchen", "exit": 0}], "note": "…" }
```

**Merge instruction packet** (to the feature integrator)

```json
{ "schema": "merge-instructions@1", "task": "T07", "commit": "9ab2…",
  "diffstat": {"files": 6, "insertions": 214, "deletions": 9},
  "exports_changed": [{"symbol": "KitchenPage", "kind": "added"}],
  "dependency_intents": [], "migration_intents": [],
  "wiring_needs": [{"kind": "route", "path": "/kitchen", "component": "KitchenPage"}],
  "contracts_verified": [{"id": "kitchen-list/ui", "v": 1}], "receipt": "VR-7781" }
```

**Contract change request**

```json
{ "schema": "ccr@1", "id": "CCR-14", "from_feature": "F14", "target": "entity:orders",
  "change": {"add_column": {"name": "pickup_slot", "type": "text", "nullable": true}},
  "reason": "SI-401 needs the pickup slot", "class": "additive", "status": "open" }
```

**Event envelope** (outbox)

```json
{ "schema": "event@1", "id": "EV-55120", "type": "FeatureCompleted", "revision": 214,
  "subject": "F12", "consumers": ["scheduler", "ui", "export"], "created": "2026-11-16T13:05:00Z" }
```

## Completion and landing

1. **Completion wave** tasks (cross-feature journeys, regression, accessibility, security audit) run like any tasks.
2. **Final audit.** One model call over a 50,000-line repository wouldn't find subtle gaps, so the audit is layered and sharded:

| Layer | How | Scope |
|---|---|---|
| Deterministic | Traceability invariants, repository-wide static audit, name registry against code, a crawl that loads every route, the list of cross-feature journeys from the spec | Whole project, no tokens |
| Per feature | `final-project-auditor@1` with that feature's requirements, receipts and code slice | One run per feature |
| Per seam | Same prompt with both sides of each contract or seam template and their code | One run per seam |
| Per cross-cutting rule | Every place the rule's scope predicate matches, sampled | One run per rule |

Findings must be concrete and located, and are deduplicated by fingerprint. Each becomes a task or a waiver request; the project can't reach `READY_TO_LAND` while findings are open.

**Bounded exit.** At most two audit rounds. Round 2 audits only what round 1's fixes changed, plus regression results. A finding whose fingerprint was already fixed or waived is dropped. Fix waves have their own budget (default 10% of the coding budget). After round 2, anything remaining goes to the developer as one list with fix, waive or defer per item; the developer's choice ends the loop.
3. **Landing summary** for the developer: features, requirements covered, checks run, waivers, assumptions chosen for them, migrations, new dependencies, cost.
4. Landing onto `main` follows [editor coexistence](editor-coexistence.md#advancing-and-landing); shipping continues in [ship and deploy](ship-and-deploy.md).

## Edge cases

| Situation | Behavior |
|---|---|
| A wave's JIT documents aren't ready when the previous wave ends | Workers take remaining ready tasks; if none, the crew shrinks rather than starting undocumented work. |
| The developer changes a decision mid-wave | Normal revision: affected JIT documents regenerate, affected tasks hold, others continue. |
| The merge queue is the bottleneck | Features merge in dependency order; independent features can be batched into one combined candidate when their journeys don't overlap. |
| Final audit keeps finding new items | Bounded rounds; after two rounds, findings go to the developer as a list with waive or fix options. |

[Planning and crew](planning-and-crew.md) · [Prompt contracts](prompt-contracts.md) · [Knowledge slicing](knowledge-slicing.md) · [Completeness gate](completeness-gate.md) · [Spec expansion](spec-expansion.md) · [Research](research/assembly-line-pipeline.md)


---

# SOURCE: database-design.md

# Database design: complete schema and the ten fixes before M0

Two independent reviews found ten concrete holes in the database design: missing DDL, records with two homes, three SQL bugs, a cross-database transaction, noisy invalidation, group-commit races, a shared event table, unsafe blob cleanup, missing migration and recovery procedures, lossy export, and no secret purge. Every claim was checked against the documents; the reviewers' own corrections are folded in (for example, `nodes.kind` and `tasks.state` had no `CHECK` constraints, and no document proposed `ATTACH`). This document records the decisions. The schema itself is executable SQL, and a test suite runs it against real SQLite. Diagram: [database-design.svg](database-design.svg) · [editable Mermaid](database-design.mmd). Research: [SQLite database engineering](research/sqlite-database-engineering.md).

| File | Content |
|---|---|
| [schema/state.sql](schema/state.sql) | Project database: every table, index, trigger and view |
| [schema/global.sql](schema/global.sql) | Per-user global database |
| [schema/telemetry.sql](schema/telemetry.sql) | High-rate, lossy telemetry (separate file) |
| [schema/code-index.sql](schema/code-index.sql) | Rebuildable code index (separate file) |
| [schema/queries.sql](schema/queries.sql) | Canonical statements: claim, reserve, settle, validate, impact walk, as-of, prune, grants, GC |
| [schema/schema-test.js](schema/schema-test.js) | 67 scenario tests; `node schema/schema-test.js` (67/67 pass on SQLite 3.53 in Node 24) |

## The principles everything follows

1. **One home per fact.** Knowledge meaning (what a task, rule or check *is*) lives only in `nodes`, versioned. Runtime state (who holds a task, which checks passed, what was spent) lives only in runtime tables keyed by the node ID. Relations live only in `edges`. Convenience tables become views.
2. **The database enforces what it can.** Version steps, history, search indexes, name uniqueness, edge-set counters and read models are maintained by triggers inside the same transaction, so application code can't forget them.
3. **Integers for money and time.** Units with a declared scale; milliseconds since the epoch.
4. **No transaction spans two files.** SQLite documents that in WAL mode a crash during a multi-file commit can leave some files committed and others not. Files exchange idempotent messages instead.
5. **History is immutable and temporal,** so any revision can be read with an indexed query and long exports never need a long read transaction.

## 1 · One home per record

| Former name in the docs | Now |
|---|---|
| `decisions`, `spec_items`, `research_facts`, `edge_cases`, `arch_nodes`, `contracts`, `rules`, `plans` | Node kinds in `nodes` (`fields` JSON validated per kind, `feature` as a generated column) |
| `tasks` | Meaning: task node. Runtime: `task_runtime` (state, epoch, lease, holder) with a foreign key to the node. The brief version is the node's version, recorded per attempt. |
| `checks` | Meaning: check node. Results: `check_results` |
| `requirements`, `task_requirements`, `check_requirements`, `waivers` | **Views** over `nodes` and `edges` (`implements`/`obeys`/`handles_edge_case`, `verifies`, `waives`) |
| `names` | Table maintained by node triggers from `fields.names`; its primary key makes a duplicate name abort the publishing change set |
| `ccr` | Node kind (`ccr@1` is its JSON message form) |
| `feature_progress` | Trigger-maintained rollups (`rollup_feature_tasks`, `rollup_feature_requirements`) over source rows, with a drift check |
| `git_leases` | `ref_leases` |
| Question queue, effect ledger, process registry, turns and spans | `inbox_items` + `inbox_subscribers`, `effects`, `env_processes` (ports in `global.db`), `turns` + `evidence` (with locators) |

**Vocabularies are lookup tables** (`node_kinds`, `edge_types`, `task_states`, `currencies`) referenced by foreign keys. Adding a node kind or task state is an `INSERT`, never a table rebuild. `CHECK` lists remain only for domains that won't change (`dir IN ('in','out')`, `pass|fail|…`).

**Held is no longer a task state.** A task is held when it has at least one row in `task_holds`; each reason has its own row, so releasing one reason can't clear another (the existing “user pause vs requirement hold” rule, now structural).

**`nodes` has `nid INTEGER PRIMARY KEY`.** Without an explicit integer key, `VACUUM` may renumber rowids, which would silently corrupt the search indexes keyed by rowid.

## 2 · The three SQL bugs

**Search.** Two indexes replace the broken `nodes_fts`:

| Index | Type | Finds |
|---|---|---|
| `kb_words` | FTS5 contentless-delete, `unicode61` | Words, including camelCase, snake_case and kebab-case parts. Triggers feed it through the registered function `ef_search_text`, which turns `toPrintRows` into `toPrintRows to Print Rows` |
| `kb_ident` | FTS5 external content on `nodes(id, title)`, `trigram` | Substrings and IDs (`LIKE '%C-01%'`). It must be external-content: a contentless trigram table can't verify `LIKE` matches |

`nodes` now has a real `title` column. Tested: “print rows” finds `toPrintRows`, `%C-01%` finds `C-014`, updates re-index.

**Money.** All amounts are `INTEGER` units: micro-USD for `usd`, parts-per-million of the window share for allowances, slot counts for local capacity. Reservations name their scopes in `reservation_scopes` (normalized, with foreign keys), so one `UPDATE … WHERE (scope) IN (…)` reserves on every scope at once and succeeds only if every row changed.

**Settlement always succeeds.** Money already spent is recorded even when it exceeds a limit: `spent` may pass `limit`, `CHECK`s keep values non-negative, and `overrun_units` is stored on the reservation. Because the reserve guard is `reserved + spent + amount ≤ limit`, an overrun automatically blocks further spending under that scope until a person raises the limit. Routes that can't cap output (Sign in with ChatGPT) reserve the 95th percentile of observed output for that task class and stop reading the stream beyond the reservation, so an overrun is bounded by one stream chunk. Tested: 0.10 reserved, 0.34 settled, overrun 0.24 recorded, the next reservation refused.

**Claim.** The claim statement now requires a claimable state, the current brief version, **no holds** and **every `depends_on` dependency done**, sets the holder and returns the new epoch. The attempt row is inserted in the same transaction; `holder_attempt` is a deferred foreign key, so a claim pointing at a missing attempt fails at commit. Lease expiry is its own statement that never expires a lease whose submission arrived in time, and submissions are inserted only while the attempt still holds the task at the same epoch. All tested.

## 3 · Global and project databases never share a transaction

```
broker (global.db)                         project coordinator (state.db)
 issue grant G (state=issued) ──message──▶ deposit: grant_receipts + budgets('grant',G)   [idempotent by G]
 mark deposited ◀────────────── ack ──────
                                            reservations draw on budgets('grant',G) locally
 ◀──── closure report (used, unknown) ───── close: freeze budget, record used + unknown   [idempotent by G]
 record consumption, free the rest
```

| Failure | Recovery |
|---|---|
| Project crashes before depositing | Broker sees `issued` without ack; on project restart the coordinator lists its deposited grants; missing ones are marked expired and returned |
| Project crashes after closing, before reporting | On restart it re-sends closure reports (same grant ID, idempotent) |
| Project never comes back (deleted, drive gone) | After `expires_at` plus grace, the broker expires the grant **as fully used**, which is conservative: the plan window is never over-promised |
| Paid call with unknown outcome at closure | Reported as `unknown_units`; counted as used until reconciled |

Ownership: `global.db` has a single writer, the broker inside the daemon, protected by an owner row and an OS file lock like `state.db`. Ports are machine-wide, so `port_leases` lives in `global.db`; process records stay in each project's `env_processes`.

## 4 · Edge noise, read-set validation and history

- **Per-type edge-set versions.** `edge_set_versions(node, dir, type)` replaces the two counters on `nodes`. `edge_types.invalidates` marks which types make dependents stale. A comment or `documents` edge bumps only its own counter. Tested: adding a comment to `C-014` leaves its consumer version unchanged.
- **Validation in one SQL statement.** A change set's reads are passed as JSON and compared with current node and edge-set versions using `json_each`, in one query inside `BEGIN IMMEDIATE`. Stale entries are returned by name. The reads are also stored in `change_set_reads` for audit.
- **Temporal history.** `node_versions` and `edges` carry `valid_from_rev` and `valid_to_rev`, with indexes on both. “The database as of revision 214” is two indexed range queries; no checkpoints needed. Triggers close the previous interval and open the next, so history can't drift from current state. Tested.

## 5 · Group commit, idempotency and WAL

| Rule | Why |
|---|---|
| **Knowledge change sets run alone** (a barrier), never batched | A publish changes what other requests validate against |
| Task transitions, receipts and results may share a batch, each in its own savepoint, applied in queue order | Each request validates against the state left by earlier ones in the batch, which is ordinary serial order |
| Acceptance checks the attempt's read set against breaking changes in its savepoint | If a breaking change to R17 committed first, T07's acceptance is rejected as stale |
| **Propagation runs after commit** from the `read_sets_by_node` index | If T07 was accepted first, the later R17 change finds T07 through its read set and schedules re-verification. Either order ends correct |

**Operations** store `request_hash`; reusing an `op_id` with a different request returns `op_id_reused` instead of an old receipt. Rows are pruned after 30 days; the durable record of anything important is its receipt, not the operation row.

**WAL growth.** Readers never hold long transactions: UI queries run in short transactions, and exports read immutable history revision by revision in small batches (possible because of temporal tables). Checkpoints: `PASSIVE` after one second of writer idleness, `RESTART` when the WAL passes 64 MB, `TRUNCATE` at daily idle and on close, with `journal_size_limit` set. Readers live in worker threads; one exceeding its time budget is cancelled by terminating its worker, so a slow view can't starve checkpoints.

## 6 · Outbox, telemetry and fast read models

| Stream | Where | Guarantee |
|---|---|---|
| **Domain events** (`TaskAccepted`, `FeatureCompleted`, `RevisionPublished`) | `outbox` in `state.db`, same transaction as the state change | Never pruned while any consumer hasn't acknowledged; `seq` uses `AUTOINCREMENT` so numbers are never reused after pruning (tested); the window's gap-free stream is this table |
| **Telemetry** (progress, tokens, heartbeats, health) | `telemetry.db`, a separate file | Lossy is fine; sent live to the window as ephemeral messages without sequence guarantees |

The earlier idea of moving “the event log” to its own file is withdrawn: the outbox must stay in `state.db`; only telemetry moves.

**Read models.** Board and readiness numbers come from trigger-maintained rollups (`rollup_feature_tasks`, `rollup_feature_requirements`) updated in the same transaction as the rows they count. Requirement status is written by the kernel in the same transaction as check results. A periodic drift query recounts from source rows; any difference rebuilds the rollup and is logged as a bug. Board queries read a few rows per feature regardless of project size; the performance target (under 10 ms at 500 tasks and 5,000 requirements) is part of the M0 benchmark.

## 7 · Shared blob store

- **Pins in `global.db`.** A blob is deleted only when `cas_pins` holds no pin for it, past a 7-day grace period. Holders: projects, backups, the research cache, exports. A project pins a blob **before** recording it, so a live blob is never unpinned; unpins are lazy, and a periodic full sync per project replaces its pin set. Pins outlive unplugged drives and offline projects, because they don't live in the project. Backups register their own pin set when created. Tested: a backup-pinned blob is never a GC candidate.
- **Writes on Windows.** Write to `cas\tmp\`, hash while writing, flush, then rename into place with retries on `EPERM`/`EBUSY`/`EACCES` (antivirus and indexers briefly hold files), backing off 50 ms → 1 s, 10 tries. If the target already exists, verify its hash and discard the temp file. Promoted files are marked read-only.
- **Integrity.** The key is SHA-256 of the uncompressed content. `evidence` and `asset` blobs are verified on every read; a weekly scrub samples the rest. A mismatch quarantines the blob, marks dependent receipts, and regenerates the artifact if possible.
- **Big logs.** Text artifacts over 1 MB use the seekable zstd format (independent frames of about 1 MB plus a seek table) and get a sidecar line index (line number → frame and offset every 1,000 lines). `harness.read_log(range)` decompresses only the frames it needs; queries stream frame by frame with a match cap.

## 8 · Migrations and corruption

**Migrations**

| Kind | Procedure |
|---|---|
| Additive (new table, column, index, lookup row) | One transaction |
| Rebuild (changing a constraint or column type) | SQLite's documented 12-step procedure: foreign keys off, transaction, create new table, copy, drop, rename, recreate indexes, triggers and views, `foreign_key_check`, commit, foreign keys on; FTS indexes rebuilt (`rebuild` for `kb_ident`, repopulated from `nodes` for `kb_words`) |
| Every migration | Work parked, readers closed, exclusive lock, `VACUUM INTO` backup first, `quick_check` after, recorded in `schema_migrations` |

**Several databases.** Each file has its own version. `global.db` migrates first and never assumes project schema versions. Projects migrate lazily when opened, each with its own backup. A project whose migration fails is restored from its backup and marked `needs_repair` in `global.db`; other projects keep working, and that project offers Retry, Export or Report.

**Corruption recovery**

| Step | Action |
|---|---|
| Detect | `quick_check` on open and at daily idle; `integrity_check` weekly; any `SQLITE_CORRUPT` puts the project in safe mode |
| Backups | `VACUUM INTO` every hour while work is happening (last 24 kept) plus daily (last 7) plus before migrations; each registers its CAS pins |
| 1 · Salvage | SQLite's recovery tool copies readable content into a new file; accepted only if the schema test invariants pass |
| 2 · Restore | Otherwise, the newest good backup |
| 3 · Replay | Knowledge since the backup from the `harness-state` history segments; accepted work from Git (commits carry `Harness-Task` and `Harness-Checks` trailers, re-verified); in-flight work parked at its newest `refs/harness/checkpoints/*` |
| 4 · Report | What was recovered, what was re-verified, and anything lost (for example, spend between backup and crash is estimated and flagged) |

`telemetry.db` and `code-index.db` are simply rebuilt or recreated.

## 9 · Export to `harness-state` at scale, and what travels

**Incremental.** The dirty set since the last export is computed from `node_changes` and edge intervals after `export_state.last_rev` (no extra queue table). The exporter renders only those entities and writes one commit with `git fast-import` on top of the previous export commit: changed files are modified, retired ones deleted, everything else carried over unchanged. It runs in the background after 10 seconds of quiet.

**What travels and what doesn't**

| Travels | How |
|---|---|
| Current entities | One YAML file per entity (as before) |
| History: node versions, edge intervals, change sets, node changes | **Append-only history segments** `history/000215-000260.jsonl`, never rewritten |
| Verification evidence of accepted work | Receipts with check results and the accepted attempt's read set |
| Evidence quotes; transcripts | Quotes always; full transcripts opt-in |

| Stays local | Why |
|---|---|
| `operations` | Idempotency for this machine's clients only |
| Read sets of unaccepted attempts, leases, attempts, telemetry | Machine runtime |
| Event sequence | Each machine has its own stream; a `stream_epoch` in `meta` changes on rehydration, and windows resync when it changes |
| Blobs | Hashes travel; content can be included in a project export archive |

Rehydration replays the history segments into a fresh `state.db`, then checks that the replayed current state hashes equal the exported entity files. Revision numbers continue from the highest exported revision.

## 10 · Code index, secret purge and query bounds

**Code index** in its own `code-index.db`: symbols, references and file ranking keyed by file content hash and commit. Rebuildable, excluded from backups and exports. Brownfield module cards (which cost tokens) stay in `state.db` as artifacts keyed by file hash.

**Secret purge.** Prevention comes first: input is scanned before a turn is stored, so most secrets never land. When one did:

1. Locate it in all text columns with one query (`secret_occurrences`), plus a streaming scan of the project's text blobs.
2. Replace every occurrence with `[REDACTED:<name>]`. This is the one sanctioned rewrite of history, recorded in `redactions` with an HMAC fingerprint (never the value) and a map from old to new content hashes so receipts stay explainable.
3. Re-index affected rows in both search indexes, then `optimize`.
4. `secure_delete` is always on for `state.db`, so freed pages are zeroed. Then `wal_checkpoint(TRUNCATE)` and `VACUUM`.
5. Rewrite affected blobs under new hashes, update references, delete the old blobs immediately, bypassing the grace period.
6. Replace backups that contain it (redact a copy, then delete the old file).
7. If the `harness-state` branch was pushed, its history must be rewritten; that needs the developer's approval and a force push.
8. **Always rotate the key.** Storage on SSDs can't be guaranteed erased, and the key may have reached a provider; the UI links to the provider's rotation page.

**Query bounds**

| Bound | Value |
|---|---|
| List queries | Keyset pagination, at most 500 rows per page |
| Impact walk | Depth ≤ 6, ≤ 5,000 nodes, 50 ms budget; beyond that the result is marked partial and the owner gets an “impact unclear” item |
| `snapshot.get` | At most 2 MB per view section, paginated |
| Read query time | 200 ms for UI queries, 2 s for exports per batch; over budget, the worker thread is terminated |
| JSON request size | 1 MB (unchanged) |

## Five more traps

| Trap | Decision |
|---|---|
| **Leases skewed by sleep** | Lease expiry compares stored wall-clock times, so a laptop that slept for an hour would expire every lease on wake. In-process timers use a monotonic clock. On resume (power event), or when wall time and monotonic time disagree by more than 30 seconds (clock change), the expiry sweeper is suspended until reconciliation has re-checked each attempt's process, and live attempts get their leases extended. Only attempts whose process is really gone are expired. |
| **ID allocation** | Human-readable IDs (`T07`, `R17`, `A0014`) come from `id_counters`, allocated with one atomic upsert inside the writing transaction, and are never reused, including after retirement. Counters are written to the export manifest, so a rehydrated project continues the sequence. |
| **Hashes that differ between machines** | `content_hash` is SHA-256 over the RFC 8785 (JSON Canonicalization Scheme) form of `{kind, title, text, fields}`. Text is normalized to Unicode NFC when it enters the kernel. The same content therefore hashes identically regardless of key order, whitespace or serializer, which history replay and the export round-trip check depend on. |
| **Negative reads** | A worker can rely on something *not* existing: no consumer of a contract, a search with no results, an unused name. Absence of edges is covered by edge-set versions (an empty set has version 0, and adding the first edge bumps it); each attempt records the edge sets it relied on in `edge_read_sets`, checked at acceptance. Searches are recorded in `search_reads` with a hash of their sorted results, an empty set included; at acceptance, recorded searches are re-run (at most 50 per attempt) and a changed result is treated like a changed pulled item. Name absence is enforced at publish by the registry's unique key. |
| **`turn_log` growth** | Every step of every attempt adds a row. When an attempt is closed, its full steps are written as one JSONL blob, `turn_log_archives` keeps the step count and token totals, and the rows are deleted. Running, submitted and parked attempts are never archived, because recovery needs their steps. Tested. |

The test suite covers ID allocation and archival; the sleep and hashing rules belong to kernel code and are covered by the M0 simulation tests (fake clock with suspend and clock jumps; hash round-trips across serializers).

## Basis and status vocabulary

One vocabulary everywhere (discovery, spec expansion, prompts, UI), enforced by a `CHECK` on the generated `nodes.basis` column (tested):

| Basis of a settled value | Meaning | Used by |
|---|---|---|
| `explicit` | A current user statement (or imported document span) establishes it | Discovery, intake |
| `derived` | An allowlisted rule from settled premises | Discovery, spec expansion |
| `delegated` | Chosen within an explicit delegation, including Autopilot | Discovery, planners |
| `defaulted` | Filled by an elaboration of the chosen catalog option or a universal policy | Spec expansion |
| `proposed` | Proposed by `spec-expander@1` for a cell nothing else covers | Spec expansion |
| `observed` | Current behavior read from an existing repository (baseline, not a requirement) | Brownfield discovery |

**Statuses** describe an unsettled criterion or cell and are never bases: `open`, `partial`, `missing`, `conflict`, `asked`, `deferred`, `not_applicable`, and `settled` once a basis exists. Older wording maps as follows: “chosen under delegation” → `delegated`; infer-or-ask's `delegated` status → basis `delegated`; spec-expansion's `asked` → status `asked`.

## Discovery records

| Table | Holds |
|---|---|
| Decision nodes (`kind = decision`) | One per catalog criterion instantiated for the project, with `fields.criterion`, `status`, `value`, `basis` |
| `work_items` | The project itself plus one row per brownfield change request, each with its own readiness |
| `discovery_scopes` | Scope revisions per work item; a new revision freezes a new applicable set and explains why |
| `scope_criteria` | Which decisions count in a revision, which are needed before building, which are critical |
| `discovery_batches` | The open batch, its ordered questions and the cursor, so a resumed chat recovers its place |

The readiness line (“Needed before building 18 of 18 ✓ · Everything we know 18 of 20”) is the `readiness` statement in [queries.sql](schema/queries.sql), tested. Discovery sets are small, so no rollup is needed.

## Additions from the 18 November architecture review

| Problem | Fix (all in `schema/`, tested) |
|---|---|
| Outbox events with no delivery rows could be pruned | Delivery rows are registered for every intended consumer in the same transaction as the event (`register_delivery`); pruning requires delivery rows and all of them acknowledged; `outbox_without_deliveries` reports bugs |
| Feature and project lifecycles had no storage | `feature_states` + `feature_runtime`, `project_states` + `project_runtime`; transitions as statements (e.g. `advance_feature_leaves_merged`) |
| Sweep leases weren't enforceable | `task_scopes` (write-scope path prefixes), `path_leases` + `path_lease_prefixes`; the claim refuses overlapping tasks; `grant_sweep_lease` waits for overlapping work to stop |
| Acceptance ignored edge-set reads | `edge_read_sets` and `stale_edge_reads_for_acceptance`; searches use `search_reads` (re-run at acceptance) |
| `submission_pending` was never set | `accept_submission` (with the candidate) and `finish_submission` (with the verification outcome) |
| Planner dependencies could live in task JSON instead of edges | Kernel converts them to `depends_on` edges at publish; `relations_in_fields` flags any relation left inside `fields` |
| Hint ladder had no state | `verification_state` with `record_hidden_failure` |
| Resume data missing | `attempt_checkpoints` (WIP ref, session reference, contract versions, pending effects, handoff note) |
| PR, CI and deploy state missing | `ship_runs` linked to `effects` |
| Requirement status had no recompute or drift check | `requirement_status_recompute` (latest result per check at its current version); the periodic drift job compares it with `requirement_status` |

## Corrections to other documents

- [Kernel schema and protocol](kernel-schema-and-protocol.md) now points here for the schema; its earlier DDL is superseded.
- [Knowledge database](knowledge-database.md): feature progress is “derived from source rows, cached in trigger-maintained rollups with a drift check”, not computed by application code.
- [Build pipeline](build-pipeline.md): the table list refers to node kinds and views; held is a property (holds), not a state.
- [Projects, portability and sync](projects-portability-and-sync.md): the export includes history segments; “rehydrate the full project” now means knowledge with full history and accepted evidence.
- [Desktop app](desktop-app.md): hourly backups, migration kinds and corruption recovery.

[Kernel schema and protocol](kernel-schema-and-protocol.md) · [Knowledge database](knowledge-database.md) · [Projects, portability and sync](projects-portability-and-sync.md) · [Research](research/sqlite-database-engineering.md)


---

# SOURCE: kernel-schema-and-protocol.md

# Kernel storage, artifact store and window protocol

Milestone M0 ([roadmap](roadmap.md)) builds the kernel skeleton. This document fixes what it needs: the database files and their roles, how large files are stored and cleaned up, and the protocol between the window and the daemon. The full schema and its decisions are in [database design](database-design.md). The rules these structures enforce are in [knowledge database](knowledge-database.md). Research: [kernel storage and IPC](research/kernel-storage-and-ipc.md).

## Decisions in plain words

1. **Current state and history are separate tables.** Hot queries read small current-state tables; immutable history sits beside them and is read only for audits and reconstruction.
2. **Every claim, transition and reservation is one conditional statement** checked by the number of rows changed, inside a `BEGIN IMMEDIATE` transaction on the single writer.
3. **Large content never lives in SQLite.** Logs, traces, screenshots, diffs and fetched pages are content-addressed files; the database stores their hashes and who references them.
4. **The window talks to the daemon with JSON-RPC over a named pipe,** with numbered events so a reconnecting window replays exactly what it missed, and a separate binary stream channel for big content.

## Files on disk

```
%LOCALAPPDATA%\EFHarness\
├── global.db                      connections, windows, grants, CAS pins, ports, machine profile, research cache, settings
├── projects\<project-id>\
│   ├── state.db                   knowledge, runtime, ledger, outbox for one project
│   ├── telemetry.db               high-rate progress and metrics (lossy, 14 days)
│   ├── code-index.db              Tree-sitter symbols and ranking (rebuildable)
│   ├── backups\                   VACUUM INTO copies: hourly (24), daily (7), pre-migration
│   └── envs\                      embedded database clusters and service data (test environments)
├── cas\sha256\ab\cd\<hash>.zst    content-addressed blobs (zstd or seekable zstd), shared by all projects
├── wt\<project-id>\<slot>\        reusable worktree slots
├── components\                    Whisper models, browsers, service binaries
└── logs\
```

## Databases

The complete schema is executable SQL under [`schema/`](schema/state.sql), with its decisions in [database design](database-design.md) and a scenario test suite (`node schema/schema-test.js`). The earlier DDL in this document is superseded by those files.

| File | Main groups |
|---|---|
| `state.db` | Knowledge (`nodes`, temporal `node_versions` and `edges`, per-type `edge_set_versions`, `change_sets`); views (`requirements`, `task_requirements`, `check_requirements`, `waivers`); search (`kb_words`, `kb_ident`); runtime (`task_runtime`, `task_holds`, `attempts`, `turn_log`, `read_sets`, `candidates`, `check_results`); ledger in integer units (`budgets`, `reservations`, `reservation_scopes`, `grant_receipts`); `outbox`; trigger-maintained rollups; names, inbox, effects, leases, evidence, artifacts, redactions |
| `global.db` | `projects`, `connections`, `connection_windows`, `grants`, `port_leases`, `cas_blobs`, `cas_pins`, `machine_profile`, `footprints`, `research_cache`, `vocabulary`, `settings` |
| `telemetry.db` | Progress, tokens, heartbeats, health metrics; never in a transaction with `state.db` |
| `code-index.db` | Symbols, references and file ranking keyed by file hash and commit |

Each file has exactly one writer. `state.db` and `global.db` never share a transaction; they exchange idempotent grant messages ([database design §3](database-design.md#3--global-and-project-databases-never-share-a-transaction)).

## Write-path performance

The target from [knowledge database](knowledge-database.md#is-one-writer-fast-enough-with-20-workers) is p99 under 50 ms with 50 simulated workers. The design gets there by:

- Keeping write transactions to a handful of indexed statements (claims, receipts, reservations).
- Group commit for task transitions and receipts; knowledge change sets run alone.
- Doing traversal, exports and verification outside the write lock, on reader threads with time budgets.
- Writing high-volume streams to `telemetry.db`, never to `state.db`.

The outbox stays in `state.db`, because it must commit atomically with the state it describes.

## Content-addressed store and cleanup

- Blobs are stored once by SHA-256 of their uncompressed content, compressed with zstd; text artifacts over 1 MB use the seekable zstd format with a sidecar line index so ranges are read without decompressing everything.
- **A blob is deleted only when `cas_pins` in `global.db` holds no pin for it**, past a 7-day grace period. Projects pin before recording an artifact; backups and the research cache register their own pins. Pins survive offline projects and unplugged drives.
- **Retention classes:**

| Class | Examples | Kept |
|---|---|---|
| `evidence` | Logs and traces cited by an accepted receipt; final screenshots | Project lifetime |
| `diagnostic` | Traces of failed or superseded attempts | 14 days after the attempt ends |
| `ephemeral` | Intermediate command output | 3 days |
| `asset` | Brand files, imported documents | Until removed by the developer |
| research | Fetched documentation | Until the cache entry expires or the package version changes |

- Expired retention removes a project's pin; the blob goes only when no other holder pins it. A storage cap (default 10 GB) evicts the oldest `diagnostic` pins first.
- Writes go through a temp file and a rename with retries for antivirus locks; `evidence` and `asset` blobs are hash-verified on read ([database design §7](database-design.md#7--shared-blob-store)).

## Window ↔ daemon protocol

```
Renderer (React) ⇄ MessagePort ⇄ pipe client (Electron utility process) ⇄ \\.\pipe\efharness-<user> ⇄ harnessd
```

The renderer never blocks on the pipe: a utility process owns the connection and hands the renderer a `MessagePort`, transferring binary data without copying.

### Framing

Each frame: 4-byte length, 1-byte channel (`0` = JSON-RPC, `1` = binary stream), 4-byte stream ID (channel 1), payload. JSON-RPC 2.0 for requests, responses and notifications.

### Session

| Message | Purpose |
|---|---|
| `session.hello {token, protocol: "1.x", client}` | First message; per-session token from the user profile; the daemon supports the current and previous minor protocol versions |
| `session.ping` | Liveness |

### Requests (examples by area)

| Area | Methods |
|---|---|
| Project | `project.list`, `project.open`, `project.close` |
| Discovery | `chat.send {target, text, clauses}`, `question.answer`, `batch.accept` |
| Knowledge | `node.get`, `node.search`, `graph.view {view, filter}`, `impact.preview {change}` |
| Plan and build | `plan.preview`, `build.start`, `build.pauseAll`, `build.stop`, `task.retry`, `task.takeOver` |
| Inbox | `inbox.list`, `inbox.resolve` |
| Artifacts | `artifact.open {id, range?}` → stream ID, `diff.get {task, file, hunks?}` |
| Environment | `preview.start`, `preview.url` |
| Settings and diagnostics | `settings.get/set`, `diag.export` |

Every mutating request carries an `op_id`; the daemon returns the stored result for a repeated `op_id`.

### Live events without gaps or duplicates

1. `events.subscribe {project, topics, since_seq}` → the daemon replays domain events after `since_seq` from the outbox, then streams new ones as `events.batch {from_seq, to_seq, events}` notifications.
2. The window applies an event only if its `seq` equals `last_applied + 1`. A lower `seq` is a duplicate and ignored; a higher one means a gap, so the window resubscribes from `last_applied`.
3. If the requested `since_seq` is older than the retained outbox (default: 7 days, and never an event some consumer hasn't acknowledged), or the project's `stream_epoch` changed (for example after rehydration on another machine), the daemon answers `resync_required`; the window calls `snapshot.get {project, views}`, which returns the current view state with its `as_of_seq` (at most 2 MB per view section, paginated), then subscribes from there.
4. Telemetry (progress lines, token counts) arrives as `telemetry` notifications without sequence numbers. Missing one only loses detail, never state.

UI state is therefore always “snapshot + events after it”, the same model the Board and Office use.

### Large content

- `artifact.open` returns a stream ID; content flows on channel 1 in 64 KB chunks with credit-based flow control (the client grants chunk credits), so a 200 MB trace never floods the pipe.
- Diffs and logs are fetched by range: the diff viewer requests only visible hunks; the log viewer tails or seeks.
- Requests have size limits (1 MB JSON); anything larger must be an artifact.

## Edge cases

| Situation | Behavior |
|---|---|
| The window reconnects after the daemon restarted | `seq` continues from the database; replay or resync as above. |
| Two windows open the same project | Both subscribe; mutating requests are serialized by the coordinator like any others. |
| A schema migration adds a column used by the window | Protocol minor version bump; old windows ignore unknown fields. |
| The CAS folder is deleted by the user | Referenced evidence is reported missing in affected receipts; nothing else breaks; verification can be rerun. |

[Knowledge database](knowledge-database.md) · [Desktop app](desktop-app.md) · [Coordinator and recovery](coordinator-and-recovery.md) · [Research](research/kernel-storage-and-ipc.md)

