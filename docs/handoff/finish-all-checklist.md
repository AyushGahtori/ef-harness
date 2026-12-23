# Finish-all checklist (2026-12-22, evening)

Owner asked: every task of the three plans completed, leaving only what needs the owner; at the end a table of
what is left and what the owner must do.

## Scores when this list was made

| Plan | Items | Proven done | Written, not proven | Left |
|---|---|---|---|---|
| EF Center (`EF_CENTER_PLAN.md`) | 37 | 36 (with a stand-in AI) | 0 | A11 rest, small leftovers, a real AI run |
| Brand (`EF_BRAND_PLAN.md`, R1-R34) | 34 | 17 | 10 | 7 |
| Backend bugs (list A) | 51 | about 40 | 0 | about 11 |
| Backend phase 2 abilities | 6 | 2 (M4, M8) | M6 partly | M1b, M2, M5 |
| Backend situations (list B, "8 of 8") | 50 | 0 | many partly | 50 (each also needs a real run and the owner) |

## Checklist

### A. Tests (lead)
- [ ] Release run finished, every failure sorted: fixed / needs owner / fails on the untouched copy too
  - [x] `arch-and-plan.release`, `durable.release`: out of date with intended behaviour
  - [ ] `execution.release` (2)
  - [ ] `brownfield.release` (24)
  - [ ] the rest of the 151 files
  - needs owner: `final-audit.release`, `m4-worker-loop...release` (Windows service `VaultSvc` is stopped)
- [ ] Fast and system tests after all changes (failing files only, then one full pass)

### B. EF Center leftovers (agent 1)
- [ ] "Undo a feature" shows names, not ids
- [ ] Time estimate at 400 px
- [ ] A11: streaming text in its own store

### C. Brand (agent 1)
- [ ] R18 EF Center uses the app's colours
- [ ] R19 Reef/Canvas light mode
- [ ] R30 EF Center wording
- [ ] R4, R6, R10, R21, R25, R32, R34 verified
- needs owner: R22 real message, R23 sign-in ids, R27 model list online, R31 push, R33 certificate, R1-R3 installer look

### D. Backend bugs (agent 2)
- [ ] P1, P3, P9, D2 restore, D3 "use it here", B6, P5 commands
- [ ] S2 steps 4-5, S7 steps 1-3, E18 (lead, after the agents)
- needs owner: P2 cap, S4 rename old folders, repair of todo2

### E. Phase 2 (lead)
- [ ] M1b front desk
- [ ] M2 quick fix and feature routes
- [ ] M5 changes to a finished plan
- [ ] M6 "use them?" question
- [ ] Bug gate: whole-path 20 times, bad-model test

### F. Finish (lead)
- [ ] Commit, rebuild, screen check in a throwaway copy
- [ ] Final tables and owner test checklist

## State at 2026-12-22 ~20:20 (read this first after a context reset)

Session scratchpad: C:\Users\Ayush\AppData\Local\Temp\claude\s\826832119202\scratchpad (logs m-release.log, r*.log).
Latest owner instructions: finish every task of all three plans; then a launch-readiness audit with a very detailed
fix plan, done by a Sonnet agent on high; then keep 2-3 Sonnet medium agents implementing it in disjoint parts while
the lead merges. Leave only what needs the owner, and end with a table of those and what the owner must do.
Do not rerun passing tests; run failing files one at a time and fix.

Agents: afc6cd39d0c17ac1c screen/brand = DONE. ab481b1480287f0c3 backend bugs (P1,P3,P9,D2,D3,B6,P5) = running.
a2b35a3201c671ce4 launch audit (writes launch-readiness-audit.md, launch-fix-plan.md) = running.
Release run: background id bkqhorr01, log m-release.log, 151 files.

Release failures so far:
- fixed: durable, durable.mid-reply, arch-and-plan (tests out of date); m4 termsGemini (notice named ~/.gemini).
- fork patches: needs EF_FORK_CLONE="C:/Users/Ayush/Desktop/ef harness/ef-harness-app" (added); rerun.
- to check: execution.release (2), brownfield (24), v1-release-scorecard (suite list lacks semi-built-vibe-app and
  gate fails), continuity.release (30s timeout, maybe load), m3 exit gate (looks like load), one durable
  five-projects chat timeout (load?), and whatever the run reports after file 58.
- needs owner: final-audit and m4-worker-loop (VaultSvc stopped), packaging (gitleaks.exe not on PATH).

Done by screen/brand agent: R4 R6 R10 R18 R19 R21 R25 R30 R32 R34, undo names, 400px estimate, A11 redraws.
Owner checks: R18 with several themes in the real app; R6 R25 R32 R34 on screen; changelog tag v0.1.1 vs app 2.4.5.

## ~20:35: audit done, fix wave 1 started
Reports: launch-readiness-audit.md, launch-fix-plan.md (verdict: do not launch; waves 1-4, packages A-G).
Running: ab481b1480287f0c3 backend bugs; ab455db6587e4d53c package A (models, prices); a920db0229308e0cf
package C (tools, installs). Next: wave 2 = B (coding engine, after A) and E (chat and changes, after the backend
bugs agent); wave 3 = D (verification, after B), F (screens, after E); wave 4 = G (release, legal).
Keep 2-3 medium agents running. Verified by lead: retired Claude ids in code; coding priced as DeepSeek.

## ~21:40 state
Done: launch packages A (models, prices), C (tools, installs), remaining backend bugs (P1 P3 P9 D2 D3 B6 P5), all
uncommitted until B and E finish (they share files). Committed: pause-words fix, check import rules, release test
fixes (durable, brownfield 36/36, M1, undo, slot pool, scorecard, review trials, export identity).
Running: a23fdd8daf62aaec4 package B (coding engine), acf9476446b91350f package E (chat and changes).
Next: typecheck + tests, commit; package D (verification), F (screens + wiring of new commands: plan.leaveOutFeature,
plan.changeModel, backups.list/restore, project.writeState/useHere, GUI approvePlan install flag), G (release).
Release files still needing something: opencode-plugin bridge/commands/discovery/project-place (OPENCODE_V245_EXE),
fork-tree and fusion-staging (need sibling clone; pass in the owner's folder), packaging (gitleaks),
vault tests (VaultSvc), docs-parity and release-veto (old docs problem, package G), audit provider-terms
(owner: Connections screen names Antigravity), perf SLOs (speed on a busy laptop), m3 zombie case (Unix only),
continuity and durable five-projects (rerun when idle).

## ~22:45 state
Committed: all of packages A, B, C, E, F, G and the remaining plan bugs; screen fixes (renderer 1023/1023).
Running: a6e91dd77400c9e7f package D (verification/journeys); a2a7dbc8d42742066 bug-gate tests;
ac78ac843bf780722 quick-change route (B14/M2, M6, M5).
Confirmed by lead: with no OpenCode key the desktop app enables free OpenCode models
(ef-harness-app packages/core/src/plugin/provider/opencode.ts:483) unless OPENCODE_DISABLE_FREE_MODELS=1. Owner decides.
Next: merge agents, pnpm build, typecheck, run fast+system once, rerun remaining release files, final tables.

## ~21:00Z: package D committed (4ae7426f). 5-hour usage 83%, resets 23:40Z
Start no new agents before the reset. Still running: a2a7dbc8d42742066 bug-gate, ac78ac843bf780722 quick-change.
Stop them (TaskStop) at 95% and resume with SendMessage after the reset.
After them: commit, pnpm build, typecheck, one fast+system run, remaining release files, then the final tables.
Left after that if usage allows: backend plan S2 4-5, S7 1-3, E18.

## Overnight run, started ~01:40 local on 2026-12-23 (user: "work the whole night just finish everything, however many subagents")
Full fast+system run: background bytocprvp -> scratchpad/o-full.log. Rerun any failure alone before believing it
(agents edit sources while it runs).
Agents wave 1 (disjoint files): H = execution/* (non-blocking git, too-big task, pause countdown backend);
I = discovery/pipeline/steering/planner (changed answers keep work, more contradiction checks, model switching, retries);
J = renderer + opencode-plugin (pause cap button, quick-fix yes/no + undo, support file preview, small screen faults,
licence/privacy links). Wave 2 after the full run: K = bootstrap/db (database off the main thread, read-only database, safe downgrade).
LAST, alone: bug gate EF_GATE_RUNS=20 on apps/daemon/tests/bug-gate/whole-path.release.test.ts (~3 h), then the whole
bad-model file in one go, then final-report.md numbers, SendUserFile, and delete the resume cron.
Commit after each agent. Never push. Usage: stop agents at 95% of the 5-hour window, resume after reset.

## ~02:25 local
All agents H, I, J, K + reviewer done and committed (f9140df6); review findings fixed (4092c0da).
Full fast+system run: 7375 passed, 6 failures explained. Build OK. One whole-path run passed (282 s).
Running: bug gate 20x = background bqmbp0er7 -> scratchpad/gate20.log; agent a137efea99df5a84f (screens vs backend).
Then: commit agent, bad-model file in one go, pnpm build, final fast+system run, fill final-report.md, SendUserFile, CronDelete e23b0364.

## 09:56, 2026-12-23: resumed after a blue screen at 03:56 (bugcheck 0x3B; 8 bugchecks in 30 days, mixed codes)
Gate so far: 25 passes, 1 native worker crash (not repeated), 1 stalled build (unexplained). Not 20 in a row.
Run everything gently (maxWorkers=1). Next: rebuild, fast+system once, bad-model in one go, report, SendUserFile,
CronDelete e23b0364. The 20x series: only with the owner's go-ahead (machine crashes).
