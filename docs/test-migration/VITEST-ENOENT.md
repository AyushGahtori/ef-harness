# Vitest load path and daemon import ENOENT

Checked 2026-12-10. This pass did not edit product source, `vitest.config.ts`, `packages/test-kit/**`, or any `dist`. It did not build `test-results/daemon-bundle`. It did not run esbuild or vitest. Git writes: none.

`docs/handoff/12-tests-resume-safe.md` says the root `vitest.config.ts` fails to load with esbuild ENOENT in `apps/daemon` imports, as a side effect of bad merges. This note records the load path and what a read-only resolve of those imports shows in the current tree. It does not fix the imports.

## Load path

The fast project in root `vitest.config.ts` sets:

- `test.name`: `"fast"`
- `test.globalSetup`: `./packages/test-kit/src/fast-global-setup.ts`

`packages/test-kit/src/fast-global-setup.ts` default-exports `setup()`, which `await`s `ensureDaemonBundle()` from `packages/test-kit/src/daemon-bundle.ts`.

`ensureDaemonBundle` bundles one entry:

- `DAEMON_ENTRY` = `apps/daemon/src/bootstrap/daemon-server.ts`
- output directory = `test-results/daemon-bundle` (`daemon.mjs` and `hash.json`)
- that directory is not `apps/daemon/dist`

esbuild runs in the vitest main process (`bundle: true`, `packages: "external"`). Specifiers that start with `.` or an absolute path are left to esbuild. `@ef-harness/*` names that have `src/index.ts` are rewritten to that source tree (`workspaceAliases` in `packages/test-kit/src/aliases.ts`): the bare package name points at `src/index.ts`, a subpath points at `src/<subpath>`, and a `dist/` subpath points at the same source file. Other bare specifiers stay external (resolved from the importing package's `node_modules`). A `.js` import of a TypeScript file is the repo's normal pattern (`./aliases.js` in `daemon-bundle.ts` itself); resolution treats `.js` / `.jsx` / `.mjs` / `.cjs` as the sibling `.ts` / `.tsx` / `.mts` / `.cts` file when the JavaScript file is absent.

## Proven missing files under `apps/daemon/src`

**None.**

Two read-only passes resolved every static `from "…"`, side-effect `import "…"`, `import("…")`, and `require("…")` specifier in `apps/daemon/src` (`*.ts`, `*.tsx`, `*.js`, `*.mjs`, `*.cjs`, skipping `*.d.ts`). A specifier counts as present when `Test-Path -LiteralPath -PathType Leaf` succeeds for the exact path or the TypeScript sibling above (extensionless specifiers also try `index.ts` / `index.tsx` / `index.js`). `@ef-harness/*` packages with `src/index.ts` use the alias map (33 packages). Other `@ef-harness/*` names are present only if `node_modules/<name>/package.json` is found by walking up from the importer.

| Pass | Files | Specifiers checked | Missing |
| --- | ---: | ---: | ---: |
| First resolve | 227 | 1164 | 0 |
| Line resolve | 227 | 1179 | 0 value, 0 type-only, 0 missing package |

The line pass also found 0 template-literal dynamic imports (`import(\`…\`)`).

Explicit `Test-Path -PathType Leaf` (control included):

| Result | Path |
| --- | --- |
| True | `apps/daemon/src/bootstrap/daemon-server.ts` |
| True | `apps/daemon/src/bootstrap/attempt-diff.ts` |
| True | `apps/daemon/src/execution/permission-relay.ts` |
| True | `apps/daemon/src/bootstrap/ready-file.ts` |
| True | `apps/daemon/src/swarm/index.ts` |
| True | `apps/daemon/src/bootstrap/startup-probe-runner.ts` |
| True | `apps/daemon/src/identity.ts` |
| False | `apps/daemon/src/bootstrap/this-file-must-not-exist.ts` |

No merge-conflict markers (`<<<<<<<`) were found under `apps/daemon/src`.

## Not module imports

A walk from `DAEMON_ENTRY` through resolved value imports visited 2574 files and printed 34 failed `Test-Path` results. All 34 are text inside generated-source strings, not `import` / `export` statements esbuild resolves:

- `packages/integrator/src/feature-integrator/wiring-task.ts` lines 174–175: `'import { routes } from "./routes.js";'` and `'import { nav } from "./nav.js";'` are elements of the `text` array for generated `src/app.tsx`.
- `packages/planner/src/design-system/sources.ts`: the same kind of `import … from "…"` text sits inside template strings (`contents:` / the styleguide return string), including `../ui/nav.js` and `../components/ui/button.js`.

Those targets are absent on disk. They are not proven esbuild ENOENT imports, and they are not under `apps/daemon/src`.

## Git (read-only)

`apps/daemon/src` only. Nothing was reverted.

- `git diff --stat -- apps/daemon/src`: 58 files changed, 3333 insertions, 849 deletions.
- `git diff --diff-filter=D --name-only -- apps/daemon/src`: no deleted paths.
- `git status --short --untracked-files=all -- apps/daemon/src`: 95 lines, 37 untracked, 0 deleted.

## Reproduce

**NOT RUN** this pass:

```text
pnpm exec vitest run --project fast apps/renderer/tests/swarm/reef/sceneRenderer.test.ts
```

That command loads root `vitest.config.ts`, runs the fast `globalSetup`, and calls `ensureDaemonBundle()`, which runs esbuild on `apps/daemon/src/bootstrap/daemon-server.ts` and writes `test-results/daemon-bundle`. This pass did not execute it. The current `apps/daemon/src` import graph does not contain a proven missing file that would cause that ENOENT.

## Later run (not this lane)

The renderer lane ran that same command at 2026-12-10 18:52. It exited 0: `sceneRenderer.test.ts` 7 passed / 0 failed, file budget 0.58s. Vitest Duration 27.81s was process time, import 79%. No esbuild ENOENT was reported. Product source was still not edited.
