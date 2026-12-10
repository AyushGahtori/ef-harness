# Fork sidecar timeout: root cause + fix blueprint (planner agy session 684c4824, gemini-4-hydrogen-high)

### 1. Sidecar Startup & Readiness Trace + Ranked Root Causes

#### Sidecar Launch & Readiness Trace (Dev vs. Packaged)
1. **Dev launcher (`bun run dev`)**: [dev.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/desktop/script/dev.ts#L27-L40) sets `OPENCODE_CHANNEL="local"`, `EF_HARNESS_PLUGIN_DIR` (line 29), `EF_HARNESS_PROFILE` / `EF_HARNESS_PIPE` (lines 30–33), `OPENCODE_VERSION` (line 34), `OPENCODE_DESKTOP_SERVER_CHANNEL="local"` when `server.type === "build"` (line 38), `OPENCODE_DESKTOP_ISOLATED_SERVER ??= "1"` (line 39), calls `cloneLockedDevProfile()` (line 40), and sets `OPENCODE_DESKTOP_CLI_DEV` to `packages/cli` (line 87; unless `--download-server` stages `resources/ef-cli-dev.exe` per lines 77, 85 via **F4**).
2. **Desktop main boot & `BackgroundService.prepare`**:
   - [environment.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/desktop/src/main/lifecycle/environment.ts#L51) deletes `process.env.XDG_STATE_HOME` early in desktop lifecycle.
   - [background-service.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/desktop/src/main/service/background-service.ts#L134-L165) logs `"starting v2 background service"` (line 135), logs if `efMissingPluginDir()` returns a path (lines 137–139, **F9**), reads `reuse` (`OPENCODE_DESKTOP_REUSE_SERVER === "1"`) and `isolated` (`!app.isPackaged && !reuse && OPENCODE_DESKTOP_ISOLATED_SERVER === "1"`) (lines 142–143), and calls `desktopCli.resolve` ([desktop-cli.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/desktop/src/main/service/desktop-cli.ts#L58-L95)):
     - **Dev (`OPENCODE_DESKTOP_CLI_DEV` set)**: `command: ["bun", "run", "--cwd", development, "--define=OPENCODE_VERSION=process.env.OPENCODE_VERSION", "src/index.ts"]` (lines 67–74).
     - **Packaged / `--download-server`**: `resolveBundledCli()` resolves `ef-cli.exe` or `ef-cli-dev.exe` and `ef-cli.version` (**F4**, lines 86–95, 229–235).
   - If `isolated`, line 147 mutates `process.env.XDG_STATE_HOME = app.getPath("userData")`. `serviceFile()` (lines 155–165) chooses `OPENCODE_DESKTOP_REUSE_SERVICE_FILE || undefined` when `reuse` is true, or `<XDG_STATE_HOME>/ef-harness/service-local.json` (**F1**) when `OPENCODE_DESKTOP_SERVER_CHANNEL === "local"`, else `undefined`.
   - Lines 82–95 call `Service.ensure({ file, version, env: efRuntimeEnv(), command: [...cli.command, "serve", "--service", ...(isolated ? ["--hostname", "0.0.0.0", "--port", String(0x0c0c)] : [])] })` (`0x0c0c` = `3084`). Only *after* `Service.ensure` resolves does `adopt()` rewrite `0.0.0.0` → `127.0.0.1` (line 177).
3. **Client polling & contender pool**:
   - [service-timing.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/client/src/service-timing.ts#L16-L24) configures `pollInterval: 25`, `requestTimeout: 2_000`, `spawnDelay: 5_000`, `maxSpawnDelay: 30_000`, `promiseTimeout: 120_000` (2 minutes).
   - [service-contender.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/client/src/service-contender.ts#L24-L29) spawns up to 2 detached CLI contenders (`stdio: ["ignore", "ignore", "pipe"]`). `stderr` is buffered in memory and only surfaced if a contender exits non-zero (`contenderFailure`, lines 130–138).
   - [service-probe.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/client/src/service-probe.ts#L43-L94) reads `setup.file ?? fallback()` (`<XDG_STATE_HOME || ~/.local/state>/ef-harness/service.json`, line 44) and `fetch()`es `<info.url>/api/info` (line 59). HTTP `200` → `"ready"`, `500` → `"failed"`, `503`/other → `"waiting"`, fetch failure → `service: undefined`.
   - [service.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/client/src/promise/service.ts#L52-L53) throws `pool.failure() ?? new Error("Timed out waiting for the background service to start")` at 120s. `pool.reap()` ([service-contender.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/client/src/service-contender.ts#L108)) only throws an exited contender's error when `contenders.size === 0`.
4. **CLI registration & server boot**:
   - [service-config.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/cli/src/services/service-config.ts#L50-L53) writes `service.json` when channel is `latest|dev|beta|next`, or `service-<channel>.json` (`service-local.json` for `"local"`, from [version.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/cli/src/version.ts#L9)) under `global.state` ([global-roots.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/util/src/global-roots.ts#L8-L16), captured at module load).
   - [server-process.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/cli/src/server-process.ts#L70-L78) checks `Service.incumbent({ file: registrationFile, url: serviceURL(hostname, port) })`; if healthy, the child exits with code `0`. Otherwise [process.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/server/src/process.ts#L103-L149) writes the registration file inside `lifecycle.onListen` (`url: HttpServer.formatAddress(options.address)`, [service-registration.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/cli/src/services/service-registration.ts#L27)) **before** `boot()` completes, runs `machinesEnabled` (line 147 → [machine.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/server/src/handlers/machine.ts#L90-L97), booting a `Location` at `global.config`, which invokes `ConfigDiscovery.discover()` → **F5** `seedDefaultGlobalConfig` at [discovery.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/core/src/config/discovery.ts#L80)), and only flips `/api/info` from HTTP `503` to `200` at `status.ready` (line 149).

---

#### Ranked Root Causes

1. **Rank 1 (Exact `"Timed out waiting for the background service to start"` trigger): `cloneLockedDevProfile()` (`dev.ts`) + F11 Close-to-Tray creates a `service.json` vs. `service-local.json` registration split-brain with exit code `0`**
   - **Evidence**:
     - **F11** ([system-tray.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/desktop/src/main/system-tray.ts#L203-L208), [lifecycle/index.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/desktop/src/main/lifecycle/index.ts#L217-L221)) keeps the Electron dev process and `%APPDATA%\com.efharness.desktop.dev\lockfile` alive when the window is closed.
     - On the next `bun run dev`, `cloneLockedDevProfile()` ([dev.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/desktop/script/dev.ts#L194-L236)) sees the source dev profile is locked. When `hasLiveRegisteredService(join(sourceDir, "ef-harness", "service-local.json"))` returns `false` (stale lockfile, prior service stopped/failed, or not yet ready), lines 226–229 skip setting `XDG_STATE_HOME` and `OPENCODE_DESKTOP_REUSE_SERVICE_FILE`, yet lines 233–234 **unconditionally** set `OPENCODE_DESKTOP_REUSE_SERVER = "1"` and `OPENCODE_DESKTOP_ISOLATED_SERVER = "0"`.
     - Inside [background-service.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/desktop/src/main/service/background-service.ts#L155-L157), `reuse === true` makes `serviceFile()` return `undefined` (because `OPENCODE_DESKTOP_REUSE_SERVICE_FILE` is unset), so `Service.ensure` polls `fallback()` = `<XDG_STATE_HOME || ~/.local/state>/ef-harness/service.json` ([service-probe.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/client/src/service-probe.ts#L43-L45)).
     - Meanwhile `dev.ts:27` already set `OPENCODE_CHANNEL = "local"`, so spawned CLI contenders look for and write `service-local.json` ([service-config.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/cli/src/services/service-config.ts#L50-L53)). Contender #1 registers `service-local.json` and stays alive; Contender #2 sees Contender #1 via `findIncumbent` ([server-process.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/cli/src/server-process.ts#L78)) and exits with code **`0`** (`contenderFailure` returns `undefined`).
     - Because `service.json` never appears and `pool.failure()` stays `undefined`, at `t = 120s` [service.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/client/src/promise/service.ts#L52-L53) throws the exact error: `Timed out waiting for the background service to start`.

2. **Rank 2 (Primary Windows isolated-dev blocker): `0.0.0.0:3084` is written to `service-local.json` and fetched unnormalized by `probeResult()` and `Service.incumbent`**
   - **Evidence**:
     - In normal isolated dev (`isolated === true`), [background-service.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/desktop/src/main/service/background-service.ts#L92) passes `--hostname 0.0.0.0 --port 3084`.
     - [service-registration.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/cli/src/services/service-registration.ts#L27) writes `HttpServer.formatAddress(options.address)` (`"http://0.0.0.0:3084"`) verbatim into `service-local.json`.
     - While `adopt()` ([background-service.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/desktop/src/main/service/background-service.ts#L177)) and [server-process.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/cli/src/server-process.ts#L200) normalize `0.0.0.0` → `127.0.0.1` *after* readiness/bind, `probeResult()` ([service-probe.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/client/src/service-probe.ts#L59-L64)) calls `fetch(new URL("/api/info", info.url))` directly on `http://0.0.0.0:3084/api/info` and swallows any fetch error (`.catch(() => undefined)`). `server-process.ts:75` also constructs `serviceURL("0.0.0.0", 3084)` for `Service.incumbent`.
     - *(Inferred Windows OS behavior)*: Unlike Linux/macOS loopback routing, Windows Winsock rejects outbound `connect()` calls to `0.0.0.0` (`WSAEADDRNOTAVAIL`). `probeResult()` forever returns `{ service: undefined, timedOut: false }`, Contender #1 remains alive bound to `0.0.0.0:3084` (`contenders.size > 0`, so `pool.reap()` does not throw per [service-contender.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/client/src/service-contender.ts#L108)), and Contender #2 fails `Service.incumbent` and spins for 15s on `EADDRINUSE` ([server-process.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/cli/src/server-process.ts#L174-L183)). (Note: once Contender #2 exits `1`, `pool.failure()` would receive Contender #2's exit error at `deadline` unless `failure` is cleared/unpopulated before deadline.)

3. **Rank 3 (Server stuck in HTTP `503` `"waiting"` for 120s): `onListen` writes `service-local.json` before `boot()` / `machinesEnabled` completes**
   - **Evidence**:
     - [process.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/server/src/process.ts#L103) registers `service-local.json` in `onListen`, before `boot()` finishes lines 122–149.
     - [process.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/server/src/process.ts#L147) awaits `machinesEnabled` ([machine.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/server/src/handlers/machine.ts#L90-L97)), which boots a full `Location` on `global.config` (`ConfigDiscovery`, **F5** config seed, `PluginSupervisor`, DB/v1 migrations) *before* `status.ready` executes at line 149.
     - Any hang inside that boot path leaves `/api/info` returning `503`, which [service-probe.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/client/src/service-probe.ts#L89) classifies as `state: "waiting"`. With `registration.service !== undefined`, `Service.ensure` polls for the entire `120_000 ms` with no contender error and throws `"Timed out waiting for the background service to start"`.

4. **Rank 4 (Opaque child failure / slow cold `bun run` / `XDG_STATE_HOME` timing)**:
   - **Evidence**:
     - [desktop-cli.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/desktop/src/main/service/desktop-cli.ts#L68) launches bare `"bun"` without resolving an absolute `bun` executable or checking spawnability, and omits `OPENCODE_CHANNEL` from `--define`.
     - [service-contender.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/client/src/service-contender.ts#L26) captures `stderr` in memory only and discards it when contenders stay running or hit the 120s timeout (`promise/service.ts:53`).
     - [environment.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/desktop/src/main/lifecycle/environment.ts#L51) clears `XDG_STATE_HOME`, while [background-service.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/desktop/src/main/service/background-service.ts#L129-L147) only sets `XDG_STATE_HOME` inside `prepare()` when `isolated === true` (missing in `stop()` or when `reuse` falls through).

5. **Rank 5 (**F5** / **F9** EF Plugin Resolution & One-Shot Seed Hazards — Secondary)**:
   - **Evidence**:
     - [ef-runtime-env.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/desktop/src/main/service/ef-runtime-env.ts#L20-L28) defaults `EF_HARNESS_PLUGIN_DIR` to `resources/plugins/ef-harness` (absent in dev unless `dev.ts` ran or staged), and both `efMissingPluginDir()` and [ef-defaults.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/core/src/config/ef-defaults.ts#L19) only call `fs.existsSync(pluginDir)`—they do not check whether `dist/server/index.js` is built.
     - [ef-defaults.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/core/src/config/ef-defaults.ts#L22) uses `{ flag: "wx" }`, persisting whatever `EF_HARNESS_PLUGIN_DIR` existed on the first run permanently into `<global.config>/opencode.json`.
     - Although `PluginSupervisor.resolve()` ([supervisor.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/core/src/plugin/supervisor.ts#L54-L86)) isolates plugin `Module.load` errors (so a missing/broken plugin does not usually abort startup by itself), [source.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/core/src/config/plugin/source.ts#L166-L173) still lets missing *absolute* configured paths pass `scan()` into `watchConfiguredSources()` + `PluginModule.load`.

---

### 2. Exact Patch-Kit Fix Blueprint (`ef-harness/scripts/opencode-fork/`)

All changes below belong in [patches.mjs](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness/scripts/opencode-fork/patches.mjs) and its templates under `ef-harness/scripts/opencode-fork/templates/`. Because `selfCheckPatchKit()` ([patches.mjs](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness/scripts/opencode-fork/patches.mjs#L729-L758)) enforces contiguous `F1..F<N>` IDs with non-empty `requiredMarkers` and `forbiddenMarkers` arrays, apply client/server/dev-launch fixes by updating **`F5`**, **`F9`**, and adding **`F12` (`sidecar-probe-and-dev-launch`)**:

#### A. Update Template [ef-runtime-env.ts.tmpl](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness/scripts/opencode-fork/templates/ef-runtime-env.ts.tmpl) (used by **F9**)
- Add `isBuiltEfPluginDir(dir)` verifying `package.json` and `dist/server/index.js` (matching `exports["./server"]` in [package.json](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness/apps/opencode-plugin/package.json)):
```ts
const REQUIRED_PLUGIN_ENTRIES = ["package.json", path.join("dist", "server", "index.js")]

export function isBuiltEfPluginDir(dir: string | undefined): dir is string {
  if (!dir || !fs.existsSync(dir)) return false
  return REQUIRED_PLUGIN_ENTRIES.every((rel) => fs.existsSync(path.join(dir, rel)))
}

export function efRuntimeEnv(root: string = efResourcesRoot()): Record<string, string> {
  const node = process.platform === "win32" ? "node.exe" : "node"
  const bundledNode = path.join(root, "harnessd", node)
  const configured = nonEmpty(process.env.EF_HARNESS_PLUGIN_DIR)
  const fallback = path.join(root, "plugins", "ef-harness")
  const resolvedPlugin = configured && isBuiltEfPluginDir(configured) ? configured : isBuiltEfPluginDir(fallback) ? fallback : ""
  return {
    EF_HARNESS_NODE: nonEmpty(process.env.EF_HARNESS_NODE) ?? (fs.existsSync(bundledNode) ? bundledNode : "node"),
    EF_HARNESS_RENDERER_DIR: path.join(root, "ef-renderer"),
    // Pass empty string when missing/unbuilt so ef-defaults does not seed an unloadable path.
    EF_HARNESS_PLUGIN_DIR: resolvedPlugin,
  }
}

export function efMissingPluginDir(root: string = efResourcesRoot()): string | undefined {
  const candidate = nonEmpty(process.env.EF_HARNESS_PLUGIN_DIR) ?? path.join(root, "plugins", "ef-harness")
  return isBuiltEfPluginDir(candidate) ? undefined : candidate
}
```
- Note: also ensure `desktop` dev runs resolve `resources/plugins/ef-harness` if `dev.ts` wasn't invoked by checking a sibling `ef-harness/apps/opencode-plugin` candidate when `!app.isPackaged` (see Section 4).

#### B. Update Template [ef-defaults.ts.tmpl](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness/scripts/opencode-fork/templates/ef-defaults.ts.tmpl) (used by **F5**)
- Only seed `config.plugin = [pluginDir]` and `default_agent: "ef-company"` when `pluginDir` contains built server artifacts (`package.json` + `dist/server/index.js`); when `EF_HARNESS_PLUGIN_DIR` is missing/empty/unbuilt, omit both `plugin` and `default_agent: "ef-company"` so stock fallback agents work cleanly.
```ts
function isBuiltPluginDir(pluginDir: string | undefined): pluginDir is string {
  return Boolean(
    pluginDir &&
      fs.existsSync(path.join(pluginDir, "package.json")) &&
      fs.existsSync(path.join(pluginDir, "dist", "server", "index.js")),
  )
}
// inside seedDefaultGlobalConfig:
const config: Record<string, unknown> = {
  $schema: "https://opencode.ai/config.json",
}
if (isBuiltPluginDir(pluginDir)) {
  config.default_agent = "ef-company"
  config.plugin = [pluginDir]
}
```
- Keep **F5** `requiredMarkers` in [patches.mjs](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness/scripts/opencode-fork/patches.mjs#L369-L374) satisfied (keep `"export function seedDefaultGlobalConfig"`, `'flag: "wx"'`, and `'config.default_agent = "ef-company"'` inside the `if (isBuiltPluginDir(pluginDir))` block, updating the literal marker from `'default_agent: "ef-company"'` to `'default_agent = "ef-company"'` if changed).

#### C. Update **F5** in [patches.mjs](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness/scripts/opencode-fork/patches.mjs#L364-L385) — Make missing/unbuilt local `config.plugin` paths non-fatal in `ConfigPluginSource`
Add an edit to `packages/core/src/config/plugin/source.ts`:
- Anchor in [source.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/core/src/config/plugin/source.ts):
  Replace missing-absolute-path pass-through (`if (!(yield* fs.existsSafe(operation.target))) return [operation]` at line 166) with logging a warning (`log.warn`) and returning `[]`, and skip missing paths in `watchConfiguredSources()` (lines 51–74) so neither `PluginModule.load` nor the file watcher touches nonexistent `plugins/ef-harness` directories.

#### D. Update **F9** in [patches.mjs](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness/scripts/opencode-fork/patches.mjs#L506-L568)
Update the `packages/desktop/src/main/service/ef-runtime-env.ts` markers to include `"isBuiltEfPluginDir"`, and update the `packages/desktop/script/dev.ts` edit:
1. Validate built output in `dev.ts:29` and warn at launch if `ef-harness/apps/opencode-plugin/dist/server/index.js` is not built (still letting the desktop start without EF).
2. Fix `cloneLockedDevProfile()` (`dev.ts:224-235`):
   - **Anchor**:
     ```ts
       if (hasLiveRegisteredService(isolatedServiceFile)) {
         process.env.XDG_STATE_HOME = sourceDir
         process.env.OPENCODE_DESKTOP_REUSE_SERVICE_FILE = isolatedServiceFile
       }

       // Never touch the running profile's userData on disk: Electron's lock/DB would collide.
       process.env.OPENCODE_DESKTOP_USER_DATA = cloneDir
       process.env.OPENCODE_DESKTOP_REUSE_SERVER = "1"
       process.env.OPENCODE_DESKTOP_ISOLATED_SERVER = "0"
     ```
   - **Replacement**:
     ```ts
       process.env.OPENCODE_DESKTOP_USER_DATA = cloneDir
       if (hasLiveRegisteredService(isolatedServiceFile)) {
         process.env.XDG_STATE_HOME = sourceDir
         process.env.OPENCODE_DESKTOP_REUSE_SERVICE_FILE = isolatedServiceFile
         process.env.OPENCODE_DESKTOP_REUSE_SERVER = "1"
         process.env.OPENCODE_DESKTOP_ISOLATED_SERVER = "0"
       } else {
         // No live server on the locked profile: stay isolated in the cloned profile with its own service-local.json,
         // never falling back to reuse=1 + undefined file (which polls service.json while CLI writes service-local.json).
         process.env.OPENCODE_DESKTOP_REUSE_SERVER = "0"
         process.env.OPENCODE_DESKTOP_ISOLATED_SERVER = "1"
       }
     ```
   - Also pass `OPENCODE_CHANNEL: process.env.OPENCODE_CHANNEL` inside `efRuntimeEnv()` (or preserve it explicitly in `background-service.ts` env) so channel lookup never drifts between Electron and CLI.

#### E. Add Patch **`F12` (`sidecar-probe-and-dev-launch`)** to `FORK_PATCHES` in [patches.mjs](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness/scripts/opencode-fork/patches.mjs#L725)
1. **`packages/client/src/service-probe.ts`** (fix Windows `0.0.0.0` probe failure):
   - Add a `connectableUrl(raw: string)` helper that replaces `url.hostname === "0.0.0.0"` with `"127.0.0.1"` (and `"::"` / `"[::]"` with `"::1"`) inside `probeResult()` ([service-probe.ts:53-59](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/client/src/service-probe.ts#L53-L59)) before calling `fetch(new URL("/api/info", target), ...)` and building `endpoint.url`.
2. **`packages/cli/src/server-process.ts`** (fix `Service.incumbent` check & `serviceURL` on Windows):
   - Normalize `"0.0.0.0"` → `"127.0.0.1"` inside `serviceURL(hostname, port)` ([server-process.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/cli/src/server-process.ts#L75)) or right after `HttpServer.formatAddress` in [service-registration.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/cli/src/services/service-registration.ts#L27) so both `service-local.json` and `findIncumbent` never advertise an unconnectable `0.0.0.0` client URL while still binding `0.0.0.0`.
3. **`packages/desktop/src/main/service/background-service.ts`** (prevent `reuse` without `file` and set `XDG_STATE_HOME` consistently):
   - At `lines 142-151`, only enable `reuse` if `process.env.OPENCODE_DESKTOP_REUSE_SERVICE_FILE` is set (or a matching `service.json` exists), and ensure `stop()` (`line 129`) uses the same `XDG_STATE_HOME` rule.
4. **`packages/client/src/promise/service.ts` + `packages/client/src/service-contender.ts`** (surface timeout diagnostics):
   - On timeout at `promise/service.ts:53`, include the active contenders' PIDs, buffered `stderr` tails, and last observed probe state (`missing` vs. `503 waiting` vs. `fetch error`) in the thrown error message so timeouts are immediately diagnosable instead of opaque.
5. **`packages/desktop/src/main/service/desktop-cli.ts`** (`lines 68-74`):
   - Resolve `bun` via `process.env.BUN_EXE` / `which` (falling back to `"bun"`) when launching `OPENCODE_DESKTOP_CLI_DEV` so GUI launches without shell `PATH` hooks still find `bun`.
6. **`packages/server/src/process.ts`** (`lines 121-150`, `boot()`):
   - Move `machinesEnabled` (`handlers/machine.ts`) either after `status.ready` or wrap its initial `Location` prewarm in a bounded timeout / non-fatal catch so a slow/failing `global.config` Location boot cannot trap `/api/info` in HTTP `503` `"waiting"` for 120 seconds.

---

### 3. Non-Fatal Plugin Load Design (Service Starts Without EF)

To guarantee the CLI background service reaches `status.ready` (`200 /api/info`) even when the EF plugin directory is missing, unbuilt, or throws on load:
1. **Desktop Preflight (`ef-runtime-env.ts` + `background-service.ts:137-139`)**:
   - Check built artifacts (`package.json` + `dist/server/index.js`), not just directory existence. If missing/unbuilt, log an error/warning on desktop (`"EF Harness plugin not found or unbuilt; starting the background service without EF"`) and pass `EF_HARNESS_PLUGIN_DIR: ""` in `efRuntimeEnv()`.
2. **Global Config Seeding (**F5**, `ef-defaults.ts` + `agent.ts:55-64`)**:
   - Never write `"plugin": [...]` or `default_agent: "ef-company"` into `<global.config>/opencode.json` unless the directory passes the built-plugin check. Even if an older `opencode.json` still has `default_agent: "ef-company"`, [agent.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/core/src/agent.ts#L55-L64) falls back safely to `"build"` when the agent does not exist.
3. **Config Plugin Scan & Watcher (`packages/core/src/config/plugin/source.ts:51-74, 164-178`)**:
   - When `operation.target` is a local directory/file path that does not exist (`!existsSafe(target)`) or is an unbuilt plugin package missing its server entrypoint, log a warning and skip both `scan()` emission and `watchConfiguredSources()` subscription (`return []`).
4. **Supervisor Load Isolation (`packages/core/src/plugin/supervisor.ts:54-86`)**:
   - Already catches `PluginModule.load` causes (`Effect.catchCause`) and records the failed plugin in `failures` (`status: "failed"`) without aborting built-in plugins or other configured plugins. Keep this behavior and avoid throwing out of plugin lifecycle hooks during `boot()`.
5. **Server Readiness Decoupling (`packages/server/src/process.ts:147-149`)**:
   - Guard/bound `machinesEnabled` before `status.ready` so any plugin or `Location` initialization error/stall logs and degrades gracefully instead of keeping `/api/info` in `503`.

---

### 4. Dev Plugin-Dir Resolution (`EF_HARNESS_PLUGIN_DIR`)

1. **Resolution Order**:
   - **1st**: Explicit non-empty `process.env.EF_HARNESS_PLUGIN_DIR` (if validated as built).
   - **2nd (dev default)**: `dev.ts:29` sets `EF_HARNESS_PLUGIN_DIR ??= join(import.meta.dirname, "../../../../ef-harness/apps/opencode-plugin")`. In `ef-runtime-env.ts` (for dev launches that bypass `dev.ts`), if `!app.isPackaged`, also check `<app.getAppPath()>/../../../ef-harness/apps/opencode-plugin` before falling back to `path.join(efResourcesRoot(), "plugins", "ef-harness")`.
   - **3rd (packaged / staged)**: `<process.resourcesPath>/plugins/ef-harness` (per **F3** `extraResources` in `electron-builder.config.ts`).
2. **Built-Output Validation**:
   - Because `ef-harness/apps/opencode-plugin` is a source package that exports `"./server": "./dist/server/index.js"` and `"./gui-experimental": "./dist/gui-experimental.cjs"` ([package.json](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness/apps/opencode-plugin/package.json)), directory existence alone causes false positives when unbuilt. Validate both `package.json` and `dist/server/index.js` before injecting `EF_HARNESS_PLUGIN_DIR` or seeding `opencode.json`.
3. **Preventing Stale Global Config Across Dev vs. Packaged Runs**:
   - **F1** moves `global.config` to `<XDG_CONFIG_HOME || ~/.config>/ef-harness`, so dev (`ef-harness/apps/opencode-plugin`) and packaged (`resources/plugins/ef-harness`) runs currently share the same `opencode.json` if `XDG_CONFIG_HOME` is not set in `dev.ts`. Setting `XDG_CONFIG_HOME` in isolated dev (alongside `XDG_STATE_HOME`, e.g., inside `app.getPath("userData")` or `EF_HARNESS_PROFILE`) prevents the one-shot `{ flag: "wx" }` dev seed from baking a dev repo path into the packaged profile's `opencode.json`.

---

### 5. GPU-Process-Exited Log Line Verdict

- **Verdict**: **Benign (non-fatal to the app and unrelated to the 2-minute CLI sidecar timeout).**
- **Evidence**: [lifecycle/index.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/desktop/src/main/lifecycle/index.ts#L196-L198) hooks Electron's `"child-process-gone"` event via `childProcessGone`, logging `Effect.logError("child process gone", { details })` on the `"utility"` logger whenever any Chromium helper (most commonly `details.type === "GPU"` on Windows due to driver resets/sandbox/hardware acceleration quirks) terminates.
- Electron/Chromium automatically restarts the GPU process or falls back to software compositing (SwiftShader) without terminating the main process or the detached `ef-cli` / `bun` background service. By contrast, renderer crashes are handled separately via `"render-process-gone"` ([recovery.ts](file:///C:/Users/Ayush/Desktop/ef%20harness/ef-harness-app/packages/desktop/src/main/windows/recovery.ts#L119-L127)).
