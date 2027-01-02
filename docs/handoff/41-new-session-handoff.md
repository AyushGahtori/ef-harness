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
`release` group did not patch the upstream copy. With it, run 53049547155 on `359f42af` passed that part, 153 of 153.  Three release tests are skipped there: they need a real model or record a run by hand.
"50 workers DB write" (p99 88 ms once, limit 50) has not come back in two runs; its cause is not proven.

**All 23 jobs green in one run: 53187530220 on `893d892b`, 1 January 2027, start 598 ms.** Before it, the same day: 53154139532 (21 of 23), 53159935987 (21 of 23), 53184061422 (22 of 23, start 596 ms).
What they found is fixed: a backend stopped by a helper that ends while EF writes to it, a constant lost in a clean-up, and
the project setup, which started git 213 times in the slowest test and now 124 times.

`tests/e2e/tests/m4-exit-gate.release.test.ts` can fail on a small machine when other heavy tests run beside it: it measures
"stops within 2 s". Alone it passes, and on Windows too. `m1-exit-gate` needs a screen (`xvfb-run -a` on Linux).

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

### 4. Cute ocean theme: done

`f627488c`. Opening screen that wakes up (`opencode/packages/desktop/src/renderer/startup/splash*`), a sleeping creature on
empty pages, the Reef's characters for finished, failed and "needs you", sea floor around EF Center, Board and Office, small
touches on progress bars (`apps/renderer/src/ocean/`). Chat, code and settings are unchanged. The app's own "Reduce motion"
setting now reaches EF Center. All 13 steps of the walk through the real desktop app passed with it (Linux).

### 5. Later: done as far as the cloud allows

| Work | State |
|---|---|
| Undo in chat for a kept quick fix; "no password wanted" in every language; password reset in generated apps; research through Wikipedia when the AI has no web search | `ef72a490` |
| Final audit | 68 of 71 broken apps caught, 0 of 26 good ones called broken (`41c2dfd8`). The other three break something their plan never asks for, so a real plan gives nothing to check against |
| Lint | `npx eslint .` finds nothing (was 513) |
| Low guard | Other attempts and EF's own processes are closed to it, proven on Windows (run 53153033872) |
| A helper program that ends while EF writes to it | No longer ends the backend (`a1d1fb03`) |

Not proven, or open:

- **Password reset:** no built app was run with the new screens by a real model. If sign-in joins a plan later, only the two
  files arrive, not the npm script and the README lines. Projects that exist already get neither.
- **Wikipedia research:** works against the real site (`wikipedia-live.yml`); for unusual kinds of app the finds are so-so.
- **Guards** (`spikes/windows-sandbox/REPORT.md`): `AppData\LocalLow` stays writable (closing it needs a lasting change in the
  user's own Windows profile: the owner decides); guarded code can end the user's other programs; under the strict guard it
  can delete, not change, files in another attempt's folder.
- The real cache rate with a paid API. The owner said DeepSeek cannot be used for now.
- One live build that ends green with a real AI, in the real app.

### 6. A big app with a real model: under way (2 January 2027)
The owner asked for a run of the real app with Haiku as the model and a big app: management of a small animal clinic
(sign-in with three roles, calendar, visits, vaccinations, stock, bills, reports; 8 features, 86 tasks). Haiku helpers
answered every request of EF through a local mailbox; nothing was scripted. What it found, all fixed with tests:
- **A worker's brief was mostly project rules.** The brief was cut from the end, so all 78 written tasks lost steps, edge
  cases or tests and 96% was rules. Now the task comes first and whole, about 70% of the text (`execution/task-brief.ts`).
- **The 30-minute planning limit** counted from the start. It now counts from the last finished piece of the plan.
- **"Too big" refusals** counted the rules of the whole app as part of the task. They no longer do.
- **Spending limit:** what is finished is kept and the chat says why planning stopped.
- **Cache:** the walk-throughs of a plan share their opening: 17% to 32%, worked out on this run's requests, not yet
  seen live. Task texts were at 78%.
- **Repairs of a plan** ran one after the other, over a minute each. They run side by side now.
- **Stopping the backend** took 15 s while it planned. It now takes about a second.
- **False alarms:** an address with two makers, a route without a contract, a risk without a test.
- **Chat:** goes on in the same chats after a reload, and shows what EF does while it happens.
- **Start page:** without a page at `/`, people started at `/reset-password`, the first by name. They start at sign-in now,
  and land on the page that does the most work.
- **A wiring task that only edits files of the app's last task** could never be built. Its work goes to the feature's
  integration task.
- **Closing the app during a long plan** counted as a failed attempt; the third time EF gave up. It no longer counts.
- **A kill while `steering-focus.sqlite` was being made** left half of its tables, and no later start could show the
  project. The tables are now made in one step, and a half-made file without content is made again. Same for the code index.
- **After a full restart** a run that goes on writes into the last chat again (tested, not yet seen live).

Open:
- A quality target ("under 300 ms") is only a note in the plan. EF never measures it and says so as a warning (G7).
- A freeze of 2 to 4 s in the backend between the last task text and the walk-throughs, and right after a start with a big
  plan. The cause is not known yet.

### Only the owner can do

Installer certificate, `[owner name]` and `[contact address]` in `docs/privacy.md`, a decision on the Copilot sign-in
(it uses another app's identity, against GitHub's terms), personal paths in the git history, the merge to `main`, a new
replay baseline (see 1), and `AppData\LocalLow` (see 5).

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
