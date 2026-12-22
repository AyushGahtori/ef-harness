# One-click desktop app: design

**Goal (owner, 2026-12-14):** double-click an icon and everything starts. No commands. The app checks GitHub for a newer version and updates itself. OpenCode and EF Harness ship together from one repository, with a download button on GitHub.

## What already exists

| Need | Already there |
| --- | --- |
| One-click installer, desktop icon | `scripts/packaging/build-win-installer.ts` builds `EF-Harness-Setup.exe` with its own Node, the service, the plugin and the app. Last built 9 December. |
| Update check, download, install | The app's updater plugin (`packages/gui-plugins/src/updater`), with an EF change that holds an install while a build runs. |
| Update screen in Settings | A check button, automatic checks, and install on close. |

## What is missing

1. **Update address.** The installer script sets it to nothing, so updates are off. The fork's own config points at opencode.ai, which would replace EF Harness with OpenCode.
2. **A version number of EF's own.** The app carries OpenCode's 2.4.5.
3. **The OpenCode code inside this repository.** It sits in a sibling folder, uncommitted.
4. **A release build on GitHub** and a download page.

## Decisions

- **Updates come from this repository's GitHub Releases.** A release holds `EF-Harness-Setup.exe`, `latest.yml` and the blockmap. No server of our own, and no key in the app, because the repository is public.
- **When it updates.** It checks when the app opens and every ten minutes. A new version downloads in the background. If it is ready within two minutes of opening and no build is running, the app restarts into it. Otherwise it installs when the app is closed. Settings can turn this off.
- **One version** in the root `package.json`. A release is the tag `v<version>`.
- **One repository.** The OpenCode code goes in `opencode/`, with its MIT licence. The sibling folder stays untouched until the owner has tried the new layout.
- **Releases are built by GitHub Actions**, not on the laptop.
- **Download button** in the README: `releases/latest/download/EF-Harness-Setup.exe`.

## Found while building it

Each of these would have broken the installed app. All are fixed.

| Problem | Fix |
| --- | --- |
| The window code was built as the "dev" channel, so an installed app used the dev app's data folder. | The installer script sets the channel for each build step. |
| The app had no update address file, so it never checked. The builder writes it only when packing and installing happen in one run. | The script writes `app-update.yml` itself. |
| The service kept one version number across releases, so an updated app could reuse the old, still running service. | The service version is `<OpenCode>+ef.<EF version>`. |
| The service could install a stock OpenCode release over itself. | A build with `+ef.` in its version never does. |
| The settings file is shared with a run from source and names that checkout's plugin, so updates would not change the plugin. | The installed app loads its own copy in place of any other EF Harness plugin. The file is not rewritten. |
| The updater's download folder had the same name as stock OpenCode's. | The package is named `ef-harness-desktop`. |
| The plugin failed to load: it shipped its unbundled build, which imports files of the source repository. | The bundled file is the plugin's server entry, and staging fails if it imports anything outside itself. |
| The EF service crashed on start, and data files (schema, grammars, scripts, word list) were not where the code reads them. | Each module keeps its source-tree address inside the bundle, and the data files are copied to those places. Worker programs are bundled too. |
| The `ef` command failed: it imports files of the source repository. | It ships as one file. |
| Reading an existing folder of code failed: the scan asks a child process for git by package name. | That package is installed under `app/node_modules`. |
| Libraries loaded by name while running were missing: type checks at merge, screen checks, Word and image reading, the file watcher. | Each is shipped with what it depends on. A packaged copy inside this repository hid this by borrowing them. |
| The installed app could run the source service when the EF Harness folder itself was the open project. | The installed app names its own service. |

The earlier install check passed with all of these broken, because it never started the EF service. It now does: `scripts/packaging/check-installed-service.mjs` loads every such library from the installed files, starts the service and has it read a folder of code. The wider scenarios run against a packaged copy with `EF_E2E_PACKAGED=<resources/harnessd> node scripts/e2e/run-smoke.mjs --dry-run`; use a copy outside the repository.

## How the two code folders relate

`opencode/` is a copy made by `node scripts/packaging/sync-app.mjs` from the sibling folder `ef-harness-app`, which is still where the app's code is edited and run. Once the installed app has been tried, edit `opencode/` directly and retire the sibling folder. The patch kit in `scripts/opencode-fork` does not record the changes listed above, so an OpenCode upgrade should be a merge, not a fresh run of the kit.

## Limits

- The installer is not signed, so Windows shows "Windows protected your PC" the first time (More info, then Run anyway). A signing certificate costs money.
- Windows 64-bit only for now.
- The installed app keeps its data in `%LOCALAPPDATA%\EFHarness`; the run-from-source app uses `EFHarness-dev`. The installed app starts with no projects and no API key.

## Needs the owner's yes

- Pushing the code to the public repository.
- Publishing the first release.

## How it is proved

Done on this machine, 2026-12-14:

1. Install check (`scripts/packaging/verify-win-install.ps1`): installs, starts, checks the EF service from the installed files, uninstalls. All checks pass.
2. First use of an installed copy: desktop icon, window, service, and EF's reply to a first message with no model key. Passes.
3. Update: an installed 0.1.0 took 0.1.1 from a local address and restarted into it in about 90 seconds, and the background service came back as 0.1.1.

Still to do after a yes to publish: download from GitHub, install, then publish a second version and watch it arrive.

An updated app is restarted by Windows in the user's normal environment, so an update test writes to the real profile whatever variables the test set. Move aside `%APPDATA%\com.efharness.desktop` and `%USERPROFILE%\.config\ef-harness\service.json` afterwards if they were not there before.

Release builds refuse the debugging port, so the installed window cannot be driven by a script. The EF Settings pages have been checked in the run-from-source app, not in an installed one.
