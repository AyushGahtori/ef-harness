// The fused app fixture (TEST-SPEED-PLAN section 6): the OpenCode fork's desktop app with the EF plugin loaded and the
// harness daemon behind it. System tier only. Launched once per worker (a module-level promise), with a temp profile,
// no host model configured (a listed model hides the connect gate) and no real key. The loopback provider
// double is started but not registered, so a later step can point at it without pretending it is connected.
//
// The launch mirrors what the owner's `ef <dir>` does (scripts/bin/ef.mjs): Electron main, `--project <dir>`, the EF
// plugin, and a CLI `serve --service`. The CLI is the built ef-cli.exe (a one-file shim is the cwd `bun run` expects),
// not the source tree. Isolation (see isolationEnv) points XDG, OPENCODE_*, APPDATA, LOCALAPPDATA and the service
// port at a temp profile. The port is chosen by binding port 0 and writing it into service.json, which this binary reads.
//
// Building is NOT part of the test. When the fork's main process or the plugin server is missing, the fixture fails
// with the exact build command to run, instead of trying to build.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { repoRoot } from "./aliases.js";
import type { ElectronApplication, Page } from "playwright";

/** The global config dir this run uses (OPENCODE_CONFIG_DIR and opencode.json live here). */
export function fusedConfigDir(profileDir: string): string {
  return path.join(profileDir, "xdg-config", "ef-harness");
}

/** The app's own source, in this repo. */
const APP_SOURCE = path.join(repoRoot(), "opencode");

/** The app's desktop package. */
export function forkDesktopDir(): string {
  return path.join(APP_SOURCE, "packages", "desktop");
}

export const FUSED_BUILD_COMMAND =
  "cd opencode && bun install && (cd packages/cli && OPENCODE_CHANNEL=dev bun run script/build.ts --single --baseline --skip-install) && (cd packages/desktop && bun run build && node node_modules/electron/install.js)";
export const PLUGIN_BUILD_COMMAND = "pnpm --filter @ef-harness/opencode-plugin build";

const CLOSE_GRACE_MS = 10_000;
/** Playwright waits for the Electron CDP session; the fork can need a few seconds after the window paints. */
const LAUNCH_CONNECT_MS = 35_000;
const WINDOW_READY_MS = 25_000;
const OPEN_PROJECT_MS = 18_000;

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

// The app names itself in this sentence ("A link asked EF Harness to ..."), so the name is not matched.
const DEEP_LINK_HINT = /A link asked .+ to open this folder/;

/**
 * Answers the fork's deep-link prompt for `--project <dir>` (the same click as `ef <dir>`).
 * A missing button is not success: Playwright's `hidden` includes "not attached", so waiting for
 * hidden returned immediately while the dialog was still on its way. This polls until the dialog's
 * own Open project button is visible and the click lands, or the session composer is open with that
 * dialog gone. A click that throws, or a composer sitting under the dialog, does not count.
 * Also notes whether the restored-from header was on screen, because that testid exists only while
 * the header kind is "restored" and a later status replaces it.
 */
async function openProjectFromLaunchArgs(window: Page): Promise<{ readonly restored: boolean; readonly opened: boolean }> {
  const deadline = Date.now() + OPEN_PROJECT_MS;
  const prompt = window.getByText(DEEP_LINK_HINT);
  const button = window
    .getByRole("dialog")
    .filter({ hasText: DEEP_LINK_HINT })
    .getByRole("button", { name: "Open project", exact: true });
  const composer = window.getByRole("textbox", { name: "Prompt" });
  let clicked = false;
  let restored = false;
  const dialogUp = (): Promise<boolean> => prompt.isVisible().catch(() => false);
  const composerUp = (): Promise<boolean> => composer.isVisible().catch(() => false);
  const noteRestored = async (): Promise<void> => {
    if (await window.locator('[data-testid="ef-restored-from"]').isVisible().catch(() => false)) restored = true;
  };
  while (Date.now() < deadline) {
    await noteRestored();
    const dialog = await dialogUp();
    if ((await composerUp()) && !dialog) return { restored, opened: true };
    if (dialog && (await button.isVisible().catch(() => false))) {
      const did = await button.click({ timeout: 2_000 }).then(() => true, () => false);
      if (did) clicked = true;
    }
    await sleep(200);
  }
  await noteRestored();
  if ((await composerUp()) && !(await dialogUp())) return { restored, opened: true };
  if (clicked && !(await dialogUp())) return { restored, opened: true };
  return { restored, opened: false };
}

export interface FusedApp {
  readonly app: ElectronApplication;
  /** The first window that shows the EF plugin UI (the fork's main window). */
  readonly window: Page;
  readonly profileDir: string;
  /** The managed service's port for this run (bind 0, then written into the isolated service.json). */
  readonly port: number;
  /** Milliseconds from process start until the first window's document loaded. */
  readonly readyMs: number;
  /**
   * True when `ef-restored-from` was visible while this launch waited for the session.
   * The header only carries that id while its kind is "restored", which ends at the first live status.
   */
  readonly restoredSeen: boolean;
  /** The empty project folder the app opens, as `ef <dir>` does (ef.mjs passes it as --project). */
  readonly projectDir: string;
  /**
   * True when this launch clicked the deep-link Open project button, or the session composer was already open.
   * False when the button never appeared and no session composer did either.
   */
  readonly projectOpened: boolean;
  /**
   * Closes the app and stops anything from this run that is still alive; called by the smoke file's afterAll.
   * keepProfile: the next fusedApp() call reopens the same profile and project (the restore step relies on it).
   */
  close(options?: { readonly keepProfile?: boolean }): Promise<void>;
}

let launched: Promise<FusedApp> | null = null;
/** A profile kept by close({ keepProfile: true }) for the next launch. */
let keptProfile: string | null = null;

/** Finds the bun the desktop runs its CLI with (BUN_EXE, then the winget install), as scripts/bin/ef.mjs does. */
function findBun(): string {
  if (process.env.BUN_EXE) return process.env.BUN_EXE;
  const winget = path.join(process.env.LOCALAPPDATA ?? "", "Microsoft", "WinGet", "Packages");
  if (existsSync(winget)) {
    for (const pkg of readdirSync(winget)) {
      if (!pkg.startsWith("Oven-sh.Bun_")) continue;
      const exe = path.join(winget, pkg, "bun-windows-x64", "bun.exe");
      if (existsSync(exe)) return exe;
    }
  }
  return "bun";
}

/**
 * The config the app reads: the EF plugin and default agent, and no host model.
 * A configured OpenCode model counts as connected (`modelGate` in the plugin view-model), so the
 * connect gate stays hidden. `enabled_providers: []` denies built-in providers as well. The EF vault
 * stays empty until the smoke test types the fake key. Without the plugin entry the EF UI never mounts.
 */
function openCodeConfig(pluginDir: string): Record<string, unknown> {
  const config = {
    $schema: "https://opencode.ai/config.json",
    default_agent: "ef-company",
    plugin: [pluginDir],
    enabled_providers: [] as string[],
  };
  if (standIn === null) return config;
  // A model server on this computer is the one connected model, as a person's own local server would be.
  return {
    ...config,
    // EF's own provider too: the default agent is pinned to it, and leaving it out leaves the composer with no model.
    enabled_providers: [STAND_IN_PROVIDER, "ef-harness"],
    small_model: `${STAND_IN_PROVIDER}/${STAND_IN_MODEL}`,
    provider: {
      [STAND_IN_PROVIDER]: {
        name: "Stand-in",
        npm: "@ai-sdk/openai-compatible",
        options: { baseURL: standIn, apiKey: "not-a-key" },
        models: { [STAND_IN_MODEL]: { name: "Scripted stand-in", tool_call: true, limit: { context: 200_000, output: 32_000 }, ...standInPrice } },
      },
    },
  };
}

export const STAND_IN_PROVIDER = "standin";
export const STAND_IN_MODEL = "scripted";
let standIn: string | null = null;
let standInPrice: { cost?: { input: number; output: number } } = {};

/** Before the first fusedApp(): the app's one model is the server at this loopback address (undefined: no model at all). */
export function useStandInModel(baseURL: string | undefined, dollarsPerMillionTokens?: number): void {
  if (baseURL !== undefined && !/^http:\/\/127\.0\.0\.1:\d+\//.test(baseURL)) throw new Error("a stand-in model is served from 127.0.0.1 only");
  standIn = baseURL ?? null;
  // A priced model makes real spend, so a test can reach a spending limit without paying anybody.
  standInPrice = dollarsPerMillionTokens === undefined ? {} : { cost: { input: dollarsPerMillionTokens, output: dollarsPerMillionTokens } };
}

function writeOpenCodeConfig(dir: string, pluginDir: string): string {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "opencode.json");
  writeFileSync(file, JSON.stringify(openCodeConfig(pluginDir), null, 2) + "\n");
  return file;
}

/** The compiled CLI the desktop should run. Source `bun run src/index.ts` is the slow path ef's dev script uses. */
function builtCliPath(): string {
  const os = process.platform === "win32" ? "windows" : process.platform;
  return path.join(APP_SOURCE, "packages", "cli", "dist", `cli-${os}-${process.arch}`, "bin", process.platform === "win32" ? "ef-cli.exe" : "ef-cli");
}

/**
 * A one-file cwd the desktop launches with `bun run --cwd <dir> src/index.ts`. The file execs the built CLI and
 * forwards the serve arguments, so the desktop still starts a CLI the way `script/dev.ts` does, without compiling
 * the CLI sources.
 */
function writeCliShim(dir: string, cliBin: string): void {
  mkdirSync(path.join(dir, "src"), { recursive: true });
  const source = [
    'import { spawn } from "node:child_process";',
    'import { appendFileSync } from "node:fs";',
    `const bin = ${JSON.stringify(cliBin)};`,
    'const at = process.argv.indexOf("src/index.ts");',
    "const args = at >= 0 ? process.argv.slice(at + 1) : process.argv.slice(2);",
    // The desktop keeps nothing a stopped service said, so it is also written to shim.log beside this file.
    'const note = (text) => { try { appendFileSync(new URL("../shim.log", import.meta.url), text + "\\n"); } catch {} };',
    'note("start " + JSON.stringify(args));',
    'process.stderr.on("error", () => {});',
    'const child = spawn(bin, args, { stdio: ["inherit", "pipe", "pipe"], env: process.env, windowsHide: true });',
    'child.stdout.on("data", (data) => note(String(data)));',
    'child.stderr.on("data", (data) => { note(String(data)); process.stderr.write(data); });',
    'child.on("exit", (code, signal) => { note("exit " + code + " " + signal); process.exit(code ?? 1); });',
    'child.on("error", (error) => { note("could not start: " + error.message); process.exit(1); });',
    "",
  ].join("\n");
  writeFileSync(path.join(dir, "src", "index.ts"), source);
}

/** A TCP port that is free right now. The owner's own managed service listens on the fixed channel port, so this run must not. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/**
 * Every location the app, the CLI and git would read or write from the owner's machine, redirected into the profile.
 *   XDG_DATA_HOME / XDG_CACHE_HOME / XDG_CONFIG_HOME / XDG_STATE_HOME  CLI Global roots (util/src/global-roots.ts).
 *     The built CLI's channel file is <XDG_CONFIG_HOME>/ef-harness/service.json (filename() is service.json for
 *     latest/dev/beta/next). The registration lands in <XDG_STATE_HOME>/ef-harness/service.json (client fallback()).
 *     service-local.json is written too, for a local-channel reader.
 *   OPENCODE_CONFIG_DIR / OPENCODE_DB / OPENCODE_TEST_HOME   config dir, database, and Global.Path.home
 *   EF_BUILD_ACTIVITY_FILE   gui-plugins build-activity.ts writes homedir()/.local/state/ef-harness unless this is set
 *   TEMP / TMP / TMPDIR  os.tmpdir()
 *   APPDATA / LOCALAPPDATA   harnessd-status.ts fallback and Electron's appData when userData is not overridden
 *   GIT_CONFIG_GLOBAL / GIT_CONFIG_NOSYSTEM   git's global and system config
 * USERPROFILE and HOME stay the real ones: Electron's documents/desktop lookups need them. Nothing else should write
 * under %USERPROFILE%\.local\state\ef-harness once XDG_STATE_HOME and EF_BUILD_ACTIVITY_FILE are set.
 */
function isolationEnv(profileDir: string, port: number): Record<string, string> {
  const roots = {
    data: path.join(profileDir, "xdg-data"),
    cache: path.join(profileDir, "xdg-cache"),
    config: path.join(profileDir, "xdg-config"),
    state: path.join(profileDir, "xdg-state"),
    tmp: path.join(profileDir, "tmp"),
    home: path.join(profileDir, "home"),
    appdata: path.join(profileDir, "appdata"),
    localappdata: path.join(profileDir, "localappdata"),
  };
  for (const dir of Object.values(roots)) mkdirSync(dir, { recursive: true });
  const gitConfig = path.join(profileDir, "gitconfig");
  writeFileSync(gitConfig, "");
  const efConfig = path.join(roots.config, "ef-harness");
  mkdirSync(efConfig, { recursive: true });
  const service = JSON.stringify({ port }, null, 2) + "\n";
  // The built ef-cli.exe reads service.json. A local-channel build reads service-local.json. Both get this port.
  writeFileSync(path.join(efConfig, "service.json"), service);
  writeFileSync(path.join(efConfig, "service-local.json"), service);
  const db = path.join(roots.data, "ef-harness", "opencode.db");
  mkdirSync(path.dirname(db), { recursive: true });
  const activity = path.join(roots.state, "ef-harness", "build-activity.json");
  mkdirSync(path.dirname(activity), { recursive: true });
  return {
    XDG_DATA_HOME: roots.data,
    XDG_CACHE_HOME: roots.cache,
    XDG_CONFIG_HOME: roots.config,
    XDG_STATE_HOME: roots.state,
    OPENCODE_CONFIG_DIR: efConfig,
    OPENCODE_DB: db,
    OPENCODE_TEST_HOME: roots.home,
    EF_BUILD_ACTIVITY_FILE: activity,
    TEMP: roots.tmp,
    TMP: roots.tmp,
    TMPDIR: roots.tmp,
    APPDATA: roots.appdata,
    LOCALAPPDATA: roots.localappdata,
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
  };
}

/** Pid recorded in this profile's service registration, if the CLI wrote one. */
function registrationPid(profileDir: string): number | undefined {
  for (const name of ["service.json", "service-local.json"]) {
    const file = path.join(profileDir, "xdg-state", "ef-harness", name);
    if (!existsSync(file)) continue;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown };
      if (typeof parsed.pid === "number" && parsed.pid > 0) return parsed.pid;
    } catch {
      // a half-written registration is not a pid
    }
  }
  return undefined;
}

/** Never kill this pid. It is not a process this fixture started. */
const NEVER_KILL_PID = 12_744;
/** Electron processes this fixture has launched, so a relaunch does not treat them as the owner's app. */
const startedByFixture = new Set<number>();

/**
 * A desktop Electron this process did not start: the owner's EF Harness, or another lane's app.
 * Unpackaged launches are electron.exe with the fork's desktop path. Packaged ones are named EF Harness.
 * Cursor and other Electron apps do not match. Temp-profile launches this fixture started are excluded.
 */
function foreignHarnessElectron(): Promise<number[]> {
  if (process.platform !== "win32") return Promise.resolve([]);
  const script =
    "Get-CimInstance Win32_Process | Where-Object { " +
    "$_.ProcessId -ne $PID -and $_.CommandLine -and (" +
    "($_.Name -eq 'electron.exe' -and ($_.CommandLine -like '*packages?desktop?out?main*' -or $_.CommandLine -like '*com.efharness*')) -or " +
    "$_.Name -like '*EF Harness*' ) } | ForEach-Object { $_.ProcessId }";
  return new Promise((done) => {
    execFile(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 20_000 },
      (_error, stdout) => {
        done(
          String(stdout ?? "")
            .split(/\s+/)
            .map((s) => Number.parseInt(s, 10))
            .filter((n) => Number.isInteger(n) && n > 0 && n !== NEVER_KILL_PID && !startedByFixture.has(n)),
        );
      },
    );
  });
}

/** Kills a process and its children (Windows: taskkill /T). A process that already exited is not an error. */
function killTree(pid: number): Promise<void> {
  if (pid === NEVER_KILL_PID || pid <= 0) return Promise.resolve();
  if (process.platform !== "win32") {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
    return Promise.resolve();
  }
  return new Promise((done) => {
    execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => done());
  });
}

/**
 * Process ids that belong to this run: a command line naming the profile folder (the app, its Electron children, the
 * daemon), or the managed service's `--port <port>` (the CLI service can outlive the app, and its command line has no
 * profile path). A service started by another run or by the owner uses a different port, so it is never matched.
 */
export function processesOf(profileDir: string, port: number): Promise<number[]> {
  if (process.platform !== "win32") return Promise.resolve([]);
  const needle = profileDir.replace(/'/g, "''");
  // $PID is this query's own PowerShell process, whose command line also names the profile: it must not count.
  const script =
    `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and ` +
    `($_.CommandLine -like '*${needle}*' -or $_.CommandLine -match '--port ${port}(\\s|$)') } | ForEach-Object { $_.ProcessId }`;
  return new Promise((done) => {
    execFile("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 20_000 }, (_error, stdout) => {
      done(
        String(stdout ?? "")
          .split(/\s+/)
          .map((s) => Number.parseInt(s, 10))
          .filter((n) => Number.isInteger(n) && n > 0),
      );
    });
  });
}

/** Kills whatever from this run is still alive, and says so: a leftover is a bug in the close path, not normal output. */
async function stopLeftovers(profileDir: string, port: number): Promise<void> {
  const pids = await processesOf(profileDir, port);
  for (const pid of pids) await killTree(pid);
  if (pids.length > 0) console.warn(`fused app: stopped ${pids.length} leftover process(es) for ${profileDir} / port ${port}`);
}

async function launch(): Promise<FusedApp> {
  const foreign = await foreignHarnessElectron();
  if (foreign.length > 0) {
    throw new Error(
      `not launching: EF Harness electron already running (pid ${foreign.join(", ")}). This fixture did not start it.`,
    );
  }
  const desktop = forkDesktopDir();
  const main = path.join(desktop, "out", "main", "index.js");
  const electronExe = path.join(desktop, "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");
  const plugin = path.join(repoRoot(), "apps", "opencode-plugin");
  for (const file of [main, electronExe]) {
    if (!existsSync(file)) throw new Error(`fused app not built — run ${FUSED_BUILD_COMMAND} (missing ${file})`);
  }
  if (!existsSync(path.join(plugin, "dist", "server", "index.js"))) {
    throw new Error(`fused app not built — run ${PLUGIN_BUILD_COMMAND} (missing ${path.join(plugin, "dist", "server", "index.js")})`);
  }
  const cliBin = builtCliPath();
  if (!existsSync(cliBin)) {
    throw new Error(`fused app not built — run ${FUSED_BUILD_COMMAND} (missing ${cliBin})`);
  }

  // Not a tracked temp dir: the kit deletes tracked dirs after each test, and this profile lives for the whole file.
  // A relaunch reuses the profile kept by close({ keepProfile: true }); a first launch makes a new one.
  const relaunch = keptProfile !== null;
  const profileDir = keptProfile ?? mkdtempSync(path.join(os.tmpdir(), "efh-fused-"));
  keptProfile = null;
  const userData = path.join(profileDir, "userdata");
  mkdirSync(userData, { recursive: true });
  // First-launch onboarding would create a default project in the user's Documents folder; the test profile skips it.
  // keepServiceRunning false: the background service stops with the app, so nothing outlives the run. backgroundNoticeShown
  // true: the one-time "EF Harness keeps running in the background" dialog (background-notice.ts) never opens, so the app's
  // own quit is not held by a dialog.
  if (!relaunch) {
    writeFileSync(
      path.join(userData, "opencode.settings"),
      JSON.stringify({ firstLaunchOnboardingComplete: true, keepServiceRunning: false, backgroundNoticeShown: true }) + "\n",
    );
  }

  const port = await freePort();
  const isolated = isolationEnv(profileDir, port);

  // `ef <dir>` opens the app on a folder (scripts/bin/ef.mjs passes it as --project). An empty folder is the owner's
  // greenfield path, where the five-question starter and the plan preview appear.
  const projectDir = path.join(profileDir, "project");
  mkdirSync(projectDir, { recursive: true });

  // Loaded with require, not import(): vitest would transform this file as a module of the test project.
  const { startProviderDouble } = createRequire(import.meta.url)(
    path.join(repoRoot(), "scripts", "opencode-fork", "conformance", "provider-double.mjs"),
  ) as { startProviderDouble: (probe?: object) => Promise<{ url: string; close(): Promise<void> }> };
  const configDir = fusedConfigDir(profileDir);
  // Beat ef-defaults seeding: a plugin-only opencode.json here prevents a provider-less global file from winning.
  const globalConfig = path.join(configDir, "opencode.json");
  if (!existsSync(globalConfig)) writeFileSync(globalConfig, JSON.stringify(openCodeConfig(plugin), null, 2) + "\n");
  // The double stays up so a later step can point a provider at it, but it is not in opencode.json:
  // a listed host model hides the connect gate. No API key is put in the environment.
  const double = await startProviderDouble({ bashCommand: "git push" });
  writeFileSync(path.join(profileDir, "provider-double.url"), `${double.url}\n`);
  const config = writeOpenCodeConfig(path.join(profileDir, "config"), plugin);
  const shim = path.join(profileDir, "cli-shim");
  writeCliShim(shim, cliBin);

  let app: ElectronApplication | undefined;
  try {
    const { _electron: electron } = await import("playwright");
    const started = Date.now();
    // Unpackaged desktop builds drop Playwright's --remote-debugging-port and bind 9222
    // (packages/desktop/src/main/diagnostics/options.ts). 9222 is often already taken, and the
    // DevTools server then fails with 0x2740 before Playwright can connect. A free port in
    // OPENCODE_DESKTOP_REMOTE_DEBUGGING_PORT is the switch that build actually keeps.
    const debugPort = await freePort();
    const env: Record<string, string | undefined> = {
      ...process.env,
      ...isolated,
      OPENCODE_DESKTOP_REMOTE_DEBUGGING_PORT: String(debugPort),
      OPENCODE_CONFIG: config,
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_DISABLE_CHANNEL_DB: "0",
      // Not "local": the built CLI registers service.json (client fallback). "local" would make the desktop
      // watch service-local.json, which this binary does not write. Not "1": isolated mode forces a hashed
      // --port and ignores the free port in service.json.
      OPENCODE_DESKTOP_SERVER_CHANNEL: "built",
      OPENCODE_DESKTOP_ISOLATED_SERVER: "0",
      // The version the built CLI really has. Any other one, and the app stops the service it started as out of date.
      OPENCODE_VERSION: (JSON.parse(readFileSync(path.join(path.dirname(cliBin), "..", "package.json"), "utf8")) as { version: string }).version,
      OPENCODE_DESKTOP_USER_DATA: userData,
      OPENCODE_DESKTOP_CLI_DEV: shim,
      BUN_EXE: findBun(),
      EF_HARNESS_PLUGIN_DIR: plugin,
      EF_HARNESS_PROFILE: path.join(profileDir, "ef-profile"),
      EF_HARNESS_PIPE:
        process.platform === "win32" ? `\\\\.\\pipe\\efh-fused-${process.pid}-${randomUUID()}` : path.join(profileDir, "harnessd.sock"),
    };
    // The parent shell may hold a real provider key. This launch must not inherit one.
    delete env.EF_OPENAI_COMPATIBLE_API_KEY;
    delete env.OPENAI_API_KEY;
    app = await electron.launch({
      executablePath: electronExe,
      // Chromium refuses its own sandbox when it runs as root, as it does in a Linux build container.
      args: [...(process.platform === "linux" && process.getuid?.() === 0 ? ["--no-sandbox"] : []), main, "--project", projectDir],
      // Playwright wants no unset values.
      env: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
      timeout: LAUNCH_CONNECT_MS,
    });
    const launchedApp = app;
    const rootPid = launchedApp.process().pid;
    if (rootPid !== undefined) startedByFixture.add(rootPid);
    const window = await launchedApp.firstWindow({ timeout: WINDOW_READY_MS });
    await window.waitForLoadState("domcontentloaded", { timeout: WINDOW_READY_MS });
    const readyMs = Date.now() - started;
    console.log(`fused app window ready in ${readyMs}ms (port ${port})`);
    // The deep-link prompt often appears only after the managed service finishes booting; wait through that window.
    const session = await openProjectFromLaunchArgs(window);
    if (!session.opened) console.log("fused app: Open project was not clicked and the session composer did not open");
    // Keep the window off the owner's screen and out of the taskbar. It still renders (opacity 0, not hidden), so
    // Playwright's actions keep working. Focus taken when the window is first created is not avoided here.
    await launchedApp.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) {
        w.setSkipTaskbar(true);
        w.setOpacity(0);
        w.setPosition(-32000, -32000);
      }
    });
    return {
      app: launchedApp,
      window,
      profileDir,
      port,
      readyMs,
      restoredSeen: session.restored,
      projectDir,
      projectOpened: session.opened,
      close: async (options?: { readonly keepProfile?: boolean }) => {
        // Forget the launch so the next fusedApp() call starts a fresh app (the relaunch step relies on this).
        launched = null;
        if (options?.keepProfile) keptProfile = profileDir;
        const child = launchedApp.process();
        const pid = child.pid;
        const exited = new Promise<void>((done) => child.once("exit", () => done()));
        const deadline = Date.now() + CLOSE_GRACE_MS;
        // app.quit is File > Quit. keepServiceRunning is off in this profile, so the service stops with the app.
        await Promise.race([
          launchedApp.evaluate(({ app }) => app.quit()).catch(() => undefined),
          sleep(CLOSE_GRACE_MS),
        ]);
        await Promise.race([exited, sleep(Math.max(0, deadline - Date.now()))]);
        if (pid !== undefined) {
          await killTree(pid);
          startedByFixture.delete(pid);
        }
        const servicePid = registrationPid(profileDir);
        if (servicePid !== undefined && servicePid !== pid) await killTree(servicePid);
        await double.close().catch(() => undefined);
        await stopLeftovers(profileDir, port);
        if (options?.keepProfile) return;
        // The daemon the app started may hold files for a moment after its parent dies; retry the removal briefly.
        for (let attempt = 0; attempt < 10; attempt += 1) {
          try {
            rmSync(profileDir, { recursive: true, force: true });
            break;
          } catch {
            await new Promise((done) => setTimeout(done, 500));
          }
        }
      },
    };
  } catch (error) {
    // A failed launch must not leave a window or a service running on the owner's desktop.
    const pid = app?.process().pid;
    if (pid !== undefined) await killTree(pid);
    const servicePid = registrationPid(profileDir);
    if (servicePid !== undefined && servicePid !== pid) await killTree(servicePid);
    await stopLeftovers(profileDir, port);
    await double.close().catch(() => undefined);
    throw error;
  }
}

/** The fused app for this worker. Launches it on first call; later calls get the same app. */
export function fusedApp(): Promise<FusedApp> {
  launched ??= launch();
  return launched;
}

/**
 * Closes whatever launch is current, including one still starting when a beforeAll timed out, so no window outlives the
 * file. Starts nothing: with no launch it returns at once.
 */
export async function closeFusedApp(): Promise<void> {
  const pending = launched;
  if (pending !== null) {
    const app = await pending.catch(() => undefined);
    if (app) await app.close();
  }
  // A profile kept for a relaunch that never happened (the restore step failed first) is removed here.
  if (keptProfile !== null) {
    rmSync(keptProfile, { recursive: true, force: true });
    keptProfile = null;
  }
}
