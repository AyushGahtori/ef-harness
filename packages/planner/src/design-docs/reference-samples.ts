/**
 * Style samples copied from the EF Harness repository's root design documents.
 *
 * They are kept here, not read from disk at runtime, because the packaged daemon does not ship the
 * repository docs. The document-author tests check that these samples still match the reference files
 * so the prompts do not quietly drift away from the documents they are meant to imitate.
 */
export const ARCHITECTURE_REFERENCE_SAMPLE = `# Coding harness architecture

A developer can describe a project for an hour and still leave an important choice unstated. The harness turns the conversation into decisions with evidence, asks about gaps that change the build, and gives each worker just the information it needs. The developer sees one chat and a readable architecture. Behind it, the harness tracks which rule, task, test and agent each change affects.

Start with the [README](README.md) for orientation and the [roadmap](roadmap.md) for build order. The end-to-end assembly line is in [build pipeline](build-pipeline.md).

**Design, not an implementation report.** This is the proposed contract for the first desktop version. It keeps automatic progression through discovery and planning, independent task batches and planner-led integration; the first build of a project waits for the developer's **Start build** on the plan preview. The review changed who may commit a decision, what counts as complete, and what qualifies as a verified feature. [End-to-end graph](harness-architecture.svg) · [Editable Mermaid](harness-architecture.mmd) · [Review decisions and failure scenarios](architecture-review-decisions.md)

## 1. One conversation, two ways to start

Minute zero has two steps. **Connect AI:** pay per token with API keys, use a plan the developer already pays for (Sign in with ChatGPT; or the developer's own Copilot, Cursor or Gemini CLI login, which our harness supervises without an AI of its own; Claude is used with an API key only), or run a local model. Plan work is budgeted in *allowance*, API work in dollars, under one reservation rule. **Pick a folder:** Git is required and bundled; an empty folder gets a repo, a dirty one gets a read-only snapshot, and the developer's checkout is never touched. The app is a window over a per-user background daemon, so closing the window never kills a build; every agent works in its own worktree. Where the machine has a sandbox tier that can enforce it (A, B or D), agent commands run with no direct internet; where it has none, the app says so and starts a build only after the developer allows it for that project.`;

export const FEATURE_REFERENCE_SAMPLE = `# Provider connections, budgets and plan allowance

How a developer connects AI models on first run and in Settings, how the harness pays for work, and how it paces parallel workers when the limit is a subscription allowance instead of dollars. Research and sources: [provider subscription research](research/provider-subscriptions.md). How the harness drives another company's agent (Codex, Claude Code, Copilot, Cursor): [agent runtime adapters](agent-runtime-adapters.md).

## Decisions in plain words

1. **Three ways to pay, one screen.** *Pay per token* (API keys), *use a plan I already pay for* (subscriptions), and *run on this computer* (local models). A project can mix them, for example juniors on a local model and seniors on a ChatGPT plan.
2. **Plans connect only through the provider's official route.** The harness never copies tokens out of another app's files, never pretends to be another client and never asks for a password. If a provider forbids third-party use of its consumer plan, the harness says so and offers that provider's API key instead.
3. **A plan is not an API key.** “Sign in with ChatGPT” spends the user's ChatGPT plan allowance (Plus/Pro), not per-token API prices. OAuth flows that *mint an API key* (OpenRouter's “Continue with OpenRouter”) are pay-per-token. The UI labels each connection with what it spends.
4. **Two currencies, one reservation rule.** API work reserves dollars. Plan work reserves *allowance*: a share of the plan's usage window that the user lets the harness spend. Both use the same atomic reservation in [coordinator-and-recovery.md](coordinator-and-recovery.md).
5. **No silent paid fallback.** When a plan runs out, work pauses and saves itself. It moves to a paid connection only if the user turned that on in advance, with a dollar cap.
6. **Two shapes of plan route.** OpenAI's plan gives us a *model* (we run our own worker loop). Copilot, Cursor and Gemini CLI plans only work inside *their own agent*, so our harness supervises that agent ([agent runtime adapters](agent-runtime-adapters.md)). Anthropic has no plan route: Claude is used with an API key, in our loop or in Claude Code. The user doesn't need to know which shape is used; the tile says what it spends.

## Why plans matter: $20 of plan is not $20 of API

The concern is real and the numbers support it. Providers publish no token quota for plans, but independent measurements of full Codex use put a $20 ChatGPT Plus plan at roughly **$210–285 of API-equivalent usage a month (about 11–14×)**, and Claude Pro estimates are higher still. One developer priced 30 days of real Codex use on a $100 plan at $745 of API rates. These are workload-dependent estimates, not guarantees ([research](research/provider-subscriptions.md#plan-value-versus-api-prices)).

## Edge cases

| Situation | Behavior |
|---|---|
| Refresh fails mid-task, or the user disconnects the app in ChatGPT settings | The provider does not notify the app; the next call fails. Hold tasks on that connection at their boundary, show **Reconnect ChatGPT**, keep other connections running. |
| Plan downgraded (Pro → Plus) | The five-hour window now applies. Reset calibration and lower concurrency. |
| Provider outage | Mark the connection degraded. Re-route only to connections allowed for that tier and spend type. |

## What to test

- Connect each route on a clean Windows machine. Time to first successful test turn.
- Exhaust a plan mid-task: every attempt checkpoints, nothing moves to a paid connection without the pre-authorization, and resume after reset completes the task.

[Diagram](onboarding-providers-and-runtimes.svg) · [Editable Mermaid](onboarding-providers-and-runtimes.mmd) · [Agent runtime adapters](agent-runtime-adapters.md) · [Coordinator and recovery](coordinator-and-recovery.md) · [Research](research/provider-subscriptions.md)`;

export const PLAN_REFERENCE_SAMPLE = `# Roadmap: building the harness in de-risked stages

The vision stays whole: interview, research, architecture, parallel workers, verification, cockpit and office. The build order puts the riskiest, most central mechanism first and proves it before anything is stacked on top. Each milestone has an exit check measured on frozen benchmarks ([meta-lab](meta-lab.md)).

| Milestone | What gets built | Exit check |
|---|---|---|
| **M0 · Kernel skeleton** | Daemon with SQLite coordinator ([database design](database-design.md), [schema](schema/state.sql), [protocol](kernel-schema-and-protocol.md)), ledger with reservations, leases and epochs, outbox, telemetry, window protocol, content-addressed store; fake model adapter; deterministic simulation test harness | 10,000 simulated runs with injected crashes at every transaction boundary: zero lost or duplicated work, zero double-spent budget |
| **M1 · One task, end to end** | Brief → one worker in a sandboxed worktree with a test environment → static completeness gate → clean verifier → accepted commit on a harness branch → diff shown in a minimal window | 20 hand-written leaf tasks from the kitchen app: ≥ 85% accepted, zero sandbox escapes, zero accepted stubs |

**Rule:** a milestone's features ship only after its exit check passes. The first user-visible release is M3 (or M4 for plan users).`;
