# Launch readiness audit

Date: 2026-12-22. Code judged: branch `feat/backend-plan` at `4d79d9df` plus the uncommitted changes another agent was
making in this worktree while I read it (P5 "change model / leave out a feature", D2 restore points, answer clashes).
Line numbers can move by a few lines. Fork judged: `ef-harness-app`. Nothing was run: no tests, no build, no app.

Labels: **[code]** read in code. **[docs]** read in a document only. **[not checked]**.
"Likely" means the code points there but nobody has reproduced it.

The fix for every blocker and serious item is in `launch-fix-plan.md` under the same number.

## 1. Verdict

Do not launch. The parts exist, and there is a lot of careful work in them, but the promise does not hold for a
stranger on their own computer:

- With an Anthropic API key, every Claude model EF offers has been retired, so no call can succeed.
- On a PC without developer tools, EF cannot build or run what it wrote.
- On the normal click path, a new web app's packages are never installed, so it is never started or tried.
- Users of a local model, and subscription users who did not pick a coding model, get a build that fails on every task.
- The spending cap does not apply while code is being written, and the spend shown is priced with the wrong table.
- Asking for a fix in plain words often does nothing, and EF still answers as if it had.
- No real AI account has ever been seen turning an idea into a working app.

The honest state today is "a promising developer preview for the owner's own machine".

## 2. What was promised, and what is delivered

Sources: `README.md`, `architecture.md`, `roadmap.md`, `VISION-TO-PRODUCT-PLAN.md`.

| # | Promise | State | Why |
| --- | --- | --- | --- |
| P1 | It interviews you until it understands the whole project | Partly | The flow exists [code]. Never judged with a real person and a real model on a whole run [docs: EF_CENTER_REPORT]. |
| P2 | It designs the architecture with you and shows what is happening | Partly | Screens exist; tested with a stand-in AI only [docs]. Planning cannot be stopped [code]. |
| P3 | A team of AI workers builds it | Partly | One agent at a time on a small or busy PC. Only API keys, or an app model picked by hand, can code (B5). |
| P4 | Every piece is checked before it is merged | Partly | Many tasks are only checked for "the file exports this name" (B9). Cross-cutting rules are switched off (S1). |
| P5 | It loops until the product is complete, with no serious bugs | **Not** | Two retries per task, then failed. Problems found by the final check are never repaired. The app is never used (B9). |
| P6 | Works with whatever AI you connect, including ChatGPT, other subscriptions, local models | **Not** | Claude broken (B1), local models cannot code and subscriptions only sometimes (B5). |
| P7 | Cost effective; you see the spend and it is capped | **Not** | B6, section 7. |
| P8 | A message during a build changes the right work | **Not** | B7, B8. |
| P9 | Git is bundled; install and it works | **Not** | B2. `architecture.md:11` says "Git is required and bundled"; `README.md` asks the user to install it. |
| P10 | A budget or plan limit parks tasks instead of failing them | **Not** | B10. `architecture.md:69` promises parking. |
| P11 | Come back later: welcome back, resume, undo | Partly | A restart turns "building" into "paused" with Resume [code: `project/project-runtime.ts:1162`]. Undo lists internal ids [docs]. |
| P12 | Ship and deploy | [not checked] | |

## 3. The user's journey, and where it breaks

1. **Download.** No release exists to download: no `v*` tag locally, and the app's source is not on a releasable
   branch (B11). The GitHub page itself [not checked].
2. **Install.** Windows warns "protected your PC" because the file is unsigned (B12).
3. **First run.** README: install Git, open Settings, add a key. Nothing says Node.js or pnpm are needed (B2).
   Startup took 4 to 42 seconds in earlier measurements [docs: EF_CENTER_REPORT].
4. **Connect AI.** Anthropic key: every call fails (B1). ChatGPT sign-in: interview and planning can use it, coding
   may not (B5). Local model: interview works, coding cannot (B5). Claude subscription: not offered
   (`architecture.md`: API key only).
5. **Describe the idea, answer questions, architecture, plan.** The most complete part. Planning a medium app took
   about 26 minutes of model time in one measured run [docs: handoff 19] and cannot be stopped (S3). Any small
   request on an existing folder goes through this whole road (B14).
6. **Change the plan before building.** A request typed at the plan card is answered by plain chat and changes
   nothing (B7).
7. **Start build.** New project: no packages are installed unless the user types `/build install` (B3).
8. **Coding.** A rate limit, a used-up plan or a bad key shows as `empty_candidate_diff` on task after task (B10).
   The PC may go to sleep in the middle (S4).
9. **Fix loop.** A retry throws the work away and writes it again. After two retries the task is failed and the
   build ends "failed" (S5).
10. **Final check and preview.** Pages are opened and looked at, nothing is clicked. Findings are reported, not
    fixed (B9).
11. **"Fix the save button."** Nothing happens (B7). "Add favourites" creates a folder nothing imports (B8).
12. **Come back later.** Works best of all the late steps: paused, with Resume [code].

## 4. Launch blockers, ranked

Each: what, evidence, what the user sees, fix in short, size, owner needed.

### B1. Every Claude model EF offers is retired
- Evidence [code]: defaults `models/model-gateway.ts:420-427` (`claude-3-5-haiku-latest`, `claude-3-5-sonnet-latest`);
  picker `connections/connections-hub-rpc.ts:91-92` (`claude-sonnet-4-20250514`, `claude-opus-4-20250514`);
  `models/provider-relay.ts` `providerRoute` (`claude-sonnet-4-5`); `chat/send-chat.ts:61`.
  [docs: Claude model deprecations] 3.5 Sonnet retired 2025-10-28, 3.5 Haiku 2026-02-19, Sonnet 4 and Opus 4
  2026-06-15, Sonnet 4.5 2026-11-30. Retired models return an error.
- User sees: key accepted, then every message fails.
- Related, [not checked]: the OpenRouter `claude-3.5` and `gemini-2.0-flash` defaults may also be gone.
- Fix: one model catalog with current ids and prices, checked against the provider's model list at connect time.
- Size S to M. Owner: a real key for one confirming message.

### B2. A normal PC cannot build: Git, Node.js and pnpm are not shipped
- Evidence [code]: the installer ships `harnessd/`, `ef-renderer/`, `plugins/` only
  (`ef-harness-app/packages/desktop/electron-builder.config.ts:109-111`); only `node.exe` is staged, with no npm or
  pnpm (`scripts/packaging/lib/fusion-staging.mjs:51-83`). The daemon runs `git` from PATH in dozens of places
  (`execution/project-setup.ts`, `execution/build-coordinator-merge.ts`, `planner/src/phase0/git-repo.ts:42`).
  New projects default to pnpm (`project-setup.ts` `prepareProject`, `manager`), started as `pnpm.cmd` from PATH.
  The older staging copies a single `git.exe` out of Git for Windows (`lib/staging.mjs:177-193`), which would not
  work alone.
- User sees: "git could not be started", or installs and previews that fail with "pnpm is not recognized".
- Fix: ship MinGit, Node with npm, and pnpm inside the app and put them first on the daemon's PATH.
- Size M. Owner: no (one decision: bundle, which I recommend).

### B3. On the normal path a new app's packages are never installed, so it is never run
- Evidence [code]: install happens only after `META_PACKAGE_INSTALL` is "allowed"
  (`execution/project-setup.ts:130-131`), set only by the word `install` (`bootstrap/daemon-server.ts` `build.start`)
  or by answering an inbox question with "yes" (`pipeline/owner-answers.ts:56`). The plan card's Start
  (`opencode-plugin/src/server/forms.ts` `startFromCard` to `plan-flow.ts:88-107`) and the EF Center button
  (`renderer/src/shell/shell.ts:1143`) send neither. The build carries on: type check returns "no errors" when
  TypeScript is absent (`project-setup.ts` `typeErrors`), screen checks are "blocked" which counts as not passed
  (`acceptance-checks.ts:867`), and the final browser pass is skipped
  (`build-coordinator-final-audit.ts:488`).
- User sees: a chat line "Allow it with /build install" among many others; then either features "refused" or a
  result that says it never opened the app.
- Fix: ask for it on the Start card, pass it through, and refuse to report success for an app that was never started.
- Size S. Owner: no.

### B4. The core promise has never been proven with a real model
- Evidence [docs]: `handoff/31-coding-engine-report.md`, `36-launch-gaps-tasks-1-3-report.md` (both real builds
  "not done"), `EF_CENTER_REPORT.md` ("No real AI run").
- What would fail first, from reading the loop [code]: the retired Claude ids (B1); the output limit of 128,000
  sent for OpenAI (`models/task-model-policy.ts:7-9`, likely above what `gpt-4o` accepts); behaviour checks on
  normal imports (B13); missing packages (B3).
- Fix: after B1 to B3, two paid builds with a small and a medium idea, on two providers, and fix what they show.
- Size L (repeat until clean). Owner: **yes, money**.

### B5. Local models cannot code, and subscriptions only if a coding model was picked by hand
- Evidence [code]: `execution/build-coordinator-runtime.ts:210-240` uses an app (subscription) model only when a
  Workers or crew model starting `opencode:` is set; otherwise it returns `conn-local` with no key. Then
  `build-coordinator-task.ts:524` throws "No AI connection". There is no branch for Ollama or LM Studio at all.
  But `execution/model-ready.ts` says the model is ready in both cases, so the build is allowed to start.
  The settings default is "Provider default" (empty).
- User sees: interview and plan work, Start build, every task fails with "No AI connection".
- Fix: one function that decides the coding connection, used by both the ready check and the build; support local
  servers; use the app's current model when nothing is picked.
- Size M. Owner: a real subscription and a local model for one run each.

### B6. The money is not controlled and the number shown is wrong
- Evidence [code]:
  - Coding calls never check the project cap: `native-worker-driver.ts:734` `reserveAcrossScopes` always returns ok.
    The loop checks only the daily cap (`build-coordinator-loop.ts:268`), which is not set by default
    (`build-coordinator.ts:439-441`) and allows everything when telemetry cannot be read (`:431-461`).
  - Every coding call, whatever the provider, is priced at DeepSeek flash rates:
    `native-worker-driver.ts:515` (`uncached*0.3 + cached*0.006 + out*1.2`). Sonnet 5.6 costs $2 and $10 per
    million, so spend is shown roughly 7 to 8 times too low (Opus more).
  - A model with no price entry costs 0 (`providers/.../versioned-price-table-estimator.ts:157`
    "unpriced_unknown_model"). Fixing B1 without adding prices would switch the cap off for planning too.
  - The plan card estimate is a flat $0.15 a task (`pipeline-orchestrator-execute.ts:1000`), a guess [docs 36].
- User sees: "cap $10", then a provider bill many times higher.
- Fix: one price function for every call, cap checked before each coding call, unknown models priced high and
  labelled "estimate".
- Size M. Owner: no.

### B7. A requested change is often ignored while EF says it was recorded
- Evidence [code]: `steering-handler.ts:666` calls the router without a model, so
  `packages/steering/src/router/decompose.ts:251-263` sorts by keywords. Anything without a listed verb is "drop":
  "please fix the save button", "the save button does nothing", "fix the crash on login", "delete...",
  "rename...", "implement...". The answer is "Steering update recorded." (`steering-handler.ts:503`) and nothing
  changes. "add a pause button" contains "pause", is classed as a control command and pauses the whole build.
  "remove the border" is classed as undoing a feature. The test (`tests/chat/change-request.test.ts`) checks only
  that such sentences are recognised as change requests, not that anything happens.
  At plan preview, planning or a stopped build, `chatModeFor` (`daemon-server.ts:3314`) sends the request to plain
  chat, which cannot change the plan and does not say so.
- User sees: the worst moment possible: "I asked, it said OK, nothing changed", or the build stops.
- Fix: a model classifies the message; nothing is ever silently dropped; every reply says what will happen.
- Size M. Owner: no.

### B8. "Add a feature" after a build makes files nothing uses, and calls it done
- Evidence [code]: `steering-handler.ts:801-858` `addFeatureToScope` makes one task whose only write scope is a new
  empty folder `src/feat-steer-xxxxxx/**` (so it cannot touch any page, route or menu), with `surface: "smoke"`:
  only "files were written" is checked. A follow-up change (`applyTaskChange`, `:869`) copies the scope of a task
  chosen by shared words.
- User sees: "1 task accepted"; the app is unchanged.
- Fix: run a short real plan for the added feature against the existing code, with a behaviour check.
- Size L. Owner: no.

### B9. Nothing uses the finished app, and what the final check finds is not fixed
- Evidence [code]: task checks skip browser and journey checks (`acceptance-checks.ts:551-553`); when no check names
  a file in the task's scope, it is replaced by `module_contract`: the file exists and declares the export
  (`:595`, `:673`), even if it cannot be imported. The final browser pass opens up to 20 routes and looks for
  errors, broken images, overflow and missing labels, and for elements named by planned checks
  (`browser-check.ts:117-136`): no click, no typing, no saving, no API call. Held-back checks are left out
  (`plannedUiChecks`). On findings the build becomes "failed" (`build-coordinator-loop.ts:526-529`); there is no
  repair round.
- User sees: an app whose buttons do nothing, reported as passed; or "Final check: 3 serious problems" and a button
  to put it in their folder anyway.
- Fix: journey checks that click and type, run at landing and at the end; findings become repair tasks.
- Size L. Owner: no.

### B10. Errors from the model are thrown away and every task then "fails"
- Evidence [code]: the worker loop ends an attempt as "parked" with a reason (`usage_limit`, `context_overflow`,
  `stream_stall`, account errors) (`worker-loop/src/executor/native-worker-loop.ts:215-285`). The caller ignores the
  result (`build-coordinator-task.ts:525`), finds no commit and reports `empty_candidate_diff` with outcome
  "failed", no retry (`:575`). A rate limit is waited for at most 5 seconds whatever the provider asked
  (`native-worker-driver.ts:1028-1030`).
- User sees: after a subscription window closes, the rest of the build turns red one task at a time.
- Fix: read the result; pause the whole build with the reason and a "resume when ready"; wait as long as asked.
- Size M. Owner: no.

### B11. There is no way to release or update what was built
- Evidence [code]: `opencode/` (the app's source) is tracked on none of `main`, `ef-brand`, `feat/backend-plan`; it
  is only on the work-in-progress branch `snapshot/ef-brand`, and `.github/workflows/release.yml` needs it. The
  checkout on `ef-brand` has it untracked. `ef-harness-app` has uncommitted edits. The merged app has not been
  rebuilt [docs: backend-plan-progress]. The release workflow runs no tests and publishes at once, with no
  pre-release step and no written rollback.
- User sees: nothing to download, or an old app; a bad update reaches everyone within ten minutes.
- Fix: one branch that contains everything; tests and a pre-release in the workflow; a rollback note.
- Size M. Owner: **yes** (commit, merge, push decisions).

### B12. Unsigned, and never installed on a second computer
- Evidence [docs]: `handoff/37-desktop-app-design.md` (SmartScreen warning; tested on one machine). [code]: signing
  only with `EF_CODE_SIGNING_CERT_THUMBPRINT` (`scripts/packaging/build-win-installer.ts`).
- User sees: a warning most people will not click past; then whatever only the owner's PC was hiding.
- Fix: signing certificate; a clean Windows 10 and 11 machine or VM test with no developer tools.
- Size M. Owner: **yes, money and a machine**.

### B13. Behaviour checks are likely to fail correct code (reproduce first)
- Evidence [code]: the check driver imports the module with plain Node, then tries a transpiled `data:` URL
  (`acceptance-checks.ts:645-663`). Imports without a file extension (normal in Next and Vite) fail in Node, and a
  `data:` URL cannot resolve any relative import; JSX fails in the first try. For real behaviour checks the result
  is `import_error`, counted as a failure (only `module_contract` falls back to reading the source).
- User sees: good code rejected three times, tasks failed, money spent.
- Fix: run checks through the project's own bundler (vite-node or an esbuild bundle).
- Size M. Owner: no.

### B14. A small request costs as much as a new app
- Evidence [code]: intake knows only "build", "add", "go", "talk" (`chat/intake-triage.ts`); there is no quick-fix
  or add-a-feature road for an existing folder. `FUTURE_IMPLEMENTATION` and the backend plan list it as open (M2)
  [docs].
- User sees: "change this label" starts an interview, research and an architecture.
- Fix: a short road for small changes: find the files, change, run the checks, show the difference.
- Size L. Owner: no. It can follow a first launch only if the launch does not promise quick edits.

### B15. AI-written code runs with the user's own rights
- Evidence [code]: on a normal Windows PC there is no hardening tier, so build and test commands can use the network
  and read anything the user can (`execution/host-sandbox.ts`, `packages/sandbox/src/worktree-isolation/policy.ts`
  says so in plain words). The final check and preview start the app with the user's environment minus names that
  look like secrets (`preview/dev-process.ts` `serverEnv`). The Start card adds only a short sentence about the
  internet.
- User sees: nothing, until a package or a generated script does harm.
- Fix before launch: a clear consent screen and keeping the low-rights guard on; later: a real sandbox.
- Size S now, L later. Owner: **yes, a decision**.

### B16. Licences, privacy and terms are missing
- Evidence [code]: `THIRD_PARTY_LICENSES.md` is 31 lines and covers only OpenCode, while the installer also ships
  Node, TypeScript, Playwright, sharp (which carries LGPL libvips), fontkit, mammoth, DOMPurify, yaml, a file
  watcher and more (`fusion-staging.mjs:121`). No licence file for EF itself in the repository root. No privacy
  notice, though code and ideas are sent to the chosen AI company.
- Fix: generate the notices from what is shipped; add licence, privacy note and terms.
- Size S to M. Owner: **yes** (which licence, legal text).

## 5. Serious (fix before launch if at all possible)

| # | What is wrong | Evidence | What the user sees | Size |
| --- | --- | --- | --- | --- |
| S1 | Cross-cutting completeness rules are switched off | [code] `build-coordinator-verify.ts:433` `filter(() => false)` | Whole-app problems are never flagged at this step | M |
| S2 | OpenAI, Gemini and OpenRouter limits and ids unverified; output ceiling 128,000 for OpenAI | [code] `task-model-policy.ts:7-9`; likely 400 errors | "request failed" mid-build | S |
| S3 | Planning cannot be stopped | [code] `stopActiveStage` is used only at shutdown (`pipeline-orchestrator.ts:354`); [docs] EF_CENTER_REPORT | Money keeps flowing after they give up | S |
| S4 | The PC is not kept awake during a build | [code] no `powerSaveBlocker` or equivalent anywhere | Wakes to a paused or broken build | S |
| S5 | A retry rewrites the whole change; two retries then failed; a failed first setup stops everything | [code] `build-coordinator-task.ts` retry brief; `build-coordinator-loop.ts:151`, "Phase 0 did not pass" | Money spent twice, then a dead end | M |
| S6 | GitHub Copilot sign-in presents itself as VS Code, with an app id that is not EF's | [code] `connections/native-oauth-turn.ts:136-138`, `connections-hub-rpc.ts:612`; [docs] `brand/sign-in-ids.md` | Can be switched off for every user at once; possible terms breach | S (owner) |
| S7 | Key storage and the process helper compile C# with PowerShell on the user's PC | [code] `governor/src/vault/dpapi-store.ts:139,291`, `sandbox/src/harness-run/job-host.ts:63`; [docs] Credential Manager service seen stopped on this PC | Antivirus or company policy blocks it: keys cannot be saved, no clear reason | M |
| S8 | No support bundle, no crash report, no way to send logs | [code] no export found in `diagnostics/` | "It does not work" and nothing to look at | M |
| S9 | Failure words are internal | [code] task ids and codes in `ready-land-flow.ts` `readBuildSummary`; `answerReadOnlyStatus` (`steering-handler.ts:774`) prints "Build phase=...; tasks(READY=3,...)" | Unreadable status | S |
| S10 | Waste in planning: highest effort for architect, feature planner and check author; reasoning was 73 to 76 percent of output | [docs] handoff 19 | Higher bill, longer wait | M |
| S11 | Update safety: no staged rollout; an older app refuses a newer database and offers only "restore a backup" | [code] `packages/db/src/state-db/errors.ts:36` | A rollback strands projects | M |
| S12 | Unknown behaviour when the model refuses | [code] no handling of a refusal stop reason found in the gateway or worker loop | Refusal looks like broken output and is retried | S |

## 6. Later

- Windows 64-bit only [docs 37].
- The pixel "Reef" and replay views promised in `VISION-TO-PRODUCT-PLAN.md` are not built [docs].
- "Combination wave" start only records progress; "Undo a feature" lists internal ids [docs: EF_CENTER_REPORT].
- Startup time 4 to 42 seconds [docs].
- Non-English Windows, offline use, antivirus, OneDrive folders, very long or non-Latin user names [not checked].
- An untracked `Microsoft/` folder sits in this worktree's root, probably left by a run [code: git status].

## 7. Cost

### Measured [docs: handoff 19]
One medium plan (DeepSeek, off-peak): **143 calls, 920k input tokens (343k from cache), 848k output (623k of it
reasoning), $1.875**; the same at peak about $3.75. A second project: 199 calls, $2.276. Planning only. There is no
measured coding figure. Handoff 33 says a real medium build is about $17 (provider not stated there).

### Calls for one idea (**estimate**)
- Planning: about `1.25 x tasks + 3 x features + 30` (fits the measured run).
- Coding: `tasks x steps x attempts`. Steps per task assumed 8 to 20, attempts 1.3. No measurement. The code allows
  40 steps (junior) or 80 (senior) and 3 attempts, so the worst case is 240 calls for one task.

| Idea | Features / tasks | Planning calls | Coding calls | Total |
| --- | --- | --- | --- | --- |
| Small | 3 / 12 | about 55 | 125 to 310 | 180 to 370 |
| Medium | 9 / 60 | about 130 | 620 to 1,560 | 750 to 1,700 |
| Large | 25 / 200 | about 355 | 2,100 to 5,200 | 2,400 to 5,600 |

### Money (**rough estimate**, could be wrong by two or three times)
Assumed: planning call 6.4k in, 5.9k out (measured average); coding call 12k in, 1k out; Claude Sonnet 5.6 list
price ($2 input, $0.10 cache read, $10 output per million); cache-write premium ignored; middle of the call ranges.

| Idea | Tokens in / out | 60% of input cached | No caching |
| --- | --- | --- | --- |
| Small | 3M / 0.55M | about $8 | about $12 |
| Medium | 14M / 2M | about $32 | about $48 |
| Large | 45M / 5.7M | about $95 | about $150 |

The default cap is $10 (`model-gateway.ts` `DEFAULT_PROJECT_BUDGET_CAP_MICRO_USD`) and today does not apply to
coding (B6). The flat plan estimate would show a 60-task app as $9.

### Subscriptions
A medium app is on the order of 750 to 1,700 model calls (estimate). Each one counts against the plan's usage
window. Actual provider limits [not checked]. When the window closes, B10 turns the rest of the build into failures.
Through an app model, each coding step sends the history as text and asks for one JSON answer
(`provider-relay.ts:489-600`), so EF cannot control caching there.

### Where money is wasted
1. Full pipeline for small requests (B14).
2. Retries that rewrite everything (S5); good code rejected by import errors (B13).
3. Highest reasoning effort on planning roles (S10).
4. Rejected planning bursts: 33 percent of the measured day [docs 19]. Some of this has been fixed since; how much
   [not checked].
5. Builds that run to the end without packages, then cannot be verified (B3).
6. Planning that cannot be stopped (S3).

## 8. Why it cannot yet reliably finish an idea

- **Verification stops at "it compiles and the page shows".** No clicking, saving or calling the API (B9). A dead
  button passes.
- **The loop has no second chance at the end.** Final findings are reported, not repaired.
- **Per task: three attempts, then failed**, and everything depending on it waits.
- **Weak models** get the same structure. Broken JSON in planning gets two repair turns, then planning fails for the
  whole project (`planning-feature-model.ts:411`, `recordFallback`). That is honest, but it is a dead end; the P5
  work in progress (leave out a feature, change model) addresses part of it.
- **Long runs:** sleep (S4), usage limits (B10), and a paused state after any restart that needs a person.
- **Low memory:** agents = free RAM above 4 GB, one per GB, at least one
  (`worktree-isolation/agent-capacity.ts`). On 8 GB it is one, with a dev server and a browser beside it.

## 9. Why it cannot yet go to millions of computers

Packaging (B2, B11), signing and a second machine (B12), updates and rollback (B11, S11), security (B15), licences
and privacy (B16), Windows-only, support (S8), shared sign-in ids (S6). Data safety has had real work (restore
points, backups before steps); a restore on another user's machine is [not checked].

## 10. What I did not check

Running anything; the live GitHub releases page; Gemini, OpenAI and OpenRouter model ids; Ship and deploy; the
Office view; brownfield scanning quality; Tier C guard availability on a clean PC; antivirus; non-English Windows;
whether Phase 0 works without pnpm; every renderer screen line by line (I rely on EF_CENTER_REPORT for those).
