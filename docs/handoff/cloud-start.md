# Start here (state on 24 Dec 2026, 01:15)

Branch: `feat/backend-plan`. The owner works from the cloud from now on; the other coding agents are gone.
Goal: make EF Harness launch ready, and good enough to show on a CV with a few real users.

## What is proven
- Whole path with a scripted model, merged code: idea to finished app, pause and resume, reopen (206 s); React app;
  plain web app with later changes; a dead button is refused, repaired and then finished.
- All 30 misbehaving-model cases passed in one run (before the last merges).
- A real AI (Gemini Helium) built the to-do app: 7 of 7 tasks accepted, 10 of 10 browser checks. EF itself did NOT say
  "completed": the merge was refused; its causes are fixed but a new run has to prove it. 63 calls, $1.90 at $3/$15.
- Broken apps caught: 9 of 10 and 10 of 12 "works, but wrongly" faults; no false alarm on 42 correct apps. The journeys
  there came from a rule, not from a real planner.

## Next steps, in order
1. Journey agent's last three points (its code is in this branch, the end-to-end test of it is not run):
   checks written as prose are named as unproven and asked for again (`unrunnable-checks.ts`), no "signing in works" for
   an app without login, the `/api/private/*` wildcard. Then run `tests/bug-gate/whole-path-web` (plain HTML).
2. Real run A v4: `tools/real-model` (relay.ts, run.ts) lets an AI agent play the model. EF itself must say "completed",
   with everything on `harness/integration` and the final audit run. Then "Change the button text to Save", then "Add due
   dates to the tasks", then the bakery ("An app for my shop"). Notes: `real-model-progress.md`, `real-model-report.md`.
3. Known gaps: a paused build does not start when a change is typed; `/status` shows no progress during a build;
   the planner still adds sign-in and privacy rules to a local app without login; `portability.import` into a new folder.
4. Freeze, then every test once: fast, system, release; `bad-model` and `whole-path` again.
5. On the owner's Windows PC only: installer build, merge into the `ef-harness` folder (branch ef-brand), rebuild the
   bundle, the plugin and the desktop app. The owner's folder still has the version of 23 Dec, 13:40.
6. `final-report.md` with a table of what needs the owner.

## What the cloud cannot do
It runs Linux. The Windows sandbox guard, Windows key storage, the installer, `.cmd` launchers and the installed app can
only be tested on Windows. Never call those "tested" from the cloud.

## Coming later from the owner
Branch `feat/release-proof` (all release tests, by another AI) and its report `release-proof-report.md`. Check its claims,
then merge. `feat/verify-proof` and `feat/real-model-proof` are merged already.

## The owner's rules
- Never push to `main`, release, or merge a pull request without a clear yes. Never read keys or `.env` files.
- Plain, short English. Honest numbers, including the bad ones. No em dashes in texts for users.
- Never sit idle while a test runs: do the next part of the task. Up to three Sonnet agents in parallel; every brief gets
  a numbered MUST DO list and this rule. Save usage where it costs no quality.
- Decided: MIT licence; OpenCode free models off; Google AI Ultra sign-in hidden; a plain warning is enough for AI-written
  code in a preview; a build tool the sandbox blocks may run outside it in a build the person started.
- Undecided: GitHub Copilot sign-in presents EF as VS Code (recommended: hide it); name and contact for the privacy note;
  code signing; own sign-in IDs.
