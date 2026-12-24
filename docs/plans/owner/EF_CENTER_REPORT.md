# EF Center plan: report (2026-12-22, second pass)

Work is in `ef-harness-center` (branch `feat/ef-center`). Nothing from this work is committed, pushed or released.
The only commit on the branch is the starting snapshot of what was already uncommitted.

## Where it stands

All plan items (A1-A12, B1-B13, C1-C5, D1-D3, E1-E4, Phase 0) are written, except the parts listed under
"Not done or not proven". All nine screen situations from Phase 6 have now been tried.

### Tests

The type check is clean and the page, backend and plugin bundles build.

| Run | Result |
|---|---|
| Renderer | 1123 passed, 1 failed (old security scan). The built-page browser test file fails (old) |
| Backend: bootstrap, pipeline, swarm, diagnostics | 360 passed |
| Backend: everything else | 460 passed, 6 failed: 5 old, 1 that passes when run alone |
| Plugin, shared-contracts, planner | 917 passed |
| All other packages | 3237 passed, 16 failed, 5 skipped |
| Renderer app folder, again after the last fix | 181 passed |

"Old" means it already failed before I changed anything.

The 16 in "all other packages" are in four files I had not run before this pass. The files, the code they test
and the test settings are the same as in the starting snapshot; I did not run them against that snapshot itself.

- Test guard against starting programs (9): the guard does not block anything.
- Project database (5): the test expects version 8 and the database is at version 9.
- Windows secret store (1): Windows said it had not enough memory.
- Document intake (1): `node` is not on the list of allowed commands.

The builds warn that `import.meta` is empty in two places. Both files are unchanged. The Office view does not use
the first one and worked on screen.

### Screens, in a throwaway copy (temporary folders, stand-in AI, no real account)

| Plan situation | Result |
|---|---|
| New project: questions, spec, research, architecture, plan | Passed. The stand-in cannot do research, so that step shows ✗ and planning goes on |
| Architecture rejected, then retried | Passed |
| Build with a failed task, a retry and a permission request | Passed |
| Pause, resume, stop | Passed after fixes |
| Backend restart during a build and during planning | Passed |
| Two projects at once | Passed after a fix |
| Spending limit reached | Passed after a fix |
| No AI connection | Passed after a fix |
| Tabs at 400, 800 and 1280 px, light and dark | Passed after fixes. Not every tab was viewed in every width and theme pair |

## What you will notice

- The EF Center opens on **Now** (or the tab you last used for that project), no longer on Canvas.
- Unknown values show "—" or "Not checked yet".
- A build with tasks still waiting says **paused**, not "completed".
- OpenCode 1.19.6 cannot run builds (2.4.5 is the minimum); EF uses its built-in worker.

## Bugs found and fixed

**Already in the code I started from:**

- Builds could not run: the spending-grant store refused every task.
- Feature ids like `F-Core` crashed every build without a message.
- After a restart, resuming a build reused an old attempt number.
- The preview frame could take over the page's connection to the backend (security).
- The Reef never drew, and its history never loaded for a project other than the one last opened.
- The Combination radar showed passes for checks it never ran.
- "Save diagnostics bundle" never saved a file.
- Two test files had leftover merge-conflict markers, so they never ran.

**In the new screens, found by trying them:**

- Pausing was reported as "Working on coding failed".
- With two projects, one project's workers appeared on the other's screen.
- The screen claimed things it did not know: "Still working" while disconnected, "Planning" during a build,
  a worker in use while stopped, "0 tasks" before any plan existed.
- Stage dots stayed "running" after that step had ended or planning had gone back.
- Spending limit, missing AI connection and a waiting chat question had unclear or wrong headlines.
- Internal ids were shown where task names belong, and some task names ran to a whole paragraph.
- Light theme and narrow windows: invisible Reef playback buttons, stray bars, a doubled status label.

## Not done or not proven

- **No real AI run.** A build that writes working code, and a running preview of it, were never watched.
- Once, when planning first failed, the page stayed on "Planning". I could not repeat it or find the cause.
  The page now asks the backend for the state again after 30 quiet seconds, which should recover from it.
- The canvas does not open by itself (the plan lists this as optional).
- Planning cannot be stopped: the backend has no command for it.
- Combination "wave start" only records progress; no worker runs.
- Streaming model text still shares the main screen store (the separate store in A11 is not built).
- "Undo a feature" still lists internal feature ids.
- At 400 px the estimated-time figure on the Plan tab wraps into a tall column.
- Backend start-up took 4 to 42 seconds on this PC. The one start I profiled took 5, mostly a Windows
  permission check that was already there; I did not profile a slow one.

## Before merging

The other session's branch `feat/backend-plan` also changes `daemon-server.ts`, the `build.failed` event and the
paused status. Expect conflicts there; keep its event shape.

## Test checklist for you

To look without touching your installed app, run this inside `ef-harness-center`, then open
`http://localhost:41975/?embed=1&tab=now&project=proj-5547d07e921a4d04` (stop it with Ctrl-C):

```powershell
node test-results/ui-check/bridge.mjs
```

With the app itself (needs the backend, page and plugin built and your installed copy updated):

1. Start a new project and answer the questions. Each stage on **Now** should tick as it finishes.
2. Approve the plan and start a build. Task cards should move on **Build → Board**.
3. Pause, resume, then stop. The status at the top should agree every time.
4. Approve or refuse a permission request if one appears.
5. Close and reopen the app during planning and during a build. History and stages should still be there.
6. Open a second project and switch between the two from the picker.
7. Set a low spending limit and check that EF stops and says why.
8. **System → Connections** and **Diagnostics**: run the health check, save the diagnostics bundle.
9. Switch the app to light mode and narrow the window.
