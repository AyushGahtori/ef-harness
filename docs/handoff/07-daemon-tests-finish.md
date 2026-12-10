# Task 07: finish the daemon test migration (`apps/daemon/tests/**`)

You are ONE worker in a team. Other AI workers edit other parts of this repo at the same time.
Touch ONLY the files listed in §4 as yours. Expected effort: about 3 hours. Work until every
pass criterion in §8 is met, or until the only items left are truly blocked (§10).

---

## 1. Where you work

| What | Value |
|---|---|
| Repo | `C:\Users\Ayush\Desktop\ef harness\ef-harness` |
| Branch | `main` (working tree has ~1,700 UNCOMMITTED changes: that's expected, they are the team's work) |
| Shell | Windows PowerShell 5.1 (no `&&`; use `;` or `if ($?) { }`). Git Bash is also available. |
| Node / pnpm | Already installed. `pnpm install --offline` only if a workspace link is missing. |

**Hard rules (breaking any of these fails the task):**
1. NO `git commit`, `push`, `branch`, `stash`, `reset`, `checkout`, `restore`, `clean`. Edit files in place only. A separate merge worker commits everything later.
2. Never run the OLD test suite as a whole. Run only the file you just wrote or changed.
3. Never raise a timeout, add `retry`, add `.skip`/`.only`/`.todo`, or weaken an assertion to make a test pass.
4. No downloads, no new dependencies (`happy-dom` and `@vitest/coverage-v8` are NOT approved).
5. Never use the owner's real profile or real API keys. Every daemon you start uses a temp profile from the kit.
6. Never kill a process you didn't start. Before you finish, every process you started is gone.
7. Never open the EF Harness / OpenCode desktop app window (Lane 4 owns that).
8. No admin, UAC, security or permission setting changes.
9. If a script edits files, it must never read and write the same file in one pass (write to a new path, then rename). A worker lost a file this way earlier.

---

## 2. Read these first (in this order; they are the rules you follow)

1. `docs/plans/TEST-SPEED-PLAN.md`: the WHOLE plan. Most important sections:
   - §3 architecture: tiers by file suffix, one root `vitest.config.ts` with projects `fast`, `system`, `release`.
   - §4 style guide and templates (copy these patterns).
   - §5 coverage map (areas BOOT, RPC, CONN, PERM, EXEC, DB, BROWN, SWARM, DAEMON-FEAT, PLAN apply to you).
   - §7 migration method. §8 "Lane 2" is YOUR lane. §9.1 measured numbers.
2. `docs/test-migration/README.md`: inventory, ledger, codemods, lint commands.
3. `packages/test-kit/src/index.ts`, then `daemon.ts`, `fakes.ts`, `clock.ts`, `temp.ts`, `git.ts`, `setup-hooks.ts`, `fast-guard.ts`, and `packages/test-kit/examples/` (working examples of each pattern).
4. `docs/handoff/00-START-HERE.md` §3 (team rules) and §4 (report format you must use at the end).
5. `apps/daemon/tests/bootstrap/in-process.ts` and `support.ts`: the old local helpers you are replacing with the kit.
6. `apps/daemon/tests/daemon.system.test.ts`: the journey file already written (§3).

### The tiers (decided by file name)
| Suffix | Project | Rules | Budget |
|---|---|---|---|
| `*.test.ts` | fast | No child processes, no real git, no real network, no real sleeps. The kit's fast guard throws `FastTierViolation` on any spawn. 5 s per test. Use fakes, `:memory:` SQLite, `useTestClock()`. | each file ≤ 2 s, daemon fast total ≤ 15 s |
| `*.system.test.ts` | system | Real daemon, real git, real processes allowed. ONE shared setup per file (`beforeAll`). | each file ≤ 15 s (vitest per-file duration, single-file run) |
| `*.release.test.ts` | release | Slow/perf/full sweeps. Not part of `pnpm test`. | no budget, but must pass |

### The kit (`@ef-harness/test-kit`), what you use
- `inProcessDaemon(opts)`: boots the daemon inside the test process from a cached bundle. It forwards EVERY `createHarnessDaemon` option (idleMs, simStepMs, handshakeMs, sandboxProbe, sandboxProbeTimeoutMs, sandboxTier, probeOnStartup, diffNote, modelGateway, ...). Gives a pipe client. Boot ≈ 200 ms.
- The kit's per-file hook calls `closeOpenProjectStateDbs()`. This fixes the old "state.db opened at …" error when two files in one worker open different daemons. Don't work around it.
- `fakeProject()`: a temp folder with a `.git` marker + README; enough for the daemon's project paths without spawning git.
- `useTestClock()`: fake timers. `tempDir()`, `uniquePipe()`: isolated paths. `gitRepo()`: real git repo from a cached template (system tier only). `fakeGateway`, `fakeProbe`, `fakeAclPort`, `fakeRuntime`: fakes.

### Commands
```powershell
# run ONE file (pick the project matching the suffix)
node node_modules/vitest/vitest.mjs run --project fast apps/daemon/tests/<path>.test.ts
node node_modules/vitest/vitest.mjs run --project system apps/daemon/tests/<path>.system.test.ts
node node_modules/vitest/vitest.mjs run --project release apps/daemon/tests/<path>.release.test.ts
# whole daemon fast suite (only at checkpoints)
node node_modules/vitest/vitest.mjs run --project fast apps/daemon/tests
# lint your files / ledger / coverage / inventory / typecheck
node scripts/test-kit/lint-tests.mjs apps/daemon/tests
node scripts/test-kit/ledger.mjs check
node scripts/test-kit/coverage-map.mjs
node scripts/test-kit/inventory.mjs
node node_modules/typescript/bin/tsc -p apps/daemon --noEmit
```
Judge time by **vitest's per-file duration** in its output, not process wall time. The system project has ~10 s of one-time global setup per run that isn't per file. The machine may be loaded by other workers, so re-run once before calling something over budget.

---

## 3. What is ALREADY done (don't redo it)

- Foundation: root config, kit, runner (`pnpm test`), lint, ledger and inventory tools all exist and work.
- All other lanes are mostly done. The rest of the repo's fast tier runs in ~23 s.
- In `apps/daemon/tests` right now: **95 fast files, 29 system files, 0 release files. Every file has a `// covers:` tag.**
- Converted and passing alone: `rpc/offer-claims` (8), `rpc/sandbox-status` (8), `discovery/discovery-controls` (8), `bootstrap/permission-answer-rpc` (5), `bootstrap/process-lock.test.ts` (8, 115 ms), `bootstrap/harnessd.test.ts` (15, rewritten), `diagnostics/bundle-exporter.system` (5, 0.8 s), `pipeline/offline-lifecycle` (fast part, 4 tests, ~8 s, still too slow).
- `daemon.system.test.ts`: 6 steps, one daemon in `beforeAll`. 5 of 6 pass. Step 4 (discovery chat journey, from the deleted `chat/discovery-routing.test.ts`; helpers in `chat/discovery-double.ts`) fails: on a REAL daemon the saved key is not enabled (a product bug another worker is fixing). Instruction in §6 step 3.
- `execution/execution.system.test.ts` (2 tests) exists.
- 26 spawning files were renamed to `*.system.test.ts` but NOT consolidated or slimmed (see §6 step 2).
- Ledger: every daemon row has a status (366 MIGRATED, 9 special, 8 harnessd DROPPED). The checker now keys on `docs/test-migration/inventory.baseline.csv` (the original tests). New files need no rows. Fewer titles than old rows is fine as long as each old row has a status.
- Product fixes already landed (don't touch): handshake timer cleared on socket close (`daemon-server.ts`), the boot lock no longer runs PowerShell synchronously (`process-lock.ts`), startup probes deferred until after the first hello, `readCliVersion` async.

### Last measured state (load-inflated)
- Daemon fast suite: ~22 failing tests in 9 files, ~65 s (target ≤ 15 s, 0 failures).
- Fail even alone (YOURS to fix): `components/range-resume` (it.each "resumes a Range download after a %s disconnect", 2 cases), `diagnostics/crash-and-self-check`, `diagnostics/metrics-retention`, `execution/acceptance-checks`, `host/host-bridge-and-gateway` (EPERM on temp folder = teardown leak), `steering|rpc/combination-handlers` (16 timers left running).
- Too slow fast files: `pipeline/arch-and-plan` (~17 s alone; opens ~22 migrated state DBs; a template-DB copy was added but didn't help), `pipeline/full-lifecycle-simulation` (~11–14 s), `pipeline/offline-lifecycle` (~8 s).
- System per-file durations (budget 15 s): brownfield-service 199 s, preview/live-preview-daemon-runner 134 s, execution/build-and-steering 102 s, discovery/discovery-controller 93 s, durable/many-projects 82 s, durable/mid-reply 66 s, durable/recovery 45 s, daemon.system 34 s, m6-investigations-sandbox 33 s, final-audit 30 s, m4-worker-loop 30 s, chat/select-target-send 30 s, repo-baseline-runner 27 s, existing-repo-planning 25 s; others under 15 s. Last full run: 13 of 28 files failing, 26 failed tests (timeouts, "state.db opened" (now fixed by the kit), chat.send timeouts, 1 EPERM).

---

## 4. Your files (and ONLY these)

YOU MAY EDIT:
- Everything under `apps/daemon/tests/**` (create, rename, delete test files and helpers).
- Ledger rows whose OLD file is under `apps/daemon/tests` in `docs/test-migration/ledger/AREA-*.md` (areas BOOT, RPC, CONN, PERM, EXEC, DB, BROWN, SWARM, DAEMON-FEAT, PLAN). Only those rows.
- `docs/test-migration/inventory.csv` (by re-running `inventory.mjs` only).
- `apps/daemon/src/**` ONLY to add a test injection seam (an optional parameter/port with the real default; NO behaviour change). List every such edit in your report.

YOU MUST NOT EDIT (other workers own them right now):
- `apps/daemon/src/bootstrap/daemon-server.ts`, `apps/daemon/src/server.ts`, `apps/daemon/src/bootstrap/process-lock.ts` (product fixes in progress). If you need a seam there, list it under NEEDS OTHER FILE.
- `packages/**` (including `packages/test-kit`; list kit needs instead), `apps/renderer/**`, `apps/opencode-plugin/**`, `vitest.config.ts`, `scripts/**`, `docs/plans/**`, other areas' ledger rows.

---

## 5. How to migrate ONE file (repeat for every file)

1. Read the old test file fully. List its test titles and what each one really proves.
2. Decide per test:
   - pure logic (parsing, state machines, decisions, formatting) → **fast**, calling the function directly. No daemon if you can avoid it.
   - needs RPC behaviour → **fast** with `inProcessDaemon()` + fakes (`fakeGateway`, `fakeProbe`, `fakeProject`, `useTestClock`).
   - needs real git / a child process / a real OS pipe between processes / kill -9 / real disk durability → **system**, in the AREA system file (step 2 of §6), sharing ONE daemon/repo per file.
   - slow, perf, sweeps, "under N ms" timing checks, rare edge cases that need a slow real setup → **release**.
   - duplicates of another test → MERGED (point at the surviving test). Worthless/obsolete → DROPPED with a one-line reason.
3. Write the new test with the kit (copy patterns from `packages/test-kit/examples/` and plan §4). The first line of every file: `// covers: AREA-<ID> — <what it covers>`.
4. Replace real waits: `setTimeout`-sleeps, polling loops and `waitFor(…, 30000)` become `useTestClock()` + `advance`, or wait on the actual event/promise.
5. Run ONLY that file. It must pass.
6. Mutation check: invert or change one key assertion, run, confirm it FAILS, restore it, confirm it passes again.
7. Update the ledger rows for the old file: `MIGRATED <new-file>::<exact new title>`, `MERGED <file>::<title>`, `MOVED-RELEASE <file>::<title>`, `REPLACED-BY-SMOKE <step>`, or `DROPPED — <reason>`.
8. Delete the old file when all its tests are accounted for.
9. Teardown: every file must close its daemons, clients, timers and temp dirs (no open handles; the kit's hook reports leaks).

---

## 6. The work, in order

### Step 1: Fix the 6 files that fail even alone (~30 min)
`components/range-resume`, `diagnostics/crash-and-self-check`, `diagnostics/metrics-retention`, `execution/acceptance-checks`, `host/host-bridge-and-gateway`, `combination-handlers`. For each: run it alone, read the failure, fix the test (a teardown leak, a missing `await`, real timers to the fake clock). If the failure is a real product bug, don't patch the product: write down the file:line and the evidence, and mark that one test in your report. Each file must pass alone AND leave no open timers/handles.

### Step 2: Consolidate the system tier into AREA files (~90 min, the biggest part)
Target: a SMALL set of system files, each ≤ 15 s, each with ONE shared daemon/repo in `beforeAll`, holding only the CORE behaviours:

| New system file | Merge from | Core behaviours to keep in system (rest → release or fast) |
|---|---|---|
| `brownfield/brownfield.system.test.ts` | brownfield-service, baseline-test-health, existing-repo-planning, isolated-baseline, repo-baseline-runner | import an existing repo; baseline run records a pre-existing broken test (`broken_test` finding); isolated baseline doesn't touch the user's repo; existing-repo planning produces a plan |
| `durable/durable.system.test.ts` | mid-reply, recovery, events-and-links, many-projects | kill -9 mid-reply then restart resumes the claim (`outcome: complete`); restart recovers events/links; 3 projects (not 30) stay isolated |
| `preview/preview.system.test.ts` | live-preview-daemon-runner | preview starts, serves, detects a crash. Use the smallest crash-detect interval the code accepts; long-run cases → release |
| `execution/execution.system.test.ts` (exists) | build-and-steering, attempt-toolbox, final-audit, m4-worker-loop, m6-investigations-sandbox, worktree-isolation-host | one build through the sandbox (red→green), steering stop, final audit runs. Worker-loop pacing and investigations sweeps → release |
| `discovery/discovery.system.test.ts` | discovery-controller | project.create persists across restart; a discovery round completes (in-process daemon where possible; real daemon only for persistence) |
| keep as they are if ≤ 15 s | chat/select-target-send, connections/usage-and-keys, pipeline/*, project/project-runtime, rpc/human-fix-rpc, rpc/ship-readiness, ship/m6-ship-portability-rpc, swarm/swarm-live-push, diagnostics/bundle-exporter | slim any over 15 s the same way |

Speed recipe for each system file:
- ONE daemon per file (`beforeAll`), each test uses its own project inside that daemon.
- Real git repos from `gitRepo()` templates (copied, never rebuilt per test).
- Cheap git env (set in the file's `beforeAll`, through env only): `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=<empty temp file>`, `GIT_CONFIG_COUNT`/`KEY_n`/`VALUE_n` for `gc.auto=0`, `maintenance.auto=false`, `core.fsync=none`, `core.fscache=true`.
- Independent tests → `describe.concurrent` with the test-context `expect` (`it("…", async ({ expect }) => …)`).
- Fake clock where the daemon accepts one. No polling loops.
- Whatever still doesn't fit in 15 s moves to `<area>.release.test.ts` (ledger `MOVED-RELEASE`). **Never drop coverage silently.**

### Step 3: Finish `daemon.system.test.ts` (~20 min)
Keep its 6 steps, ≤ 15 s. For step 4 (discovery chat routing), use `inProcessDaemon({ modelGateway: <real gateway> })` with the loopback provider from `chat/discovery-double.ts`, which reaches the provider in-process, OR move step 4 into a fast/in-process test and keep 5 real-daemon steps. Don't depend on `connections.saveKey` on the real daemon: it's broken right now (another worker is fixing it; see §9).

### Step 4: Make the fast suite ≤ 15 s (~30 min)
- `pipeline/arch-and-plan`: the cost is ~22 migrated state DB opens (0.6–2.9 s each). Open ONE migrated DB per file and reuse it with per-test project IDs, or use `:memory:` where the code accepts a DB handle. Measure after.
- `pipeline/full-lifecycle-simulation`, `pipeline/offline-lifecycle`: fake clock (`useTestClock`) for sim steps (`simStepMs`), no real waits.
- Then run the whole daemon fast suite once and list the 10 slowest files; fix any over 2 s.

### Step 5: Replace the local helpers with the kit (~15 min)
Change `bootstrap/in-process.ts` and `support.ts` callers to `inProcessDaemon` from the kit, then delete `in-process.ts` or make it a thin re-export. Lint rule R6 (kit import) must pass for every file that boots a daemon.

### Step 6: Ledger, lint, coverage, typecheck (~15 min)
`node scripts/test-kit/inventory.mjs`, then `ledger.mjs check` (0 errors for daemon rows), `lint-tests.mjs apps/daemon/tests` (0 violations), `coverage-map.mjs` (BOOT, RPC, CONN, PERM, EXEC, DAEMON-FEAT meet their counts), daemon `tsc` 0.

---

## 7. Known traps
- **"state.db opened at …"**: the kit's per-file hook fixes it. If you still see it, a file boots a daemon OUTSIDE the kit; switch it to `inProcessDaemon`.
- **First RPC on a fresh daemon is slow (0.5–1.5 s):** a known product cost (canvas session opened eagerly in `server.ts`; another worker is fixing it). Share one daemon per file instead of one per test.
- **Real daemon start→ready can be 5–11 s under load:** that's why each system file gets ONE real daemon.
- **`retry:` object fields in fixtures are fine** (the R3 lint rule now ignores data fields).
- **Simulated builds finish fast:** if a test subscribes to events late, replay from `since_seq: 0` (that's how `pipe-client` was fixed).
- **Windows temp-folder EPERM on cleanup** = something still holds the folder (a child process, an open DB, a watcher). Close it in `afterAll`; don't just retry rm.
- **Never import `apps/daemon/src` from `packages/**` tests** (layer rule). Your tests in `apps/daemon/tests` may import daemon src and the kit.

---

## 8. PASS CRITERIA (all required, with real pasted numbers)
1. **Fast:** `vitest run --project fast apps/daemon/tests`: 0 failed tests, vitest duration ≤ 15 s (if > 15 s only because of machine load, paste a second run and the 10 slowest files, each ≤ 2 s).
2. **System:** each `apps/daemon/tests/**/*.system.test.ts` passes in a single-file run with vitest duration ≤ 15 s. Paste a table: file, tests, duration. At most ~10 system files in total.
3. **Release:** every `apps/daemon/tests/**/*.release.test.ts` you created passes once (paste counts + durations).
4. **daemon.system.test.ts:** 6/6 (or 5 real steps + the routing step proven in-process), ≤ 15 s.
5. **Ledger:** `node scripts/test-kit/ledger.mjs check`: 0 errors on rows whose old file is under `apps/daemon/tests`. Paste per-status counts for your rows (MIGRATED / MERGED / MOVED-RELEASE / REPLACED-BY-SMOKE / DROPPED).
6. **Coverage:** `coverage-map.mjs`: BOOT, RPC, CONN, PERM, EXEC, DAEMON-FEAT, BROWN all OK.
7. **Lint:** `lint-tests.mjs apps/daemon/tests`: 0 violations.
8. **Typecheck:** daemon `tsc --noEmit`: 0 errors.
9. **Mutation:** at least one mutation check per NEW system file and per rewritten fast file (list them).
10. **Clean:** no process you started is running; no temp profiles left; no `zz-*` probe files in the repo.

---

## 9. Other workers right now (don't collide)
- **Problems worker:** editing `apps/daemon/src/bootstrap/daemon-server.ts` (probe worker thread; chat.send no-key error) and investigating `connections.saveKey` + Windows DPAPI vault errors. Tests that depend on saving a key on a REAL daemon: mark them in your report; don't fix the product.
- **Lane 8A:** editing `apps/daemon/src/server.ts` (lazy canvas session) and `packages/test-kit`.
- **Lane 3:** `packages/{planner,sandbox,git-engine,integrator}/tests`. It may move `packages/planner/tests/feature-plan/rubric-threshold.test.ts` INTO `apps/daemon/tests/` (accept it; give it a covers tag).
- **Lane 4:** `apps/renderer`, `apps/opencode-plugin`, the desktop app smoke.
- **Merge worker:** will commit everything after all lanes finish. Don't commit.

## 10. Blocked? Then
Keep working on everything else. Only stop when every remaining item is blocked on a file you may not edit. List each blocker as: file, what change is needed, why, and which test proves it.

## 11. Final report (exact format, from `00-START-HERE.md` §4)
```
TASK: 07-daemon-tests-finish.md
STATUS: DONE | PARTIAL | BLOCKED
PASS CRITERIA:
  1. … (each of §8 with the pasted numbers)
FILES CHANGED: (new / renamed / deleted test files; every apps/daemon/src seam)
PRODUCT BUGS FOUND: (file:line, evidence, which test shows it)
NEEDS OTHER FILE: (file, change, reason)
LEFT RUNNING: none (or what, and why)
```
