# Testing in ef-harness

This repo uses **one root Vitest config** (`vitest.config.ts`) and **one runner** (`scripts/run-tests.mjs`). Tests are grouped into three **tiers** by file name only. Shared setup lives in `@ef-harness/test-kit`.

Run everything from the repo root. Node ≥ 22.13, pnpm ≥ 10.

## Draft lane facts (L7; proof not run)

Repo-wide proof is paused until the owner says "daemon source restore is done". This pass did not run pnpm test, pnpm gate:release, or tsc -b. The handoff's esbuild ENOENT on apps/daemon imports was not reproduced: 0 missing daemon imports in a static resolve, and the sceneRenderer fast run loaded and passed. Product source was not edited to fix it.

These are not a green lock-in. `pnpm test` three times and `pnpm gate:release` have not been run. The measure lock was not taken for this pass. STATUS stays PARTIAL for 07, 09, and 10, and DONE for 08. The finish line is not met.

- **Packages (08):** DONE. Fast 628 passed, 0 failed, vitest Duration 26.65s. No newer run replaces that. No newer run exists, and the same wait gate blocks quiet proof.
- **Daemon fast (07):** baseline remains **317 passed, 0 failed, 23.38s**. The fast wall is not improved (≤ 15s still open). A later run of **78.45s / 292 passed / 37 failed** is **invalid**: tracked `apps/daemon/src` was restored from HEAD and uncommitted daemon source was wiped. That source wipe is an open blocker.
- **Fused-app smoke (09):** the project opener is fixed in code (`openProjectFromLaunchArgs` in `packages/test-kit/src/fused-app.ts`; a missing Open project button is not success). The official ≤ 45s run was not done because the owner's EF Harness electron is running. An unofficial run was **2.47s with 7 skipped**. The prior file duration remains **78.03s** (step 1 PASS at 2487ms; steps 2–7 BLOCKED on that run; step 7 relaunch 2775ms). Steps 3 and 6 remain product gaps: the starter is not in the embed; the permission card is harnessd `permissionCards`, not chat. Smoke stays paused. No Electron was launched.
- **Lock-in (10), measured 2026-12-11 on `tests/migration-finish`:** PARTIAL. 0 per-package vitest configs. Ledger 6013 rows, 0 errors. Coverage 115/115. Lint 0 violations. Tooling self-tests 63 passed. `pnpm test` once: wall 282.1 s, fast tier 279.9 s (over the 60 s cap), 376 failed / 3914 passed. Not run three times. `tsc -b` exit 2, 8 daemon errors. Smoke not launched: owner Electron is open. Numbers and the product seam are in `docs/handoff/10-final-test-lockin-REPORT.md` and `docs/handoff/21-tests-migration-final-REPORT.md`. `docs/plans/TEST-SPEED-PLAN.md` and `docs/handoff/00-START-HERE.md` are not in this worktree.
- Renderer + plugin fast (prior, unchanged): 1146 passed, 0 failed, 32.62s. Reef (prior, unchanged): 42/42 in 21.27s. Do not claim that combined command is now ≤15s.
- Prior-resume locked measurements from `docs/test-migration/PARALLEL-STATUS.md` (2026-12-10 00:46), not runs executed for this report:
  - Reef newer locked run: 42/42, official Duration 12.24s, budget file time 10.56s. A restore run of 15.44s was not the locked number. ≤15s is met on 12.24s only. The earlier 21.27s number stays.
  - Later split walls, not merged into the 1146 count: plugin fast 427/0 in 13.94s; renderer fast 824/0 in 12.01s; gui.system.test.ts alone 9.76s, 12/0. sceneRenderer.test.ts file budget is 0.58s (7/0, exit 0, 2026-12-10 18:52). The 27.81s vitest Duration on that command is process time, import 79%. The earlier 2.50s figure is retired. No test edit.
  - Reef mutation, not a new wall: width expectation 960→961 failed (`expected 960 to be 961`); restored; restore run 42/0 in 23.71s (file 21.73s). Official reef wall stays 12.24s.
  - L3 code is paused. Proposal: `docs/test-migration/L3-SEAM-PROPOSALS.md`. `firstBootProbeFloorMs` already exists. The four vault release tests already throw: VaultSvc is stopped: owner runs `Start-Service VaultSvc` as admin. Owner action remains `Start-Service VaultSvc` as admin, then a re-run, and that re-run has not been done.
  - Ledger check, 2026-12-10: `node scripts/test-kit/ledger.mjs check` — 5999 rows, errors 35 → 33. Remaining: 19 empty desktop statuses and 14 missing rows. Invalid targets 0.

## Three tiers (how to pick one)

| Tier | File pattern | When to use | Per-test timeout | Per-file budget |
|---|---|---|---|---|
| **fast** | `*.test.ts`, `*.test.tsx`, `*.test.mjs` | Pure logic, fakes, **in-process daemon** RPC, no real `git` / subprocess spawns / browser launches | 5 s | **≤ 2 s** (warn at 1 s) |
| **system** | `*.system.test.ts(x|mjs)` | Real git templates, **one real daemon per worker**, one Chromium per worker, Tier C live, fused-app smoke | 30 s | **≤ 15 s** default (overrides in `tests/system/budget.json`) |
| **release** | `*.release.test.ts(x|mjs)` | Builds, installers, conformance, live keys, long integration | 300 s | Not part of `pnpm test`; run `pnpm gate:release` only |

**Rules of thumb**

- Default new behaviour to **fast** with kit fakes (`inProcessDaemon`, `fakeGateway`, table-driven `it.each`).
- Move to **system** only when you need real git, a real harnessd process, real sandbox tokens, or the shared browser — and keep **one expensive resource per worker per file** where possible.
- **Release** is owner/CI nightly material; never required for day-to-day `pnpm test`.

The fast tier uses `pool: "forks"`, `isolate: false`, and `fast-guard.ts` to block accidental `spawn` / `exec` in fast tests. System tier runs in up to **four balanced shards** (see `test-results/timings.json`).

## Commands (root `package.json` only)

| Command | What it runs |
|---|---|
| `pnpm test` | Report-only lint on changed tests → tooling self-tests (`node --test scripts/test-kit/*.test.mjs`) → fast tier → system tier (sharded) → `scripts/harmony.test.mjs` |
| `pnpm test:fast` | Tooling self-tests + fast tier (optional path filters passed through to Vitest) |
| `pnpm test:system` | System tier only (optional filters); shards from `tests/system/budget.json` |
| `pnpm test:changed` | `vitest related` on git-changed + untracked **source** files (fast + system projects) |
| `pnpm test:failed` | Re-runs files listed in `test-results/last-run.json` |
| `pnpm test:file <path…>` | Given test file(s); tier inferred from the name |
| `pnpm test:coverage` | Fast tier with v8 coverage (needs `@vitest/coverage-v8`) |
| `pnpm test:lint` | `node scripts/test-kit/lint-tests.mjs --changed-only` (report-only; use `--strict` on the script for exit 1) |
| `pnpm gate:release` | Release tier only (`node scripts/run-tests.mjs release`) |

**Also useful (not the main tiers)**

- `pnpm typecheck` — `tsc -b`
- `node scripts/test-kit/ledger.mjs check` — migration ledger completeness
- `node scripts/test-kit/coverage-map.mjs` — `// covers:` tags vs plan minimums
- `node --test scripts/test-kit/*.test.mjs` — test-tooling unit tests (included in `pnpm test:fast` / full `pnpm test`)

Direct Vitest (debugging one project):

```bash
pnpm exec vitest run --project fast path/to/file.test.ts
pnpm exec vitest run --project system path/to/file.system.test.ts
```

## Time budgets

Enforced by `packages/test-kit/src/budget-reporter.ts` (Vitest reporter on all projects):

- **Fast file:** warn above **1 s**, fail above **2 s** per file when `EF_TEST_BUDGET=strict` (default may be warn-only until task 10 lock-in; opt out with any other value for local debugging).
- **System file:** default **15 s** per file; per-file overrides in `tests/system/budget.json`. System tier wall clock target **≤ 120 s** across shards.

After each run, see `test-results/timings.json` (shard balancing) and `test-results/last-run.json` (failures for `test:failed`).

## `@ef-harness/test-kit` helpers

Import from `@ef-harness/test-kit` — do not hand-roll daemon, git, clocks, or browsers.

| Helper | Role | Minimal example |
|---|---|---|
| `inProcessDaemon` | Fast-tier daemon RPC without a child process | `const d = await inProcessDaemon(); await d.hello();` |
| `useTestClock` | Fake timers that advance without real sleeps | `const clock = useTestClock(); await clock.advance(120_000);` |
| `tempDir` | Scratch directory under repo temp rules | `const root = tempDir("my-feature");` |
| `uniquePipe` | Unique named-pipe path (no hard-coded `\\.\pipe\…`) | `const pipe = uniquePipe("daemon");` |
| `fakeGateway` / `fakeProbe` / `fakeProject` | Model/intake fakes | `const gw = fakeGateway({ script: [...] });` |
| `gitRepo` | **System only** — copy a pre-built template repo | `const repo = await gitRepo("node-app");` |
| `newPage` | **System** — shared Chromium from worker setup | `const page = await newPage(); await page.goto(...);` |
| `fusedApp` / `closeFusedApp` | Fused OpenCode + harness smoke | `const app = await fusedApp(); … await closeFusedApp(app);` |

Living templates (copy shape, not necessarily run in CI):

- `packages/test-kit/examples/permission-rules.example.test.ts` — fast, table-driven
- `packages/test-kit/examples/daemon-rpc.example.system.test.ts` — fast + `inProcessDaemon` + clock
- `packages/test-kit/examples/git-step.system.test.ts` — system + `gitRepo`

Full API surface: `packages/test-kit/src/index.ts`.

## How to add a test

1. Pick the tier from the table above; use the matching **filename suffix**.
2. Add a first-line tag: `// covers: AREA-XXX — short behaviour description` (area ids in `docs/plans/TEST-SPEED-PLAN.md` §5). Multiple lines allowed.
3. Start from the templates in **§4.2** of `docs/plans/TEST-SPEED-PLAN.md` or the `packages/test-kit/examples/` files.
4. If you migrate from an old test, update the matching row in `docs/test-migration/ledger/AREA-*.md` (`MIGRATED`, `MERGED`, `DROPPED: reason`, etc.) and run `node scripts/test-kit/ledger.mjs check`.
5. Run `pnpm test:file <your-file>` while iterating; then `pnpm test:changed` before push.
6. Prove the test catches regressions: briefly break the code or invert an assertion once.

**Never**

- Call `startDaemon`, `spawn`, `exec`, `chromium.launch`, or `_electron.launch` directly in test files.
- Add a new `vitest.config.ts` under a package or app.
- Raise timeouts, add retries, or `skip`/`only` to get green (lint rules R1–R7 in `scripts/test-kit/lint-tests.mjs`).
- Use `setTimeout` ≥ 50 ms in fast tests (use `useTestClock` instead).
- Import `apps/**` from `packages/**` tests (layer rule).

## Migration ledger and `covers` tags

- **Ledger:** one markdown table per area under `docs/test-migration/ledger/`. Each old `it`/`test` title gets a status and, for `MIGRATED`/`MERGED`, a `new file::test` pointer. See `docs/test-migration/README.md`.
- **`// covers:` tags:** consumed by `node scripts/test-kit/coverage-map.mjs` to ensure each area meets minimum behaviour counts from the speed plan.

Dropped tests are summarized for owner review in `docs/test-migration/DROPPED-REVIEW.md`.

## Common traps (from daemon / packages / UI migration handoffs)

### Daemon (`apps/daemon/tests`)

- **"state.db opened at …"** — use `inProcessDaemon`; do not boot a daemon outside the kit.
- **First RPC on a fresh daemon is slow (~0.5–1.5 s)** — share one daemon per file, not per test.
- **Real daemon start→ready can be 5–11 s under load** — system files should use **one** real daemon per file.
- **`retry:` in fixture objects** is fine; R3 applies to Vitest `retry`, not JSON fields.
- **Late event subscription in simulated builds** — replay from `since_seq: 0`.
- **Windows `EPERM` on temp cleanup** — child process, open DB, or watcher still holding the path; fix `afterAll`, do not retry `rm`.

### Packages (`packages/**/tests`)

- **~10 s system global setup once per run** — judge files by Vitest **per-file** duration, not total CLI time.
- **Real `git worktree`** on Windows should be ~0.2–1 s; slower usually means wasted setup.
- **`isolate: false` in fast** — reset module-level state per file (`vi.resetModules()` or explicit resets).
- **Never import `apps/**` from package tests.**

### UI / plugin (`apps/renderer/tests`, `apps/opencode-plugin/test`)

- **`--user-data-dir` does not isolate OpenCode CLI state** — use kit isolation patterns for ports and config.
- **`describe.concurrent` + global `expect` / `onTestFinished`** — use test-context APIs for cleanup.
- **One Chromium per worker** via kit `newPage()`; never `chromium.launch` in a test file.
- **`happy-dom` is not approved** — use renderer mount helpers or the shared browser.
- **Do not leave app windows on the owner's display** — verify no stray processes after system runs.
- **Do not launch fused-app smoke while the owner's EF Harness electron is running.** The official ≤ 45s run is still outstanding for that reason. An unofficial run of 2.47s with 7 skipped is not that proof. Steps 3 and 6 remain product gaps (starter is not in the embed; permission card is harnessd `permissionCards`, not chat).

## CI

`.github/workflows/ci-harmony.yml` runs `pnpm test` on Windows and Ubuntu (plus `typecheck`, `lint`, schema/diagram checks). Release tier is not part of that job.

## Further reading

- `docs/plans/TEST-SPEED-PLAN.md` — architecture, coverage map, budgets
- `docs/test-migration/README.md` — inventory, ledger, codemods, lint rules
- `scripts/run-tests.mjs` — runner behaviour and shard balancing