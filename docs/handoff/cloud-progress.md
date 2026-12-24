# Cloud progress (read after cloud-start.md and cloud-context.md)

The working note of the cloud session. A session that starts again after a usage limit continues from here.
Owner's rule for usage: the AI that plays the model in test runs is Haiku at low or medium effort only; helper agents
are Sonnet at medium effort, three at most.

## Steps
- [x] Linux set up: Node 24, install, build, fast tests. Chromium needs a link for the version Playwright asks for:
      in `/opt/pw-browsers`, `chromium-1255 -> chromium-1243` and the same for `chromium_headless_shell`.
- [ ] System tests on Linux explained (three files open: build-start, swipematch-replay, isolation-contract)
- [ ] `.github/workflows/windows-proof.yml` green. Starts by itself when a push to `feat/backend-plan` changes it.
- [ ] Journey agent's last three points, `whole-path-web`, then the known gaps
- [ ] Real run: to-do list app until EF says "completed", then "Change the button text to Save", then "Add due dates to
      the tasks", then "An app for my shop" (a small bakery)
- [ ] Read-only review of the large changes by a fresh agent
- [ ] Freeze, every test once on Linux and on GitHub's Windows machine
- [ ] `final-report.md`, with the table of what only the owner can do

## How to run the real run on Linux
`EF_HARNESS_TEST_PLAINTEXT_VAULT=1 node --import tsx tools/real-model/run.ts start --dir <folder outside the repo>
--title "Simple To-Do List" --mode custom`. The key store is Windows only; that variable gives tests a stand-in elsewhere.

## Tests that only mean something on Windows
Launcher tests that read Windows paths (20 cases in `scripts/bin/ef*.test.mjs`), the guard, the key store, job objects.
Five more cases need an account that is not root, because root can write to a read-only file.
