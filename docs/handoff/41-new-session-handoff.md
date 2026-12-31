# Handoff: launch-ready work, 31 December 2026

Everything a new session needs to go on. All work is on branch `claude/vigilant-faraday-n1es51`. `main` and
`feat/backend-plan` do not have it. Nothing is uncommitted, and no agent is running.

## The goal

EF Harness ready to launch: builds work from a description to a finished app on Windows, every AI connection works for
every job, prompt caching stays above 95%, the app opens fast, and it looks cute, readable and clean.

## Done

| Work | Commit |
|---|---|
| Prompt caching: every provider's request only grows at the end (`40-prompt-cache-spec.md`). Simulated warm hit rate 92–95%; the real rate is unproven | `51d52194` |
| Package requests by workers, and a spec check with one repair at landing | `51d52194` |
| Reef redesign and its animations | `3fb8827b`, `2a235b58` |
| EF Center: one connection indicator at the top right, any budget from $10 up, larger text | `d9d9afd9` |
| Faster backend start, first part | `e3371783` |
| Chained `&&` build commands under the Windows guard | `5b215f98` |
| Windows guard, low mode: tools the strict guard stops with `spawn EPERM` run at low integrity before any unguarded run | `3dab04be` |
| Antigravity for every job, behind a warning the user accepts | `b9b7c3d8`, `73dc5ddf`, `3d6107d4`, `dba1744c` |
| Audit database closed, plain words for new reasons, safe deletes | `de934f31` |

Windows runs on GitHub: `windows-start` passed on `51d52194`, `windows-walk` passed on `51d52194`,
`windows-spawn-experiment` passed on `3dab04be`. `windows-proof` failed on `b9b7c3d8`; the list is below.

## Left to do, in this order

### 1. Get `windows-proof` green

Failures of run 52963539816. Job logs: `gh api repos/AyushGahtori/ef-harness/actions/jobs/<id>/logs`.

- **EPERM when a test deletes its temporary folder.** Files are still open. `openHarnessDatabases`
  (`apps/daemon/src/bootstrap/databases.ts`) also opens `readers`, which these tests never close:
  `tests/execution/antigravity-build`, `tests/pipeline/plan-checks-connected`, `tests/execution/dependency-grant`,
  `tests/execution/spec-critic-landing` (all `apps/daemon`, `.system.test.ts`). `plan-checks-connected` also leaves
  `steering-focus.sqlite` and `job-objects.sqlite` open (`src/canvas/session.ts`). After a build the project's
  `telemetry.db` was open; `de934f31` fixed the final audit, but `src/execution/antigravity-job.ts` creates a check
  sandbox and seems never to close it. To prove a fix on Linux, list `/proc/self/fd` links into the folder just before
  the deletion: there must be none.
- **Desktop check, step 9** (`tests/system/fused-app.smoke.system.test.ts`, `setProjectLimit`): it looks for a label
  with "Project limit". The new field is `[data-budget="budget.setCap"]` (`dashboard/BudgetField.tsx`). Steps 10–12
  wait for it.
- **30 s time limits**: `spec-critic-landing` and `old-plan-setup.system.test.ts`. Find where the time goes first.
- **`tests/replay/swipematch-replay.system.test.ts`**: plan score 7.857 against 8, also on Linux and older than this
  branch's work. Find the lost item. Do not lower the 8.
- **Speed**: see 2.
- Fixed in `de934f31` but not yet run on Windows: `event-coverage`, `direct-deletes`, `launch-words`,
  `m4-worker-loop-adapters-pacing`.
- Known and unrelated: `compile-cache.system.test.ts` fails on Node's wording on Linux.

Then start a new full run on this branch and fix what it finds. It is also the first full run of the low guard, which
the experiment did not try with the product's protection of `node_modules`.

### 2. Faster start

The shipped backend starts in 899 ms (median) on GitHub's Windows machine. The budget is 800 ms: do not raise it.
Unfinished, untested work is in `f1e857f3`, taken out by `96aba0eb`. To go on: `git revert --no-commit 96aba0eb`.

- Print a figure per phase in `slo-shipped-backend-start.release.test.ts`.
- The boot record and the start-time query must begin before the rest of the bundle loads.
- `listening` must not wait for the start-time query (WMI, about 760 ms on a PC). Keep every lock rule: a second backend
  is still refused.
- `slo-startup-ipc` and `perf-scale-certification` time a PowerShell lock (1.4–1.7 s). Find out whether the shipped
  backend uses it at all, and what the tests should measure.

### 3. Prove Antigravity

Owner's decision: EF gives a clear warning, the user accepts the risk, and then Antigravity does every job as an API
does. Do not bring the planning restriction back. What stays: the user's own unmodified `agy`, started normally; EF
never reads the Google login, never hides what it does and never works around a refusal; never
`--dangerously-skip-permissions`; default model `gemini-4-hydrogen-high`.

Facts from the real `agy` 1.6.7 on Windows: whole coding tasks, a repair in the same conversation and the MCP file
`.agents/mcp_config.json` work; 92–93% of a resumed turn's input came from cache; a finished turn can have an empty
reply; with `--json-schema` the reply holds the answer twice; two tiny planning turns took 28 s; `result.usage` is
cumulative.

- On the user's PC, after asking: `node scripts/dev/agy-live-check.mjs --planning`. It failed once on the doubled
  answer, which `dba1744c` fixes; the repeat never ran. The coding check without the option passed.
- In the cloud: one continuous run with the stand-in as the only connection, from description to completed build. Until
  now planning and building passed separately.
- Start a new conversation without an error when a saved one cannot be continued after a restart, and remove EF's own
  `ef-agy-answer-*` folders on exit.
- Limits today: text only, no pictures; no new packages during a merge.
- Last: one full build in the real app with only Antigravity connected.

Code: `apps/daemon/src/connections/cli-antigravity-policy.ts` (warning, stop rules), `cli-command-catalog.ts`,
`cli-structured-turn.ts`, `apps/daemon/src/execution/antigravity-{build,job}.ts`.

### 4. Cute ocean theme (approved idea, not started)

The Reef is the style guide: pixel art, round creatures with helmets, soft glows, coral, bubbles, one sign and colour
per state. See `docs/plans/REEF-SWARM-SPEC.md`, `docs/plans/owner/EF_BRAND_PLAN.md` (Inko and the Deep Sea theme) and
`apps/renderer/src/swarm`.

- Opening screen: a little sea creature wakes up while EF connects.
- Empty pages: a sleepy creature and one short line.
- Finished, failed and "needs you" messages: the Reef's characters and signs, always with the same meaning.
- EF Center, Board and Office: the same colours, with coral and bubbles around the edges.
- Buttons and progress bars: small touches, like bubbles when something finishes.

Chat, code and settings text stay plain and easy to read. Animations stay light and respect reduced motion. Show the
owner pictures of one or two screens before changing the rest.

### 5. Later

- About 513 lint issues; 10 crash tests in `packages/sim/tests/m0` fail on Windows; final audit score 66 of 71.
- Undo in chat for a kept quick fix; "no password wanted" is understood only in English and German; no password reset in
  generated apps; research without web search.
- The low guard's gaps: `AppData\LocalLow` and other attempts' work folders stay writable; a guarded process can end
  other programs of the same user (reasoned, not measured).
- The real cache rate with a paid API. The owner said DeepSeek cannot be used for now.
- One live build that ends green with a real AI, in the real app.

### Only the owner can do

Installer certificate, `[owner name]` and `[contact address]` in `docs/privacy.md`, a decision on the Copilot sign-in
(it uses another app's identity, against GitHub's terms), personal paths in the git history, and the merge to `main`.

## How to work

- Commit and push only to this branch. No pull request unless the owner asks. `[skip ci]` in the message when no run is
  wanted.
- Delegate to save usage: simple work to the smallest model at high effort, medium work to the middle one. The main
  session plans, reviews every diff, reruns the tests and commits. Agents do no git writes, installs or full test runs,
  and two agents never edit the same files.
- Never loosen, skip or delete a check to get green. Say plainly what is not proven.
- Checks: `pnpm typecheck`, `npx vitest run <file>`, `node scripts/ci/run-shard.mjs check` (new Windows-only tests must
  be listed in `scripts/ci/run-shard.mjs`).
- Windows is proven on GitHub, not in the Linux container:
  `gh api -X POST repos/AyushGahtori/ef-harness/actions/workflows/windows-proof.yml/dispatches -f ref=claude/vigilant-faraday-n1es51`
- Ask before installing or trying a new EF version on the owner's PC, and never change its settings.
