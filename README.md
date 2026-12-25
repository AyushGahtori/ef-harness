<p align="center"><img src="docs/brand/inko-512.png" width="160" alt="Inko, the EF Harness octopus"></p>

<h1 align="center">EF Harness</h1>

<p align="center">Your AI company that plans, builds and checks your app.</p>

EF Harness is a Windows app. It interviews you until it understands the project, turns that into a plan, then builds the app on your PC with a team of AI workers and checks every piece before merging it.

**This is a developer preview. No release has been published yet.** In our own test it took "a simple to-do list app" from the first question to a working app, and later added due dates to it. It also built a small bakery shop with orders. Those tests ran on Linux, with an AI model answering through a test connection. A whole build with a normal AI account on a user's Windows PC has not been shown yet.

<p align="center">
  <img src="docs/brand/screen-new-session-dark.png" width="49%" alt="A new session in the dark theme">
  <img src="docs/brand/screen-new-session-light.png" width="49%" alt="A new session in the light theme">
</p>

## What it does today

- Asks you questions about your idea, then writes an architecture and a plan you can read before anything is built.
- Has AI workers write the code in separate Git worktrees, and runs checks on each piece before merging it.

## Know this before you use it

- The checks do not prove the finished app works. Try it yourself.
- Code that the AI writes runs on your PC with your rights. It is not sandboxed.
- Your AI provider charges you for what the app uses. Treat the amounts the app shows as estimates and watch your provider's bill.
- Your idea, answers and code are sent to the AI provider you choose. See the [privacy notice draft](docs/privacy.md).
- While planning, EF can look up apps like yours with your AI provider's web search (Anthropic API key only). Only the kind of product and common words for it are searched, never your own text. The provider charges for each search. It is on by default; turn it off with "Look things up on the web while planning" in the settings.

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

How to publish a version: [docs/release.md](docs/release.md).

Tests: `pnpm test` fails on a failing test and only lists time budget overruns, which depend on the machine; `pnpm test:strict` (CI) fails on those too.

---

# Architecture

These documents are the design behind the app: research, architecture and a task plan live in one versioned knowledge database, AI workers build in isolated Git worktrees, and an independent verifier checks each piece before it is merged. They describe the design, and not all of it is built. The [roadmap](roadmap.md) says what is planned in which order.

## The pattern in one paragraph

This is not a free-form “agents chatting with agents” system. A deterministic **kernel** (TypeScript, sole writer of a SQLite database) owns all state, budgets, permissions and Git branches. **Planners** (Manager and Senior models) propose decisions, architecture, plans and integrations as typed actions the kernel validates. **Workers** (Junior to Senior models, or another company's agent such as Codex or Claude Code) lease one task at a time with a self-contained brief and a narrow write scope. A **clean verifier** accepts work only from checks written before the code. Agents never trust each other's words; they exchange versioned artifacts.

## Reading order

1. [architecture.md](architecture.md): the whole design on a few pages.
2. [build-pipeline.md](build-pipeline.md): from complete information to a finished app, stage by stage.
3. [roadmap.md](roadmap.md): what is planned in which order.
4. Topic documents below, as needed.

## Documents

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
