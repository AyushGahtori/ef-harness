# Launch fix plan

Goes with `launch-readiness-audit.md` (same numbers). Date 2026-12-22. Paths are from the repository root unless they
start with `ef-harness-app/`. `D/` means `apps/daemon/src/`, `P/` means `apps/opencode-plugin/src/`.

## 0. Before any agent starts

1. **Commit the work another agent has open in this worktree** (model-gateway, daemon-server, pipeline, resume,
   db migrations, restore points, answer clashes). Packages A and E edit some of the same files.
2. **Make one base branch** holding `feat/backend-plan` and `opencode/` (now only on `snapshot/ef-brand`). Owner's
   yes is needed to commit, merge or push.
3. Every new worktree: `pnpm install`, then `npx tsc -b`. Run tests one file group at a time, gently (this laptop
   has crashed under load). Never start EF from an agent shell.
4. Each item ends with its test passing, and the test failing when the fix is removed.

## 1. Order and parallel work

| Wave | Agent 1 | Agent 2 | Starts when |
| --- | --- | --- | --- |
| 1 | **WP-A** models and prices | **WP-C** tools and installs | step 0 done |
| 2 | **WP-B** coding engine | **WP-E** chat and changes | A merged (B needs it); E needs only step 0 |
| 3 | **WP-D** verification | **WP-F** screens and words | B merged (D); E merged (F) |
| 4 | **WP-G** release and legal | real paid runs (with owner) | all merged |

A with C, B with E, and D with F share no file. D must not start before B. G must not start before C.

## 2. Work packages and their files

| WP | Items | Files this package alone may edit |
| --- | --- | --- |
| A | B1, S2, pricing half of B6 | `D/models/model-gateway.ts`, `D/models/provider-relay.ts`, `D/models/task-model-policy.ts`, new `D/models/model-catalog.ts`, `D/connections/connections-hub-rpc.ts`, `D/connections/cli-command-catalog.ts`, `D/connections/native-oauth-turn.ts`, `D/chat/send-chat.ts`, their tests |
| B | B5, B6, B10, S5, S12 | `D/execution/native-worker-driver.ts`, `build-coordinator.ts`, `build-coordinator-loop.ts`, `build-coordinator-task.ts`, `build-coordinator-runtime.ts`, `build-crew.ts`, `build-preflight.ts`, `model-ready.ts`, `merge-agent.ts`, `packages/worker-loop/src/executor/native-worker-loop.ts`, their tests |
| C | B2, B3, S4 (app half), S7 | `scripts/packaging/lib/fusion-staging.mjs`, `scripts/packaging/build-win-installer.ts`, `D/bootstrap/harnessd-main.ts`, `D/execution/project-setup.ts`, `app-boot-port.ts`, `D/preview/dev-process.ts`, `D/diagnostics/self-check.ts`, `diagnostics-rpc.ts`, `P/server/forms.ts`, `P/server/plan-flow.ts`, `packages/governor/src/vault/dpapi-store.ts`, `packages/sandbox/src/harness-run/job-host.ts`, `ef-harness-app/packages/desktop/electron-builder.config.ts`, `ef-harness-app/packages/desktop/src/main/service/ef-runtime-env.ts`, `ef-harness-app/packages/desktop/src/main/ipc.ts` |
| D | B9, B13, S1 | `D/execution/acceptance-checks.ts`, `browser-check.ts`, `playwright-browser-port.ts`, `build-coordinator-final-audit.ts`, `build-coordinator-verify.ts`, `build-coordinator-merge.ts`, `audit-blocking.ts`, new `journey-check.ts`, new `audit-repair.ts`, `packages/integrator/src/final-audit/`, `packages/planner/src/feature-plan/` |
| E | B7, B8, B14, S3 | `packages/steering/src/router/`, `D/steering/steering-handler.ts`, `D/chat/change-request.ts`, `D/chat/intake-triage.ts`, `D/resume/resume-reply.ts`, `D/bootstrap/daemon-server.ts`, new `D/chat/quick-change.ts`, `D/pipeline/`, `P/server/steering-preview-flow.ts` |
| F | S8, S9, consent part of B15, screen parts of B3, B6, B10 | `apps/renderer/src/`, `P/gui/`, `P/server/ready-land-flow.ts`, `P/server/progress.ts`, new `D/diagnostics/support-bundle.ts` |
| G | B11, B12, B16, S6, S11 | `.github/workflows/release.yml`, `scripts/packaging/sync-app.mjs`, new `scripts/packaging/third-party-notices.mjs`, `opencode/`, `package.json` (version), `README.md`, `LICENSE`, new `docs/privacy.md`, `docs/release.md` |

Three seams, so packages stay apart:
- D's repair round is called from `build-coordinator-loop.ts` (B's file). D writes `audit-repair.ts` after B is
  merged and adds the one call then; nobody else edits that file at that time.
- The plan cost estimate (part of B6) is in `D/pipeline/`, so E does it, using A's `priceCall`. D may edit
  `D/pipeline/planning-feature-model.ts` for journey steps only after E is merged.
- F needs a diagnostics method registered in `daemon-server.ts` (E's file). F waits for E, then adds one line.

## 3. Must be done before any launch

B1, B2, B3, B4, B5, B6, B7, B8 (or remove the feature), B9 (journey checks at minimum), B10, B11, B12, B13, B15
(consent), B16, S3, S4.
Can follow: B14 (but then say on the site that EF is for building, not small edits), rest of B9 (repair rounds),
full sandbox, S1, S5 to S12.

## 4. The items

### B1. Current models (WP-A, size M, no dependency, owner: one real key)
- Cause: `model-gateway.ts:388-437`, `:537-550`; `connections-hub-rpc.ts:91-92`; `provider-relay.ts` `providerRoute`;
  `send-chat.ts:61-64`; `cli-command-catalog.ts:351`; `native-oauth-turn.ts:56`.
- Change: new `model-catalog.ts` with one entry per model: id, provider, role it suits, context window, maximum
  output, price (input, cached, cache write, output), reasoning settings. All lists and defaults read it.
  Anthropic: `claude-sonnet-5-6` for strong roles, `claude-haiku-4-5-20251001` or `claude-haiku-5-5` for cheap ones.
  Check ids, limits and accepted parameters (temperature, thinking) against current provider pages before writing
  them; do the same for OpenAI, Gemini and OpenRouter.
- Also: on "model not found", say which model, and offer the provider's live list (`GET /models`); at connect time,
  drop catalog entries the provider does not list.
- Steps: catalog; point defaults and pickers at it; price entries; not-found message; migrate saved settings that
  name a retired id.
- Test: every default and picker id exists in the catalog with a price and limits; a saved retired id is replaced;
  a fake 404 gives the plain message. Then one real message per provider.

### S2. Output limits (WP-A, size S, with B1)
- Cause: `task-model-policy.ts:7-9`.
- Change: the limit comes from the catalog entry, not from the provider name.
- Test: the request body for each default model never exceeds its limit.

### B6. Money (WP-A then WP-B, size M)
- Cause: `native-worker-driver.ts:515`, `:734`; `build-coordinator.ts:431-461`; unknown model priced 0.
- Change (A): export one `priceCall(provider, model, usage, at)`; unknown model priced at the highest catalog rate
  and marked "estimate".
- Change (B): the worker driver uses `priceCall`; `reserveAcrossScopes` refuses when the project cap or daily cap
  would be passed; a refusal parks the attempt as "budget" and pauses the build with "Spending cap reached" and a
  raise-cap action; daily cap refuses (not allows) when it cannot read spend.
- Change (E): the plan estimate shows a range from the chosen models' prices instead of $0.15 a task
  (`D/pipeline/pipeline-orchestrator-execute.ts:1000` `BUILD_COST_PER_TASK_USD`).
- Test: fake provider with known usage and a $0.01 cap: build pauses before the next call and the receipt equals
  the catalog price for Anthropic and OpenAI. Telemetry read error: build does not continue.

### B5. Coding connection (WP-B, size M, after A; owner: one run with a subscription and a local model)
- Cause: `build-coordinator-runtime.ts:210-240`, `build-coordinator-task.ts:101,524`, `model-ready.ts`.
- Change: one `resolveCodingConnection()` returning a connection or a plain reason. Order: model picked for Workers
  or the crew level; API key; the chosen route in connection settings (app model, sign-in, Ollama, LM Studio); the
  app's current model. Local servers: OpenAI-compatible chat at `127.0.0.1:11434/v1` or `:1234/v1`, no key needed.
  `model-ready.ts` and `build-preflight.ts` call the same function, so a build never starts that cannot code.
- Test: table test: subscription only, local only, key only, nothing. For local and app model, a fake server gets
  the coding request and a file is written. "Nothing" is refused before Start.

### B10. Model errors during coding (WP-B, size M, after A)
- Cause: `build-coordinator-task.ts:525,575`; `native-worker-driver.ts:1028-1030`; `native-worker-loop.ts:215-285`.
- Change: use the returned result. `usage_limit`, account and credit errors: pause the build, keep the task
  unfailed, say which connection and when to resume. `rate_limit`: wait the asked time (cap 15 minutes) with
  backoff, show a countdown event, then pause. `stream_stall` and network: retry, then pause. `context_overflow`:
  say the task is too big and replan that task. Never report `empty_candidate_diff` for any of these.
- Test: fake model answering 429 with retry-after, "usage limit", 401 and a stalled stream: no task is failed; each
  gives its own message; resume finishes.

### S12. Refusals (WP-B, size S)
- Change: recognise the refusal stop reason and content-filter errors; do not retry the same request; tell the user
  which step was refused and offer another model.
- Test: fake refusal gives one call and a plain message.

### S5. Retries (WP-B, size M, after B10)
- Change: keep the candidate on retry and ask for a fix of the reported problems; reset only when the diff does not
  apply or the second retry starts. After the last failure offer "try with a stronger model" and "leave out".
- Test: a check that fails once: the second attempt's brief contains the failing output and the first files.

### B2. Ship the tools (WP-C, size M, no dependency)
- Cause: `electron-builder.config.ts:109-111`, `fusion-staging.mjs:51-83`, no npm, pnpm or git staged.
- Change: staging downloads pinned MinGit (official zip, checked SHA-256), the full Node zip (keeps npm) and a
  pinned pnpm, into `resources/harnessd/tools/`. `harnessd-main.ts` puts those folders first on `process.env.PATH`
  when packaged and sets `EF_HARNESS_PACKAGED=1`, so existing `git` and `pnpm.cmd` calls work unchanged.
  `self-check.ts` reports all three. Remove the single-file git copy path from anything still used.
- Steps: staging; PATH; self check; installed-service check also runs `git --version`, `npm --version`,
  `pnpm --version` with a PATH stripped to `System32`.
- Test: that last check, plus a VM with nothing installed: new project reaches Preview.

### B3. Ask to install, and never claim an unrun app (WP-C, size S)
- Cause: `forms.ts` `startFromCard`, `plan-flow.ts:88-107`, `shell.ts:1143` (F), `project-setup.ts:130`.
- Change: the Start card says "EF will download the app's packages (install scripts off)" and passes `install`;
  EF Center does the same (F). If the user says no, the card says the app will not be tried. In `project-setup.ts`,
  if an install fails, pause with the reason rather than building on. (D: the final result says "not tried" and is
  never "passed" when no page was opened.)
- Test: click path on a fixture: lockfile is written, page check runs. Declined: result says not tried.

### S4. Keep awake (WP-C for the app, size S)
- Change: in `ipc.ts`, hold `powerSaveBlocker.start("prevent-app-suspension")` while the daemon reports a build or
  planning (the tray client `harnessd-status.ts` already polls that state).
- Test: unit test of start and stop against the status feed.

### S7. No compile on the user's PC (WP-C, size M, after B2)
- Change: compile the key helper and job host at packaging time, sign and ship them; call them directly. Clear
  message when Credential Manager is unavailable, with the service name.
- Test: with PowerShell removed from PATH, save and read a key.

### B13. Run checks the way the project runs (WP-D, size M, after B)
- Cause: `acceptance-checks.ts:645-663`.
- First: reproduce with a fixture (TypeScript module importing `./db` without extension, and a `.tsx` component).
- Change: bundle the entry with esbuild (packages external) into the slot's temp folder and import the bundle; honour
  `tsconfig` paths.
- Test: the fixture passes when correct and fails when the function is wrong.

### B9. Use the app (WP-D, size L, after B and B13)
- Cause: `acceptance-checks.ts:551-595`, `browser-check.ts:117-136`, `build-coordinator-final-audit.ts`,
  `build-coordinator-loop.ts:526-529`.
- Change, step 1 (before launch): the feature planner writes a journey per user-facing feature: steps `goto`,
  `fill`, `click`, `expectText`, `reload`, `expectText`, and for APIs `request`, `expectStatus`, `expectBody`.
  `journey-check.ts` runs them in Playwright against the booted app at feature landing and again at the end. A task
  left with only `module_contract` is counted and shown as "not behaviour-tested". The result screen lists tested,
  failed and not tested.
- Step 2 (may follow): `audit-repair.ts` turns each blocking finding into a repair task on the files concerned,
  at most two rounds, inside the cap; then the audit runs again.
- Test: fixture app with a button that does nothing: landing fails with that step named. With repair on, a fake
  model fixes it and the second audit passes.

### S1. Cross-cutting rules (WP-D, size M)
- Cause: `build-coordinator-verify.ts:433`.
- Change: run them at feature landing on the whole tree as advisory first; turn each on as blocking only when a real
  run shows no false reports.
- Test: a fixture breaking one rule is reported.

### B7. Change requests are understood (WP-E, size M, needs step 0 only)
- Cause: `steering-handler.ts:503,666`; `decompose.ts:251-275`; `daemon-server.ts:3314`.
- Change: classify with a cheap model call returning `{kind: change|add|undo|control|question|unclear, target}`;
  keywords only as fallback when no model answers, and then "unclear" instead of "drop". `control` only for the
  whole-message phrases in `isGlobalControl`. "unclear" asks one question. No reply may be "Steering update
  recorded."; it names the tasks changed or says nothing changed. During architecture, plan preview, planning and
  stopped states a change goes to the plan-revision road already used for stopped planning, not to chat.
  `steering-preview-flow.ts` uses the same classifier.
- Test: table of 30 sentences (including all in the audit) through the daemon method, asserting the effect on tasks,
  holds or plan, not only the label.

### B8. Added features are real (WP-E, size L, after B7)
- Cause: `steering-handler.ts:801-858`, `:869`.
- Change: an added feature runs feature planner, task writer and check author for that feature against the current
  code, so it gets real files, wiring needs and a check, then joins the queue. Until that is built, say "I cannot
  add features to a finished build yet" and offer a new plan; do not create the orphan task.
- Test: fake model adds "favourites": a task names the existing page file, a check exists, and the page imports it.

### B14. Quick change road (WP-E, size L, after B8; may follow launch)
- Change: intake also returns `small`: search the code, one coding task with the files found, run type check, tests
  and boot, show the difference, ask before landing. New `quick-change.ts`, routed from `daemon-server.ts`.
- Test: "change the button text" on a fixture: under 10 model calls, no interview, one commit.

### S3. Stop planning (WP-E, size S)
- Change: `pipeline.stop` method calling `stopActiveStage()`, pass the abort signal to task writing, and save what
  is finished. F adds the button.
- Test: stop during task writing: no further model call; resume keeps finished tasks.

### S9. Plain words (WP-F, size S, after E)
- Change: titles instead of ids in `ready-land-flow.ts` and `progress.ts`; a table from every internal reason code to
  one sentence with the next step; status answers in sentences (tell E, who owns `answerReadOnlyStatus`).
- Test: a test that fails when an emitted reason code has no sentence.

### S8. Support bundle (WP-F, size M)
- Change: "Save diagnostics" button writing logs, versions and self-check to a zip, with keys and project content
  removed; show what is in it before saving.
- Test: a planted key string never appears in the zip.

### B15. Consent and guard (WP-F screen, size S; owner decision)
- Change: before the first build of a project: what runs on this PC, with what rights, network or not; a choice to
  cancel. Show the guard status from `sandbox.status`. Do not describe it as a sandbox when there is none. Later:
  run commands in a restricted user or container (large, separate plan).
- Test: a build cannot start without the recorded choice.

### B11. Releasable (WP-G, size M, after all code packages; owner: yes to commit, push, publish)
- Change: `opencode/` committed on the release branch via `sync-app.mjs`; `release.yml` runs `tsc`, unit tests and
  the installed-service check, publishes a **pre-release**, and a second manual step promotes it; `docs/release.md`
  gives the steps and the rollback (publish the last good code with a higher version number).
- Test: a tag on a test repository produces an installer; the installed app updates to a second test version.

### S11. Safe downgrade (WP-G, size M)
- Change: back up before every migration (present), and when the app finds a newer database offer one button that
  restores the newest compatible backup.
- Test: open a newer database with an older schema constant.

### B12. Signing and a second machine (WP-G, size M; owner: money, machine)
- Change: get a code-signing service or certificate; wire it into `release.yml` using repository secrets (the owner
  enters them). Test on clean Windows 10 and 11 VMs, standard user, non-English display language, a user name with
  a space and a non-Latin letter, antivirus on.
- Test: the checklist in `docs/release.md`, filled in per release.

### B16. Licences and privacy (WP-G, size M; owner: licence choice and text)
- Change: `third-party-notices.mjs` collects licences of everything staged (including Node, Git, pnpm, sharp and
  libvips) into the file the installer ships, and fails when one is missing; add `LICENSE`, privacy note, terms;
  link them in Settings (F).
- Test: the script fails on a package with no licence text.

### S6. Shared sign-in ids (WP-G, size S; owner)
- Change: register EF's own apps where possible; where a provider does not allow it (Copilot), remove the option or
  label it experimental; stop sending another program's identity headers.
- Test: one real sign-in per kept provider.

### S10. Cheaper planning (WP-A, size M, after B4's first run)
- Change: effort per role from the catalog; architect "high", task writer and check author "low", compared on the
  same three ideas before switching.
- Test: the comparison in a short note: cost, repairs needed, plan accepted or not.

### B4. Real runs (all, size L; owner: money)
1. After waves 1 and 2: one small idea (reading list: add, list, tick) with cap $10 on an API key; then the same
   through a subscription.
2. After wave 3: one medium idea (3 to 4 features, shared menu, two linked kinds of data), cap $40.
3. For each problem: fix it, add a fake-model test, and repeat until the app works when used by hand.
- Record per run: calls, tokens, money, minutes, tasks failed, what was broken in the app. These numbers replace
  every estimate in the audit.

## 5. What only the owner can do

| Need | For |
| --- | --- |
| Yes to commit, merge, push and publish | step 0, B11 |
| Money for real AI runs (about $60 of API credit for the first two, estimate) | B4, B1, B5 |
| A subscription account signed in by hand, and a local model installed | B5 |
| Code-signing service or certificate | B12 |
| A clean second PC or VMs | B2, B12 |
| Licence choice, privacy text, terms | B16 |
| Decision on security wording and whether to launch without a sandbox | B15 |
| Own sign-in app registrations | S6 |
