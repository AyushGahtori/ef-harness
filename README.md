<p align="center"><img src="docs/brand/inko-512.png" width="160" alt="Inko, the EF Harness octopus"></p>

<h1 align="center">EF Harness</h1>

<p align="center">Say what app you want in your own words. EF asks what it needs to know, plans it, builds it and checks it.</p>

EF Harness is a Windows desktop app for people who do not write code. The part it cares about most is the one that usually gets skipped: **a real architecture and a plan you can read, before a single line is written.**

**This is a developer preview. No release has been published yet.** What has and has not been shown is listed [below](#what-has-been-shown).

<p align="center">
  <img src="docs/brand/screen-ef-center.png" width="100%" alt="EF Center showing project progress, quick-jump workspace tiles, and 1-click Octopus Reef navigation">
</p>
<p align="center">
  <img src="docs/brand/screen-plan-ready.png" width="49%" alt="EF Harness presenting a plain-language plan and cost estimate before building">
  <img src="docs/brand/screen-built-app.png" width="49%" alt="A built to-do app running live inside EF Harness Preview on Windows">
</p>

**Browse a real output:** [Example Bakery Plan](docs/examples/bakery-shop/README.md) (`PRODUCT.md`, `ARCHITECTURE.md`, `DECISIONS.md`, `IMPLEMENTATION_TASKS.md`, `schema.sql`) · [Engineering Case Study](docs/case-study.md)

## How it works

```mermaid
flowchart LR
  A[Your idea] --> B[A few plain questions]
  B --> C[Product plan:<br/>version 1, what waits, why]
  C --> D[Architecture:<br/>data, pages, addresses, risks]
  D --> E[Features and tasks]
  E --> F[EF walks through its own plan<br/>and repairs the holes]
  F --> G{You read it<br/>and say go}
  G --> H[AI workers build,<br/>each in its own copy]
  H --> I[Every piece is checked,<br/>then merged]
  I --> J[The whole app is tried<br/>in a browser]
```

1. **It asks like a person.** "What happens when two people want the same time?", not "Which consistency model?". What you leave open, it decides and tells you.
2. **It writes the plan down.** You get files you can open: what version 1 does and what waits (`PRODUCT.md`), how the app is built and what can go wrong (`ARCHITECTURE.md`), every decision with its other option and its price (`DECISIONS.md`), and one page per task.
3. **It checks its own plan.** Code looks for contradictions, and a second AI pass walks through each thing a person will do and looks for the step nobody planned.
4. **It builds in small pieces.** Each AI worker gets one task and its own Git worktree. A piece is merged only after its checks pass.
5. **It tries the finished app** by using it in a real browser, and repairs what does not work.

## What has been shown

| | |
| --- | --- |
| A to-do list | Built twice from the first question to a working app. Later changes ("change the button text", "add due dates") worked too. |
| A small bakery with orders | Built end to end. Every feature was tried in a browser. |
| The Windows installer | Builds, installs silently, connects an AI, interviews, plans, builds a working app, opens it in Preview, and exports it to the user's folder on Windows. |
| **Not shown yet** | A whole build with a normal, paid AI account from start to finish. |

The builds ran on Linux, with a small AI model answering through a test connection. Numbers, failures and known weak points: [final report](docs/handoff/final-report.md).

## Know this before you use it

- The checks do not prove the finished app works. Try it yourself.
- Code that the AI writes runs on your PC with your rights. It is not sandboxed.
- Your AI provider charges you for what the app uses. Treat the amounts the app shows as estimates and watch your provider's bill.
- Your idea, answers and code are sent to the AI provider you choose. See the [privacy notice draft](docs/privacy.md).
- While planning, EF can look up apps like yours with your AI provider's web search (with an Anthropic or OpenAI API key). Only the kind of product and common words for it are searched, never your own text. The provider charges for each search. If your AI has no such search, EF reads Wikipedia instead, with the same words and no search fee. It is on by default; turn it off with "Look things up on the web while planning" in the settings.

## What it needs

- 64-bit Windows 10 or 11 and an internet connection.
- An AI connection: an API key, a supported sign-in, or a model running on your PC.
- A published installer is built to include Git, npm and pnpm. A build from source needs them installed, with Node.js.

When a release exists, it will be on the [releases page](https://github.com/ayushgahtori/ef-harness/releases). The installer is not code-signed yet, so Windows may show **Windows protected your PC**. The installed app is set up to get its updates from that page.

## What is in this repository

| Folder | What it is |
| --- | --- |
| `apps/`, `packages/` | EF Harness: the background service, the planner and the plugin |
| `opencode/` | The desktop app, built on [OpenCode](https://github.com/anomalyco/opencode) (MIT licence). Its source is copied here by `scripts/packaging/sync-app.mjs` |
| `scripts/packaging/` | What turns both into one Windows installer |

How to publish a version: [docs/release.md](docs/release.md). How to work on it: [CONTRIBUTING.md](CONTRIBUTING.md). Found a security problem: [SECURITY.md](SECURITY.md). What changed: [CHANGELOG.md](CHANGELOG.md).

Tests: `pnpm test` fails on a failing test and only lists time budget overruns, which depend on the machine; `pnpm test:strict` (CI) fails on those too.

## The design behind it

These documents are the design behind the app: research, architecture and a task plan live in one versioned knowledge database, AI workers build in isolated Git worktrees, and an independent verifier checks each piece before it is merged. They describe the design, and not all of it is built. The [roadmap](roadmap.md) says what is planned in which order.

### The pattern in one paragraph

This is not a free-form “agents chatting with agents” system. A deterministic **kernel** (TypeScript, sole writer of a SQLite database) owns all state, budgets, permissions and Git branches. **Planners** (Manager and Senior models) propose decisions, architecture, plans and integrations as typed actions the kernel validates. **Workers** (Junior to Senior models, or another company's agent such as Codex or Claude Code) lease one task at a time with a self-contained brief and a narrow write scope. A **clean verifier** accepts work only from checks written before the code. Agents never trust each other's words; they exchange versioned artifacts.

### Reading order

1. [architecture.md](architecture.md): the whole design on a few pages.
2. [build-pipeline.md](build-pipeline.md): from complete information to a finished app, stage by stage.
3. [roadmap.md](roadmap.md): what is planned in which order.
4. Topic documents below, as needed.

### Documents

| Area | Documents |
|---|---|
| Getting started | [provider-connections.md](provider-connections.md) · [agent-runtime-adapters.md](agent-runtime-adapters.md) · [worker-loop.md](worker-loop.md) · [workspace-and-git.md](workspace-and-git.md) · [desktop-app.md](desktop-app.md) · [app-shell-and-governor.md](app-shell-and-governor.md) |
| Discovery | [project-discovery.md](project-discovery.md) · [opening-prompts.md](opening-prompts.md) · [architecture-ideas.md](architecture-ideas.md) · [discovery-depth-and-catalog.md](discovery-depth-and-catalog.md) · [v1-knowledge-corpus.md](v1-knowledge-corpus.md) · [brownfield-discovery.md](brownfield-discovery.md) · [external-intake.md](external-intake.md) · [interactive-architecture.md](interactive-architecture.md) · [spec-expansion.md](spec-expansion.md) |
| Planning and knowledge | [build-pipeline.md](build-pipeline.md) · [knowledge-database.md](knowledge-database.md) · [database-design.md](database-design.md) ([schema/](schema/state.sql)) · [kernel-schema-and-protocol.md](kernel-schema-and-protocol.md) · [planning-and-crew.md](planning-and-crew.md) · [task-and-skill-architecture.md](task-and-skill-architecture.md) · [knowledge-slicing.md](knowledge-slicing.md) · [linked-graphs-design.md](linked-graphs-design.md) · [prompt-contracts.md](prompt-contracts.md) |
| Building | [parallel-feature-integration.md](parallel-feature-integration.md) · [agent-handoffs.md](agent-handoffs.md) · [verification-and-isolation.md](verification-and-isolation.md) · [verification-for-real-apps.md](verification-for-real-apps.md) · [completeness-gate.md](completeness-gate.md) · [test-environments.md](test-environments.md) · [execution-capacity.md](execution-capacity.md) · [ui-design-system.md](ui-design-system.md) · [investigations-and-sweeps.md](investigations-and-sweeps.md) |
| Steering and recovery | [routing-design.md](routing-design.md) · [agent-graph-routing.md](agent-graph-routing.md) · [linked-architecture-revisions.md](linked-architecture-revisions.md) · [coordinator-and-recovery.md](coordinator-and-recovery.md) · [editor-coexistence.md](editor-coexistence.md) · [stops-undo-and-reentry.md](stops-undo-and-reentry.md) |
| Watching the build | [build-cockpit.md](build-cockpit.md) · [office-view.md](office-view.md) |
| Shipping and operations | [ship-and-deploy.md](ship-and-deploy.md) · [sandbox-and-security.md](sandbox-and-security.md) · [projects-portability-and-sync.md](projects-portability-and-sync.md) · [meta-lab.md](meta-lab.md) |
| Decisions and reviews | [open-design-questions.md](open-design-questions.md) · [architecture-review-decisions.md](architecture-review-decisions.md) · [architecture-audit-response.md](architecture-audit-response.md) · [architecture-deep-review.md](architecture-deep-review.md) |
| Evidence | [research/](research/README.md) · [skills/](skills/infer-or-ask/SKILL.md) · [resume-changer-benchmark.json](resume-changer-benchmark.json) |

Diagrams: `.mmd` files are editable Mermaid sources; `.svg` files are rendered views of the same revision. **[ef-harness-complete.svg](ef-harness-complete.svg)** is every diagram merged into one, in eleven chapters ([source](ef-harness-complete.mmd), generated by `node tools/merge-diagrams.js`; render with `npx -y @mermaid-js/mermaid-cli@11 -i ef-harness-complete.mmd -o ef-harness-complete.svg -c tools/mermaid-large.json`, because it exceeds Mermaid's default size limits).

## Licence

[MIT](LICENSE). Code and tools from others keep their own licences.
