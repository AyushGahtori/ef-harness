# Fix wave 2026-12-10: rules every agent follows

Read this whole file before your first edit. Sources of the work:
- `docs/EF_HARNESS_BUG_REVIEW.md` (bug register BUG-001..BUG-050; each has Location, Root cause, Fix, How to verify)
- `docs/handoff/15-planning-quality-fix-plan.md` (background) and `docs/handoff/16-planning-10of10-build-spec.md` (WP1..WP17)

The bugs are already confirmed. Do NOT re-audit. Read only the code ranges you need (Grep first, then Read with offset/limit; never read a 3,000-line file whole).

## 1. Hard rules

1. Repo: `C:\Users\Ayush\Desktop\ef harness\ef-harness` (path has a space: always quote). Branch `main`. About 1,800 files are modified/uncommitted on purpose. A backup exists. **No git writes at all**: no add, commit, checkout, restore, reset, stash, clean.
2. **Five agents edit this same checkout at the same time.** Only edit files you own (section 3). If you need a change in someone else's file, do not make it: put a `NEEDS:` line in your report and the orchestrator routes it.
3. **Shared files** (`apps/daemon/src/bootstrap/daemon-server.ts`, `apps/daemon/src/models/model-gateway.ts`): Read the exact region right before every Edit, keep each Edit small and local, never use Write on them, never reformat, never move code. If an Edit fails because the file changed, re-Read and retry.
4. Never revert, "clean up", reformat or delete code you did not write in this task. Never run a formatter or `eslint --fix` on a folder.
5. Preserve line endings: some files are CRLF. Use the Edit tool; do not rewrite a file with a script.
6. Tests: put new tests in **new files** next to the package's existing tests. Run one file at a time from the package folder: `npx vitest run <file>`. If an existing test asserts the old buggy behaviour, update it and say so.
7. Typecheck only your package: `npx tsc --noEmit -p <package folder>`. Fix errors in files you own. Errors in files you do not own are other agents' work in progress: ignore them and list them in the report.
8. Do NOT: run the full test suite, run `pnpm build`/`pnpm install` (unless your batch says so), launch the app or harnessd, kill processes, write anything under `%LOCALAPPDATA%\EFHarness-dev` (copy out if you need data), make real model/API calls, print keys or vault contents.
9. No new dependencies unless your batch says so.
10. Never invent a field name. When a fix sketch in the review uses a name (`input.expectJson`, `build.status`, `featureFallback`…), grep for the real one first; the sketches are approximate.
11. Every fix ends with a test that would have failed before the fix. Fake clocks / fake models / stubs only.
12. Efficiency: no polling loops with short sleeps, no new long-lived processes, no work on the daemon event loop that blocks (no new `*Sync` child-process calls).

## 2. Event contracts (daemon → plugin). Producer and consumer build to exactly this.

### 2a. `pipeline.activity` (NEW) — "what the model is doing right now"
Emitted by the daemon pipeline through the same `self.emit([...])` path as `pipeline.stage`.
```ts
type PipelineActivityPayload = {
  projectId: string;
  workItemId?: string;
  stage: "spec_expansion" | "research" | "architecture" | "planning";
  kind: "step" | "file" | "feature" | "task" | "check";
  text: string;            // one plain-English line, <= 160 chars, no internal ids like "contract:" or "D-"
  status?: "started" | "done" | "failed";
  path?: string;           // project-relative file path, for kind "file"
  index?: number;          // 1-based, with total, e.g. task 12 of 70
  total?: number;
};
```
Broadcast only (never stored in the outbox), like the 5-second `pipeline.stage` "running" heartbeat in `daemon-server.ts` (`isHeartbeat`).
Examples of `text`: "Designing the system components", "Writing the overview section", "Drew the data-flow diagram", "Planning feature 3 of 12: Onboarding", "Writing task 12 of 70: Swipe deck API", "Checking the plan: every requirement has a task", "Wrote ARCHITECTURE.md".

### 2b. `pipeline.stage` architecture complete gets counts
`{ stage: "architecture", status: "complete", ...existing, revisionId?: string, nodeCount?: number, edgeCount?: number }`. Consumers must treat the three new fields as optional.

### 2c. `canvas.architecture.published` (NEW, stored)
`{ projectId: string, workItemId?: string, revisionId: string, nodeCount: number, edgeCount: number }`, emitted right after `publishArchitectureRevision`.

### 2d. `model.thinking.delta` keeps `outputDelta`
The daemon adds `structured: boolean` (true for JSON/schema calls). It must NOT stop sending `outputDelta`: `durable/thinking-checkpoint.ts` and `diagnostics/live-activity.ts` read it for resume. Hiding JSON is the plugin's job.

### 2e. Plan completeness gate (planner → daemon)
`packages/planner/src/graph-compiler/plan-completeness-gate.ts` exports
```ts
export interface PlanCompletenessFailure { rule: "G1"|"G2"|"G3"|"G4"|"G5"|"G6"; featureId: string; taskId?: string; message: string }
export function checkPlanCompleteness(input: PlanCompletenessInput): { passed: boolean; failures: PlanCompletenessFailure[] }
```
`PlanCompletenessInput` mirrors the real task/contract/feature types (agent D defines it and documents it in its report). Every failure names a feature id.

## 3. File ownership

| Agent | Owns |
|---|---|
| A launch | `apps/opencode-plugin/src/server/harnessd/**`, `apps/opencode-plugin/src/server/config.ts`, `packages/ipc/**`, `packages/governor/src/vault/**`, `apps/daemon/src/bootstrap/{paths,harnessd-main,process-lock}.ts`, `apps/daemon/package.json` + any daemon bundle script, `scripts/bin/ef.mjs`, `scripts/opencode-fork/patches.mjs`, the sync-spawn sites of BUG-007 (`pipeline/planning-master-plan.ts` spawnSync only, `brownfield/brownfield-gate-input.ts`, `execution/build-coordinator-final-audit.ts`), shared: `daemon-server.ts` (git diff spawnSync only) |
| B visibility | `apps/opencode-plugin/src/**` except `server/harnessd/**` and `server/config.ts`; shared: `model-gateway.ts` (the `structured` flag), `daemon-server.ts` (`context.fill` RPC, `connections.saveKey` try/catch, `swarm.events.since` byte cap) |
| C pipeline | `apps/daemon/src/pipeline/**` (except the planning-master-plan spawnSync line), `apps/daemon/src/models/prompt-layout.ts`, `models/prompt-serialize.ts`, `apps/daemon/src/resume/**`, `apps/daemon/src/project/**`, `apps/daemon/src/canvas/**`; shared: `daemon-server.ts` (`isHeartbeat` predicate only), `model-gateway.ts` (retry cap only) |
| D plan docs | `packages/planner/**` except `feature-plan/journey-script.ts` and the deterministic model; `scripts/plan-score.mjs`, `scripts/plan-render-loop.mjs` |
| E discovery+UI | `packages/discovery/**`, `apps/daemon/src/discovery/**`, `packages/db/**`, `packages/shared-contracts/**`, `apps/daemon/src/swarm/**`, `apps/renderer/**`, `packages/planner/src/feature-plan/journey-script.ts`, the planner deterministic model file; shared: `daemon-server.ts` (thread id plumbing only) |

## 4. Report format (end of every batch, <= 40 lines, then STOP and wait)
```
BATCH <id> REPORT
<item>: done | partial | blocked — files: ... — test: <file> <pass/fail line> — note
typecheck <package>: <clean | N errors in my files | errors only in others' files: list>
NEEDS: <owner> <file> <exact change>   (or "none")
RISKS: <anything the orchestrator must know>
```
Do not paste diffs or long logs.
