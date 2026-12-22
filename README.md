<p align="center"><img src="docs/brand/inko-512.png" width="160" alt="Inko, the EF Harness octopus"></p>

<h1 align="center">EF Harness</h1>

<p align="center">Your AI company that plans, builds and checks your app.</p>

<p align="center"><a href="https://github.com/ayushgahtori/ef-harness/releases/latest/download/EF-Harness-Setup.exe"><img src="https://img.shields.io/badge/Download-EF%20Harness%20for%20Windows-3CCFC4?style=for-the-badge&logo=windows11&logoColor=white" alt="Download for Windows"></a></p>

It interviews you until it understands the whole project, turns that into a plan, then builds the app with a team of AI workers and checks every piece before merging it.

<p align="center">
  <img src="docs/brand/screen-new-session-dark.png" width="49%" alt="A new session in the dark theme">
  <img src="docs/brand/screen-new-session-light.png" width="49%" alt="A new session in the light theme">
</p>

## Install

Needs 64-bit Windows 10 or 11 and [Git for Windows](https://git-scm.com/download/win).

1. Click **Download for Windows** above.
2. Open the downloaded `EF-Harness-Setup.exe`. Windows may say **Windows protected your PC**, because the installer is not signed yet: click **More info**, then **Run anyway**.
3. The app installs and opens. There is an **EF Harness** icon on your desktop for next time.
4. Open **Settings**, choose **EF Harness**, and add your AI provider key.

There is nothing else to start or stop: opening the app starts everything it needs.

## Updates

The app checks this page's [releases](https://github.com/ayushgahtori/ef-harness/releases) when it opens and every ten minutes. A new version downloads in the background. If it is ready within two minutes of opening, the app restarts into it; otherwise it installs when you close the app. It never restarts while a build is running. In **Settings** you can check by hand or turn automatic updates off.

## What is in this repository

| Folder | What it is |
| --- | --- |
| `apps/`, `packages/` | EF Harness: the background service, the planner and the plugin |
| `opencode/` | The desktop app. Built with open source software, including OpenCode ([MIT licence](opencode/LICENSE)) |
| `scripts/packaging/` | What turns both into one Windows installer |

## Releasing a new version

Set `version` in `package.json`, commit, then push the tag:

```bash
git tag v0.1.1
git push origin v0.1.1
```

GitHub builds the installer and publishes the release. Installed apps pick it up on their own.

---

# Architecture

These documents are the design behind the app: research, architecture and a task plan live in one versioned knowledge database, AI workers build in isolated Git worktrees, and an independent verifier checks each piece before it is merged. The [roadmap](roadmap.md) says what is built in which order.

## The pattern in one paragraph

This is not a free-form “agents chatting with agents” system. A deterministic **kernel** (TypeScript, sole writer of a SQLite database) owns all state, budgets, permissions and Git branches. **Planners** (Manager and Senior models) propose decisions, architecture, plans and integrations as typed actions the kernel validates. **Workers** (Junior to Senior models, or another company's agent such as Codex or Claude Code) lease one task at a time with a self-contained brief and a narrow write scope. A **clean verifier** accepts work only from checks written before the code. Agents never trust each other's words; they exchange versioned artifacts.

## Reading order

1. [architecture.md](architecture.md): the whole design on a few pages.
2. [build-pipeline.md](build-pipeline.md): from complete information to a finished app, stage by stage.
3. [roadmap.md](roadmap.md): what is built in which order.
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
