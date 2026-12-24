# What the previous lead knows (read after cloud-start.md)

## Map
- `apps/daemon`: the backend ("harnessd"). `bootstrap/daemon-server.ts` answers all calls. `discovery` interviews, `pipeline`
  plans, `execution` builds, `chat` and `steering` handle messages, `connections` and `models` talk to AI providers.
- Path of one app: idea -> interview -> spec expansion -> research -> architecture -> feature planner -> oracles -> task
  author -> plan preview -> Start build -> Phase 0 (starter files, no AI) -> workers in git worktrees -> task audit ->
  red before green -> clean verify -> feature branch -> merge queue -> `harness/integration` -> shared-file wiring ->
  final audit (layer A code, B opens the app, C AI review, journeys click through it) -> repair rounds -> "completed".
- `packages/planner/src/feature-plan`: journeys and coverage. `packages/worker-loop`: EF's own coding worker.
  `packages/completeness-gate` and `packages/verifier`: code checks. `packages/integrator`: merge queue, landing, audit.
- `apps/opencode-plugin`: chat cards and side panel. `apps/renderer`: EF Center. `opencode/`: a COPY of the desktop app
  (made by `scripts/packaging/sync-app.mjs` from a folder that is not in the cloud). From now on edit `opencode/` directly.
- `benchmarks/broken-apps`: measures how many broken apps are caught. `tools/real-model`: lets an agent play the AI.

## Hard lessons (each cost hours)
1. "Completed" once meant nothing: the final check crashed on every app with a build script and was skipped, and all tests
   were green. A check that did not run must be named, never read as passed. Whole-path tests now assert `finalAudit.ran`.
2. Scripted models hide the real faults. The first real mind found eight blockers no test saw: tool names with dots (both
   big providers refuse them), an edit format nobody explained to the worker, the app's own table names refused, "todo" read
   as unfinished work, a custom provider's key sent to another company. Trust real runs over green tests.
3. Rules that need ONE task's plan must not judge the finished app. False alarms are as bad as misses: they burn money.
4. Every plan once loaded a new 2 GB solver. One instance is kept for the backend's life (`z3-wasm.ts`); do not release it.
5. The Windows guard was reported but never used, because a caller left out a temp folder. Defaults must fail closed.
6. Every independent review found real, serious bugs, also in the previous fix. Have each large change reviewed read-only.
7. Reviewers' suggestions can be wrong too. Example: writing `build-activity.json` into the profile would have hidden
   running builds from the updater, because the plugin always sets `EF_HARNESS_PROFILE`. Follow the code to its end first.
8. Batch files on Windows: use `batchCommandArgs` with `windowsVerbatimArguments`; never unquoted arguments, never `call`.
9. A test that fails may be out of date. Prove which it is from the commit that changed the behaviour.

## Working method that worked
- One agent per area, no two agents on the same files, briefs with a numbered MUST DO list, the files they own, the files
  others own, and the report format. Commit after each hand-back; type check first.
- Commands: `EF_TEST_BUDGET=warn node node_modules/vitest/vitest.mjs run <paths> --project fast|system|release
  --maxWorkers=1`. Types: `npx tsc --noEmit -p apps/daemon`. A package's change reaches other packages only after
  `npx tsc -b packages/<name>`. Bundle: `node apps/daemon/scripts/bundle-daemon.mjs`. Never commit `dist-bundle` by hand.
- Many files have CRLF line endings; keep them. Speed limits in tests fail on a loaded machine: rerun alone before judging.

## Open points, with my view
- Run A v3: all tasks accepted, landing refused. Fixed since: api checks at landing, `FI-APP` as a completion task, journey
  scripts asking for Playwright before the address, prose checks. Only a NEW run proves it, because old plans keep old scripts.
- Prose checks from the planner become "the export exists" (`isUnexecutablePlannerExample`). That proves little. The cure is
  `pipeline/unrunnable-checks.ts` (asks again) plus naming the rest as unproven. Not yet run end to end.
- A small local app still gets 401 and privacy rules (68 requirements for a to-do list). Aim for about 40 or fewer.
- "Change the button text" is understood but does not start a paused build, and its task title was cut off.
- `attribution.ts` hides the real error from the worker ("did not match the locked expectation"). Show the error: it saves
  whole repair rounds.
- MDN research was changed to read the page body; nobody has seen it help. If it does not, drop the step for small apps.
- In a build the person started, a build tool the guard blocks runs again without it. A worker's own loose script may not.
- GitHub Copilot sign-in presents EF as VS Code through an undocumented address. My advice: hide it for launch.
- "Check my edits" and importing a project are not built; they say so. Do not advertise them.
- The privacy note and terms need the owner's name and contact. The installer is unsigned, so Windows will warn.
- Two README versions exist: join the polished one (`docs/plans/owner/README-brand.md`) with the corrected claims.

## The owner
Not a professional developer; sees the product, not the code. Wants the plain truth, short messages, tables, and progress
without being asked. Has said "just do it" to normal work; still ask before anything public or irreversible (release, `main`,
visibility, deleting). Asks for work in parallel and never idle. The goal is a project to be proud of on a CV: a finished
app on video, a clear README, 10 to 20 real users, and the story of the hardest bug. Offer help with each when the code is
ready. Do not promise "no bugs".
