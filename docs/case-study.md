# Case Study: EF Harness

## The problem

Most AI coding tools jump straight from a prompt to editing files. For non-technical owners — or multi-feature apps — that fails in predictable ways: requirements contradict each other, files drift outside scope, spending loops silently burn tokens, and "done" often means "it compiles" rather than "the button works in a browser."

## The architecture

EF Harness treats **planning and verification as the core product** and separates orchestration from model calls:

1. **Deterministic kernel (sole SQLite writer):** A TypeScript daemon (`apps/daemon`) owns project state, budgets, permissions, Git worktrees, leases, and restore points over a Windows named pipe. AI agents never mutate shared state directly; they emit typed proposals that the kernel validates.
2. **Pre-code planning & contradiction checks:** Before writing application code, EF runs a plain-language interview, writes versioned plan documents (`PRODUCT.md`, `ARCHITECTURE.md`, `DECISIONS.md`, `IMPLEMENTATION_TASKS.md`, `schema.sql`), runs deterministic structural consistency checks across all artifacts, and walks through user journeys to catch missing links or unbacked states.
3. **Isolated worktree execution:** Each task runs in its own Git worktree with an explicit file write scope and pre-written verification checks. Features only land onto the shared branch after passing checks, and dropped features can be cleanly removed without touching user database files.
4. **Desktop experience (`opencode/` + EF Center):** Built as a packaged Windows desktop app with a unified EF Center dashboard, interactive architecture canvas, Kanban task board, live **Octopus Reef** worker visualization, and embedded live app preview.

## Measured results (December 2026)

All measurements come from the repository's automated suites and recorded test runs ([final-report.md](handoff/final-report.md), [consistency-numbers.md](../tools/plan-score/consistency-numbers.md)):

| Area | Measured result |
| --- | --- |
| Plan contradiction detector | Caught **97 of 136** planted structural faults across test plans and **15 of 19** recorded faults from an earlier bakery plan, with **0** false alarms on clean reference plans. |
| Broken-app verifier | Caught **66 of 71 (93%)** deliberately broken apps and flagged **0 of 26** working apps. |
| End-to-end sample builds | Built a to-do app (twice, plus follow-up edits) and a bakery pickup shop from interview to browser-tested completion using a small test model with no manual code edits. |
| Windows desktop walk | Packaged NSIS installer (`EF-Harness-Setup.exe`) builds, installs silently, opens a project, connects an AI, interviews, plans, builds a working app, opens it in Preview, adds a task, exports it to the user's folder, and survives tray minimize/reopen on Windows. |
| Automated test coverage | **6,500+ fast**, **2,200+ system**, and **680+ Windows-specific** tests passing across Linux and GitHub's Windows runners. |

## Honest limits

- **No OS-level sandbox for AI-written code yet:** App builds run with the local Windows user's permissions (with an explicit opt-in prompt before starting).
- **No paid provider end-to-end bill recorded yet:** Sample builds ran through a small model test harness; real provider latency and billing still require a live paid run.
- **Unsigned preview installer:** Code signing is wired in `scripts/packaging/` but awaits a release certificate.
