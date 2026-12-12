# Plan 30: the coding phase

Date: 2026-12-12. Status: plan only. No product code was changed. Base: `main` at `491ca95e`.

## 0. Short answer

The build engine already exists and is wired to the "Start build" button. It is not safe to spend money on yet:

- No coding attempt is recorded in any project database on this machine. The build path has never run here with a real model.
- Several faults would have failed a real run, or worse, reported success for broken code (section 3).

So the next work is not "write the agents from zero". It is: build a free fake world that runs the whole build in seconds, fix the engine against it, then plug OpenCode's own sub-agents in as the workers. Spend real money only twice, in stages (section 6).

Work happens on a new branch: `feat/coding-engine`.

## 1. What you asked for

| # | Requirement | Section |
|---|---|---|
| R1 | Spawn sub-agents on whatever API key or subscription the user has | 4.4, 4.6 |
| R2 | User picks model and thinking level, like in the architecture stage | 4.6 |
| R3 | User picks how many agents run at once | 4.5, 4.6 |
| R4 | A fixed architecture format so agent flow can be coded: first one initialises, then others work | 4.2 |
| R5 | Related work can go to the same agent | 4.5 |
| R6 | See what agents are doing, reusing OpenCode's sub-agent window and code | 4.4 |
| R7 | Separate worktrees: who creates them, how agents get tasks | 4.3, 4.8 |
| R8 | Task files say which commands to run and what to ask for | 4.3 |
| R9 | Agents can ask questions and find answers even when their wording differs, without dumping everything | 4.7 |
| R10 | Unanswered questions: ask the user or assume | 4.7 |
| R11 | Who merges, and the verification and test loops | 4.9, 4.10 |
| R12 | Fast, free tests for every part; only 1-2 real runs (about $17 each) | 5, 6 |

## 2. What exists today

- "Start build", `/build`, pause, stop, resume, permission cards and progress lines, from the plugin to `build.start`.
- A coordinator (`apps/daemon/src/execution/`, about 8,500 lines): Phase 0 scaffold, waves, one git worktree per attempt, static audit, red-before-green, clean-checkout verification, retries, squash onto a feature branch, merge queue, final audit.
- Two ways to run a worker: EF's own loop inside the daemon, and foreign agents over ACP (including a separate `opencode` process).
- Planned projects on this machine to test against (60, 70 and 162 tasks).
- Test kit: fake model gateway, fake runtime, in-process daemon, git repo templates, three test tiers. The coding-area fast tests run today in **11.5 s (99 files, 526 tests, all passing)**.

## 3. Findings

"Ran" means I executed it. "Measured" means read-only queries on the planned databases. "Code" means read, not run.

### 3.1 Would fail or fake a real run

| # | Finding | Evidence | Where |
|---|---|---|---|
| F1 | A task that depends on another task is built **without that task's code**. The attempt branches from `harness/integration`, which gets nothing until a whole feature lands after the loop. The build still reported "completed (2 accepted)". | Ran (real coordinator, fake worker) | `build-coordinator-task.ts:87` |
| F2 | A retry gets **no failure details**, only "Address prior verification findings strictly". It also starts again from a fresh base. | Ran | `compileNarrowBrief` |
| F3 | The initialise step ignores the architecture's stack. For Swipe Shop (architecture chose Next.js, Tailwind, Firebase, SQLite, Vitest) it writes `"dependencies": {}`, no `devDependencies`, and a server stub. Its only input is project title plus kind. | Ran the template with the same string | `build-coordinator-loop.ts:548`, `phase0/foundation-files.ts` |
| F4 | The scaffold's `typecheck` prints "ok" when TypeScript is not installed, and nothing installs it. `lint` and `build` only check that a file exists. Broken code can pass. | Code | `phase0/foundation-files.ts` |
| F5 | EF's worker tools `kb.*` and `harness.ask_owner` are described to the model as "Invoke <name>" with **no parameters**. `ask_owner`, `flag_blocked` and `dispute_test` only echo back. | Code | `native-worker-driver.ts` |
| F6 | Workers' search needs the **whole question** as one substring. 10 plain questions I wrote: **0 of 10** returned anything. The better search service requires every word: **1 of 10**. Any-word ranked search returned results for 10 of 10, with mixed quality. | Measured (same match rules as the code) | `native-worker-driver.ts`, `db/src/search/sanitize.ts` |
| F7 | Workers' lookup does not hide sealed checks, as the search service does. The record holds no test inputs or answers, but shows the requirement and function each hidden check targets. Whether its storage reference can be opened by another tool is not verified. | Code and measured | `native-worker-driver.ts`, `db/src/search/filters.ts` |

### 3.2 Missing for what you asked

| # | Finding | Evidence |
|---|---|---|
| F8 | All workers use one saved provider key and a fixed model per provider. Model and effort per level exist only for DeepSeek, hard-coded. OpenCode subscriptions are not used for coding (they are for planning). | Code |
| F9 | No "agents at once" setting for the build. One exists only for planning (`config/runtime-limits.ts`). The build takes its number from free RAM and the governor. | Code |
| F10 | Workers do not appear in OpenCode's sub-agent window. They run inside the daemon or in a hidden process. This also goes against your 2026-12-08 decision that OpenCode does the coding (`docs/plans/WORKTREE-ISOLATION-PLAN.md`). | Code |
| F11 | Waves run in lockstep (the slowest task holds the rest), and one failed task means no feature lands. | Code |
| F12 | No agent does the wiring or resolves merge conflicts. The integrator is called with empty wiring needs and an empty model result. | Code |

### 3.3 Cost

| # | Finding | Evidence |
|---|---|---|
| F13 | Task briefs have a median of 27,345 characters (about 7,000 tokens). The design says 2,000-6,000 tokens. **53%** is rule-code lines and **14%** is exact duplicate lines (universal rules appear twice). | Measured, 70 briefs |

For scale: $15 over 70-160 tasks is about $0.09-0.21 per task, retries included. Blind retries (F2) and padded briefs (F13) spend it first.

## 4. Design

One rule holds everything together: **the daemon decides and checks, agents only write code and ask questions.** The daemon creates worktrees, commits, runs checks and merges. An agent saying "done" proves nothing.

### 4.1 The flow

```
Start build (crew, agents at once, spend cap)
  -> Initialise: daemon reads the project file, writes the scaffold, installs once
  -> Gate 0: real typecheck, test and build must run and pass        (no model cost)
  -> Ready queue: a task is ready when the tasks it needs are merged
       worktree -> agent session -> ask/edit/check -> submit
       -> daemon verifies -> pass: merge   fail: same agent gets the findings
  -> Feature complete: wiring agent + journey check -> merge into harness/integration
  -> Final audit -> you approve landing on main
```

### 4.2 Initialise: the project file (R4)

The architecture stage must produce one machine-readable file, stored in the database and copied into the repo. The initialise step, every task brief and every check read it.

```yaml
# .ef/project.yaml  (schema ef.project/1)
stack: { language: typescript, runtime: node@22, framework: next@15, styling: tailwind@4, database: sqlite, auth: firebase }
packageManager: pnpm
dependencies: [next, react, react-dom, firebase, firebase-admin]
devDependencies: [typescript, vitest, "@types/node", "@types/react"]
commands:
  install: pnpm install
  typecheck: pnpm exec tsc --noEmit
  test: pnpm exec vitest run
  build: pnpm exec next build
layout: { features: "src/features/<feature>/", shared: "src/shared/", tests: "tests/" }
contracts: ["src/shared/contracts/"]
env: [{ name: FIREBASE_PROJECT_ID, secret: true }]
services: []
```

Rules:
- Planning is not publishable without a valid project file.
- The initialise step stays deterministic (no model, no cost). If a stack has no template, one senior agent does it as an ordinary checked task.
- A missing tool is a **failure**, never "ok" (fixes F4).
- For already planned projects, generate the file once (one small call) instead of re-planning.

### 4.3 The task file (R7, R8)

The daemon writes `.ef/task.md` into the worktree (ignored by git) and sends the same text as the agent's first message. Target: 2,000-6,000 tokens.

```markdown
# Task catalog-product-media  (attempt 1, junior)
## Goal
## You may edit            (exact paths)
## You may read
## Steps
## Rules for this task     (in words, each once, with its id)
## Done means              (the visible checks)
## Commands you can run    (from the project file, written for this computer's shell)
## Look things up
- ef_ask("your question, in your own words")
- ef_get("<id>")                 full text of one record
- ef_check()                     runs this task's checks
- ef_need_package(name, why)     you never install packages yourself
- ef_blocked(reason)             the task cannot be done as written
- ef_submit(summary)
## When unsure
Ask before you guess behaviour, names, data or rules. Never edit tests or weaken a check.
```

### 4.4 Workers are OpenCode child sessions (R1, R6)

Recommended: use OpenCode's own sessions as workers. You get its tools (read, edit, shell, grep), every connected provider or sign-in, model variants as thinking levels, and its sub-agent window.

| Step | Who | OpenCode call |
|---|---|---|
| 1 | Daemon makes the worktree and task file, asks the plugin to start a worker | existing host bridge, new `workers` ability |
| 2 | Plugin creates a child of your EF chat | `session.create({ parentID, title, agent: "ef-worker", model, permissions })` |
| 3 | Plugin moves it into the worktree | `session.move({ sessionID, directory })` |
| 4 | Plugin sends the task file and returns at once | `session.prompt` |
| 5 | Agent finishes (`ef_submit` or goes idle); plugin reports tokens | session idle hook |
| 6 | Daemon verifies; on failure sends findings to the **same** session | `session.prompt` |
| 7 | Stop or budget | `session.interrupt` |

Facts that shape this (read in the fork's code):
- A child session takes its parent's folder at creation, so the move in step 3 is required.
- The composer panel lists running descendant sessions. The sidebar hides them.
- The bridge's default request timeout is 120 s, so start and result must be separate messages.

**Unproven, spike first (all free with a fake model provider):**

| Spike | Question |
|---|---|
| K1 | Can a plugin create a child, move it to a worktree, and does the panel still list it? |
| K2 | Moving loads the new folder's plugins. Does EF's plugin then register a second project or start a second daemon? |
| K3 | Can permission rules limit edits to the task's paths without raising prompts nobody sees? |
| K4 | Are model variant and per-session token use honoured and readable? |
| K5 | What happens to running workers when the window closes? |

If K1 fails, the fallback is a top-level session per worker, opened in the worktree, with EF listing them. EF's own loop stays as the headless runtime and test driver.

### 4.5 How many at once, and reuse (R3, R5)

- Agents at once = smallest of: ready tasks, your maximum, machine slots (RAM), the provider's limit, the budget's pace.
- A continuous pool replaces waves: when one finishes, the next ready task starts (fixes F11).
- A task starts only after the tasks it needs are merged, and branches from a base that contains them (fixes F1).
- Same agent again when the next task depends on the one it just did, is in the same feature, uses the same model, and its context is under half full. Move the session to the new worktree and send the new task file. Otherwise start fresh.
- A failed task is parked. Everything not depending on it continues.

### 4.6 Your controls (R2)

On the Start build form, saved like the planning thinking level (`global.db`):

| Setting | Values |
|---|---|
| Agents at once | 1-8, default 3 |
| Model and thinking for Junior, Mid, Senior, Manager | Only models and variants OpenCode reports as connected |
| Preset | Cheapest, Balanced, Fastest |
| Spend cap and per-task turn limit | Money, or turns/tokens on subscription plans |

The form shows the number of tasks per level before you start. A provider that stops working parks its tasks and asks which to use instead. Our provider spec allows Claude through an API key only, not a Claude subscription.

### 4.7 Asking questions (R9, R10)

The agent asks in its own words. **The daemon does the searching**, not the agent.

1. Seen before? Match against earlier questions and return that answer.
2. Gather about 20 candidates: records linked to this task in the graph first, then any-word ranked search. Sealed records are removed.
3. A cheap model reads only those candidates and answers with record ids, or says "not recorded". This is what handles different wording.
4. Not recorded: the task's author model applies the existing infer-or-ask rule. It either records an assumption, or puts one question in your inbox (grouped, never repeated).
5. Save question, answer and ids, so the next agent gets it at once.
6. Reply is at most about 800 tokens. `ef_get` gives the full record.

While waiting for you, the task is parked and its slot is freed. Asks per task are capped. Planning can also write "questions this answers" beside each decision, which improves step 2 for free.

### 4.8 Worktrees (R7)

The daemon creates, reuses and removes them (the slot pool exists). It installs dependencies into each before an agent starts. Agents are denied `git worktree`, `commit`, `merge`, `push`, `checkout`, and their own sub-agents.

### 4.9 Verify and retry (R11)

1. Edits only inside allowed paths; no stubs, TODOs or changed tests (static audit).
2. Every planned check must actually run. Zero tests run = failure.
3. Clean-checkout run with the project file's commands plus the hidden cases.
4. Failure ladder: same agent gets rule and failure type; then a fresh example; then a stronger model or the task author. Then park.

### 4.10 Merging (R11)

| Merge | Who |
|---|---|
| Task into feature branch, right after it passes | Daemon |
| Wiring (routes, registry, exports) and conflicts | A senior agent session, verified like any task |
| Complete feature into `harness/integration` | Daemon's merge queue, after the journey check |
| `harness/integration` into `main` | Only after you approve |

### 4.11 Stop, resume, crash

A checkpoint commit and short handoff note at every turn. Resume never redoes a merged task. A budget stop parks work, it does not fail it.

## 5. Tests (R12)

### 5.1 Speed rules

- No network and no money in any test. No real sleeps (fake clock). No raising timeouts.
- One command, `pnpm test:coding`, runs L1 and L2 under a hard overall time limit, so no agent sits waiting.
- Slow test files fail the run (`EF_TEST_BUDGET=strict` for this suite).

| Layer | What is real | Budget | When |
|---|---|---|---|
| L1 fast | Logic, in-memory database, in-process daemon | Whole set 30 s, file 1 s | Every change |
| L2 git flow | Plus real git from templates; fake workers | Whole set 90 s, file 15 s | Every change |
| L3 contract | One suite run against the fake worker host and the real plugin | Inside L1 and L4 | Plugin or protocol change |
| L4 rehearsal | Real OpenCode + EF plugin + daemon + git; **fake model** | 3 min | Before merging runtime changes and before a real run |
| L5 real | Real models | 2 runs only | Section 6 |

L4 matters most: it is a real run with only the model faked, so it costs nothing.

Do not copy the slow existing flow tests (recorded: 102 s for `build-and-steering.system.test.ts`, 74 s for `execution.release.test.ts`).

### 5.2 Test tools to build first

| Tool | Purpose |
|---|---|
| Scenario script | One list of agent actions (read, edit, ask, submit, misbehave) replayed at every layer |
| Fake model server | OpenAI-style, streaming, tool calls, token counts; can return 429, 500, timeouts, cut streams, bad JSON. The relay already accepts an override URL |
| Fake worker host | Plays OpenCode's side of `workers.*` inside the test |
| Mini shop fixture | 2 features, 6 tasks, a dependency across features, a shared contract, a hidden check, a decision, one deliberate ambiguity |
| Crash points | Stop the daemon at named moments, then resume |
| Recorder and replayer | Saves every real model exchange; any real failure becomes a free test |

### 5.3 Failure catalogue

Every row needs a test tagged `// covers: <id>`. Extend `scripts/test-kit/coverage-map.mjs` so a row with no test fails the run. `*` = broken today (section 3).

**Start (START)**

| Id | What goes wrong | Layer |
|---|---|---|
| START-01 | No provider connected, or key unreadable | L1 |
| START-02 | Plan not approved, or has no tasks | L1 |
| START-03 | Project file missing or invalid | L1 |
| START-04 | Project folder is not a git repo, or is dirty | L2 |
| START-05 | Start pressed twice; two builds on one project | L1 |
| START-06 | Daemon restarts during start | L2 |
| START-07 | Disk full or folder not writable | L1 |
| START-08 | Dependency cycle or task with no owner of its paths | L1 |

**Initialise (INIT)**

| Id | What goes wrong | Layer |
|---|---|---|
| INIT-01 `*` | Scaffold does not match the chosen stack | L1 |
| INIT-02 `*` | A missing tool counts as passing | L2 |
| INIT-03 | Package install fails or machine is offline | L1 |
| INIT-04 | Gate 0 fails: feature work must not start | L2 |
| INIT-05 | Running it twice changes or breaks the repo | L2 |
| INIT-06 | Existing repo gets overwritten by the template | L2 |

**Crew (CREW)**

| Id | What goes wrong | Layer |
|---|---|---|
| CREW-01 | Chosen model no longer available | L1 |
| CREW-02 | Thinking level the model does not have | L1 |
| CREW-03 | Provider disconnects or login expires mid-build | L1 |
| CREW-04 | Rate limit or plan allowance used up | L1 |
| CREW-05 `*` | Level choice ignored; every worker gets one model | L1, L3 |
| CREW-06 `*` | Agents-at-once ignored or exceeded | L1 |
| CREW-07 | Settings lost after restart | L1 |

**Spawning (SPAWN)**

| Id | What goes wrong | Layer |
|---|---|---|
| SPAWN-01 | Plugin not connected or window closed | L1 |
| SPAWN-02 | Session create fails | L1 |
| SPAWN-03 | Move fails: agent must never work in your folder | L3, L4 |
| SPAWN-04 | Same task started twice after a retry or reconnect | L1 |
| SPAWN-05 | Agent never produces a first reply | L1 |
| SPAWN-06 | Agent goes idle without submitting | L1 |
| SPAWN-07 | Agent loops; turn or time limit not enforced | L1 |
| SPAWN-08 | Agent says done but changed nothing | L2 |
| SPAWN-09 | Agent starts its own sub-agent | L3 |
| SPAWN-10 | Agent waits on a native question or permission nobody sees | L3, L4 |
| SPAWN-11 | No free worktree slot | L2 |
| SPAWN-12 | Reused agent carries the old task's folder or rules | L3 |
| SPAWN-13 | A second EF project or daemon appears for a worktree | L4 |

**Agent to EF backend (LINK)**

| Id | What goes wrong | Layer |
|---|---|---|
| LINK-01 `*` | Tool has no parameters, so the model cannot call it properly | L1 |
| LINK-02 | Wrong or extra arguments, unknown tool | L1 |
| LINK-03 | Daemon down or restarts during a task | L2 |
| LINK-04 | Call longer than the bridge timeout | L1 |
| LINK-05 | One attempt's token reads or writes another's task | L1 |
| LINK-06 | Token or lease expired | L1 |
| LINK-07 | Plugin and daemon versions differ | L1 |
| LINK-08 | Many agents calling at once | L1 |
| LINK-09 | Oversized request or reply | L1 |
| LINK-10 | Report arrives twice or out of order | L1 |

**Asking and search (ASK)**

| Id | What goes wrong | Layer |
|---|---|---|
| ASK-01 `*` | Plain wording finds nothing (keep a fixed set of question and expected record) | L1 |
| ASK-02 | Answer invented without a record id | L1 |
| ASK-03 `*` | Sealed or hidden records returned | L1 |
| ASK-04 | Reply exceeds its token limit | L1 |
| ASK-05 `*` | Unanswered question is silently dropped | L1 |
| ASK-06 | Same question asked to you twice, by one or two agents | L1 |
| ASK-07 | You never answer: build must continue elsewhere | L1 |
| ASK-08 | Answer arrives after the task finished or changed | L1 |
| ASK-09 | Agent asks without end | L1 |
| ASK-10 | A saved answer goes stale after you change a decision | L1 |
| ASK-11 | Text inside a record tries to give the agent orders | L1 |

**Editing (EDIT)**

| Id | What goes wrong | Layer |
|---|---|---|
| EDIT-01 | Writes outside allowed paths, including `..` and links | L2, L3 |
| EDIT-02 | Changes tests, check config or `.ef/` | L2 |
| EDIT-03 | Reads or writes `.env` or secrets | L3 |
| EDIT-04 | Folder names with spaces, very long paths | L2 |
| EDIT-05 | Line endings or letter case make false changes | L2 |
| EDIT-06 | Agent commits, resets or switches branch itself | L3 |
| EDIT-07 | Edits `package.json` or installs packages directly | L2 |
| EDIT-08 | Leaves a server or watcher running | L2 |
| EDIT-09 | Huge or binary files added | L2 |

**Verification (CHECK)**

| Id | What goes wrong | Layer |
|---|---|---|
| CHECK-01 | A check cannot run and counts as pass | L1 |
| CHECK-02 | Zero tests collected counts as pass | L1 |
| CHECK-03 | New check already passes before the work | L2 |
| CHECK-04 | Check times out or is flaky | L1 |
| CHECK-05 `*` | Retry lacks the failure details | L1 |
| CHECK-06 | Hidden case leaks in the failure message | L1 |
| CHECK-07 | Ladder never ends | L1 |
| CHECK-08 `*` | Worktree has no installed packages | L2 |
| CHECK-09 | Browser or server check with no server available | L2 |
| CHECK-10 | Stubs, TODOs or hard-coded answers accepted | L1 |

**Git and merge (MERGE)**

| Id | What goes wrong | Layer |
|---|---|---|
| MERGE-01 `*` | Dependent task cannot see the code it needs | L2 |
| MERGE-02 | Two tasks edit one file: conflict | L2 |
| MERGE-03 | Each passes alone, broken together | L2 |
| MERGE-04 | Branches or worktrees left from an earlier run | L2 |
| MERGE-05 | Integration branch moves during a merge | L2 |
| MERGE-06 `*` | One failed task blocks every feature | L2 |
| MERGE-07 `*` | Feature lands with routes not wired | L2 |
| MERGE-08 | `main` or your own files touched without approval | L2 |
| MERGE-09 | Windows holds a lock and a worktree cannot be removed | L2 |

**Scheduling and money (SCHED)**

| Id | What goes wrong | Layer |
|---|---|---|
| SCHED-01 | A ready task is never picked up | L1 |
| SCHED-02 `*` | One slow task stalls the others | L1 |
| SCHED-03 | Spend cap passed mid-task | L1 |
| SCHED-04 | Token use missing, so spend reads zero | L1 |
| SCHED-05 | Unknown price for a model | L1 |
| SCHED-06 | Build says "completed" with tasks unfinished | L1 |
| SCHED-07 | Too many agents for the machine's memory | L1 |

**Stop and resume (STOP)**

| Id | What goes wrong | Layer |
|---|---|---|
| STOP-01 | Stop leaves agents or processes running | L3, L4 |
| STOP-02 | Daemon killed mid-attempt | L2 |
| STOP-03 | Resume redoes finished tasks | L2 |
| STOP-04 | Resume after a code or plan change | L2 |
| STOP-05 | Sleep or clock jump expires every lease | L1 |
| STOP-06 | Half-merged state after a crash | L2 |
| STOP-07 | Orphan worktrees fill the disk | L2 |

**What you see (SEE) and safety (SAFE)**

| Id | What goes wrong | Layer |
|---|---|---|
| SEE-01 `*` | Running agent not in the sub-agent panel | L4 |
| SEE-02 | Progress counts disagree with the database | L1 |
| SEE-03 | Question or permission card never appears | L1, L4 |
| SEE-04 | Failure shown with no reason | L1 |
| SAFE-01 | Key or secret in task file, log or recording | L1 |
| SAFE-02 | Worker process can read the provider key | L3 |
| SAFE-03 | Repo file text makes an agent run a blocked command | L3 |
| SAFE-04 | Worker reaches the network without permission | L3 |

## 6. The two real runs

**Before run 1 (all free):** L1, L2 and L4 green; every catalogue row has a test; spend cap set; recording on; a copy of the already planned project's database, so planning (about $2) is not paid again.

**Run 1, in stages. It pauses at each gate.**

| Gate | Runs | Model cost | Continue only if |
|---|---|---|---|
| G0 | Initialise | None | Typecheck, test and build really executed |
| G1 | One task | One task | Worktree correct, visible in the panel, one question answered, checks ran, merged, cost recorded |
| G2 | 3-5 tasks, one depending on another, in parallel | Small | Dependency code visible, merges clean, cost per task within budget |
| G3 | Everything else | Rest | Auto-pause on two identical failures, the cap, or twice the expected cost per task |

If a gate fails: pause, replay the recording for free, fix, add the test, resume. Finished tasks are not rebuilt (STOP-03 and STOP-04 must be green first).

**Run 2:** a fresh copy of the project, unattended, to confirm.

## 7. Order of work

Each step is done when its catalogue rows are green.

| Step | Work | Done when |
|---|---|---|
| M0 | Spikes K1-K5 with a fake model | Each answered; runtime choice confirmed |
| M1 | Test tools (5.2), `pnpm test:coding`, coverage check, failing tests for F1-F7 | Suite runs inside its budget |
| M2 | Engine: dependency base, pool, retry details, failure isolation | MERGE, SCHED, CHECK-05 |
| M3 | Project file, real initialise and checks, packages per worktree | START, INIT, CHECK |
| M4 | OpenCode workers and EF tools | SPAWN, LINK, EDIT, SAFE |
| M5 | Asking and search; shorter briefs without duplicates | ASK |
| M6 | Crew settings, form, progress | CREW, SEE |
| M7 | Wiring agent, checkpoints, resume, stop | STOP, rest of MERGE |
| M8 | Rehearsal, run 1, replay fixes, run 2 | Section 6 |

M0 and M1 come first. After M1, M2, M3 and M5 can be built in parallel if each owns separate files. M4 needs M0. M2 and M3 both touch the coordinator, so they need an agreed split first.

## 8. Other open work, outside the coding phase

- Unmerged branches: `fix/startup-instant-resume` (1 commit), `tests/migration-finish` (9 commits).
- Plan 25 audit items not done: B3 (your decision), B4, B5, B9 and part of A5 (`26-plan-25-audit-report.md`).
- One `scripts/bin` test failure and some test files that leave handles open, seen before this push.
- `README.md` still says there is no code.
- The OpenCode fork changes are local and uncommitted; its remote is the upstream project, so it cannot be pushed as it is.
- UI roadmap (Reef and Swarm view, canvas-to-chat, dictation, installer): `VISION-TO-PRODUCT-PLAN.md`.

## 9. What was read

Read: the build, worker, handoff, task, planning, knowledge, git, integration, verification, recovery, capacity, runtime, provider, completeness, stop/undo, test-environment and routing specs; the matching flow diagrams; the coordinator and worker code; the OpenCode sub-agent, session, move and plugin code in the fork.

Skimmed by headings only: the office and vision documents, database design, open questions, and recent handoffs.

Not read line by line: agent handoff logs, `IMPLEMENTATION_TASKS.md`, test-migration ledgers, audit dumps in the parent folder, research notes, `ef-harness-complete.mmd` and the UI-only diagrams.

The full test suite was not run for this plan. The coding-area fast tests were.
