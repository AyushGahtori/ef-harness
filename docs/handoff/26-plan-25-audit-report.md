# Plan 25 audit: cost first, code quality second

Audited 2026-12-11 on local `main` (uncommitted tree). Read-only: no code changed, no tests or `tsc` run, no model calls.
Method: read the cited diffs and the new files end to end (`planning-repair.ts`, `architecture-contracts.ts`, `planner-live.ts`,
the orchestrator repair block, the checkpoint store, the leaf-group code, the validators, the effort/holiday changes) and traced
the paths the cost claims depend on. Weighting as requested: about 70% cost, 30% everything else.
**Task-author effort stays `high` (owner decision). Nothing below proposes changing it.**

---

## 0. Verdict

- **Direction is right.** Patching the plan instead of deleting and re-planning features is the correct fix for the ~$2 of
  passes 2 and 3, and the pass-1 prevention work (required route files, derived contracts, LEAFGROUP expansion, abort signal)
  targets the real root causes in the plan.
- **The cost claim is not yet proven, and it is not reachable as written.** Nothing was run against a real model; every test uses
  fake hooks. And with task-author effort kept at `high`, the biggest single lever (about $0.6-0.7) is off the table, so Plan 25's
  own target (clean plan <= $1.2, repair <= $0.2) is unlikely. Estimate from doc 19's numbers: pass 1 about $1.5-1.7
  (features $0.38, oracle $0.07, task writer $1.16) + repair <= $0.2 = **about $1.7-2.0 versus $4.31 (roughly -55%)**.
- **The weakest part is the one that spends money.** The new R1/R2 repair calls (task patch, feature patch) skip every guard the
  normal planner path has. They are also the only part with no real test (tests stub the hooks).
- **Structure:** one presumptive blocker (`pipeline-orchestrator-execute.ts` crosses 1k lines), a dead "older build" hedging layer,
  and several places where a rule was bolted on instead of modelled.

Severity key: **H** fix before the next live run, **M** fix soon, **L** cleanup.

---

## Part A. Cost (70%)

### A1 (H) R2 and R1 repair calls bypass validation and have no instructions
`apps/daemon/src/pipeline/pipeline-orchestrator-execute.ts` ~737-815 (`patchTask`, `patchFeature`).

- Both call `adapterForRole(...).completeJson` directly with the whole user message set to `JSON.stringify({...})`. No stage guide,
  no schema, no patch-format instruction. The patch format (`addTasks/changeTasks/removeTaskIds/reasons`) is only described in
  `feature-planner-rules.ts`, which feeds the feature planner's normal design prompt, not this call.
- R1 sends `{ gap, packet: task, detail: task }`: the same `PlannedTask` twice, not the task-author packet and detail Plan 25 §2.2
  specified. It never goes through `authorOne`, so the LEAFGROUP/code-body/foreign-decision validators and the 2-repair loop do not apply.
- R2's result goes to `applyFeatureRepairPatch` -> `applyPatchedOutput`, and **any response that carries `schema` is returned as a full
  replacement, verbatim** (`planning-stage-support.ts`, "full replacement ... accepted as is"). That skips the
  `removableTaskIds` guard Plan 25 §2 required. The patched plan is then saved to `completedFeatures` and the checkpoint with no
  `validateFeaturePlan` run, and raw model task objects (planner schema is snake_case) are spread into camelCase `PlannedTask`s.
- Cost effect: a malformed answer costs a full-plan `high` call and changes nothing (`plannerCalls: 1, authorCalls: 0`). The
  next pass sends the same prompt again. The loop tolerates one non-improving pass before stopping, so a bad prompt is paid for up to 3 times per feature.
- **Fix:** route R2 through the same guarded path as first designs (`guardFeatureModel` / session repair, with the patch schema guide),
  validate the patched plan with `validateFeaturePlan` before `noteDevFeature`, reject a response that carries `schema`. Route R1 through
  `authorOne` with the real packet. Memoise "same gaps + same plan hash as last pass" so an identical call is never repeated.

### A2 (H) A patched feature keeps stale worker briefs, seal receipt and hidden checks
`planning-repair.ts` `replacePlan` (`{ ...current, featurePlan: plan }`) and `planning-stage-run.ts:447-457`, `:965`.
On recheck the stage takes the cached branch and returns `cached.workerBriefs`, `cached.sealReceipt`, and rehydrates
`cached.hiddenChecks`, all computed for the OLD plan. Tasks added by R0 adapters or R2 have no brief, so `workerBrief: workerBriefsByTask.get(task.id) ?? null`
is `null`; changed tasks carry the old brief (old `must` list, old write scope). Hidden checks for new behaviour are never authored.
`cachedFeatureStillMatches` returns true for any non-empty id, so nothing detects the drift.
Not executed, but the read is unambiguous. This silently degrades the build step the cheaper plan is meant to feed.
**Fix:** after a patch, recompute briefs for changed/added task ids (`session.authorizeWorker`) and store them with the plan, or
mark the feature "patched" so the cached branch rebuilds briefs only.

### A3 (M) Spend cap baseline and granularity
`pipeline-orchestrator-execute.ts` (`spendAtStart`, `firstPassMicroUsd`), `planning-repair.ts` (`repairPlanning` pass-start check).
- The baseline is the spend delta of the first `guardPlanning()` **in this `executePipeline` call**. On Retry or resume the features are
  cached, so the baseline is about $0 and the cap (50% of that) blocks pass 2 after any repair spend. Retry is exactly when repair runs.
- The cap is checked once per pass. One pass can fire one serial `high` full-plan call per offending feature (7 on Swipe Shop) before it is looked at again.
- **Fix:** an absolute floor (for example `max(0.5 x first pass, $0.10)`) or the stored first-pass total from the ledger; check before each R1/R2 call; run independent features' R2 calls in parallel (they are serial `for ... await` today).
  (`gateway.spentMicroUsd()` itself is the active project's ledger total, so cross-project contamination is not a concern; I checked.)

### A4 (M) Stop rule is looser than the plan
Plan 25 §2 breaks on the first non-shrinking pass; `repairPlanning` allows one stagnant pass and stops on the second
(`stagnant` flag). That is one extra round of R2 calls. Test `planning-repair.test.ts` pins "two passes", so tests and plan disagree. Decide one; with A1's memo the second pass becomes free, which is the better fix.

### A5 (M) R0 can trigger avoidable high-effort task-author calls
- Each adapter task is a new task, so it is authored by the model at effort `high` (about $0.016 each per doc 19). A one-file thin adapter is
  the case where a deterministic detail is adequate, and `routeAdapterTask` already knows everything needed (route, file, producer).
  (Correction after the fix pass: the author packet's `upstream` list already carries the producer's exports through `dependsOn`, so the adapter does not need `consumes`.) Not changed; a deterministic adapter detail is still an option.
- `addRealDependencies` adds an edge to a consumer's `dependsOn`; both tasks' packets change (`upstream`/`downstream`), so the author hash
  misses for two tasks per edge. G4 is non-blocking, yet R0 fixes it on every pass. **Verify** whether the stage already adds these edges
  before authoring (then this is a no-op); if not, apply edge repairs before authoring, or only when a blocking gap is open.

### A6 (M) The effort knob is dead plumbing as shipped
`model-gateway.ts` `TASK_AUTHOR_PLANNING_EFFORT = "high"`, `defaultEffortForRole(role, taskKind)`.
Behaviour is identical to before: `patch_repair` already got the policy's `low` through `policyEffort` (`model-gateway.ts` ~1259-1262),
and planning writes were already `high`. The change adds an export, a second parameter, and a test that pins `"high"`, for a decision that
was declined. Keep the owner's `high`, but either delete this or make it a real switch (an env var or setting) so the A/B can run without editing source.
Left unaddressed from doc 19 (all zero-quality-risk, small): oracle-author effort `max` -> `low` (about $0.05-0.07 per run),
discovery critic `max` x5 (about $0.02), research prompt cache (4.7% hit, under $0.01).

### A7 (M) No measurement
Plan 25 §9 acceptance needs a real Swipe Shop rerun; none exists. New validators (`route_file_missing`, `check_expected_prose`, `code_body`,
foreign decisions, and a "every task needs a runnable check" rule) will each add in-call repair rounds (about $0.004-0.007 each at `low`).
Probably net positive against $2 of repairs, but unmeasured. For the next run log per-feature `repairs`, `modelCalls`, and R0/R1/R2 counts, and compare against doc 19's baseline table.

### A8 (L) F2 skip, abort signal, holiday list
- `startAuthorTaskDetails` / `startAuthorTaskDetailsForStage` is correct in effect (a templated feature or an unreadable key skips the whole $0.6-1.0 wave).
  But the "retry once" is an immediate retry with no delay, `self.modelGateway as { probeSavedProviderKey?... }` is a cast for a method that now exists on the class,
  two exported functions exist where one plus a test seam would do, and the new JSDoc was inserted *between* `mustRethrow`'s doc comment and `mustRethrow`, orphaning it.
- Abort signal (`author.ts`, `planning-feature-model.ts`): correct. `withSignal` still carries a comment hedging "whether this build's type already lists it"; it does, so pass `signal` directly.
- Holiday list: correct by construction (peak windows are UTC 01-10, which is Beijing 09-18, so the UTC date equals the Beijing date there).
  The 2026 dates match what I know; **the 2027 dates and both source URLs I could not verify**, spot-check them. It only changes an estimate ($0 real saving).
  Makeup-workday Saturdays stay off-peak because the weekend test runs first (pre-existing). The `YYYY-MM-DD` formatting is written twice and 40 lines of date data sit in a policy file: extract `utcDateKey` and move the data to its own module.
- Discovery double-instruction fix (`model-gateway.ts` ~878): saves real tokens, but is implemented by sniffing `parts.stable.startsWith("<instruction>")`. Prefer an explicit flag from the envelope builder.

---

## Part B. Everything else (30%)

### B1 (blocker by the rubric) `pipeline-orchestrator-execute.ts` crosses 1,000 lines (875 -> 1,030)
`executePipeline` now holds about 135 lines of inline hook closures (recheck, patchTask, patchFeature, spend, emit). Extract a `buildRepairHooks(...)`
module; that also makes A1 testable. In the same function `repairGaps.map(...)` is copy-pasted three times (snapshot, event, return value),
`joinRepairLabels` was inserted between `stageLimitHooks` and its JSDoc (orphaning the doc), and `planRepair` is a mutable object whose
`requireLeafRequirements` and `finalGateRepair` are now always `false` (see B3).

### B2 (M) The "older build" hedging layer is dead and can fail silently
`planner-live.ts` uses `import * as planner` + `Reflect.get(planner, "routeMatches")` and throws `PlannerSymbolMissingError`; four call sites catch it
(`architecture-stage.ts`, `planning-repair.ts` x2, `planning-stage-support.ts`). The planner barrel now exports `routeMatches`, `isNextjs`, `nextRouteFile`.
Worst case: in `architecture-stage.ts` a missing symbol logs and **skips contract completion**, the very pre-pass-1 fix. Replace with direct imports and delete the file and the catches.
Same pattern: `ArchitectureContext & { requiredRouteFiles }` casts and the stale comment "once the planner export lands" (the field exists, `types.ts:135`);
`RequiredRouteFile` is declared three times (planner types, `planning-stage-support.ts`, `feature-plan-guard.ts`) with a hand-written type guard.

### B3 (M) G5 now hard-stops planning
`planRepair.finalGateRepair` is always `false`, so `softFinal` in `planning-stage-run.ts:735` is false and G5 leftovers count as blocking
forever. Before, the last attempt turned them into warnings and the plan went on. Now a G5 leftover costs up to 3 rechecks and then
stops with `plan_incomplete` until the owner clicks Accept. Plan 25 §9 does say "Accept with warnings (G4 and G5 only)", so this may be intended; if so the `softFinal` branch is dead code,
and if not, G5 should be non-blocking. Needs an owner decision.

### B4 (M) Duplicate mechanisms and thin shims
- Derived contracts are produced twice: in the architecture stage (`withDerivedContracts`) and again in `applyDeterministicRepairs`. Do it once (architecture stage, plus a migration for architectures saved before this change).
- `acceptAllowed` and `warningsAcceptable` encode the same rule; `MAX_GATE_REPAIR_ATTEMPTS` is an alias kept for a bounds test; `planning-repair.ts` re-exports a constant it imports.
- `planning-repair.ts` (652 lines) mixes classification, deterministic repair, route adapters, the loop and contract conversion. Split classification+adapters from the loop.

### B5 (M) Process-global leaf-group map
`requirement-groups.ts` keeps `groupsById` at module level, with `groupMapFrom(undefined)` falling back to it. The daemon hosts several projects in one
process, and group ids (`LEAFGROUP-007`) and feature ids (`F-Auth`) repeat across projects. The summary says plans are now stamped and the global is not needed, but the fallback and the
`remember/clear/snapshot` functions remain. Make the explicit map a required argument and delete the global.

### B6 (M) Checkpoint split (`checkpoint-store.ts`, 704 lines)
- The debounce timer callback calls `writeDirtyFeatures` with no `try/catch`. A failed rename (common on Windows with antivirus) becomes an uncaught exception in a timer and can take the daemon down.
- Flush-on-exit uses `process.on("beforeExit")`, which does not fire on `process.exit()`, a crash or a kill. Up to 1 s of finished feature plans (about $0.04 each at `max`) can be lost, against the stated goal of losing no paid work. Confirm the shutdown path at `daemon-server.ts:1059` is awaited before exit.
- (Retracted after the fix pass: the old `redactCheckpoint` only redacted `lastError` and the architecture draft, never feature bodies.)
- Module-level `liveCheckpoints` + timers + persistence in one file: move the live cache and debouncer to their own module.

### B7 (M) Synthetic "visible check" papers over a gap
`attachExportVisibleCheck` / `recoverVisibleChecks` (`feature-plan-guard.ts`, `planning-feature-model.ts`) add a check `call <export> -> expected "ok"` to satisfy `missing_visible_check`. That is a fabricated test, which contradicts Plan 25 §5.4 (a real behaviour check) and can mislead a worker into returning `"ok"`. Fail visibly and send it to R1/R2 instead; if kept, mark it derived and hide it from worker-visible examples. Doc 22 item 5 asked for this safety net, so it was kept. It is ~80 lines of planner logic sitting in a daemon file.

### B8 (L) Rules hidden behind unrelated names/flags
- `assertRequiredRouteFiles` (`validate-plan.ts`) also throws `missing_visible_check` for every task, but only when the feature has route files. Pull it into its own named rule and decide whether it applies everywhere.
- `classifyFailure` routes by regex on message prose (`/has no task writing /`, `/consumes (\S+) from/`). Give `CompletenessFailure` a typed `kind`.
- `taskExportsName` matches by `slug.includes(normalized)` both ways, so a short export name matches almost any route and picks the wrong `dependsOn`.

### B9 (L) Requirement focusing can hide work
`focusRequirements` keeps the top 5 members of a leaf group and tells the model "Other requirements ... are owned by other tasks". The dropped members belong to this
task's own group, so no task owns them in the worker's view, while traceability still credits the task. Keep up to about 8, or list the rest as "also covered by this task".

### B10 (L) Size and hygiene
- `daemon-server.ts` is 3,952 lines (+416). Not newly crossing 1k, but the pure helpers (`planEventBatches`, catch-up cap, summary invalidation) belong in their own modules.
- The tree holds Plan 23/24 work (`global-broker-db` +301, `dpapi-store`, `ef.mjs` +222, supervisor) next to Plan 25: 96 files, +4,017/-510, all uncommitted on `main`. Plan 25 cannot be isolated or reverted. Split into commits per plan before more work.
- `P/harnessd-spawn.lock` is tracked and modified; untrack it.

### Not reviewed in depth
UI view-model, IPC batch splitting, `projects.summary` cache beyond the invalidation path, m1 heal, the 20 s peer wait. Skimmed only; no defects seen, no assurance given.

---

## Suggested order for the fix pass
1. A1 + A2 (route R1/R2 through the guarded path, validate, rebuild briefs) with B1 (extract hooks) so they are testable.
2. A3/A4 (spend baseline, per-call check, memoise identical calls) and A5 (deterministic adapter detail, `consumes`).
3. B2 (delete the hedging layer), B7 (no synthetic checks), B6 (timer try/catch, redaction, real exit flush).
4. B3 owner decision, B4/B5 cleanups, then B8-B10.
5. One real Swipe Shop run with per-feature call counts logged (A7); only then decide on the effort A/B.

---

## Fix pass, 2026-12-11 (what was done and what was not)

Done: A1 (R1/R2 send the patch instruction, whole-plan replies are rejected, patches are validated and saved only when valid, an identical call is never sent twice),
A2 (briefs of changed tasks are dropped instead of left stale), A3 (spend floor of $0.10, per-call cap check), B1 (hooks moved to `planning-repair-hooks.ts`; orchestrator back under 1,000 lines; payload copies collapsed),
B2 (`planner-live.ts` and all four catches deleted), A8 (orphaned JSDoc, casts, `withSignal`), B6 (timer try/catch, flush on `exit`), untracked `P/harnessd-spawn.lock`.
Also found while fixing: R0 route-adapter tasks were not added to the integration slot's `dependsOn`, which the plan validator requires; fixed.
Not done: B3 (owner decision, behaviour unchanged), B5 (global leaf-group map; the daemon's worker-brief path reads it, so it needs threading through `FeaturePlanningSession`), B4 (contract derivation stays in both places because resumed architectures never re-run the stage), B9, A5 deterministic adapter detail.
