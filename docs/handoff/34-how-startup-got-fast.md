# 34 — How startup got fast

Written 2026-12-13. The work was done on 11–12 December. The plan and early measurements are in `29-startup-speed-plan.md`.

## The short answer

The app used to prepare itself again on every launch. Now that work is done once, ahead of time, and the panel shows what it already knows instead of waiting.

## Before and after

Timed on this PC on 12 December, counted from running `ef`:

| What you see | Before | After |
|---|---|---|
| Window shows content | about 27 s | about 7 s |
| Questions and files fully drawn | about 27 s | about 15 s |

On 13 December the owner saw everything open and connect in about 1 second. See "About the 1 second" below.

## What made the difference

### 1. The app starts from a ready-built copy (the biggest gain)

`ef` ran the app from a development server, which compiles each file the first time the window asks for it, on every launch. It now starts the already-built copy in `ef-harness-app/packages/desktop/out`.

The change is one condition in `ef-harness-app/packages/desktop/script/dev.ts`: if a build exists, run `electron-vite preview --skipBuild`, otherwise run the development server.

### 2. No rebuild when nothing changed

`ef` decided whether to rebuild the EF plugin by comparing the sources with the **oldest** output file. One output is only rewritten when server code changes, so after a single screen edit every later launch rebuilt, costing about 7 s each time.

A finished build now writes `apps/opencode-plugin/dist/.ef-built`, and sources are compared with that. When a build is needed, it runs after the background service has been started, so the two overlap.

### 3. The panel draws saved data first

The Context panel stayed empty until the background service answered, although last run's questions and files were already loaded. It now draws them at once and refreshes them when the answer arrives, about 3 s later.

### 4. Reads run side by side

The status parts and the panel's questions were read one after another. They are now read together.

### 5. The plugin screen loads only what it needs

The window loaded 14 shared modules before showing EF's screen, which took 13 s on a cold development server. It now loads only the ones EF needs, starts the common ones when the app starts, and retries a failed load instead of leaving the panel blank. The screen then appeared 1.5 s after page load.

### Smaller changes from the day before (Plan 27)

- The swarm state is saved as it goes, so a restart replays only the later events.
- Spend totals are kept and topped up, not rebuilt from every receipt.
- A rebuilt background service is no longer mistaken for the old one, and `ef stop` ends the window, its service and the background service.

## Tried, and not worth it

| Idea | What measuring showed |
|---|---|
| Speed up the start-time check | 0.25 s, not the 1.4 s first reported (profiling inflated it) |
| Delay the database check | 0.1 s, not 1.2 s |
| Bundle the background service, or cache compiled code | No gain |
| Load code only when first used | Needs a large restructuring of the background service |

## About the 1 second

What was checked: the 13 December launch was a fresh start, not an already open window, and all of its processes had started within about 3 seconds.

What was not measured: how long until the panel had data, and why it was quicker than the 7 s and 15 s above. The likely reason is that Windows still had the app's files in memory and no builds or tests were running. Expect the first launch after a reboot or a rebuild to be slower.

## Keeping it fast

| If you change | Do this |
|---|---|
| App code in `ef-harness-app` | In `packages/desktop`, set `OPENCODE_CHANNEL=local` and run `bun x electron-vite build`. Without this the app keeps showing the old code. |
| The EF plugin | Nothing. `ef` rebuilds it at the next launch, which is slower that one time. |
| The background service or packages | `pnpm exec tsc -b`, then `pnpm --filter @ef-harness/daemon bundle`, then restart with `ef stop` and `ef`. |

- `ef --timing` prints how long each launch phase took. Run it a few times: one launch can swing widely with machine load.
- `EF_DESKTOP_DEV=1` goes back to the slow development server, which is useful while editing app code.

## Where the changes live

- Fixes 2, 3 and 4 are committed in this repository.
- Fixes 1 and 5 are in `ef-harness-app`, which is a copy of OpenCode. They are uncommitted there, with a snapshot in the local branch `ef-app-saved`. Nothing is pushed. A fresh clone or an OpenCode update would not include them.
