---
task_id: "Task-270"
branch: "task/270-brownfield-b1-connect"
base_commit: "9320954a1359c7370acaa8e77d90ff8059094be2"
owned_paths:
  - "packages/db/src/migrations/**"
  - "packages/db/tests/migrations/**"
  - "packages/db/tests/state-db/project-state-db.test.ts"
  - "packages/brownfield/**"
  - "apps/daemon/src/brownfield/**"
  - "apps/daemon/src/bootstrap/m5-wiring.ts"
  - "apps/daemon/tests/brownfield/**"
status: "ready_for_review"
commit_only_never_merged: true
---

# Task 270 handoff (Brownfield B1, work in progress)

Branch is based on the local, not-yet-pushed B0 commit 9320954 (task/210-brownfield-b0-repo-profile).

## Exports Provided

- `apps/daemon/src/brownfield/brownfield-service.ts`: `BrownfieldService` (run, selectFocus, focusPort, estimateL2, runL2, readAssets, readConventions) and the `brownfield.*` meta keys.
- `apps/daemon/src/brownfield/brownfield-service-host.ts`: `BrownfieldServiceHost` (background start per project).
- `apps/daemon/src/brownfield/baseline-debt.ts`, `baseline-test-health.ts`, `workspace-git.ts`.
- `@ef-harness/brownfield`: `l1Codemap.CodeIndexCodeMap`, `requestTerms`; `CodeIndexDatabase` gained cloneCommit/removeCommitFile/pruneCommitsExcept/hasCommit/latestCommit/search helpers; `opening.FocusPathsPort` (the regex `inferFocusPaths` is gone).
- `@ef-harness/db`: state migration v5 (`baseline_debt`), and `NameRegistryService` now advances `meta.last_rev` (a registry publish followed by a graph commit used to fail on `change_sets.rev`).

## Shared Wiring Needs (Root / Index Barrels)

`daemon-server.ts` starts the host after `maybeRunBrownfieldOnOpen` at both call sites (open and create) and waits up to 5 seconds for it at shutdown.

## Dependency Intents (New Packages Requested)

None.

## Contract Change Requests

None.

## Exact Verification Commands & Results

See the PR description.

## Known Limitations / Follow-Ups (for B2)

- Test health is skipped for repos that declare dependencies, because an isolated baseline checkout has no `node_modules`. B2 needs a dependency provisioning step (install or link) before `dependenciesProvisioned` can be turned on.
- Baseline debt is scanned once per baseline commit (not per HEAD): later commits are the harness's own work. Gates (B2) should read `baseline_debt` to tell old debt from new.
- L2 cards are priced on open but never run automatically; `runL2` is called by the opening flow once a request exists. The opening controller is not yet instantiated by the daemon (B3).
- Migration v5 may collide with the harnessd durable-projects thread; renumber on merge.

## B2 (baseline-aware gates) — added in the follow-up PR

- Migration numbers are final: durable-turns 4, component-kind 5, baseline-debt 6 (the "v5" note above is out of date).
- `@ef-harness/completeness-gate`: `BaselineDebtPort`, `baselineDebtFingerprint`, `scanBaselineDebtFindings`. `LeafAuditInput.baselineDebt` makes the gate judge only changed hunks plus new fingerprints; known debt lands in `report.legacyFindings` and `receipt.legacyDebtCount`. Without the port nothing changes (greenfield).
- `BASELINE_DEBT_SCAN_VERSION = 2`: the baseline scan uses the gate's own rules, so fingerprints match a later diff audit. Older rows are superseded on the next open.
- `@ef-harness/integrator`: `FinalAuditBaseline` for `bindCompletenessGateStaticAudit`; legacy debt becomes advisory findings and `LayerAReport.legacyDebt`, and the landing summary says it was left alone.
- `apps/daemon/src/brownfield/brownfield-gate-input.ts`: `brownfieldGateInput(runtime)` (null for greenfield) and `brownfieldLeafAuditFields`. Used at the task, verify and merge leaf audits and the final audit.
- `@ef-harness/verifier`: `AcceptanceCheck.checkRole` (`delta` | `preservation`), `validateModificationTaskChecks` (≥1 delta check per modification task). Nothing authors `checkRole` yet: the planner and oracle author must set it (B4).
- Still open: test health needs dependency provisioning; `ownsBaselineDebtPaths` is accepted by the gate but no task type sets it yet (cleanup tasks, B4).
