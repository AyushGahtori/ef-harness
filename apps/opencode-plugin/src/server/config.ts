import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipePathForProfile } from "../../../../packages/ipc/src/transport/pipe-name.mjs";

export interface EfPluginConfig {
  /** Named pipe (Windows) or unix socket (everywhere else) harnessd listens on. */
  readonly pipePath: string;
  /** harnessd profile directory (holds session.token, logs and the databases). */
  readonly profileDir: string;
  readonly tokenPath: string;
  /** Start harnessd when it is not running. */
  readonly autoLaunch: boolean;
  /** A real Node binary: inside OpenCode `process.execPath` is Bun or the OpenCode CLI, which cannot run harnessd. */
  readonly nodePath: string;
  /** Built harnessd entry (`harnessd-main.js`). Undefined when it cannot be found. */
  readonly daemonEntry: string | undefined;
  /** Version stamp the running daemon must report; a mismatch parks it and starts the one we ship. */
  readonly daemonVersion: string | undefined;
  /** How long a connect (pipe attach, hello) may wait. */
  readonly launchTimeoutMs: number;
  /** How long a daemon may take to boot after it is spawned (a cold import can take 8 to 27 s). */
  readonly bootTimeoutMs: number;
  /** Upper bound for one chat turn, which can run a whole discovery pipeline on a slow model. */
  readonly turnTimeoutMs: number;
  readonly logFile: string | undefined;
}

type Env = Readonly<Record<string, string | undefined>>;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function defaultProfileDir(env: Env = process.env): string {
  const override = text(env.EF_HARNESS_PROFILE);
  if (override) return override;
  if (process.platform === "win32") {
    return path.join(text(env.LOCALAPPDATA) ?? path.join(os.homedir(), "AppData", "Local"), "EFHarness");
  }
  return path.join(text(env.XDG_DATA_HOME) ?? path.join(os.homedir(), ".local", "share"), "EFHarness");
}

/**
 * The pipe for this profile when EF_HARNESS_PIPE is unset. The same rule the launcher and the daemon use (packages/ipc
 * pipe-name.mjs), so the three always agree on the name of one profile.
 */
export function defaultPipePath(profileDir: string, env: Env = process.env): string {
  const override = text(env.EF_HARNESS_PIPE);
  if (override) return override;
  return pipePathForProfile({
    profileDir,
    userName: os.userInfo().username,
    localAppData: text(env.LOCALAPPDATA) ?? path.join(os.homedir(), "AppData", "Local"),
    platform: process.platform,
  });
}

/**
 * The daemon bundle (apps/daemon/dist-bundle/harnessd.mjs, BUG-003) is opt-in: used only when EF_DAEMON_BUNDLED=1, it exists,
 * it is at least as new as the dist entry it was built from, and EF_DAEMON_UNBUNDLED is not 1. Off by default (measured
 * 2026-12-10: warm bundled start 10.4 s vs dist 5.6 s; cold is a tie). Anything else keeps dist exactly as before.
 */
export function preferBundle(distEntry: string, env: Env = process.env): string {
  if (env.EF_DAEMON_BUNDLED !== "1" || env.EF_DAEMON_UNBUNDLED === "1") return distEntry;
  const daemonDir = path.dirname(path.dirname(path.dirname(distEntry)));
  if (path.basename(distEntry) !== "harnessd-main.js" || path.basename(path.dirname(distEntry)) !== "bootstrap") return distEntry;
  if (path.basename(path.dirname(path.dirname(distEntry))) !== "dist") return distEntry;
  const bundle = path.join(daemonDir, "dist-bundle", "harnessd.mjs");
  try {
    return fs.statSync(bundle).mtimeMs >= fs.statSync(distEntry).mtimeMs ? bundle : distEntry;
  } catch {
    return distEntry;
  }
}

/** Looks for the built daemon next to a source checkout or inside a packaged `resources/harnessd` folder. */
export function findDaemonEntry(startDirs: readonly string[], env: Env = process.env): string | undefined {
  const explicit = text(env.EF_HARNESS_DAEMON_ENTRY);
  if (explicit) return fs.existsSync(explicit) ? explicit : undefined;
  const relatives = [
    path.join("apps", "daemon", "dist", "bootstrap", "harnessd-main.js"),
    path.join("resources", "harnessd", "app", "harnessd-main.js"),
    path.join("harnessd", "app", "harnessd-main.js"),
  ];
  for (const start of startDirs) {
    let dir = start;
    for (let depth = 0; depth < 10; depth += 1) {
      for (const relative of relatives) {
        const candidate = path.join(dir, relative);
        if (fs.existsSync(candidate)) return preferBundle(candidate, env);
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return undefined;
}

/** Same stamp rule as apps/daemon `buildStamp()`: the built module's mtime and size. */
export function stampForEntry(entry: string): string {
  // A bundle has no paths.js beside it; its stamp is the dist build it came from, so the version stays the same.
  const folder = path.basename(path.dirname(entry)) === "dist-bundle" ? path.join(path.dirname(path.dirname(entry)), "dist", "bootstrap") : path.dirname(entry);
  const stat = fs.statSync(path.join(folder, "paths.js"));
  return `0.0.0+${Math.round(stat.mtimeMs).toString(36)}.${stat.size.toString(36)}`;
}

function numberOf(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Plugin options (opencode.json) win over the environment, which wins over defaults. */
export function resolveConfig(
  options: Readonly<Record<string, unknown>> = {},
  env: Env = process.env,
  startDirs: readonly string[] = [],
): EfPluginConfig {
  const profileDir = text(options.profileDir) ?? defaultProfileDir(env);
  const pipePath = text(options.pipePath) ?? defaultPipePath(profileDir, env);
  const daemonEntry = text(options.daemonEntry) ?? findDaemonEntry(startDirs, env);
  let daemonVersion = text(options.daemonVersion) ?? text(env.EF_HARNESS_DAEMON_VERSION);
  if (!daemonVersion && daemonEntry) {
    try {
      daemonVersion = stampForEntry(daemonEntry);
    } catch {
      daemonVersion = undefined;
    }
  }
  return {
    pipePath,
    profileDir,
    tokenPath: path.join(profileDir, "session.token"),
    autoLaunch: options.autoLaunch === false ? false : env.EF_PLUGIN_AUTOLAUNCH !== "0",
    nodePath: text(options.nodePath) ?? text(env.EF_HARNESS_NODE) ?? "node",
    daemonEntry,
    daemonVersion,
    launchTimeoutMs: numberOf(options.launchTimeoutMs ?? env.EF_PLUGIN_LAUNCH_TIMEOUT_MS, 30_000),
    bootTimeoutMs: numberOf(options.bootTimeoutMs ?? env.EF_PLUGIN_BOOT_TIMEOUT_MS, 90_000),
    turnTimeoutMs: numberOf(options.turnTimeoutMs ?? env.EF_PLUGIN_TURN_TIMEOUT_MS, 20 * 60_000),
    logFile: text(options.logFile) ?? text(env.EF_PLUGIN_LOG),
  };
}
