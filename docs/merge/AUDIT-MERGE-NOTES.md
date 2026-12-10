# Audit merge notes (Phase A)

Source: `bugfix/audit-merged` (c056ed9), fetched as `refs/remotes/local/audit-merged`.
Base for both sides: `2cb1953`. Work tree: `main` (2cb1953) plus uncommitted work.

Audit-merged changes 142 files. 83 of them also have uncommitted work-tree changes ("overlap").
59 audit files have no work-tree change and apply cleanly. Of the 83 overlap paths, 7 test files were
renamed in the work tree (`*.test.ts` to `*.system.test.ts`), so the audit's edit must follow the rename.

Method, and its limit: decisions below come from the audit commit subjects, the audit row files in
`C:\Users\Ayush\Downloads\bugs-row-*.md`, per-file hunk-function contexts, and signature greps on both
sides. They are a plan, not a verified merge. Each overlap file is re-checked in Phase B when the conflict
is resolved, and the audit's own test for that row must pass.

Decision keys:
- **WORK**: the work tree supersedes the audit change. Keep the work tree; re-check the audit's row test.
- **AUDIT**: the work tree does not fix this bug. Take the audit hunk.
- **BOTH**: different parts of the file. Keep the work tree's changes and add the audit hunks by hand.
- **VERIFY**: the work tree looks like it covers the bug, but the evidence is weak. Confirm with the test.

Audit row key: row01 sandbox prepare-then-fill; row02 worktree per agent; row03 dependency pool;
row04 checkout speed; row05 service pipe; row06 OpenCode adapter; row07 permission checks;
row08 exit-handler leak; row09 plugin features; row10 planner fixes; row13 fork patches; row15 installer.

## 1. Overlapping files (53 product or docs, 30 test)

| # | File | Audit change (commit, row) | Work tree change | Same bug? | Plan |
|---|---|---|---|---|---|
| 1 | apps/daemon/src/bootstrap/daemon-server.ts | 8ab23db row05: per-user pipe with ACL, computed build stamp, lock | +470/-32, unrelated feature wiring; pipe ACL absent | No, work lacks row05 | BOTH: take audit pipe/ACL/stamp, keep work |
| 2 | apps/daemon/src/bootstrap/paths.ts | 8ab23db row05: sanitizeUser, profileFromLocalAppData, buildStamp | +11/-3 on defaultProfileDir/pipe | Partial | AUDIT for new helpers; keep work's default-path tweak if it does not conflict |
| 3 | apps/daemon/src/execution/build-coordinator-final-audit.ts | 6d3cc8e row04 (1-line) | +1/-1 same function | Unclear | WORK; re-check the audit's one-line change applies |
| 4 | apps/daemon/src/execution/build-coordinator-loop.ts | 6d3cc8e row04: warm-slot reuse | +73/-8, scheduler and phase0 rewrite; warm|reuse count 20 vs HEAD 5 | Work has its own reuse | WORK, VERIFY with worktree-pool-cap.test.ts |
| 5 | apps/daemon/src/execution/build-coordinator-merge.ts | 6d3cc8e row04 (1-line) | +4/-5 | Unclear | WORK; re-check one-line audit change |
| 6 | apps/daemon/src/execution/build-coordinator-task.ts | 8996aba row02 test accept after executor; 6d3cc8e row04 reuse | +68/-3, native-worker path replaces executor | Work replaces the executor | WORK; VERIFY row04 reuse |
| 7 | apps/daemon/src/execution/build-coordinator-verify.ts | 6d3cc8e row04 +35/-4 | +2/-7, no slot logic (count unchanged) | No, work does not reuse slots | AUDIT, keep work's createCheckSandboxImpl |
| 8 | apps/daemon/src/execution/build-coordinator.ts | 3fd9aa9 row02 drop Docker, cap warm slots; 8996aba | +46/-4; worktreeSlotCap count unchanged | Row02 #2 superseded by worktree isolation | WORK; VERIFY slot cap still bounds warm admission |
| 9 | apps/daemon/src/execution/host-sandbox.ts | 3e3639d row01 #5/#6 (grant empty slot, no fake tier); 3fd9aa9 row02 drop Tier D preference | +32/-32: rewritten to WorktreeIsolationSelector and enforcingVerdictOf; no Tier D preference, no hold branch | Yes, superseded | WORK. AUDIT only for hostEmptySlotAcl/grantEmptyWorktreeSlot if worktree-isolation needs the grant (VERIFY) |
| 10 | apps/daemon/src/execution/sweep-runner.ts | c056ed9 row01 globs; 3e3639d row01 #9-#11 (fail closed on changedPaths, parse renames, no fake static_audit/journey passes); 6d3cc8e row04 | +5/-3 (imports only) | No, work did not fix | AUDIT for changedPaths/landSweep; keep work's import (it changed EnforcingSandbox to IsolationResolver, adjust the audit call sites) |
| 11 | apps/daemon/tests/bootstrap/harnessd.test.ts | 8ab23db row05 test | +98/-348; rewritten, 518 to 268 lines | Work rewrote the test | WORK; port audit's pipe/stamp cases into the migrated file (Phase C) |
| 12 | apps/daemon/tests/execution/m6-investigations-sandbox.test.ts | c056ed9 row01 declared-glob test | +12/-20 | Unclear | WORK; re-add the glob assertion if missing |
| 13 | apps/daemon/tests/models/role-model-settings.test.ts | 4bb4eff row09: add test (42 lines) | UNTRACKED new file, same path. **ADD/ADD** | Same subject | BOTH: keep the work file and append the audit's cases; migrate in Phase C |
| 14 | apps/opencode-plugin/src/gui/index.tsx | 4bb4eff row09 (speak sentences, quote launch paths, abort) | +477/-24, new GUI wiring | Partial | WORK; VERIFY quoted launch path and command sentences |
| 15 | apps/opencode-plugin/src/gui/paths.ts | 8ab23db row05 (pipe path) | +26/-2 | Partial | BOTH |
| 16 | apps/opencode-plugin/src/gui/view-model.ts | 4bb4eff row09 (readOpenPanel validation) | +282/-17, rebuilt view model; readOpenPanel present | Yes, superseded | WORK; VERIFY readOpenPanel rejects unknown panels |
| 17 | apps/opencode-plugin/src/rpc.ts | 4bb4eff row09 #2-#3 (typed RPC, 8 panels) | +87/-4, typed EfRpcDefinition | Yes, superseded | WORK; VERIFY 8-panel catalog in slash commands |
| 18 | apps/opencode-plugin/src/server/brain-model.ts | 4bb4eff row09 #17 (latestInput drops user text) | +2/-0 | No | AUDIT |
| 19 | apps/opencode-plugin/src/server/commands.ts | 4bb4eff row09 #4, #16 (sentence passed through, /autopilot arguments) | +103/-6 | No | BOTH: take audit's sentence and argument parsing |
| 20 | apps/opencode-plugin/src/server/forms.ts | 4bb4eff row09 #5 (milestone marked done after delivery) | +164/-1 | No | BOTH: audit's +92/-72 rewrite is the delivery-order fix; hand-merge |
| 21 | apps/opencode-plugin/src/server/harnessd/client.ts | 4bb4eff row09 (+9/-1) | +1/-1 | No | AUDIT |
| 22 | apps/opencode-plugin/src/server/index.ts | 4bb4eff row09 #6-#7 (park version mismatch, no second daemon) | +198/-37 | Unclear | BOTH; VERIFY park and second-daemon checks live in harnessd/launch.ts (audit-only file) |
| 23 | apps/opencode-plugin/src/server/needs-you.ts | 4bb4eff row09 (+1/-2) | +9/-1 | Unclear | WORK; re-check |
| 24 | apps/opencode-plugin/src/server/rpc-handlers.ts | 4bb4eff row09 (+6/-2) | +145/-11 | Unclear | WORK; VERIFY |
| 25 | apps/opencode-plugin/src/server/turn.ts | 4bb4eff row09 #9 (cancel stops the turn) | +40/-1; abort count 1 to 3 | Yes, work adds abort | WORK; VERIFY cancel stops the turn with a test |
| 26 | apps/opencode-plugin/test/gui.test.ts | cd0d0cc row05 hashed pipe name; 4bb4eff row09 | +61/-19 | Partial | WORK; port the hashed-pipe and quoted-path assertions (Phase C) |
| 27 | apps/opencode-plugin/test/progress-and-brain.test.ts | 4bb4eff row09 (+2/-1) | +5/-1 | No | BOTH; port the 2-line assertion |
| 28 | packages/git-engine/tests/worktrees/slot-pool.test.ts | b3fad23 row03 (hard-link tests, +133) | RENAMED to `slot-pool.system.test.ts` (work deleted old path) | Rename | Apply audit hunks to the renamed file (see section 3) |
| 29 | packages/integrator/src/merge-queue/gate.ts | b3fad23 row03 (+47/-2, worktreeTsc) | +35/-8, GitSafetyScanner added | Partial | BOTH |
| 30 | packages/integrator/tests/merge-queue/guards.test.ts | b3fad23 row03 (+41/-1) | +1/-0 | No | AUDIT |
| 31 | packages/planner/src/sequential-runner/git-workspace.ts | b3fad23 row03: hard-link dependency pool, dispose kept inside slot root (+514/-18) | +288/-9; no hard-link code (count 0 vs audit 17) | No, work lacks row03 | BOTH: hand-merge the hard-link pool. Highest-risk product merge |
| 32 | packages/planner/src/sequential-runner/runner.ts | 6d3cc8e row04 (+45/-40) | +6/-6 | No | AUDIT, keep work's 6 lines |
| 33 | packages/planner/src/system-arch/consistency-gate.ts | 7482d1a row10 (hoisting, auto-start prune) | +3/-0 | No | AUDIT |
| 34 | packages/planner/src/views-export/gold-plans/render-master-plan-md.ts | 7482d1a row10 #3 (critical path ties to lower task number) | +46/-6 | Unclear | BOTH: apply audit tie-break hunk |
| 35 | packages/planner/tests/plan-preview/approval-and-autostart.test.ts | 7482d1a row10 (+75/-7) | +1/-0 | No | AUDIT |
| 36 | packages/planner/tests/plan-preview/c41-integration.test.ts | 7482d1a row10 (+1/-1) | +1/-0 | No | AUDIT |
| 37 | packages/planner/tests/system-arch/consistency-gate.test.ts | 7482d1a row10 (+69/-0) | RENAMED to `consistency-gate.system.test.ts` (work -137) | Rename | Apply to the renamed file (section 3) |
| 38 | packages/planner/tests/views-export/gold-plans-docs.test.ts | 7482d1a row10 (+74/-1) | +1/-0 | No | AUDIT |
| 39 | packages/runtime-adapters/src/acp/adapter.ts | de0a9b4 row06/07; 35161fb; c747a3e row08 close job after failed kill | +33/-5 | Partial | BOTH (small) |
| 40 | packages/runtime-adapters/src/acp/os-boundary.ts | de0a9b4; 35161fb (row07 #1 live wrappers pass empty seal list) | +7/-2 | No | AUDIT, keep work's 7 lines |
| 41 | packages/runtime-adapters/src/acp/policy.ts | 70f9e2f row07 #2-#8 (redirect deny, seal live paths, cache checks); de0a9b4 | +155/-13; no redirect/seal code | No | BOTH: hand-merge the row07 hunks |
| 42 | packages/runtime-adapters/src/codex/policy.ts | de0a9b4 (+23/-8) | +6/-2 | No | AUDIT, keep work's 6 lines |
| 43 | packages/runtime-adapters/src/core/os-supervision.ts | c747a3e row08 (close after failed kill, drop dead pids, +72/-12) | +46/-7; dead/pid count changed | Partial | BOTH; VERIFY row08 test |
| 44 | packages/runtime-adapters/src/core/policy.ts | 70f9e2f row07 #1 (shallow modules, seal list); de0a9b4 | +12/-2 | No | AUDIT, keep work's 12 lines |
| 45 | packages/runtime-adapters/src/opencode/acp-client.ts | de0a9b4 (+25/-2) | +5/-3 | No | AUDIT |
| 46 | packages/runtime-adapters/src/opencode/config-generator.ts | de0a9b4 row06 #3 (key and base URL for Gemini, DeepSeek, OpenRouter) | +189/-32; base URL count 3 to 5 | Partial | WORK; VERIFY the three provider base URLs are set in env |
| 47 | packages/runtime-adapters/src/opencode/index.ts | de0a9b4 (+15/-2) | +2/-2 | No | AUDIT |
| 48 | packages/runtime-adapters/src/opencode/policy-engine.ts | 70f9e2f row07 #4-#5 (realpath errors, search/list/glob checked); de0a9b4 | +26/-5 | No | BOTH: hand-merge row07 hunks |
| 49 | packages/runtime-adapters/src/opencode/provider-route.ts | de0a9b4 row06 #4 (localhost is not loopback) | +4/-0 | No | AUDIT |
| 50 | packages/runtime-adapters/src/opencode/runtime-adapter.ts | de0a9b4 row06 #2 (model in session/new), #5 (unreachable provider), #7 (job assignment) | +180/-9 | Partial | BOTH: take audit's three fixes, keep work's additions |
| 51 | packages/runtime-adapters/src/opencode/usage.ts | 91b0f19 row06 #6 (drop collapsed totals) | +19/-0; collapsed fallback still present | No | AUDIT |
| 52 | packages/runtime-adapters/tests/acp/adapter.test.ts | de0a9b4 (+60) | +61/-319 rewrite | Work rewrote | WORK; port audit's 60 lines in Phase C |
| 53 | packages/runtime-adapters/tests/codex/policy.test.ts | de0a9b4 (+44/-1) | +4/-1 | No | AUDIT |
| 54 | packages/runtime-adapters/tests/copilot/permission.test.ts | de0a9b4 (+75) | RENAMED to `permission.system.test.ts` (work -173) | Rename | Apply to renamed file (section 3) |
| 55 | packages/runtime-adapters/tests/core/os-supervision.test.ts | c747a3e + 26a9504 row08 (+34/-2) | RENAMED to `os-supervision.system.test.ts` | Rename | Apply to renamed file (section 3) |
| 56 | packages/runtime-adapters/tests/core/policy.test.ts | de0a9b4 (+44) | +3/-1 | No | AUDIT |
| 57 | packages/runtime-adapters/tests/opencode/config-generator.test.ts | de0a9b4 (+74/-1) | +74/-17 | Partial | BOTH |
| 58 | packages/runtime-adapters/tests/opencode/policy-and-skills.test.ts | 70f9e2f; de0a9b4 (+78/-1) | +4/-2 | No | AUDIT |
| 59 | packages/runtime-adapters/tests/opencode/runtime-adapter.test.ts | 91b0f19 row06 #6; de0a9b4 (+145/-9) | RENAMED to `runtime-adapter.system.test.ts` (work -374) | Rename | Apply to renamed file (section 3) |
| 60 | packages/sandbox/src/harness-run/engine.ts | 3e3639d row01 #3 (worktree labelled developer checkout, +18/-5) | +55/-106 rewrite; projectPath count drops 11 to 8 | Likely superseded | WORK; VERIFY row01 #3 with tier-isolation test |
| 61 | packages/sandbox/src/harness-run/types.ts | 3e3639d (+1) | +5/-1 | No | BOTH |
| 62 | packages/sandbox/src/job-objects/windows-job-manager.ts | c747a3e row08 close after failed kill, drop dead pids | +129/-20; closeJob/dead count 7 to 14 | Likely superseded | WORK; VERIFY row08 test |
| 63 | packages/sandbox/src/tier-c-d-selector/host-selector.ts | 3e3639d row01 #2, #5 (grant, refusing doubles, wrappers); 3fd9aa9 row02 #2; caf37d5 | +2/-2; RefusingLogonExecutor and wrap functions still present | No | AUDIT for row01 #2/#5 hunks; keep work's 2 lines. VERIFY the worktree-isolation selector still calls it |
| 64 | packages/sandbox/src/tier-c-d-selector/tier-c-broker.ps1 | 3e3639d (+219/-82) | +662/-86 rewrite | Likely superseded | WORK; VERIFY stdout capture and Tier C grant |
| 65 | packages/sandbox/src/tier-c-d-selector/tier-c-broker.ts | 3e3639d (+2) | +482/-55 | Likely superseded | WORK; re-add the 2 lines if still needed |
| 66 | packages/sandbox/src/tier-c-d-selector/tier-c-provider.ts | 3e3639d row01 #1 (prepare-then-fill), #7 (stdout), #8 (async job manager) | +191/-76; stdout capture now implemented (file capture) | #7 superseded; #1 and #8 unclear | WORK; VERIFY #1 and #8 |
| 67 | packages/sandbox/src/tier-c-d-selector/tier-d-provider.ts | 3e3639d row01 #4 (.git check) (+1/-1) | +4/-1 | Unclear | BOTH; VERIFY the .git check |
| 68 | packages/sandbox/src/tier-c-d-selector/types.ts | 3e3639d; 3fd9aa9 (TIER order without D) (+28/-4) | +5/-4 | No | AUDIT for TIER order; keep work's 5 lines |
| 69 | packages/sandbox/tests/harness-run/tier-isolation.test.ts | def8a4e row02 (Tier A checks); 3e3639d (+44/-6) | +4/-3 | No | AUDIT |
| 70 | packages/sandbox/tests/job-objects/windows-job-manager.test.ts | c747a3e (+36) | RENAMED to `windows-job-manager.system.test.ts` (work -549) | Rename | Apply to renamed file (section 3) |
| 71 | packages/sandbox/tests/tier-b-users/provider.test.ts | 3e3639d (+13) | RENAMED to `provider.system.test.ts` (work -151) | Rename | Apply to renamed file (section 3) |
| 72 | packages/sandbox/tests/tier-c-d-selector/eligibility.test.ts | 3e3639d (+1/-1) | +1/-0 | No | AUDIT |
| 73 | packages/sandbox/tests/tier-c-d-selector/selector.test.ts | 3e3639d; 3fd9aa9 (+7/-5) | +15/-35 | Superseded | WORK; re-check Tier D assertions |
| 74 | packages/sandbox/tests/tier-c-d-selector/tier-c-live.test.ts | 3e3639d (+2/-2) | +499/-81 | Work rewrote | WORK |
| 75 | packages/sandbox/tests/tier-c-d-selector/tier-c-policy.test.ts | 3e3639d (+28/-8) | +33/-17 | Partial | BOTH |
| 76 | packages/sandbox/tests/tier-c-d-selector/tier-d.test.ts | 3e3639d (+72/-4) | +3/-1 | No | AUDIT |
| 77 | packages/verifier/tests/runner/slot-pool-bind.test.ts | b3fad23 row03 (+24/-11) | +1/-0 | No | AUDIT |
| 78 | scripts/opencode-fork/apply-patches.mjs | ed42fcf row13 / 15 (AST patching) | +81/-52 | Yes, superseded | WORK; VERIFY row13 #1 (two adapters) |
| 79 | scripts/opencode-fork/patches.mjs | ed42fcf row13 (+516/-43) | +2157/-192; AST patch set | Yes, superseded | WORK. Verify each row13 item: F3 fusion resources and fuse on builder config, F7 uninstall script included, F2/F5/F9/F10 do not delete target, F1-F10 vs F1-F19 count, unknown model refused |
| 80 | scripts/opencode-fork/verify-patches.mjs | ed42fcf (+170/-2) | +147/-67 | Yes, superseded | WORK; VERIFY it reads the include electron-builder loads |
| 81 | scripts/packaging/fusion-bundle.test.mjs | ed42fcf (+132) | +22/-110 | Superseded | WORK; VERIFY |
| 82 | scripts/packaging/lib/nsis-fusion.mjs | 3b609a7 row15 #1, #2 (include, cleanup labels); ed42fcf (+32/-21) | +43/-30 | Partial | BOTH: keep the include and label fixes, keep work's additions |
| 83 | scripts/packaging/phase7-release.test.mjs | ed42fcf (+69/-10) | +36/-90 | Superseded | WORK; VERIFY |

## 2. Overlap count check

- 82 tracked overlap files + 1 untracked overlap (`apps/daemon/tests/models/role-model-settings.test.ts`).
- The table above has 83 rows.
- Renames: 7 overlap test paths no longer exist in the work tree (rows 28, 37, 54, 55, 59, 70, 71).

## 3. Rename handling

Git merge-ort follows a rename only when the work commit records it and similarity is at least 50%. The work tree
renamed these files to `*.system.test.ts`. Similarity has not been measured, and the work side also rewrote
several of them, so auto-follow may fail.
Plan: if the merge reports modify/delete, apply the audit's hunk by hand to the `.system.test.ts` file. Then
Phase C migrates the file.

## 4. Add/add and new files

- `apps/daemon/tests/models/role-model-settings.test.ts`: add/add (row 13). Keep the work file, append the audit cases.
- Audit adds and no collision: `sweep-runner-git.test.ts`, `worktree-pool-cap.test.ts`, `nsis-config.test.ts`,
  `bugfixes.test.ts`, `packages/planner/tests/sequential-runner/git-workspace.test.ts`,
  `host-factory.test.ts`, `apps/desktop/build/icon.ico`, `apps/opencode-plugin/src/server/record.ts`.
- Audit deletes `packages/runtime-adapters/src/opencode/generic-acp.ts`. Work tree does not change it, so the
  delete applies cleanly. Check nothing in the work tree imports it.

## 5. Audit-only files (59, apply cleanly)

Non-overlap audit changes include: `apps/desktop/build/electron-builder.yml`, `apps/desktop/build/nsis/uninstall-preserve-repos.nsh`,
`apps/desktop/src/bootstrap/electron-entry.ts`, `apps/daemon/src/bootstrap/process-lock.ts`,
`apps/daemon/src/bootstrap/session-token.ts`, `apps/daemon/src/models/role-model-settings.ts`,
`apps/opencode-plugin/src/server/{agent,chat-actions,coexistence,config,models,plan-flow,progress}.ts`,
`apps/opencode-plugin/src/server/harnessd/launch.ts`, `apps/opencode-plugin/src/tui/index.tsx`,
`packages/git-engine/src/worktrees/slot-manager.ts`, `packages/integrator/src/merge-queue/done-gate.ts`,
`packages/ipc/src/transport/named-pipe-client.ts`, `packages/planner/src/plan-preview/revision-auto-start-policy.ts`,
`packages/runtime-adapters/src/{acp,claude-code,codex,copilot,core,cursor,gemini-cli,opencode}/*` (new ports, paths, adapters),
`packages/sandbox/src/tier-b-users/{acl,provider}.ts`, `packages/sandbox/src/tier-c-d-selector/{paths,tier-d-args}.ts`,
`packages/verifier/src/runner/slot-pool-bind.ts`, `scripts/packaging/{build-win-nsis.mjs,lib/staging.mjs}`.

These paths exist at HEAD and are unchanged in the work tree, so the audit's edits apply cleanly. Only the 9
audit-added files in section 4 are new. Their tests come with the merge and feed Phase C.

## 6. Phase B conflict strategy

1. Commit the work tree first, in logical commits. The merge then runs against a clean base.
2. Run `git merge --no-ff refs/remotes/local/audit-merged`. Resolve each conflicted file by its decision key above.
3. For WORK files, after resolving, run the audit's row test for that area. It must pass. If it fails, switch that
   file to BOTH.
4. For AUDIT files, keep the audit version unless the work tree has a newer hunk.
5. Typecheck with `pnpm exec tsc -b --pretty false`.
6. `.gitattributes` sets `eol=lf` for text. Several work-tree files are CRLF on disk, so `git status` warns. Normalize at
   commit time; do not reformat by hand.

## 7. Test files the audit adds or changes (Phase C input)

Every audit test that needs migration to the new system, with the state in the work tree:

| Audit status | Path | Work tree state |
|---|---|---|
| M | apps/daemon/tests/bootstrap/harnessd.test.ts | rewritten, 268 lines |
| M | apps/daemon/tests/execution/m6-investigations-sandbox.test.ts | changed |
| A | apps/daemon/tests/execution/sweep-runner-git.test.ts | new (audit only) |
| A | apps/daemon/tests/execution/worktree-pool-cap.test.ts | new (audit only) |
| A | apps/daemon/tests/models/role-model-settings.test.ts | add/add, see section 4 |
| A | apps/desktop/tests/nsis-config.test.ts | new (audit only) |
| A | apps/opencode-plugin/test/bugfixes.test.ts | new (audit only) |
| M | apps/opencode-plugin/test/gui.test.ts | changed, no covers tag |
| M | apps/opencode-plugin/test/phase6-continuity.test.ts | audit only, no covers tag |
| M | apps/opencode-plugin/test/progress-and-brain.test.ts | changed, no covers tag |
| M | packages/git-engine/tests/worktrees/slot-pool.test.ts | renamed to .system |
| M | packages/integrator/tests/merge-queue/guards.test.ts | changed |
| M | packages/planner/tests/plan-preview/approval-and-autostart.test.ts | changed |
| M | packages/planner/tests/plan-preview/c41-integration.test.ts | changed |
| A | packages/planner/tests/sequential-runner/git-workspace.test.ts | new (audit only) |
| M | packages/planner/tests/system-arch/consistency-gate.test.ts | renamed to .system |
| M | packages/planner/tests/views-export/gold-plans-docs.test.ts | changed |
| M | packages/runtime-adapters/tests/acp/adapter.test.ts | rewritten in work |
| M | packages/runtime-adapters/tests/codex/policy.test.ts | changed |
| M | packages/runtime-adapters/tests/copilot/permission.test.ts | renamed to .system |
| M | packages/runtime-adapters/tests/core/os-supervision.test.ts | renamed to .system |
| M | packages/runtime-adapters/tests/core/policy.test.ts | changed |
| M | packages/runtime-adapters/tests/opencode/config-generator.test.ts | changed |
| M | packages/runtime-adapters/tests/opencode/policy-and-skills.test.ts | changed |
| M | packages/runtime-adapters/tests/opencode/runtime-adapter.test.ts | renamed to .system |
| M | packages/sandbox/tests/harness-run/tier-isolation.test.ts | changed |
| M | packages/sandbox/tests/job-objects/windows-job-manager.test.ts | renamed to .system |
| M | packages/sandbox/tests/tier-b-users/provider.test.ts | renamed to .system |
| M | packages/sandbox/tests/tier-c-d-selector/eligibility.test.ts | changed |
| A | packages/sandbox/tests/tier-c-d-selector/host-factory.test.ts | new (audit only) |
| M | packages/sandbox/tests/tier-c-d-selector/selector.test.ts | changed |
| M | packages/sandbox/tests/tier-c-d-selector/tier-c-live.test.ts | changed |
| M | packages/sandbox/tests/tier-c-d-selector/tier-c-policy.test.ts | changed |
| M | packages/sandbox/tests/tier-c-d-selector/tier-d.test.ts | changed |
| M | packages/verifier/tests/runner/slot-pool-bind.test.ts | changed |
| M | scripts/packaging/fusion-bundle.test.mjs | changed |
| M | scripts/packaging/phase7-release.test.mjs | changed |

Count: 37 test paths. 14 are new, add/add, or renamed to a tier suffix (6 new, 1 add/add, 7 renamed). Phase C
migrates all 37 (or their renamed successors) into the new test system.

## 8. Known risks

- Row 01, #5 (refusing doubles in host-selector) and row 02 #2 (Tier D preference) are the two fixes the work tree
  replaced by `WorktreeIsolationSelector`. The audit's `host-selector.ts` hunks must still compile against the
  work tree's `IsolationResolver`. Typecheck will show this.
- `git-workspace.ts` (row 03 hard-link pool) is the largest hand merge: 514 audit lines against 288 work lines.
- `patches.mjs` (row 13) is a full rewrite on the work side. Trust the work version, then check each audit row-13 item.
