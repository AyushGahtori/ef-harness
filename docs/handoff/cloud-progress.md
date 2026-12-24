# Cloud progress (read after cloud-start.md and cloud-context.md)

The working note of the cloud session. A session that starts again after a usage limit continues from here.
Owner's rule for usage: the AI that plays the model in test runs is Haiku at low or medium effort only; helper agents
are Sonnet at medium effort, three at most.

## Steps
- [x] Linux set up: Node 24, install, build, fast tests. Chromium needs a link for the version Playwright asks for:
      in `/opt/pw-browsers`, `chromium-1255 -> chromium-1243` and the same for `chromium_headless_shell`.
- [x] Fast and system tests on Linux: every failure fixed or explained, file by file. No full second run yet.
- [ ] `.github/workflows/windows-proof.yml` green. Starts by itself when a push to `feat/backend-plan` changes it.
      Runs so far failed; a helper agent works on it. The unsigned installer does build there.
- [x] Journey agent's last three points; `whole-path-web` passes 3 of 3 on Linux.
- [x] `feat/release-proof` checked and merged. Its secret leak fix is real. Open from it: ten on-disk crash runs of
      `packages/sim/tests/m0` fail on Windows only; the four Bun suites now pass on Linux (brand 11,
      cli 497, core 8262, desktop 635).
- [ ] Real run: to-do list app until EF says "completed", then "Change the button text to Save", then "Add due dates to
      the tasks", then "An app for my shop" (a small bakery). See the blockers below.
- [ ] Read-only review of the large changes by a fresh agent
- [ ] Freeze, every test once on Linux and on GitHub's Windows machine
- [ ] `final-report.md`, with the table of what only the owner can do

## Blockers the first real to-do run found (all fixed at the cause, each with a test)
1. A planned route without a method became an extra GET task.
2. Workers did not know which packages they may use, and asked for ones that are not installed.
3. The React starter served no API: every `/api` request was a 404. `vite.config.ts` now hands it to `src/server.ts`.
4. The final wiring task got one sentence. It now gets the plan's steps, the finished exports and every journey.
5. A feature's own check was "not supported" when the plan named an export twice, so the feature never landed.
6. Correct page wiring was refused when the page had another name or a `#/` address.
7. Page and API checks ran with no app running, and sealed checks ran in no file: both looked like a broken feature.
8. The final code review was never told what to look for or how to answer, so every review was thrown away.
9. A journey found the new item's id only in `{ id }` or `{ data: { id } }`, not in `{ task: { id } }`.
10. Screen checks and journeys shared one database, so "the list is empty" failed after an earlier journey added to it.
11. Two features worded one message differently. Every task now sees how the finished app will be checked.
12. A stuck repair worker's reason was lost. It is now shown, and a second worker may edit the whole app.
13. A repair of a server error saw only "HTTP 500". It now gets what the server printed.
14. New web apps had no styling, and small problems the review confirmed were never told to the person.

On 24 December EF said "completed" for this first run (189 model calls, about 663,000 tokens in and 60,000 out), and
every feature worked in a real browser.

The first run was planned and partly built on older code, and its starter files were patched by hand. It finds blockers,
it is not the proof. The proof is a new run on the final code without any patch.

## How to run the real run on Linux
`EF_HARNESS_TEST_PLAINTEXT_VAULT=1 node --import tsx tools/real-model/run.ts start --dir <folder outside the repo>
--title "Simple To-Do List" --mode custom`. The key store is Windows only; that variable gives tests a stand-in elsewhere.

## Tests that only mean something on Windows
Launcher tests that read Windows paths (20 cases in `scripts/bin/ef*.test.mjs`), the guard, the key store, job objects.
Five more cases need an account that is not root, because root can write to a read-only file.
