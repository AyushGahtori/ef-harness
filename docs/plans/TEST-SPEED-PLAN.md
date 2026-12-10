# Test Speed Plan — every test in under 3 minutes, covering the whole app

**Status:** PLAN ONLY, ready to hand to agents. Nothing has been implemented yet.
**Repo:** `C:\Users\Ayush\Desktop\ef harness\ef-harness`, branch `main`. The work is uncommitted. Do not commit or
push unless the owner says so.

## 0. The goal in one paragraph

Today `pnpm test` takes **hours**, and about 70 % of agent time is spent waiting for tests. After this plan:

| Command | What it runs | Budget |
|---|---|---|
| `pnpm test` | **every** test in the fast and system tiers | **≤ 3 min** wall clock on the owner's laptop |
| `pnpm test:changed` | only the tests affected by your change | **≤ 30 s** |
| `pnpm test:failed` | only the files that failed last time | the time of those files |
| `pnpm gate:release` | installer build, conformance, live API key, perf | not a test; owner or release only |

The suite must **cover the whole app** (Section 5 is the coverage map). It must also **scale**: adding 1,000 more tests
should add about 15 s, not 15 minutes (Section 3.6). The migration must also be fast: **agents never run the old slow
tests**. They read them, write the new fast tests, and run only the new ones (Section 7).

Machine: i5-12450H, **12 threads**, 16 GB RAM, Windows 11. Vitest **5.1.1** (`catalog: vitest >=3.2.0 <6`).
Playwright 1.55 is already a dependency.

---

## 1. Where we are now (measured 2026-12-09)

| Fact | Number |
|---|---|
| Test files | **1,098**, with **36 separate vitest configs** |
| `pnpm test` | `scripts/run-tests.mjs` → `pnpm -r --filter !ef-harness test`: 36 vitest processes, **stops at the first failing package** |
| Daemon suite | 99 files, **367–552 s**, 12–16 files failing only from machine overload |
| Planner sequential-runner | 12 files, **411 s** (`fileParallelism: false`) |
| One daemon file | up to **166 s** |
| Time spent compiling, not testing | **49–79 %** ("transform 79 %, import 19 %, tests 2 %") |

| Slow pattern | Files containing it |
|---|---|
| Spawn the real daemon (`startDaemon` in `apps/daemon/tests/bootstrap/support.ts` launches Electron with `ELECTRON_RUN_AS_NODE`) | 49 |
| `child_process` spawn/exec | 86 |
| Real `git init` + commits | 47 |
| Tier C / ACL / `icacls` / PowerShell | 25 |
| Real sleeps / `setTimeout` / polling | 107 (only 13 use fake timers) |
| Long per-test timeouts in the test file | 174 |
| Real Chromium (`chromium.launch`) | 14 (11 renderer files plus governor and composer) |
| `fileParallelism: false` | `packages/planner`, `apps/opencode-plugin` |
| Config timeouts | daemon 120 s, plugin 120 s, integrator 90 s, e2e **300 s** |

Test files per area: renderer 160, daemon 132, planner 112, db 93, runtime-adapters 57, e2e 51, integrator 48,
discovery 48, sandbox 44, verifier 40, opencode-plugin 40, providers 39, shared-contracts 38, worker-loop 32,
governor 31, test-env 27, ship-deploy 27, steering 24, git-engine 22, brownfield 22, intake 21, meta-lab 20, ipc 20,
desktop 17, portability 15, spikes 13, spec-expansion 13, dictation 13, investigations 11, completeness-gate 10,
research-engine 8, mcp-server 5, scripts 5, others ≤ 2.

### Tests that use the OLD window (`apps/desktop`) and must move to the NEW fused app

`apps/daemon/tests/bootstrap/m1-electron.test.ts` (launches `apps/desktop/dist/bootstrap/electron-entry.js`),
`apps/daemon/tests/bootstrap/harnessd.test.ts`, `apps/desktop/tests/**` (17 files),
`apps/renderer/tests/app/embed-mode.test.ts`, `apps/renderer/tests/app/live-port-roundtrip.test.ts`,
`apps/opencode-plugin/test/reef-command.test.ts`, `apps/opencode-plugin/test/supervisor.test.ts`,
`scripts/bin/ef.test.mjs`, `scripts/packaging/phase7-release.test.mjs`, `spikes/node-sqlite-electron/*.test.ts`.

**The new window** is the **fused app**: the OpenCode fork (`C:\Users\Ayush\Desktop\ef harness\ef-harness-app`) with
our plugin (`apps/opencode-plugin`) loaded and the daemon running, launched by `pnpm fused:start` / `ef`.

## 2. Root causes

1. **Real things are booted per test:** the daemon (20+ s), Electron, PowerShell, git and Chromium.
2. **There are 36 processes.** The same workspace TypeScript is compiled again in every one.
3. **Tests wait in real time:** a 120 s permission timeout, pacing, retries, polls.
4. **Shared folders and pipe names** forced planner and plugin to run their files one at a time.
5. **No tiers:** release checks (perf, audits, trials, packaging) run with the unit tests.
6. **Overload causes false failures.** Those led to raised timeouts and full reruns, so the loop never ends.

---

## 3. Target architecture

### 3.1 Three tiers, chosen ONLY by file name

| Tier | File name | Allowed | Not allowed | Test timeout | Budget |
|---|---|---|---|---|---|
| **fast** | `*.test.ts` / `*.test.tsx` | pure logic; `:memory:` SQLite; **in-process daemon** (`createHarnessDaemon` in the test process); in-process named pipe; fake timers; temp folders; `happy-dom` for UI | spawning any process, PowerShell, real git, Chromium/Electron, real network, real sleeps > 50 ms | 5 s | **≤ 1 s per file (hard fail at 2 s)**, whole tier **≤ 60 s** |
| **system** | `*.system.test.ts` | real git (from templates), ONE real daemon process per worker, ONE Chromium per worker, Tier C live, the fused-app smoke | building anything, live API keys, real internet | 30 s | **≤ 15 s per file**, whole tier **≤ 120 s** across 4 shards |
| **release** | `*.release.test.ts` and `scripts/**` gates | installer/binary builds, conformance (71 rows on `ef-cli.exe`), live key, perf-scale, review-trials, security-audit, exit gates | — | — | **not** in `pnpm test` |

The suffix is the contract. The runner, the guard, and the budget all read the suffix. Agents never decide the tier by
any other means.

### 3.2 One vitest process with projects

Create **one** root `vitest.config.ts`. It replaces the 36 package configs, which are deleted at the end of Phase 1.

```ts
// vitest.config.ts (repo root) — sketch, the implementing agent finalises it
import { defineConfig } from "vitest/config";
import { workspaceAliases } from "./packages/test-kit/src/aliases";   // @ef-harness/<pkg> -> packages/<pkg>/src (and apps/*)

const FAST = ["**/*.test.ts", "**/*.test.tsx", "**/*.test.mjs"];
const NOT_FAST = ["**/*.system.test.*", "**/*.release.test.*", "**/node_modules/**", "**/dist/**"];

export default defineConfig({
  resolve: { alias: workspaceAliases() },             // test the SOURCE, never needs a dist rebuild
  test: {
    reporters: ["default", "./packages/test-kit/src/budget-reporter.ts", ["json", { outputFile: "test-results/last-run.json" }]],
    projects: [
      { extends: true, test: { name: "fast", include: FAST, exclude: NOT_FAST,
          pool: "forks", maxWorkers: 10, isolate: false,           // forks: threads segfault on intake/portability; isolate false: see 3.6 and 9
          environment: "node", testTimeout: 5_000, hookTimeout: 5_000,
          setupFiles: ["./packages/test-kit/src/fast-guard.ts"],
          environmentMatchGlobs: [["apps/renderer/**/*.test.tsx", "happy-dom"], ["apps/opencode-plugin/src/gui/**", "happy-dom"]] } },
      { extends: true, test: { name: "system", include: ["**/*.system.test.*"], exclude: ["**/node_modules/**"],
          pool: "forks", maxWorkers: 4, testTimeout: 30_000, hookTimeout: 60_000,
          globalSetup: ["./packages/test-kit/src/system-global-setup.ts"] } },
    ],
  },
});
```

- Per-package needs (a setup file, an env var) go into the project as an extra `setupFiles` entry keyed by path, not
  into a new config file.
- `happy-dom` must be added as a devDependency. That's the only new dependency allowed, and the agent asks the owner
  first (rule: no new downloads without approval).

### 3.3 The shared test kit: `packages/test-kit` (new package)

Every new test uses these helpers. **Nobody writes their own daemon/git/clock/browser setup again.** This is what keeps all
tests the same shape, and it's why adding tests stays cheap.

| File | Export | What it does |
|---|---|---|
| `src/aliases.ts` | `workspaceAliases()` | Maps every `@ef-harness/*` to its `src/index.ts` |
| `src/temp.ts` | `tempDir(label)`, `uniquePipe(label)` | A per-test folder under `os.tmpdir()/efh-test/<worker>/<n>`, removed after the test; a pipe name `\\.\pipe\efh-t-<pid>-<worker>-<n>`. **This is what lets planner and plugin run in parallel again.** |
| `src/clock.ts` | `useTestClock(start?)` | `vi.useFakeTimers()` plus an injectable `Clock` (`now()`, `advance(ms)`, `runAll()`) for code that takes a clock, such as the permission relay, pacing and ACP |
| `src/daemon.ts` | `inProcessDaemon(opts?)` → `TestDaemon` | Calls `createHarnessDaemon` from `apps/daemon/src/bootstrap/daemon-server.ts` **in the test process** with `profileDir: tempDir()`, `pipePath: uniquePipe()`, `simTask: true`, `simStepMs: 0`, `idleMs: 3_600_000`, `handshakeMs: 2_000`, `probeOnStartup: false`, `sandboxProbe: fakeProbe("worktree")`, `modelGateway: fakeGateway()`, `exitProcess` **unset**. `TestDaemon` has `call(method, params)`, `hello()` (session.hello with the token), `events(filter)` as an async iterator, `project(name)` (creates and opens a project), and `close()`. Boot target: **< 600 ms** `start()` per daemon, measured on a loaded machine (the bundle import, about 4.5 s, happens once per worker in the setup file and is not counted in a test) |
| `src/fakes.ts` | `fakeGateway(script)`, `fakeProbe(tier)`, `fakeAclPort()`, `fakeRuntime()` | Scripted model replies; a tier probe; the ACL port (sandbox already has a port in `attempt-folder/acl-port.ts`, so use it); an OpenCode runtime double that answers the 10 adapter methods |
| `src/git.ts` | `gitRepo(shape)` | **system tier only.** Copies a pre-built repo template (`fs.cp`, ms) built once in `system-global-setup.ts`. Shapes: `empty`, `one-commit`, `node-app` (package.json + src + 1 passing and 1 failing test), `brownfield-broken-test`, `conflict-pair` |
| `src/system-global-setup.ts` | default | Builds the git templates once; starts **one** real daemon process per worker (reuses `startDaemon` from `apps/daemon/tests/bootstrap/support.ts`) and **one** Chromium per worker; exposes them through `inject()` |
| `src/browser.ts` | `newPage()` | **system tier only.** A new context and page on the worker's shared Chromium |
| `src/fused-app.ts` | `fusedApp()` | **system tier only.** Launches the fused app once per worker (Section 6) |
| `src/fast-guard.ts` | setup file | In the fast tier, replaces `child_process.{spawn,spawnSync,exec,execSync,execFile,execFileSync,fork}` and `playwright`'s `chromium.launch` / `_electron.launch` with a function that throws `FastTierViolation: "<file> started a process. Use test-kit fakes or rename to *.system.test.ts"`. Also fails a test that leaves an open handle (timer, pipe, server) |
| `src/budget-reporter.ts` | reporter | Prints the 10 slowest files; **fails** if a fast file > 2 s, the fast tier > 60 s, a system file > 15 s, or the system tier > 120 s; writes `test-results/timings.json` (used for sharding) |
| `src/ledger.ts` | CLI | Migration ledger tooling (Section 7) |

### 3.4 Runner: `scripts/run-tests.mjs` (rewrite)

```
pnpm test            → vitest run --project fast ; if it passes → 4 system shards in parallel
                       (vitest run --project system --shard=i/4, balanced by test-results/timings.json) → summary table
pnpm test:fast       → fast only
pnpm test:system     → system only
pnpm test:changed    → vitest related $(git diff --name-only HEAD + untracked) --project fast  (+ system files that import a changed file)
pnpm test:failed     → re-run only the failed files listed in test-results/last-run.json
pnpm test:file <f>   → one file, with its tier picked by suffix
pnpm gate:release    → the release tier (owner/release only)
pnpm test:coverage   → fast tier with v8 coverage + per-area thresholds (Section 5)
```

The old `pnpm -r test` path is removed. A failing package no longer hides the results of the other packages.

### 3.5 Guardrails (enforced by code, not by asking nicely)

1. The **fast guard** (3.3) blocks spawns in fast tests.
2. The **budget reporter** (3.3) fails slow runs and names the files.
3. **No timeout raises:** `scripts/test-kit/lint-tests.mjs` (it runs in `pnpm test` before vitest, < 1 s) rejects:
   - a per-test timeout above the tier limit;
   - `vi.setConfig({ testTimeout })`;
   - `it.retry` and `test.retry` in the fast tier;
   - `setTimeout(` with ≥ 50 ms in a fast test;
   - a `*.test.ts` that imports `child_process`;
   - a test file that does not import from `@ef-harness/test-kit` when it needs a daemon, git, a clock or a browser (heuristic list);
   - any `describe.skip` / `it.only` committed.
4. **No retries in the fast tier.** One retry in system, and it's printed as "FLAKY" in the summary.
5. **Each test cleans up after itself:** temp folders are removed by the kit, and the open-handle check fails tests that leak.

### 3.6 Why it scales (adding tests does not add much time)

- **Fast tier time ≈ (files × avg file time) / 10 workers + one shared compile.** With the 1 s per-file cap and a
  target average of 150 ms, **1,000 more fast tests add about 15 s**. The compile cost is shared, so it grows only with new source,
  not with new tests.
- **`isolate: false` (applied to the whole fast project, Lane 8A).** Modules load once per worker instead of once per file.
  Measured on 114 files (db, providers, discovery): 45 s with isolate true, 14 s with isolate false, same 620 tests (section 9).
  The kit makes it safe per file: temp folders and fake timers are reset after each test, and the open-handle check snapshots
  the handles before each file and compares after it, ignoring handles that were already running (`setup-hooks.ts`).
  Pool is `forks`, not `threads`: the native modules in intake and portability exit with 139 in worker threads.
- **The system tier is capped by design.** Its files live in a **budget registry** (`tests/system/budget.json`: file → allowed
  seconds). The total is ≤ 4 shards × 100 s. A new system file must fit; to grow beyond that, add a shard or turn an existing system
  check into a fast one. New system behaviour is usually **a new step in an existing journey** (one daemon and one app reused),
  not a new file.
- **Agents normally run `test:changed`**, whose time depends on the size of the change, not the size of the suite.
- **Shards are balanced by recorded timings**, so adding files never piles them onto one slow shard.

---

## 4. How to write a test (the style guide every agent MUST follow)

### 4.1 Rules

1. Choose the tier with this flowchart. **Fast is the default**:
   - Does it need a real process, git, a browser, PowerShell, ACLs or an OS pipe *between processes*? → no → **fast**.
   - Yes, but the thing being tested is our logic, not the OS? → use a fake from the test kit → **fast**.
   - Yes, and the real OS behaviour IS the point (Tier C blocks a write, git worktree add works, the app window opens) →
     **system**, and add it as a step in the existing system journey file for that area when one exists.
   - Needs a build or a key → **release**.
2. Place the file next to the area: `<package>/tests/<area>/<behaviour>.test.ts`. One behaviour group per file, named for the
   behaviour (`permission-timeout-denies.test.ts`), not for the ticket.
3. Test names describe the behaviour in plain words: `it("denies an unanswered ask after 120 s")`.
4. Every test is independent: no order dependence, no shared mutable module state, and its own `tempDir()` and `uniquePipe()`.
5. Time is always fake in fast tests: `const clock = useTestClock(); …; await clock.advance(120_000)`.
6. Prefer **table-driven** tests for rule sets (permission rules, schema shapes, command policies): one `it.each` table
   instead of 30 files.
7. Assert **behaviour through the public entry point** (RPC method, exported function, rendered UI), not private helpers.
   This is what makes a small number of tests cover a large area.
8. No snapshot tests of large objects. Assert the fields that matter.
9. A test must fail if the behaviour breaks: for every new test, the agent briefly breaks the code (or inverts the assertion),
   sees it fail, and restores it. That's a 5-second check, and it's mandatory for migrated tests.
10. Every test file starts with a one-line comment: `// covers: <area-id> — <what>` (the area ids are in Section 5). The coverage
    script reads this comment.

### 4.2 Templates (copy these exactly)

**Fast, pure logic**

```ts
// covers: AREA-PERM — config generator maps rules to OpenCode permissions
import { describe, expect, it } from "vitest";
import { generateOpenCodeConfig } from "@ef-harness/runtime-adapters";

describe("permission rules", () => {
  it.each([
    ["git push origin main", "ask"],
    ["git config --global user.name x", "deny"],
    ["rm -rf ./dist", "allow"],
    ["rm -rf C:/Windows", "ask"],
  ])("%s → %s", (command, expected) => {
    expect(generateOpenCodeConfig(/* minimal input */).decide(command)).toBe(expected);
  });
});
```

**Fast, daemon behaviour through RPC (in-process daemon)**

```ts
// covers: AREA-PERM — unanswered permission ask is denied after 120 s
import { afterEach, expect, it } from "vitest";
import { inProcessDaemon, useTestClock } from "@ef-harness/test-kit";

let d: Awaited<ReturnType<typeof inProcessDaemon>>;
afterEach(() => d?.close());

it("denies an unanswered ask after 120 s", async () => {
  const clock = useTestClock();
  d = await inProcessDaemon({ clock });
  await d.hello();
  const p = await d.project("demo");
  const ask = await p.simulatePermissionAsk({ command: "git push" });
  await clock.advance(120_000);
  expect(await d.call("build.permissionStatus", { id: ask.id })).toMatchObject({ decision: "deny", reason: "timeout" });
});
```

**Fast, UI component (`happy-dom`)**

```tsx
// covers: AREA-REEF — Board/Office switch keeps the selected agent
import { render, screen, fireEvent } from "@testing-library/react";   // only if already a dependency; otherwise mount with the renderer's own helper
```

(If `@testing-library/*` is not already a dependency, use the renderer's existing mount helpers. **No new dependencies**
without the owner's approval.)

**System, real OS (one step in an area journey)**

```ts
// covers: AREA-SANDBOX — Tier C blocks writes outside the worktree (real token)
import { expect, it } from "vitest";
import { gitRepo } from "@ef-harness/test-kit";
it("blocks outside write, allows inside write", async () => {
  const repo = await gitRepo("node-app");
  // one token, all rule checks in this one test
});
```

### 4.3 Things never to do

- Don't call `startDaemon`, `spawn`, `exec`, `_electron.launch` or `chromium.launch` directly. Use the kit.
- Don't write `await new Promise(r => setTimeout(r, …))` or poll loops in fast tests.
- Don't hard-code `\\.\pipe\efharness-…` or `C:\…` paths. Use `uniquePipe()` and `tempDir()`.
- Don't raise timeouts, add retries, or `skip` a failing test to get it green.
- Don't create a new vitest config.
- Don't touch the owner's real profile; the kit always uses temp profiles.

---

## 5. Coverage map: "fast, but covers most of the app"

Speed comes from testing **at the right level**, not from testing less. Each area has a required **minimum set of
behaviours**. The new suite is DONE only when every row is covered. Coverage is checked two ways:
1. `// covers: AREA-…` tags, read by `scripts/test-kit/coverage-map.mjs`, which fails if an area has fewer tests than its
   required behaviours;
2. `pnpm test:coverage`: v8 line coverage on the **fast** tier (cheap, because it's fast), with a minimum per package.

| Area id | What it covers (source) | Required behaviours (minimum) | Tier | Line coverage min |
|---|---|---|---|---|
| AREA-BOOT | daemon bootstrap, ready file, single-instance, idle shutdown, session.hello token (`apps/daemon/src/bootstrap`) | start/stop; stale ready file with dead pid removed; second instance refused; bad token refused; idle shutdown parks WAL | fast (in-process) + 1 system step (real boot) | 80 % |
| AREA-RPC | RPC dispatch, project scoping, errors (`apps/daemon/src/bootstrap/daemon-server.ts`) | unknown method error; project-scoped methods require an open project; `build.permissionAnswer` needs auth but no project | fast | 80 % |
| AREA-CONN | model connections, saveKey, gate (`apps/daemon/src/models`, providers) | no key → gate; saveKey stores (encrypted/env) and clears the gate; invalid key error; provider route chosen | fast | 75 % |
| AREA-INTAKE | intake + discovery + 5-prompt starter + Accept all/Autopilot + stage picker (`packages/intake`, `packages/discovery`) | each prompt advances; accept-all; autopilot; stage picker jumps; resume mid-discovery | fast | 75 % |
| AREA-SPEC | spec-expansion, research-engine, completeness-gate | expands a brief; completeness gate blocks missing sections; research returns cited items (fake gateway) | fast | 70 % |
| AREA-PLAN | planner: tasks, deps, auto-start, policy clock, plan preview (`packages/planner`) | splits into tasks; dependency order; plan.get preview; approve → build.start; auto-start rejects future timestamp | fast | 80 % |
| AREA-WORKTREE | git-workspace, checkout, dependency pool, detached removal, startup sweep (`packages/planner/src/sequential-runner`, `packages/git-engine`) | one worktree per task; pool hit attaches protected entry only; unprotected entry never attached; removal is detached; startup sweep touches only `-removing` | fast (fakes) + system (real git, real pool once) | 75 % |
| AREA-SANDBOX | Tier C/D selector, ACL port, command policy, job objects (`packages/sandbox`) | command policy table (allow/ask/deny incl. `node --test`, redirects); tier selection; job kill on parent exit; Tier C live: inside write ok, outside write blocked, module edit blocked | fast + 1 system file | 80 % |
| AREA-RUNTIME | OpenCode adapter, config generator, spawn, provider route, policy engine (`packages/runtime-adapters`) | `permissions` key (not `permission`); rule table; 10 adapter methods against `fakeRuntime`; exit-listener shared; spawn path with spaces | fast | 85 % |
| AREA-PERM | permission relay + card + RPC (`apps/daemon/src/execution/permission-relay.ts`, plugin `permission-cards`) | ask → card event; Allow once → runtime allowed; Deny → denied; 120 s timeout → deny; stale answer removes card; unauthenticated answer refused | fast | 90 % |
| AREA-EXEC | build coordinator, worker loop, pacing, governor (`apps/daemon/src/execution`, `packages/worker-loop`, `packages/governor`) | runs tasks in order; pause/stop; retry policy; spend cap stops; governor human-steps | fast | 75 % |
| AREA-VERIFY | verifier, integrator, completeness (`packages/verifier`, `packages/integrator`) | passing work merges; failing check blocks; conflict reported; integrator ordering | fast (+1 system merge on real git) | 75 % |
| AREA-BROWN | brownfield X-Ray + baseline test health (`packages/brownfield`, `apps/daemon/src/brownfield`) | X-Ray lists debt; baseline run records `broken_test` anomaly; failed step logged as `brownfield.step.failed`; release worker error does not crash the daemon | fast + 1 system step | 75 % |
| AREA-STEER | steering, investigations, undo/fix-myself (`packages/steering`, `packages/investigations`) | steer message reaches the agent; undo restores; fix-myself flow | fast | 70 % |
| AREA-SHIP | ship-deploy, portability (`packages/ship-deploy`, `packages/portability`) | /ship pre-checks; export/import project | fast | 70 % |
| AREA-DB | db schema, migrations, WAL, durable state (`packages/db`, `apps/daemon/src/durable`) | migrations up from empty (template DB); durable resume after restart; WAL checkpoint | fast (`:memory:` + template file) + 1 system restart | 80 % |
| AREA-IPC | pipe transport, framing, reconnect (`packages/ipc`) | frame encode/decode table; reconnect; oversized frame refused | fast (in-process pipe) | 85 % |
| AREA-CONTRACTS | shared-contracts schemas & vocabularies | one table-driven test per schema family | fast | 90 % |
| AREA-SWARM | swarm store, history loader, Reef views (`apps/renderer/src/swarm`) | store cap 50k events; history paging live-first; tabs Overview/Board/Members/Graph/Replay/Context render; Board/Office switch; aria-live loading | fast (happy-dom) + 1 system browser step (canvas mounts) | 75 % |
| AREA-PLUGIN | plugin server + GUI flows (`apps/opencode-plugin`) | connect gate; discovery flow; welcome-back Resume; sidebar badges; /undo /fix-myself /ship registered; permission strip; xray flow; supervisor | fast (fake daemon) | 75 % |
| AREA-DESKTOP | parts of `apps/desktop` still used: harnessd-ready pid check, updater park (F20/F21 logic) | ready pid dead → treated as stale; update parks while build active; parks at quit | fast | 80 % |
| AREA-FORK | fork patch kit (`scripts/opencode-fork/patches.mjs`) | self-check; every patch applies to the pinned source (dry-run); F22 translation table | fast (`node --test` → move to vitest) | — |
| AREA-UI | renderer non-swarm UI: canvas, cockpit, composer, presets, shell, preview-host, diagnostics, app, stop-card (`apps/renderer/src`, excluding swarm) | canvas opens/edits; cockpit board renders; composer sends; preset applies; shell routes; preview host loads; stop-card stops | fast | 70 % |
| AREA-DAEMON-FEAT | daemon chat, canvas, cockpit, components, diagnostics, preview, prompts (`apps/daemon/src/{chat,canvas,cockpit,components,diagnostics,preview,prompts}`) | chat dedupe (same id once); canvas save/load; diagnostics bundle; preview start/stop; prompt render | fast | 70 % |
| AREA-TESTENV | `packages/test-env` (project test environments) | env detect; env run (fake runner); result parse | fast | 70 % |
| AREA-METALAB | `packages/meta-lab` (red-team, eval) | ephemeral opencode config denies bash; red-team doc checks | fast | 70 % |
| AREA-DICTATION | `packages/dictation` | transcribe pipeline with fake engine; push-to-talk state | fast | 60 % |
| AREA-MCP | `packages/mcp-server` | tools listed; one tool call round-trip in process | fast | 70 % |
| AREA-TOOLING | `scripts/**`, `packages/sim`, `packages/shared-observability`, `benchmarks`, `corpus` | `ef` launcher resolve order; harmony check; sim certify core; telemetry emit | fast (benchmarks/corpus → release) | — |
| AREA-APP | the fused app end to end | the **one** smoke journey (Section 6) | system | — |
| AREA-RELEASE | installer, conformance, live key, perf | — | release | — |

---

## 6. Tests in the NEW window (fused app)

**Fixture `packages/test-kit/src/fused-app.ts`** (system tier):

1. Pre-condition: fork build output and plugin `dist` exist. If missing, fail fast with:
   `"fused app not built — run pnpm fused:build"` (the agent finds the right build command in `package.json` / `scripts/bin/ef.mjs`;
   building is NOT part of the test).
2. Launch the fork's Electron main with `playwright._electron.launch`, with env:
   `EF_HARNESS_PROFILE = tempDir("fused")`, our plugin enabled, and the model set to the loopback provider double
   (`scripts/opencode-fork/conformance/provider-double.mjs`, started in `globalSetup`), so **no real key is needed**.
3. Launch **once per worker**; each step opens a new project.
4. The plugin UI gets stable `data-testid`s (plugin code only, no fork patch): `ef-connect-gate`, `ef-starter-prompt`,
   `ef-accept-all`, `ef-plan-preview`, `ef-start-build`, `ef-reef-root`, `ef-reef-tab-overview`,
   `ef-reef-tab-board`, `ef-reef-tab-members`, `ef-reef-tab-graph`, `ef-reef-tab-context`, `ef-perm-card`,
   `ef-perm-allow`, `ef-restored-from`.

**Journey `tests/system/fused-app.smoke.system.test.ts`** (budget **≤ 45 s**, one file, ordered steps):

1. The window opens; the title/header contains "EF Harness".
2. No key → `ef-connect-gate` is visible → save the fake key → the gate disappears.
3. New project → starter prompt → Accept all → `ef-plan-preview` is visible.
4. `ef-start-build` → the daemon reports N worktrees for N tasks (via the daemon RPC, not the UI).
5. `/reef` → `ef-reef-root` mounts; each of the 6 tabs renders.
6. The provider double asks for `git push` → `ef-perm-card` appears → `ef-perm-allow` → the daemon records allow.
7. Close and relaunch → `ef-restored-from` is visible.

This **replaces** every old-window test listed in Section 1. The old-window tests are deleted after their ledger rows are
mapped (Section 7).

---

## 7. Migration method: fast, and WITHOUT running the old tests

The old suite takes hours, so **it is never run again**. Agents read the old tests, write new ones, and run only the new ones.

### 7.1 Step A: static inventory (script, no test execution, < 1 min)

`scripts/test-kit/inventory.mjs` writes `docs/test-migration/inventory.csv` with one row per existing test file:
`path, area_id, tests_count, it_titles (; separated), uses_spawn, uses_daemon, uses_git, uses_powershell, uses_chromium,
uses_electron_old_window, sleeps_ms_total, custom_timeouts, imports (src modules), last_known_seconds (from the old logs
in the scratchpad if found), proposed_label`.

`proposed_label` rules (automatic; the agent may override with a reason):

| Condition | Label |
|---|---|
| under `spikes/` | DELETE |
| uses the old window (`apps/desktop/dist/bootstrap/electron-entry.js`, `apps/desktop/tests/**` except the ready/updater logic) | REPLACE-BY-SMOKE |
| `tests/e2e/{review-trials,perf-scale,security-audit,m6-exit-gate,docs-parity,packaging}` | MOVE-RELEASE |
| no spawn/daemon/git/powershell/chromium and no sleeps | KEEP (rename nothing) |
| uses spawn/daemon/sleeps but tests our logic | REWRITE-FAST |
| the real OS behaviour is the point (Tier C live, real pool, pipe between processes, real git merge) | REWRITE-SYSTEM (as a step in that area's journey) |
| ≥ 5 files in the same folder testing the same schema/table | MERGE |

### 7.2 Step B: the behaviour ledger (keeps coverage, no running)

`scripts/test-kit/ledger.mjs init` creates `docs/test-migration/ledger/<AREA-ID>.md` from the inventory: **every old
`it(...)` title becomes one row**:

```
| old file | old test | new file::test | status |
|---|---|---|---|
| apps/daemon/tests/bootstrap/harnessd.test.ts | refuses a second instance | apps/daemon/tests/bootstrap/single-instance.test.ts::refuses a second instance | MIGRATED |
| … | prints banner | — | DROPPED: only checked log text, no behaviour |
```

- Status is one of MIGRATED, MERGED (into a table row), MOVED-RELEASE, REPLACED-BY-SMOKE (step n), or DROPPED (+reason).
- `ledger.mjs check` fails if any row is empty, or if a MIGRATED row points to a test name that doesn't exist (it checks by
  parsing the new file, still without running anything).
- **An old file may only be deleted when all its ledger rows are filled.** This guarantees nothing is lost, without running
  the old suite.

### 7.3 Step C: rewrite per file (the loop each agent repeats)

1. Read the old test file and the source it imports. **Do not run it.**
2. Write the new test with the kit and the templates (Section 4), in the right tier, with a `// covers:` tag.
3. Run **only the new file**: `pnpm test:file <new file>` (seconds).
4. Do the mutation check (break the code or invert the assertion → it fails → restore).
5. Fill the ledger rows. Delete the old file (or rename it, for MOVE-RELEASE / REWRITE-SYSTEM).
6. Next file. Every ~20 files: `pnpm test:changed` for the package.

Mechanical codemods first, to save agent time (`scripts/test-kit/codemods/`):
- `rename-tier.mjs`: applies the MOVE-RELEASE / REWRITE-SYSTEM suffix renames from the CSV;
- `replace-startDaemon.mjs`: rewrites `startDaemon({...})` + `PipeClient` usage to `inProcessDaemon({...})` where the
  options map 1:1 (`simTask`, `simStepMs`, `idleMs`, `handshakeMs`, `largeDiffBytes`, `diffNote`, `version`) and flags the rest
  for a manual pass;
- `replace-sleeps.mjs`: turns `await sleep(n)` / `await new Promise(r=>setTimeout(r,n))` into `await clock.advance(n)` and
  adds `useTestClock()`; flags the files where time comes from code that doesn't accept a clock (those need a small
  source change to inject one, which the agent makes);
- `unique-paths.mjs`: replaces hard-coded pipe names and temp paths with `uniquePipe()` / `tempDir()`.

### 7.4 Step D: verify once, at the end of each lane

- `pnpm test:fast` for the lane's packages, plus `ledger.mjs check`, plus `coverage-map.mjs` for the lane's areas.
- The full `pnpm test` runs **once**, at the very end (Phase 5), and must be ≤ 3 min.

---

## 8. Work breakdown for agents

Shared rules for every agent: `docs/handoff/00-START-HERE.md` §3 (no commits/pushes, no downloads without approval, no
security changes, no owner profile, no killing unknown processes, no timeout raises, report with evidence). Each agent
edits ONLY its lane's files.

**Order:** Lane 1 first, alone (everyone depends on it). Then Lanes 2–7 **in parallel** (they touch different folders).
Lane 8 last.

### Lane 1: Foundation (runner + test kit + scripts). BLOCKS all other lanes

Files: `vitest.config.ts` (new, root), `packages/test-kit/**` (new), `scripts/run-tests.mjs`, `scripts/test-kit/**` (new),
the root `package.json` scripts, `tests/system/budget.json` (new), `docs/test-migration/**` (new).

Steps:
1. Create `packages/test-kit` with every export in 3.3. `inProcessDaemon` must boot in < 600 ms (measure it and print the time).
   `fakeRuntime` implements the same 10 methods the live adapter suite uses.
2. Root `vitest.config.ts` with the fast/system projects (3.2) and aliases. Keep the package configs for now.
3. Fast guard, budget reporter (**warn-only** in this lane), test linter.
4. `run-tests.mjs` and the scripts in 3.4.
5. `inventory.mjs` → `docs/test-migration/inventory.csv`; `ledger.mjs init` → the per-area ledgers; the 4 codemods.
6. `coverage-map.mjs` reading the `// covers:` tags against Section 5's required counts.
7. Write 3 example tests (one per template in 4.2) as living references in `packages/test-kit/examples/`.
8. Prove the foundation: the example tests pass; `pnpm test:fast` on **one already-fast package** (e.g.
   `packages/shared-contracts`) through the new root config gives the same pass count as before and prints timings.

PASS: inventory covers 1,098 files; ledgers created for every area; `inProcessDaemon` boot < 600 ms; the fast guard throws on
a spawn (a test proves it); the budget reporter prints the slowest 10; `test:changed`, `test:failed` and `test:file` work.

### Lane 2: Daemon (`apps/daemon/tests/**`, 132 files)

Areas: BOOT, RPC, CONN, PERM (daemon side), EXEC (daemon side), DB-durable, BROWN (daemon side), SWARM (daemon side).
Run `replace-startDaemon` + `replace-sleeps` + `unique-paths`, then manual passes. Expect about 120 fast files and **≤ 6 system steps**
(real boot, durable restart, real pipe between processes, brownfield real baseline), placed in
`apps/daemon/tests/daemon.system.test.ts` as ordered steps. Delete `tests/bootstrap/m1-electron.test.ts` (REPLACED-BY-SMOKE).
Small source changes are allowed only to **inject a clock or a fake** (no behaviour change).
PASS: the daemon fast project takes ≤ 15 s; the system file takes ≤ 15 s; ledgers complete; coverage ≥ the Section 5 minimums.

### Lane 3: Planner, sandbox, git-engine, integrator (`packages/{planner,sandbox,git-engine,integrator}`, 226 files)

Areas: PLAN, WORKTREE, SANDBOX, VERIFY (integrator). Turn `fileParallelism` back on (it's removed with the package configs).
Real git and the real pool go into **one** system file per package (as steps), using `gitRepo()` templates. Tier C live:
one system file, one token, all rules.
PASS: these packages' fast tests take ≤ 15 s; the system files take ≤ 15 s each; ledgers complete; coverage minimums met.

### Lane 4: Renderer + plugin + fused app (`apps/renderer/**`, `apps/opencode-plugin/**`, `packages/test-kit/src/fused-app.ts`, `tests/system/fused-app.smoke.system.test.ts`)

Areas: SWARM, PLUGIN, APP. DOM-only tests → `happy-dom` (needs owner approval for the dependency; if not approved, use
the renderer's existing mount helpers on node). The 11 `chromium.launch` files → **one** `reef.system.test.ts` on the shared
browser, with steps for canvas mount, a11y, replay and the graph. Add the `data-testid`s. Build the fused-app fixture and the 7-step smoke
journey (Section 6). Delete `apps/renderer/tests/app/embed-mode.test.ts` and `live-port-roundtrip.test.ts` and the
plugin's old-window bits (REPLACED-BY-SMOKE).
PASS: the smoke passes in ≤ 45 s; renderer + plugin fast tests take ≤ 15 s; ledgers complete.

### Lane 5: Data and contracts (`packages/{db,shared-contracts,ipc,providers,runtime-adapters,shared-observability}`, 248 files)

Areas: DB, CONTRACTS, IPC, CONN (providers), RUNTIME. db: one migrated **template DB file** built in setup and copied per
test, or `:memory:` + migrate. shared-contracts: **MERGE** the 38 files into table-driven tests per schema family. Runtime
adapters: everything against `fakeRuntime`; the live suite and conformance → MOVE-RELEASE.
PASS: these packages take ≤ 15 s fast; coverage minimums met (contracts ≥ 90 %).

### Lane 6: Remaining packages (`packages/{discovery,intake,verifier,worker-loop,governor,test-env,ship-deploy,steering,brownfield,meta-lab,portability,spec-expansion,dictation,investigations,completeness-gate,research-engine,mcp-server,sim}`, ~430 files)

Areas: INTAKE, SPEC, EXEC, VERIFY, BROWN, STEER, SHIP. Mostly KEEP + `replace-sleeps`. Governor's Playwright installer test
→ MOVE-RELEASE.
PASS: the whole group takes ≤ 20 s fast; ledgers complete.

### Lane 7: e2e, scripts, desktop, spikes (`tests/e2e/**`, `scripts/**/*.test.*`, `apps/desktop/tests/**`, `spikes/**`, `benchmarks/**`, `corpus/**`)

- `tests/e2e`: the review-trials, perf-scale, security-audit, m6-exit-gate, docs-parity and packaging folders → `*.release.test.ts` (not deleted).
  `full-lifecycle` + `tests` → **at most 3** system journey files on the shared daemon (greenfield, resume, brownfield),
  reusing `scripts/e2e/run-smoke.mjs` scenarios as the source of truth.
- `apps/desktop/tests`: keep only the ready-file pid check + updater park logic as fast tests (AREA-DESKTOP); delete the rest
  (REPLACED-BY-SMOKE).
- `spikes/**`: DELETE (ledger: "spike finished; decision in product").
- `scripts/opencode-fork/*.test.mjs`, `scripts/harmony.test.mjs`, `scripts/bin/ef.test.mjs`: move into the fast project (vitest);
  the conformance run → `gate:release`.
PASS: no test launches `apps/desktop`; the e2e system journeys take ≤ 45 s total; the release tier is listed in `gate:release`.

### Lane 8: Lock-in (after Lanes 2–7 report DONE)

1. Delete the 36 package `vitest.config.ts` files; package `test` scripts become `vitest run --project fast --dir <pkg>`
   (or are removed).
2. Budget reporter → **failing mode**. Test linter → part of `pnpm test`.
3. `ledger.mjs check` and `coverage-map.mjs` → both green.
4. `pnpm test` **three runs in a row**: each ≤ 3 min, 0 failures, 0 FLAKY. Record the times.
5. `pnpm test:coverage` meets every minimum in Section 5.
6. Turn on `isolate: false` per fast project where its tests stay green (measure before/after; keep it only if faster).
7. Update `docs/handoff/00-START-HERE.md` rule 11 to: *"While working run `pnpm test:changed`; before DONE run
   `pnpm test` once; after a failure run `pnpm test:failed`."*
8. Write `docs/TESTING.md`: a short version of Sections 3–5 for future agents.

---

## 9. Budget math

| Part | Estimate |
|---|---|
| Shared compile (one process, source aliases, cache) | 25–40 s |
| Fast tier: about 950 files × about 0.15 s / 10 workers | 15–20 s |
| System tier: about 25 files, 4 shards, daemon/browser/app booted once per worker (about 20 s) + steps | 90–110 s |
| Lint + inventory checks | < 5 s |
| **Total `pnpm test`** | **≈ 2.5–3 min** |
| `pnpm test:changed` (one-package change) | 5–30 s |

### 9.1 Measured (Lane 8A, 2026-12-09, shared machine load)

Import-cost choice on the same file set (packages/db, providers, discovery fast tests: 114 files, 620 tests, all passing in each run):

| Config | Duration | Result |
|---|---|---|
| threads, isolate true (before) | 45.1 s | 620 passed |
| threads, isolate false | 14.6 s | 620 passed; segfaults (exit 139) on intake and portability in other runs |
| forks, isolate true | 32.9 s | 620 passed |
| **forks, isolate false (chosen)** | **14.3 s** | **620 passed** |

Fast tier, final run: every package under `packages/` except planner, sandbox, git-engine and integrator, with the chosen config (`node node_modules/vitest/vitest.mjs run --project fast <dirs>`):

- Wall time: **23.2 s** (vitest duration; was 63.4 s before this lane). Exit code 0.
- Files: **370 passed, 0 failed**. Tests: **2089 passed, 0 failed, 1 skipped**.
- Files at or over 2 s under full-tier load: 6; at or over 4 s: 0. Some files are faster alone than in the full run (hint-ladder: 0.9 s alone, 2.7 s in the full run), so the budget reporter warning is partly load.
- Ten slowest fast files: investigations sweeps 3.3 s; verifier binder check-roles 2.9 s; intake registry-phase0 2.8 s; runtime-adapters acp permission-budget 2.5 s; meta-lab evals runner 2.3 s; ipc streams pipe 1.9 s; db search fuzz 1.9 s; spec-expansion collapse-scale 1.7 s; spec-expansion project-state 1.5 s; db swarm-events-repo 1.5 s.

What moved out of the fast tier, and why (each still runs in the system tier):

- Real database files that the product requires, or that the test checks on disk: db grants grant-protocol (the grant pair refuses in-memory databases by design); db secret-purge (`VACUUM INTO` backups); db migrations failure-isolation (backup files); db read-models scale (a 10 ms board-read timing check); ship-deploy live-migrations six-phase (SQLite online backup with checksum); sim m0 (the disk-backed simulator runs, the p99 timing check and the 10-run sweep).
- Real processes: test-kit examples daemon-rpc (spawns daemons).
- Restart checks: steering budget-stops resume and ladder (the stop-event store opens a project state file per store); steering router crash-restart test (now in message-router-restart.system.test.ts; the other 21 router tests stay fast, using a shared support module).
- Everything else that was file-bound now uses `:memory:`: the steering question-arbiter harness, steering durable-wire (its disk check is a system test), and discovery-core (which keeps a file only for its two reopen tests). verifier check-roles now imports only the gate module, which avoids loading the TypeScript compiler.

Open items, not fixed in this lane:

- packages/sim/tests/m0/m0.system.test.ts: "survives a real WAL file, lock, CAS rename, and named-pipe restart" fails (run.passed is false for seed 9901 in disk mode), and "passes 500 memory runs and 10 on-disk crash runs" fails (10 disk runs). Both fail before and after the tier split, so the split did not cause them. The sweep is also close to its 30 s system timeout.
- Resolved earlier: the 9 PipeWrap files now pass (a lazily created process.stdin handle is touched before the handle snapshot in the kit's setup-hooks.ts), and steering durable-wire passes in memory.

Lint, whole repo (report-only): R1 132, R2 0, R3 7, R4 32, R5 19, R6 96, R7 0.

L7 draft facts (2026-12-09; not the quiet proof). Every Lane 8A number above stays. `pnpm test` ×3 and `pnpm gate:release` were not run. The measure lock was not taken.

| Item | Status | Number to keep | Newer fact |
|---|---|---|---|
| 08 packages fast | DONE | 628 passed, 0 failed, 26.65s | No newer run. Stays DONE. |
| 07 daemon fast | PARTIAL | 317 passed, 0 failed, 23.38s; ten slowest files each ≤ 0.84s | Fast wall is not improved (≤ 15s still open; import ~54% and transform ~35% on that baseline). A later run of 78.45s / 292 passed / 37 failed is INVALID: tracked `apps/daemon/src` was restored from HEAD and uncommitted daemon source was wiped. That source wipe is an open blocker. |
| 09 renderer + plugin fast | PARTIAL | 1146 passed, 0 failed, 32.62s; ten slowest files each ≤ 1.53s; import ~75% | No newer wall. Target ≤ 15s still open. |
| 09 reef | PARTIAL | 42/42 in 21.27s | No newer run. Target ≤ 15s still open. |
| 09 fused-app smoke | PARTIAL | file 78.03s; step 1 PASS 2487ms; steps 2–7 BLOCKED on that run; step 7 relaunch 2775ms | Opener fixed in code (`openProjectFromLaunchArgs`). Official ≤ 45s run NOT done: the owner's EF Harness electron is running. Unofficial run: 2.47s, 7 skipped. That unofficial run does not replace 78.03s. Steps 3 and 6 remain product gaps: starter is not in the embed; permission card is harnessd permissionCards, not chat. |
| 10 lock-in | PARTIAL | proof not run; 35 vitest configs deleted in prep; 124 DROPPED rows, 0 flagged NEEDS-OWNER | Proof not run. |

## 10. Risks

| Risk | Mitigation |
|---|---|
| Fakes hide real bugs | Every area keeps its system step on the real OS, and the release tier runs the full real checks before any release |
| The shared daemon/browser/app leaks state between tests | A new project/context per test; the open-handle check; a leak fails the test, it isn't retried |
| The ledger is filled carelessly ("DROPPED") to go faster | `DROPPED` needs a reason; Lane 8 reviews every DROPPED row; the coverage map + v8 minimums catch real gaps |
| `inProcessDaemon` behaves differently from the spawned one | One system step boots the real process and runs the same RPC smoke |
| Windows Defender slows compiling | Optional **owner** choice to exclude the repo folder (a security trade-off, so the owner decides); the plan doesn't depend on it |
| The `happy-dom` dependency isn't approved | Use the renderer's mount helpers on node; the system Reef file still checks the real DOM |

## 11. Success criteria (final)

1. `pnpm test` ≤ **3 min**, three runs in a row, 0 failures, 0 flaky.
2. `pnpm test:changed` ≤ **30 s** for a one-package change.
3. Every area in Section 5 is covered (`coverage-map.mjs` green) and the v8 minimums are met.
4. Every old test has a ledger row: MIGRATED / MERGED / MOVED-RELEASE / REPLACED-BY-SMOKE / DROPPED (+reason).
5. No fast test spawns a process (the guard proves it); no test launches the old `apps/desktop` window.
6. The fused-app smoke journey passes in ≤ 45 s and covers the main user flow.
7. One vitest config, one `pnpm test` command, and the budget reporter in failing mode.

**L7 status (draft; proof not run).** Criteria 1–7 are not closed. `pnpm test` ×3 and `pnpm gate:release` were not run. The measure lock was not taken.

1. Not run.
2. Not run.
3. Not run in this pass (`coverage-map.mjs` and v8 minimums not measured here).
4. Not re-audited in this pass. Prep count remains 124 DROPPED rows, 0 flagged NEEDS-OWNER.
5. Not re-proven in this pass.
6. Not met. The opener is fixed in code. The official ≤ 45s run was not done because the owner's EF Harness electron is running. An unofficial run was 2.47s with 7 skipped. The prior file duration remains 78.03s (step 1 PASS at 2487ms; steps 2–7 BLOCKED on that run; step 7 relaunch 2775ms). Steps 3 and 6 remain product gaps: the starter is not in the embed; the permission card is harnessd permissionCards, not chat.
7. Prep only (35 per-package vitest configs removed; `EF_TEST_BUDGET=strict` set in `scripts/run-tests.mjs`). Fail-on-overrun at proof: not measured.

Daemon fast wall is not improved. Baseline remains 317 passed, 0 failed, 23.38s. A later run of 78.45s / 292 passed / 37 failed is invalid because tracked `apps/daemon/src` was restored from HEAD and uncommitted daemon source was wiped. That source wipe is an open blocker. Packages (08) stay DONE: 628 passed, 0 failed, 26.65s. Lock-in (10) stays PARTIAL.
