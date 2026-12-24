# Start here (state on 24 Dec 2026, 01:15)

Read `cloud-context.md` next: map, lessons and open points from the previous lead.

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
5. Installer build and Windows tests on GitHub Actions (see below). The owner's own `ef-harness` folder still has the
   version of 23 Dec, 13:40; it is updated when the PC is back. `docs/plans/owner/README-brand.md` is the owner's
   polished front page: join it with the README's corrected claims.
6. `final-report.md` with a table of what needs the owner.

## Windows without the owner's PC
From 24 Dec the owner has no Windows PC at hand, and the cloud runs Linux. Use GitHub Actions with `runs-on: windows-latest`
(free for a public repository): one workflow, started by hand (`workflow_dispatch`), that builds, runs the Windows-only
tests in parallel shards (sandbox guard, vault, launchers, whole path, installer script), builds the UNSIGNED installer,
installs it silently on the runner, starts it once, and uploads installer, logs and screenshots as artifacts.
Do this early: it is the only proof on Windows. Say "tested on GitHub's Windows machine", never "on a user's PC".
On Linux run everything else; tests that need Windows are skipped there and must be counted as skipped, not passed.
The repository is PUBLIC: never commit names, e-mail addresses, keys, recorded requests or personal paths.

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
