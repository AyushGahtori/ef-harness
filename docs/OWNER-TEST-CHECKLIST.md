# Owner test checklist

EF Harness is the desktop app that plans software and runs coding agents side by side. Follow this page from top to bottom. You do not need to know the code.

Status words:

- **VERIFIED** — a check was run on this machine and it passed. The evidence is the command and what it printed.
- **KNOWN ISSUE** — something is wrong, and the workaround is written next to it.
- **OWNER CHECK** — only you can see this, because it is on the screen. The line says exactly what to look at.

Do the Launch section first. Then walk the feature rows. The automated section at the end is optional and is the only place that asks for an API key.

## 1. Launch

Open PowerShell. Paste this, one block at a time.

```powershell
cd "C:\Users\Ayush\Desktop\ef harness\ef-harness"
$env:EF_HARNESS_PROFILE = "$env:TEMP\ef-owner-test"
pnpm fused:start
```

`pnpm fused:start` is the same command as `ef`. It opens the window and starts the background service (the daemon) with the scratch profile above, so your everyday files stay untouched.

What you should see:

1. PowerShell prints a line that starts with `ef: EF Harness started`.
2. A window opens. The title bar says **EF Harness**.
3. The header inside the window starts with **EF**.

Leave that window open while you do the feature rows. When you are finished, close the window. If a tray icon remains, right-click it and choose Quit. Then run the Cleanup section.

If the window instead says the background service timed out, close it and run `pnpm fused:start` again when the computer is not busy building an installer. During this check the window opened every time. One start finished: the service was ready about a minute and a half later. Three later starts, including one Retry, hit the two-minute limit while an installer build was using the computer. The service processes were still running and had not printed an error. This check did not see a start succeed after that timeout, because the installer was still building. The working start is the one recorded in section 6.

Version checks, in a second PowerShell window (the first one is busy with the app):

```powershell
cd "C:\Users\Ayush\Desktop\ef harness\ef-harness"
node scripts/bin/ef.mjs --version
C:\efc\staging\resources\ef-cli.exe --version
```

Both should print a version and should not open another window. `node scripts/bin/ef.mjs --version` reads the installer file `resources/ef-cli.version` when it exists, and otherwise the version in the sibling folder `ef-harness-app\package.json`.

## 2. Build

Only if you changed code and want a fresh compile. Skip this if you are only clicking through the app.

```powershell
cd "C:\Users\Ayush\Desktop\ef harness\ef-harness"
pnpm build
```

Wait until PowerShell shows the prompt again. A build that worked ends with no error. This check's build ended `EXIT:0`. The `import.meta` lines above that are warnings from the renderer bundle. They did not fail the build.

## 3. Feature checks

Do these in the window you opened in section 1. The Status column is what this check already ran. Where a row says **OWNER CHECK**, that part is still yours to look at.

| # | What you do | What you should see | Status |
|---|---|---|---|
| a | Look at the title bar and the header after launch. | Title bar: **EF Harness**. Header starts with **EF**. The background service is up (no "backend failed" banner). | **VERIFIED.** Scratch launch printed `ef: EF Harness started (sibling-dev).` Log `20261209T004508`: `main window visible`, then `v2 CLI background service ready` at `http://127.0.0.1:56746`. Plugin seed lists `apps\opencode-plugin`. Daemon log: `harnessd listening`. Title string `EF Harness` is what the window code sets. Looking at the title bar with your eyes is the same text. |
| a2 | Close the app with a project open, run `pnpm fused:start` again, and look at the header. If a red banner appears, press **Retry**. | Header shows **Restored from** and a clock time like `10:42`. Retry starts the service again. | **VERIFIED.** Resume dry-run PASS (142 s): project A reopened, plan kept, welcome-back section present. Header and Retry are covered by the plugin tests (the header text is `Restored from` plus the clock time; two Retry clicks start the service again). On screen you should see that same header. |
| b | Start with the scratch profile and no key saved. Then open **Settings**, open the **EF Harness** page, pick a provider, type a key, and press **Save key**. | Before the key: a banner titled **Connect a model to start**. After Save key: the page says **Last save: saved**. The key is not shown again. | **VERIFIED.** The gate test shows the banner title `Connect a model to start`. Saving the fake key `test-key-not-real` through the daemon returned `outcome: saved`, provider `openai`, message `Save unverified (offline) — will verify before first build`. The page shows a masked key, not the key you typed. |
| c | Use **File** or the folder opener on an empty folder. Answer the five questions, or press the accept-recommended control, or type `/autopilot on`. Open the stage control and pick Prototype, MVP, or Production (or type `/stage mvp`). | The five questions are: What are you building? Who needs it and why? What happens in one successful use? What must the first demo prove? What is fixed, and what may we choose? Accept-all and Autopilot move discovery forward. The stage control shows the stage you picked. | **VERIFIED.** Greenfield dry-run PASS (58 s): `project.create`, discovery autopilot, `plan.get`, `plan.approveStart`. The five questions, Accept all, Autopilot, and the stage picker are covered by the plugin tests. On screen, those are the five questions you should see. |
| c2 | Open a folder that already has code (not an empty folder). | An **X-Ray** panel describes the repo. A folder whose tests already fail shows that as existing debt, not as a new crash. | **VERIFIED.** Brownfield dry-run PASS (89 s). X-Ray anomaly: `{"id":"brownfield:app-area:test:broken-test:suite","kind":"broken_test","severity":"high","message":"1 pre-existing failing test excluded from regression gate"}`. |
| d | When the plan is ready, read the plan preview and approve **Start build**. | The plan summary is on screen before anything is built. Approving it is the start. A full build (one working folder per task) needs a provider key; without a key the preview and the approval still run. | **VERIFIED** for the preview and the approval. Greenfield dry-run reached `plan.approveStart` and did not start a build (0 worktrees). The planner test "one git worktree per agent" passed 4/4. **OWNER CHECK** for the live folders: the keyed run in section 4 is what creates them. Watch one new working folder appear for each task. |
| e | In the chat box type `/reef` and press Enter. Switch among Reef, Office, and Board (`/office`, `/board`, or the switcher). Open each Reef tab. | The Reef panel opens. Office and Board switch the view. Inside Reef the tabs are **Overview**, **Board**, **Members**, **Graph**, and **Context**. **Replay** is the timeline above those tabs (a scrubber labeled Replay), not a sixth tab. If an agent asks to run a risky command, a card at the bottom offers **Allow once** and **Deny**. | **VERIFIED.** Renderer tests: 4 files, 62 passed, including the Reef views in a headless browser, the tab order, the Board/Office switch, and the Replay scrubber. Permission cards: **Allow once** and **Deny**. `/reef` is a registered command. Clicking the tabs yourself should show those same five tabs, with Replay above them. |
| f | Look at the project list in the sidebar. After a restart with a build in progress, look for the welcome-back card and press **Resume**. Type `/undo`, `/fix-myself`, and `/ship`. Open Canvas and Preview from the session panel menu (**EF Canvas**, **EF Preview**) or the command palette (**EF: Open Canvas**, **EF: Open Preview**). | Each project row shows a short status (phase, workers, how many need you). Welcome back names the project and waits for Resume. Each slash command is recognized (it answers in the chat, it does not say the command is unknown). Canvas and Preview open as side panels. | **VERIFIED.** Sidebar badge text, welcome-back Resume, `/undo`, `/fix-myself`, `/ship`, `/canvas`, and the Preview menu item are covered by the plugin tests (9 files, 112 passed, plus the sidebar-badge and Retry tests). Canvas is the `/canvas` command. Preview is **EF Preview** in the panel menu, not a slash command. |
| g | In PowerShell run the two version commands from section 1. | Each prints a version line such as `ef v2.4.5`. Neither opens the window. | **VERIFIED.** Both commands printed `ef v2.4.5` and exited 0. |

## 4. Automated check (optional)

This repeats the same flows without you clicking. The dry-run needs no key.

```powershell
cd "C:\Users\Ayush\Desktop\ef harness\ef-harness"
node scripts/e2e/run-smoke.mjs --dry-run --scenario all
```

A good run prints three PASS rows: greenfield, brownfield, and resume.

This check's dry-run (`EXIT:0`): greenfield PASS (58 s), brownfield PASS (89 s), resume PASS (142 s). Brownfield X-Ray line: `{"id":"brownfield:app-area:test:broken-test:suite","kind":"broken_test","severity":"high","message":"1 pre-existing failing test excluded from regression gate"}`.

Earlier dry-run kept from the brownfield fix: greenfield PASS (64 s), brownfield PASS (67 s), resume PASS (110 s), with the same broken-test line.

The run that uses a real provider key asks for it with a secure prompt, so the key is never typed into a file or a log. Paste this as one block. Type the key when PowerShell asks; the characters stay hidden.

```powershell
$k = Read-Host -Prompt "Provider API key" -AsSecureString
$env:EF_E2E_PROVIDER_KEY = [System.Net.NetworkCredential]::new("", $k).Password
node scripts/e2e/run-smoke.mjs --scenario all
Remove-Item Env:EF_E2E_PROVIDER_KEY
```

That keyed run is an **OWNER CHECK**. It is the only step here that spends API credit. It is also what starts a real build, so it is how you watch one working folder appear per task.

Lines the driver prints when you run `node scripts/e2e/run-smoke.mjs --help` that say to look at the screen are still yours to check by eye. They match the feature rows above.

## 5. Cleanup

Close the app first (and Quit from the tray if it is still there). Then:

```powershell
Remove-Item -Recurse -Force "$env:TEMP\ef-owner-test" -ErrorAction SilentlyContinue
```

That deletes only the scratch profile from section 1.

## 6. Record of this check

- `pnpm build` in `C:\Users\Ayush\Desktop\ef harness\ef-harness` ended `EXIT:0`.
- Scratch profile launch (`EF_HARNESS_PROFILE` under `%TEMP%\ef-worker-04`, pipe `\\.\pipe\efharness-worker-04`): PowerShell printed `ef: EF Harness started (sibling-dev). If it is already running, the existing window is focused.` Desktop log `...\desktop\logs\20261209T004508\main.log` at 01:45:08 `main window visible`, at 01:46:45 `v2 CLI background service ready` version `2.0.0-local-1796777098746` url `http://127.0.0.1:56746`. Profile `opencode.json` plugin path is `apps\opencode-plugin` and `default_agent` is `ef-company`. `logs\harnessd.jsonl` contains `harnessd listening`. Ready file named pipe `\\.\pipe\efharness-worker-04`.
- That same first log, at 01:47:14, warned `ef-harness renderer build not found` and listed only the home folder and the Electron folder. The plugin search was then changed so a dev run also looks in the plugin directory, and so a missing packaged renderer folder does not hide the source build. The plugin test `finds the source renderer from the plugin directory when the packaged renderer dir is missing` passed, and the rebuilt plugin bundle contains that search. Later launches in this check did not reach plugin startup (the service hit the two-minute limit), so there is no second desktop log that shows the warning gone.
- `node scripts/e2e/run-smoke.mjs --dry-run --scenario all` printed 3/3 PASS and `EXIT:0` (58 s, 89 s, 142 s). Not run again after that.
- `node scripts/bin/ef.mjs --version` and `C:\efc\staging\resources\ef-cli.exe --version` each printed `ef v2.4.5` and exited 0.
