# EF Harness — Wave Execution Plan (planner-owned)

Inputs: `VISION-TO-PRODUCT-PLAN.md` (P0–P4 audit), `docs/plans/REEF-SWARM-SPEC.md` (Vision §8),
and the Windows Tier C sandbox "empty folder" bug (below).

Rules: each wave's agents own **disjoint files**. Nobody edits outside their owned scope. No commits by agents;
the planner reviews each report and the diff before the next wave starts.

## Brief format (owner rule, 2026-12-07)
Every brief has: **Context** (why, where, how it connects) · **MUST DO** (numbered, testable acceptance criteria per
feature — what the feature HAS to do) · **Edge cases** · **Owned scope** · **Report format** (what/how, challenges +
how overcome, exact test commands + results, each MUST item marked DONE/NOT DONE with evidence).
The planner judges from the report against the MUST list and sends the agent back to fix gaps itself.

## Agent ground rules (every brief includes these)
- Repo: `C:\Users\Ayush\Desktop\ef harness\ef-harness` (pnpm 10 monorepo, Node 24, TypeScript, Windows).
- Read `CONTRIBUTING_AGENTS.md` first. Standing rule: **no fake connections**. Test doubles only where the real thing
  can't exist in CI, they must speak the real protocol and be named as doubles.
- Imports only to a strictly lower layer, only through each package's `src/index.ts` barrel.
- Use the codebase-memory MCP graph (project `C-Users-Ayush-Desktop-ef-harness-ef-harness`) before grepping:
  load tools with ToolSearch `select:mcp__codebase-memory-mcp__search_graph,mcp__codebase-memory-mcp__trace_path,mcp__codebase-memory-mcp__get_code_snippet,mcp__codebase-memory-mcp__search_code`.
- Invoke the `senior-backend` skill (Skill tool) once at the start and apply its practices: validate inputs,
  explicit error types, idempotency, tests for every branch.
- Think through **every edge case** before coding and list them in the report.
- Verify with the package's own `pnpm --filter <pkg> typecheck|test` (or `pnpm exec tsc -b <pkg>`), not repo-wide installs.
- Don't commit, push, or switch branches. Don't run `pnpm install` unless the brief says so.
- Final message = report: files changed, design, edge cases (handled / not), exact commands run with pass/fail
  counts, and known gaps. Never claim a test passed that you didn't run.

## Waves

| Wave | Agent | Scope | Status |
|---|---|---|---|
| 1 | sandbox-fix | Tier C "prepare empty, then fill" fix across sandbox + all callers | pending |
| 1 | plugin-shell | P0.3 cached paint + Retry; P1.1 model gate + budget park | ACCEPTED after 1 fix round (recheck harnessd session.hello + many-projects switch timeouts in isolation at Wave 5) |
| 1 | swarm-contract | Reef phase 0: SwarmEvent contract, daemon emitter, swarm_events table, IPC relay, simulator double | pending |
| 1 | launcher | `ef` CLI shim + `pnpm fused:start`; F11 tray/close-to-tray patch template in fork kit | pending |
| 1 | fork-bootstrap | P0.1 (owner approved installs 2026-12-07): Bun, clone OpenCode v2.4.5 into sibling `ef-harness-app`, stock desktop launch, F1–F11 → real file map | ACCEPTED (v2.4.5 @891bb1ba, branch ef/main, Bun 1.4.5; notes in ef-harness-app/EF-BOOTSTRAP-NOTES.md) |
| 1 | launcher | `ef` + fused:start + F11 | ACCEPTED after 1 fix round |
| 1b | launcher (cont.) | P0.2: retarget F1–F11 onto real v2.4.5 files, apply to clone, branded dev window, ef-cli.exe, real `ef` dev launch | running |
| 2 | plugin-flows | P1.2 xray/combination panels, Accept-all/Autopilot/Stage UI, 5-prompt starter, brownfield auto X-Ray; P1.4 badges, welcome-back Resume, /undo /fix-myself /ship | running |
| 2 | planner-fixes | Pre-existing failures: master-plan md heading/"Wave 1 Compiled Tasks" (render-master-plan-md.ts), consistency gate orphan_requirements → reopen_discovery blocking plan_preview, role-model settings zod unrecognized_keys | running |
| 2 | swarm-panel | Reef phase 1: store/reducer/selectors/mood engine + Swarm panel (Overview, Board, Members) | running |
| 2 | sandbox-fix (cont.) | P3.2.1 sandbox tier auto-detection in harnessd startup | pending |
| 3 | reef-stage | Reef phases 2–4: Pixi stage, Head, bottle, benches, workers, bubbles, hand-off, director | pending |
| 3 | plugin-bridges | P1.3 Canvas/Preview → chat target bridge; dictation in composer | pending |
| 4 | swarm-panel (cont.) | Reef phases 5–6: Graph (Hive/Mentions), Replay scrubber, Context tab + budget | pending |
| 4 | reef-mount | Reef phase 7 + P2.4: polish, a11y, mount Reef+Swarm+Office/Board switcher in plugin (`/reef`) | pending |
| 5 | (needs owner approval) | P0.1/P0.2/P0.4 Bun + OpenCode fork clone/patch/live smoke; P3.1 ef-cli conformance; P3.3 E2E; P4 installer/signing | blocked on approval |

## Status 2026-12-08
Waves 1–4 ACCEPTED (sandbox-fix, fork-fixes F1–F18, plugin-shell, plugin-flows, plugin-bridges, planner-fixes,
swarm-contract, swarm-panel incl. Graph/Replay/Context, reef-stage, reef-mount, harnessd named-pipe fix, tier auto-detect).
agy offload dropped by owner 2026-12-08.
Open for Wave 5: P0.4 live smoke, P3.1 ef-cli conformance, P3.2 sandbox + 16 GB drill, P3.3 E2E x3, P4 installer/signing
(owner cert + approval). Also: acp policy.ts 2 ms single-decision throw under load; Reef fps on real GPU;
no Tier A/B/D is a prerequisite: each agent builds in its own worktree (docs/plans/WORKTREE-ISOLATION-PLAN.md), with the Tier C low-integrity guard when available and no hold; Tier B/D/A are optional hardening.

## Queued follow-ups (planner)
- fork: sidebar project-row slot — DONE: already patch F14; plugin badges moved to sidebar.project with session.location.menu fallback (2026-12-08).
- swarm: real native-builder ordering integration test (context.request/deliver before first worker.action) once removeSlot EPERM (sandbox item G) is fixed.
- swarm-contract ACCEPTED (round 2). plugin-flows items 1-5, 8, 9a ACCEPTED; round 2 running (brownfield read-only, /fix-myself, /ship, change card, gates, edge tests, cancel, undo-together).
