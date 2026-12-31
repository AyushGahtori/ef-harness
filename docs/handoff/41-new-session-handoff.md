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
`windows-spawn-experiment` passed on `3dab04be`. `windows-proof`: see 1 below.

## Left to do, in this order

### 1. Get `windows-proof` green: done

Full run 53018194721 on `0816e004`: 15 of 19 jobs passed, among them `desktop-smoke` (step 9), `speed`, `sandbox-guard`,
`installer` and `whole-path`. The four that failed had three causes, all fixed since:

- **EPERM when a test deletes its folder.** Real leaks are closed (`fe79489f`). The rest was Node 24, which ignores
  `maxRetries` of `rmSync`: the test kit now makes it work (`honourRemoveRetries`, `packages/test-kit/src/temp.ts`).
- **`guard-retry`** left a database open; **`combination-repository`** wrote each table in its own transaction.
- **`spec-critic-landing` over 30 s.** The first build went from 29.6 s to 17.2 s, alone on the machine: fewer git
  starts, the sandbox questions and the folder helper start beside the build, no PowerShell for an answer that cannot
  matter. The limit is unchanged.

Full run 53026064296 on `44d7aa9b`: 17 of 19 jobs passed, start 521 ms. Fixed since: on a busy PC `where.exe` ran out of
time, so an installed CLI counted as missing and Antigravity's retry got a new folder (EF now looks on the path itself);
two tests left reader connections open; the answer folders use EF's safe delete.

Full run 53029084736 on `f8f6b1df`: 18 of 19 jobs passed, start 375 ms. The one failure was `spec-critic-landing` again, 36 s.
Since then a build no longer waits 3 s for a `gh` without Copilot, 5 s
for a missing Claude Code (Linux, Mac) or up to 3 s for `docker info`, and starts 159 git programs, not 209: EF reads a
branch's commit from git's files (`packages/planner/src/sequential-runner/ref-files.ts`). On an equally slow machine the
test took 26 s, before the Docker change. Full run 53036304908 on `f8dfac80`: 17 of 19 passed. `spec-critic-landing` failed again, on a fast machine: at the start of
a group every program start takes twice as long. `spawn-times.mjs --group 3/4 ef-spec-` records exactly that. One process
now removes all finished folders of a build, instead of Node, PowerShell and a compiler for each (`95cee30c`): alone the
test takes 10.7 s, at first 29.6 s. `speed` failed on "50 workers DB write", p99 88 ms against 50; it passed in the three
runs before and is 5 to 9 ms here. One slow disk moment in its eight rounds is enough; the test now names the slow round.

Full run 53040573059 on `95cee30c`: 17 of 19 passed, start 604 ms. `spec-critic-landing` is fixed: 18.8 s in its group. Three
other tests failed, each fixed since:

- `deployed-smoke`: the deploy check gave a page's script 50 ms of real time, so a busy PC failed a healthy page. Now 1 s.
- `slo-300-entity-export`, 102 ms against 100: an export started git to ask for a path that is always the same.
- `message-router`, 36 ms against 10: 1 to 3 ms alone, so it runs in the `one-at-a-time` group, with the same limit.

**Every release test now runs on Windows** (group `release`, four parts). 134 of 166 release files were in no group. On Linux
seven of them failed for real: `task-walk-disk` (its expectation was older than `f8fa2796`) and six that still banned the
word Antigravity. Those now read `scripts/antigravity-rules.json`: never skip permission questions, never read its Google
login. Two leftovers of the ban do not touch the app: `packages/providers/src/policy` (unused by the daemon) and the Gemini
connection's own guard against starting another program.

**Green.** Full run 53047063605 on `f4986db2`: 22 of 23 jobs passed, start 617 ms. The one failure was a missing step: the
`release` group did not patch the upstream copy. With it, run 53049547155 on `359f42af` passed that part, 153 of 153. No
single run has all 23 green yet. Three release tests are skipped there: they need a real model or record a run by hand.
"50 workers DB write" (p99 88 ms once, limit 50) has not come back in two runs; its cause is not proven.

`windows-slow-tests.yml` times single tests: it runs
when that file changes.

`node scripts/replay-report.mjs` works again and fails: 22,654 tokens against a baseline of 17,001 from 6 December. Uncached
input is 3,259 against 3,029, output is lower, the lowest task score went from 8 to 6. The owner decides on a new baseline.

### 2. Faster start: done

375 to 631 ms (medians of six runs) on GitHub's Windows machines, budget 800 ms. TypeScript and axe-core load when first used
(`apps/daemon/scripts/lazy-packages.mjs`). `slo-startup-ipc` and `perf-scale-certification` now time the shipped backend:
it does not contain the pipe server and PowerShell lock they timed before.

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
- Done in the cloud, on Linux and Windows: one continuous run with the stand-in as the only connection, from idea to
  finished app (`apps/daemon/tests/bug-gate/antigravity-only.system.test.ts`). The answers are scripted, so it proves
  EF's side only. A lost conversation starts again in full, and EF's `ef-agy-answer-*` folders are removed.
- Limits today: text only, no pictures; no new packages during a merge.
- Last: one full build in the real app with only Antigravity connected.

Code: `apps/daemon/src/connections/cli-antigravity-policy.ts` (warning, stop rules), `cli-command-catalog.ts`,
`cli-structured-turn.ts`, `apps/daemon/src/execution/antigravity-{build,job}.ts`.

### 4. Cute ocean theme (approved idea, pictures of two screens shown, waiting for the owner's answer)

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

- About 513 lint issues; final audit score 66 of 71.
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
