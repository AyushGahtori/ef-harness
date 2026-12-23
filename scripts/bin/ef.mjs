#!/usr/bin/env node
// `ef [dir]` — launch the fused EF Harness desktop app (OpenCode v2.4.5 fork) in one command.
//
// Resolution order (first hit wins; a configured-but-missing EF_HARNESS_APP is an error, never a fallback):
//   1. EF_HARNESS_APP                                  explicit executable
//   2. installed app (Windows only)                    <shim>\..\..\EF Harness.exe (shipped layout),
//                                                      %LOCALAPPDATA%\Programs\EF Harness\EF Harness.exe,
//                                                      %ProgramFiles%\EF Harness\EF Harness.exe (last resort; our per-user NSIS build never writes here)
//   3. dev build of the sibling fork ../ef-harness-app  runs `bun run dev` in ../ef-harness-app/packages/desktop
//                                                      with bun's directory prepended to PATH. bun is looked up on
//                                                      PATH, then in the winget install, then in %USERPROFILE%\.bun\bin.
//                                                      EF_HARNESS_APP_DEV_COMMAND (JSON argv) replaces that command;
//                                                      it exists for tests and for unusual dev setups.
// It never falls back to the legacy apps/desktop Electron shell.
//
// For the sibling dev build (option 3) the launcher also prepares a fast start, unless EF_HARNESS_NO_PREBUILT=1:
//   - harnessd is started detached before the window, on the profile and pipe the window uses (script/dev.ts defaults),
//     so the window's plugin reuses it instead of starting its own after the window is up;
//   - the CLI is built once per source hash (packages/cli/script/build.ts, host target) into
//     ../ef-harness-app/packages/desktop/resources/ef-cli-dev.exe, and reused while the hash is unchanged;
//   - the window gets OPENCODE_DESKTOP_PREBUILT_CLI=1 (fork patch F26), so script/dev.ts skips the source CLI.
// `ef --prepare-only` does the preparation without opening the window; `ef --timing` prints the phase times.
//
// The sibling dev build gets the folder in OPENCODE_DESKTOP_OPEN_FOLDER, not as an argument: electron-vite reads a
// positional argument as the project root, so `bun run dev --project <dir>` dies. script/dev.ts (fork patch F28) passes
// the folder to Electron as the --project argument the packaged app receives. The launch is watched for ~10 s: an early
// non-zero exit or an error before "starting electron app" fails `ef` with the tail of <profile>/logs/ef-launch.log.
// A prebuilt CLI build that runs longer than EF_HARNESS_CLI_BUILD_TIMEOUT_MS (default 180 s) is stopped and the window
// starts with the CLI from source.
//
// One-time install (adds this folder to the user PATH, nothing else): scripts\bin\install-ef.ps1 (see its header).
//
// The GUI is spawned detached with an argv array (no shell), so paths with spaces or unicode are
// passed through untouched, and the terminal returns as soon as the OS reports the spawn.

import crypto from "node:crypto";
import { execFileSync, spawn as nodeSpawn, spawnSync } from "node:child_process";
import net from "node:net";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
// The one pipe-name rule, shared with the daemon and the plugin (see packages/ipc/src/transport/pipe-name.mjs).
import {
  DEV_PIPE_PREFIX,
  DEV_PROFILE_NAME,
  defaultLocalAppData,
  pipePathForProfile,
  profileMismatchMessage,
  servedOtherProfile,
} from "../../packages/ipc/src/transport/pipe-name.mjs";
import { buildStampForEntry } from "../../packages/ipc/src/transport/build-stamp.mjs";
import { classifyAppProcesses, listAppProcesses, restartStaleApp, stopAppGroup } from "./ef-app-group.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";

export const APP_EXE_NAME = "EF Harness.exe";
export const APP_INSTALL_DIR_NAME = "EF Harness";
export const SIBLING_FORK_DIR_NAME = "ef-harness-app";
export const SIBLING_DESKTOP_REL = ["packages", "desktop"];
export const ENV_APP = "EF_HARNESS_APP";
export const ENV_DEV_COMMAND = "EF_HARNESS_APP_DEV_COMMAND";
export const ENV_CLI_BUILD_TIMEOUT = "EF_HARNESS_CLI_BUILD_TIMEOUT_MS";
export const CLI_BUILD_TIMEOUT_MS = 180_000;
// winget installs bun under this package id (Oven-sh.Bun); the exe sits in bun-windows-x64\bun.exe.
export const WINGET_BUN_REL = [
  "Microsoft",
  "WinGet",
  "Packages",
  "Oven-sh.Bun_Microsoft.Winget.Source_8wekyb3d8bbwe",
  "bun-windows-x64",
];

export const EXIT = Object.freeze({ OK: 0, USAGE: 2, NOT_FOUND: 3, SPAWN_FAILED: 1 });

export class EfLaunchError extends Error {
  /**
   * @param {string} code  stable machine-readable code (e.g. DIR_NOT_FOUND)
   * @param {string} message  human-readable, actionable message
   * @param {number} exitCode  process exit code to use
   */
  constructor(code, message, exitCode) {
    super(message);
    this.name = "EfLaunchError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

const USAGE_TEXT = [
  "Usage: ef [dir] [--profile <dir>] | ef stop | ef status | ef doctor | ef --version",
  "",
  "  ef            open EF Harness (last project / app default)",
  "  ef <dir>      open EF Harness on <dir> (must be an existing folder)",
  "  ef stop       stop this profile's backend: park it, wait, then end its verified pid",
  "  ef status     show the profile, pipe, backend pid and whether the pipe answers",
  "  ef doctor     check the profile: global.db integrity, one daemon per profile, the pipe",
  "  --profile <dir>  use this profile. Required when EF_HARNESS_PROFILE or EF_HARNESS_PIPE is set in the shell.",
  "  ef --version  print the shipped version, or the sibling fork version in a dev checkout (does not start the app)",
  "  ef --timing   print how long each launch phase took (dev checkout)",
  "  ef --prepare-only  build or reuse the CLI and start harnessd, without opening the window (dev checkout)",
  "",
  "Environment:",
  `  ${ENV_APP}            path to an EF Harness executable (takes precedence over the installed app)`,
  `  ${ENV_DEV_COMMAND}   JSON argv that replaces the default \`bun run dev\` for the sibling ${SIBLING_FORK_DIR_NAME} build`,
  `  ${ENV_CLI_BUILD_TIMEOUT}  time limit for the prebuilt CLI build in a dev checkout (default ${CLI_BUILD_TIMEOUT_MS} ms)`,
].join("\n");

/**
 * Parses CLI arguments. Accepts at most one positional directory.
 * @param {readonly string[]} argv
 * @returns {{ dir: string | null, help: boolean, version: boolean }}
 */
export function parseArgs(argv) {
  let dir = null;
  let help = false;
  let version = false;
  let endOfOptions = false;
  for (const arg of argv) {
    if (typeof arg !== "string") {
      throw new EfLaunchError("USAGE", "ef: arguments must be strings", EXIT.USAGE);
    }
    if (!endOfOptions && arg === "--") {
      endOfOptions = true;
      continue;
    }
    if (!endOfOptions && (arg === "-h" || arg === "--help")) {
      help = true;
      continue;
    }
    if (!endOfOptions && arg === "--version") {
      version = true;
      continue;
    }
    if (!endOfOptions && arg.startsWith("-") && arg.length > 1) {
      throw new EfLaunchError("USAGE", `ef: unknown option ${JSON.stringify(arg)}\n\n${USAGE_TEXT}`, EXIT.USAGE);
    }
    if (arg.trim() === "") {
      throw new EfLaunchError("USAGE", "ef: directory argument is empty", EXIT.USAGE);
    }
    if (dir !== null) {
      throw new EfLaunchError("USAGE", `ef: expected at most one directory, got ${JSON.stringify(dir)} and ${JSON.stringify(arg)}`, EXIT.USAGE);
    }
    dir = arg;
  }
  return { dir, help, version };
}

/**
 * Stats a path without throwing. Returns null when the path does not exist.
 * @param {string} p
 * @returns {{ isDirectory(): boolean, isFile(): boolean } | null}
 */
export function defaultStat(p) {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

/**
 * Resolves the optional folder argument to an absolute path that exists and is a directory.
 * @param {string | null} dir
 * @param {{ cwd: string, stat?: typeof defaultStat }} options
 * @returns {string | null}
 */
export function resolveFolder(dir, { cwd, stat = defaultStat }) {
  if (dir === null) return null;
  const abs = path.resolve(cwd, dir);
  const st = stat(abs);
  if (st === null) {
    throw new EfLaunchError(
      "DIR_NOT_FOUND",
      `ef: folder does not exist: ${abs}\nCreate it first, or run "ef" with no argument.`,
      EXIT.USAGE,
    );
  }
  if (!st.isDirectory()) {
    throw new EfLaunchError(
      "NOT_A_DIRECTORY",
      `ef: path is a file, not a folder: ${abs}\nPass the project folder that contains it instead.`,
      EXIT.USAGE,
    );
  }
  return abs;
}

function stripQuotes(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && (trimmed[0] === '"' || trimmed[0] === "'") && trimmed.at(-1) === trimmed[0]) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Parses EF_HARNESS_APP_DEV_COMMAND. Must be a JSON array of non-empty strings.
 * @param {string} raw
 * @returns {string[]}
 */
export function parseDevCommand(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new EfLaunchError(
      "DEV_COMMAND_INVALID",
      `${ENV_DEV_COMMAND} must be a JSON array of strings, e.g. ["<program>","<arg>"]; got: ${raw}`,
      EXIT.NOT_FOUND,
    );
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.some((x) => typeof x !== "string" || x.trim() === "")) {
    throw new EfLaunchError(
      "DEV_COMMAND_INVALID",
      `${ENV_DEV_COMMAND} must be a non-empty JSON array of non-empty strings; got: ${raw}`,
      EXIT.NOT_FOUND,
    );
  }
  return parsed;
}

/**
 * Finds the bun executable for the sibling dev launch. Order: PATH, the winget install, %USERPROFILE%\.bun\bin.
 * Pure apart from the injected `stat` probe.
 *
 * @returns {{ command: string, dir: string, found: string }}  command is the path to run; dir is prepended to PATH
 * @throws {EfLaunchError} BUN_NOT_FOUND with every location that was checked
 */
export function resolveBun({ env, platform, stat = defaultStat }) {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const exe = platform === "win32" ? "bun.exe" : "bun";
  const isFile = (p) => {
    const st = stat(p);
    return st !== null && st.isFile();
  };
  const checked = [];
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH");
  const pathValue = pathKey === undefined ? "" : env[pathKey] ?? "";
  const delimiter = platform === "win32" ? ";" : ":";
  for (const dir of pathValue.split(delimiter).map(stripQuotes).filter((d) => d !== "")) {
    const candidate = pathApi.join(dir, exe);
    checked.push(candidate);
    if (isFile(candidate)) return { command: candidate, dir: pathApi.dirname(candidate), found: "PATH" };
  }
  if (platform === "win32") {
    if (env.LOCALAPPDATA) {
      const candidate = pathApi.join(env.LOCALAPPDATA, ...WINGET_BUN_REL, exe);
      checked.push(candidate);
      if (isFile(candidate)) return { command: candidate, dir: pathApi.dirname(candidate), found: "winget" };
    }
    if (env.USERPROFILE) {
      const candidate = pathApi.join(env.USERPROFILE, ".bun", "bin", exe);
      checked.push(candidate);
      if (isFile(candidate)) return { command: candidate, dir: pathApi.dirname(candidate), found: "USERPROFILE\\.bun" };
    }
  }
  throw new EfLaunchError(
    "BUN_NOT_FOUND",
    [
      "ef: the sibling ef-harness-app dev build needs bun, and bun was not found.",
      `Checked: ${checked.length > 0 ? checked.join(", ") : "(no PATH entries)"}`,
      "Fix: install bun (winget install Oven-sh.Bun), or add its folder to PATH, then run ef again.",
    ].join("\n"),
    EXIT.NOT_FOUND,
  );
}

/**
 * Chooses what to launch. Pure apart from the injected `exists`/`stat` probes.
 *
 * @param {{
 *   env: Record<string, string | undefined>,
 *   platform: string,
 *   cwd: string,
 *   repoRoot: string,
 *   selfDir?: string | null,
 *   stat?: typeof defaultStat,
 * }} input
 * @returns {{ source: "env" | "installed" | "sibling-dev", command: string, prefixArgs: string[], cwd: string, checked: string[] }}
 */
export function resolveAppTarget({ env, platform, cwd, repoRoot, selfDir = null, stat = defaultStat }) {
  const isFile = (p) => {
    const st = stat(p);
    return st !== null && st.isFile();
  };
  const isDir = (p) => {
    const st = stat(p);
    return st !== null && st.isDirectory();
  };
  const checked = [];

  const envValue = env[ENV_APP];
  if (envValue !== undefined && stripQuotes(envValue) !== "") {
    const command = path.resolve(cwd, stripQuotes(envValue));
    if (!isFile(command)) {
      throw new EfLaunchError(
        "ENV_APP_MISSING",
        `${ENV_APP} points to a file that does not exist: ${command}\n` +
          `Fix the path, or unset ${ENV_APP} to use the installed app.`,
        EXIT.NOT_FOUND,
      );
    }
    return { source: "env", command, prefixArgs: [], cwd: path.dirname(command), checked: [command] };
  }

  if (platform === "win32") {
    const candidates = [];
    // Shipped layout: <install>\resources\bin\ef.cmd  ->  <install>\EF Harness.exe
    if (selfDir !== null && path.basename(selfDir).toLowerCase() === "bin" && path.basename(path.dirname(selfDir)).toLowerCase() === "resources") {
      candidates.push(path.resolve(selfDir, "..", "..", APP_EXE_NAME));
    }
    if (env.LOCALAPPDATA) {
      candidates.push(path.join(env.LOCALAPPDATA, "Programs", APP_INSTALL_DIR_NAME, APP_EXE_NAME));
    }
    // Last-resort only. Our NSIS build is per-user: apps/desktop/build/electron-builder.yml sets
    // nsis.perMachine: false and allowElevation: false, so the installer never writes to Program Files.
    // This probe exists for a manually placed or third-party per-machine copy and is not produced by our installer.
    if (env.ProgramFiles) {
      candidates.push(path.join(env.ProgramFiles, APP_INSTALL_DIR_NAME, APP_EXE_NAME));
    }
    for (const candidate of candidates) {
      checked.push(candidate);
      if (isFile(candidate)) {
        return { source: "installed", command: candidate, prefixArgs: [], cwd: path.dirname(candidate), checked };
      }
    }
  }

  // Sibling dev build: `bun run dev` in ../ef-harness-app/packages/desktop, with bun's folder on PATH.
  const siblingDir = path.resolve(repoRoot, "..", SIBLING_FORK_DIR_NAME);
  const siblingDesktop = path.join(siblingDir, ...SIBLING_DESKTOP_REL);
  checked.push(siblingDesktop);
  if (isFile(path.join(siblingDesktop, "package.json"))) {
    const devRaw = env[ENV_DEV_COMMAND];
    if (devRaw !== undefined && devRaw.trim() !== "") {
      const [command, ...prefixArgs] = parseDevCommand(devRaw);
      return { source: "sibling-dev", command, prefixArgs, cwd: siblingDesktop, extraPath: null, checked };
    }
    const bun = resolveBun({ env, platform, stat });
    return { source: "sibling-dev", command: bun.command, prefixArgs: ["run", "dev"], cwd: siblingDesktop, extraPath: bun.dir, folderVia: "env", checked };
  }

  const lines = [
    "ef: no EF Harness app found.",
    `Checked: ${checked.length > 0 ? checked.join(", ") : "(nothing: not on Windows, no installed app probe)"}`,
    `Fix one of:`,
    `  - install EF Harness (Windows installer), then run ef again`,
    `  - set ${ENV_APP} to the EF Harness executable`,
  ];
  if (isDir(siblingDir)) {
    lines.push(`  - the sibling fork at ${siblingDir} has no ${path.join(...SIBLING_DESKTOP_REL, "package.json")}; check out ef/main there`);
  } else {
    lines.push(`  - clone ${SIBLING_FORK_DIR_NAME} next to this repo (expected at ${siblingDir}) to run the dev build`);
  }
  if (platform !== "win32") {
    lines.push("Note: the installed-app probe is Windows-only; on this platform use EF_HARNESS_APP.");
  }
  throw new EfLaunchError("APP_NOT_FOUND", lines.join("\n"), EXIT.NOT_FOUND);
}

/** The variable that hands the folder to the sibling dev run (script/dev.ts, fork patch F28). */
export const ENV_OPEN_FOLDER = "OPENCODE_DESKTOP_OPEN_FOLDER";

/**
 * Builds the spawn plan (argv and env only, nothing is launched here).
 * @param {{ target: ReturnType<typeof resolveAppTarget>, folder: string | null, env?: Record<string, string | undefined> | null }} input
 */
export function buildLaunchPlan({ target, folder, env = null }) {
  // The default dev run takes the folder in ENV_OPEN_FOLDER: a --project argument would become electron-vite's root.
  const viaEnv = folder !== null && target.folderVia === "env";
  // --project <abs path> is handled by the app's parseLaunchArgs; passing it as one argv element keeps spaces intact.
  const folderArgs = folder === null || viaEnv ? [] : ["--project", folder];
  const pathEnv = target.extraPath ? withPrepended(env ?? process.env, target.extraPath) : undefined;
  return {
    source: target.source,
    command: target.command,
    args: [...target.prefixArgs, ...folderArgs],
    cwd: target.cwd,
    folder,
    env: viaEnv ? { ...(pathEnv ?? env ?? process.env), [ENV_OPEN_FOLDER]: folder } : pathEnv,
  };
}

/** Returns a copy of env with `dir` first on PATH. The PATH key is matched case-insensitively (Windows). */
export function withPrepended(env, dir) {
  const copy = { ...env };
  const key = Object.keys(copy).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const delimiter = path.delimiter;
  copy[key] = copy[key] ? `${dir}${delimiter}${copy[key]}` : dir;
  return copy;
}

/** The dev server line that means the window is about to open (electron-vite's "starting electron app..."). */
export const LAUNCH_READY_TEXT = "starting electron app";
export const LAUNCH_WATCH_MS = 10_000;
export const LAUNCH_LOG_NAME = "ef-launch.log";

/** Stops one process and its children: `taskkill /PID <pid> /T /F` on Windows, SIGKILL elsewhere. Never by name. */
export function killProcessTree(pid, { platform = process.platform, execFile = execFileSync } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    if (platform === "win32") execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/**
 * Watches a dev launch for early death. Resolves { status: "ready" } once the dev server prints LAUNCH_READY_TEXT,
 * { status: "exited" } when the process exits 0 first (a second instance hands its folder over and exits that way), and
 * { status: "running" } when neither happened within watchMs. Rejects with LAUNCH_FAILED when it exits non-zero, or when
 * it prints an error before the window is announced; in that case the launch is stopped and the log tail is reported.
 */
export function watchLaunch(child, { logFile, watchMs, pollMs = 200, killTree = killProcessTree, readFile = fs.readFileSync }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const readLog = () => {
      try {
        return readFile(logFile, "utf8");
      } catch {
        return "";
      }
    };
    const settle = (finish, value) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(limit);
      child.removeListener("exit", onExit);
      finish(value);
    };
    const failure = (reason, text) =>
      new EfLaunchError(
        "LAUNCH_FAILED",
        `ef: EF Harness dev run ${reason} before its window opened.\nLast lines of ${logFile}:\n${tailOf(text) || "(no output)"}`,
        EXIT.SPAWN_FAILED,
      );
    const onExit = (code) => {
      if (code === 0) settle(resolve, { status: "exited" });
      else settle(reject, failure(`exited with code ${String(code)}`, readLog()));
    };
    const check = () => {
      const text = readLog();
      const ready = text.indexOf(LAUNCH_READY_TEXT);
      // Errors count only before the window is announced: once Electron runs, its own Chromium logs may say ERROR.
      const beforeReady = ready === -1 ? text : text.slice(0, ready);
      if (/\bERROR\b|error during start/.test(beforeReady)) {
        killTree(child.pid);
        settle(reject, failure("reported an error", text));
      } else if (ready !== -1) {
        settle(resolve, { status: "ready" });
      }
    };
    const poll = setInterval(check, pollMs);
    const limit = setTimeout(() => {
      check();
      settle(resolve, { status: "running" });
    }, watchMs);
    child.once("exit", onExit);
  });
}

/**
 * Spawns the GUI detached and resolves once the OS reports the process started. With a logFile the child's output goes
 * there (not to "ignore"), and with watchMs > 0 the launch is watched for early death (see watchLaunch).
 * @param {{ command: string, args: string[], cwd: string, env?: Record<string, string | undefined> }} plan
 * @param {{ spawnImpl?: typeof nodeSpawn, logFile?: string, watchMs?: number, killTree?: typeof killProcessTree }} [options]
 * @returns {Promise<{ pid: number | undefined, status: "started" | "ready" | "exited" | "running" }>}
 */
export function launchDetached(plan, { spawnImpl = nodeSpawn, logFile, watchMs = 0, killTree = killProcessTree } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    let logFd;
    try {
      const options = {
        cwd: plan.cwd,
        detached: true,
        stdio: "ignore",
        shell: false,
        windowsHide: false,
      };
      if (logFile !== undefined) {
        fs.mkdirSync(path.dirname(logFile), { recursive: true });
        logFd = fs.openSync(logFile, "w");
        options.stdio = ["ignore", logFd, logFd];
      }
      if (plan.env !== undefined) options.env = plan.env;
      child = spawnImpl(plan.command, plan.args, options);
    } catch (err) {
      reject(new EfLaunchError("SPAWN_FAILED", `ef: could not start ${plan.command}: ${err.message}`, EXIT.SPAWN_FAILED));
      return;
    } finally {
      // The child has its own copy of the handle once spawn returns.
      if (logFd !== undefined) fs.closeSync(logFd);
    }
    child.once("error", (err) => {
      reject(new EfLaunchError("SPAWN_FAILED", `ef: could not start ${plan.command}: ${err.message}`, EXIT.SPAWN_FAILED));
    });
    child.once("spawn", () => {
      if (logFile === undefined || watchMs <= 0) {
        child.unref();
        resolve({ pid: child.pid, status: "started" });
        return;
      }
      watchLaunch(child, { logFile, watchMs, killTree }).then(
        (watched) => {
          child.unref();
          resolve({ pid: child.pid, ...watched });
        },
        reject,
      );
    });
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Fast dev launch. The sibling dev build used to run the CLI from source (`bun run src/index.ts`, about 40 s of bun
// startup) and started harnessd only after the window was up. The steps below cache a prebuilt CLI per source hash,
// start harnessd before the window, and hand the window the same profile, pipe and daemon stamp the plugin computes.
// ---------------------------------------------------------------------------------------------------------------------

export const ENV_PREBUILT_OFF = "EF_HARNESS_NO_PREBUILT";
export const ENV_PREBUILT_FLAG = "OPENCODE_DESKTOP_PREBUILT_CLI";
export { DEV_PIPE_PREFIX, DEV_PROFILE_NAME };
export const DAEMON_ENTRY_REL = ["apps", "daemon", "dist", "bootstrap", "harnessd-main.js"];
export const CLI_DIR_REL = ["packages", "cli"];
export const CLI_PREBUILT_REL = ["packages", "desktop", "resources"];
export const CLI_PREBUILT_STATE_NAME = "ef-cli-dev.state.json";
// Directories the CLI build never reads: tests, build output, caches and the desktop resources themselves.
const CLI_INPUT_SKIP_DIRS = new Set(["node_modules", "dist", "test", "tests", "__tests__", ".cache", "out", "coverage", "resources", ".turbo"]);

/** Reads a non-empty trimmed string, or undefined. */
function nonEmpty(value) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** The pipe-name rule the desktop and plugin use: anything outside [A-Za-z0-9._-] becomes "_". */
export function sanitizeName(name) {
  const cleaned = String(name ?? "").replace(/[^A-Za-z0-9._-]/g, "_");
  return cleaned.length > 0 ? cleaned : "user";
}

/** The OS user name for the pipe name. Falls back to "user" where the OS cannot say. */
export function currentUsername() {
  try {
    return os.userInfo().username;
  } catch {
    return "user";
  }
}

/**
 * The profile folder and pipe the dev window and its harnessd share. Both match script/dev.ts defaults, so a daemon
 * started here is the one the window and the plugin find. EF_HARNESS_PROFILE / EF_HARNESS_PIPE override them.
 */
export function devRuntime({ env, platform, username, homedir }) {
  const localAppData = defaultLocalAppData(env, homedir);
  const defaultProfile = path.join(localAppData, DEV_PROFILE_NAME);
  const override = nonEmpty(env.EF_HARNESS_PROFILE);
  const profileDir = override ?? defaultProfile;
  // The pipe name comes from the one shared rule (packages/ipc pipe-name.mjs), which the daemon and the plugin also use.
  const pipePath =
    nonEmpty(env.EF_HARNESS_PIPE) ?? pipePathForProfile({ profileDir, userName: username, localAppData, platform });
  return { profileDir, pipePath };
}

/** The default dev profile folder, and whether EF_HARNESS_PROFILE points somewhere else. */
export function devProfileInfo({ env, homedir }) {
  const defaultProfile = path.join(nonEmpty(env.LOCALAPPDATA) ?? path.join(homedir, "AppData", "Local"), DEV_PROFILE_NAME);
  const override = nonEmpty(env.EF_HARNESS_PROFILE);
  return { defaultProfile, overridden: override !== undefined && !samePath(override, defaultProfile) };
}

/** Whether two folder paths name the same place (case-insensitive, trailing separators ignored). */
export function samePath(a, b) {
  const norm = (p) => path.resolve(p).replace(/[\\/]+$/, "").toLowerCase();
  return norm(a) === norm(b);
}

/** The version stamp of a built daemon: the one shared rule (packages/ipc build-stamp.mjs) the plugin and the daemon use too. */
export function daemonStamp(entry) {
  const stamp = entry === undefined ? "0.0.0" : buildStampForEntry(entry);
  return stamp === "0.0.0" ? undefined : stamp;
}

/** Where the built daemon entry is: EF_HARNESS_DAEMON_ENTRY when set (and present), else the repo's build output. */
/** The daemon bundle (BUG-003): used when it is at least as new as the dist entry, unless EF_DAEMON_UNBUNDLED=1.
 * Off by default: measured 2026-12-10, warm start bundled 10.4 s vs dist 5.6 s (cold is a tie). */
export const DAEMON_BUNDLE_REL = ["apps", "daemon", "dist-bundle", "harnessd.mjs"];

/**
 * True when a package was built after the bundle. The package builds are inside the bundle, so such a bundle is stale even
 * when the daemon's own dist was not rewritten. One file per package: tsc writes dist/.tsbuildinfo whenever it emits.
 */
export function packageBuildNewer(repoRoot, sinceMs) {
  let names = [];
  try {
    names = fs.readdirSync(path.join(repoRoot, "packages"));
  } catch {
    // No packages folder: nothing of theirs can be newer.
  }
  return ["corpus", ...names.map((name) => path.join("packages", name))].some(
    (dir) => (buildTimeMs([path.join(repoRoot, dir, "dist", ".tsbuildinfo")]) ?? 0) > sinceMs,
  );
}

export function preferDaemonBundle({ distEntry, repoRoot, env = {}, stat = defaultStat }) {
  if (env.EF_DAEMON_UNBUNDLED === "1") return distEntry;
  const bundle = stat(path.join(repoRoot, ...DAEMON_BUNDLE_REL));
  const dist = stat(distEntry);
  return bundle !== null && dist !== null && bundle.isFile() && bundle.mtimeMs >= dist.mtimeMs && !packageBuildNewer(repoRoot, bundle.mtimeMs)
    ? path.join(repoRoot, ...DAEMON_BUNDLE_REL)
    : distEntry;
}

export function resolveDaemonEntry({ env, repoRoot, stat = defaultStat }) {
  const explicit = nonEmpty(env.EF_HARNESS_DAEMON_ENTRY);
  const candidate = explicit !== undefined ? path.resolve(explicit) : path.join(repoRoot, ...DAEMON_ENTRY_REL);
  const st = stat(candidate);
  if (!(st !== null && st.isFile())) return undefined;
  return explicit !== undefined ? candidate : preferDaemonBundle({ distEntry: candidate, repoRoot, env, stat });
}

/** True when the pipe is taken. A missing pipe fails at once, so a connect that times out is a busy holder, not a free pipe. */
export function probeNamedPipe(pipePath, timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = net.createConnection(pipePath);
    const done = (answer) => {
      socket.removeAllListeners();
      socket.on("error", () => {});
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(timeoutMs, () => done(true));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** The wire protocol the plugin's pipe client speaks (packages/ipc CURRENT_PROTOCOL). */
export const PIPE_PROTOCOL = "1.1";

/** One JSON-RPC message as a pipe frame: uint32BE payload length, uint8 channel (0 = JSON), payload. */
export function encodeJsonFrame(message) {
  const payload = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(5);
  header.writeUInt32BE(payload.length, 0);
  header.writeUInt8(0, 4);
  return Buffer.concat([header, payload]);
}

/** Splits buffered bytes into complete frames. JSON messages are parsed; binary frames (channel 1) are skipped. */
export function decodeFrames(buffer) {
  const messages = [];
  let offset = 0;
  while (buffer.length - offset >= 5) {
    const length = buffer.readUInt32BE(offset);
    const channel = buffer.readUInt8(offset + 4);
    const headerLength = channel === 1 ? 9 : 5;
    if (buffer.length - offset < headerLength + length) break;
    if (channel === 0) messages.push(JSON.parse(buffer.subarray(offset + 5, offset + 5 + length).toString("utf8")));
    offset += headerLength + length;
  }
  return { messages, rest: buffer.subarray(offset) };
}

/**
 * A short session on the daemon pipe: session.hello with the token, then each call in turn, answered by id. Resolves
 * the results in order (the hello result first). Rejects on an error answer, a closed pipe or the timeout.
 * Mutating calls carry `op_id` in their params, which harnessd reads (the plugin's client opts in the same way).
 */
export function pipeRequests({ pipePath, token, calls = [], timeoutMs = 5_000, connect = net.createConnection }) {
  const requests = [
    { method: "session.hello", params: { token, protocol: PIPE_PROTOCOL, client: { name: "ef-launcher", version: "0.0.0" } } },
    ...calls.map((call) => ({ method: call.method, params: call.opId === undefined ? call.params : { ...call.params, op_id: call.opId } })),
  ];
  return new Promise((resolve, reject) => {
    const socket = connect(pipePath);
    const results = [];
    let buffer = Buffer.alloc(0);
    let finished = false;
    const finish = (error, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error(`pipe request timed out after ${timeoutMs} ms`)), timeoutMs);
    const sendNext = () => {
      const request = requests[results.length];
      socket.write(encodeJsonFrame({ jsonrpc: "2.0", id: results.length + 1, method: request.method, params: request.params }));
    };
    socket.on("connect", sendNext);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const decoded = decodeFrames(buffer);
      buffer = decoded.rest;
      for (const message of decoded.messages) {
        if (message.id !== results.length + 1) continue;
        if (message.error) return finish(new Error(explainPipeError(message.error.message ?? "pipe request failed")));
        results.push(message.result);
        if (results.length === requests.length) return finish(null, results);
        sendNext();
      }
    });
    socket.on("error", (error) => finish(error));
    socket.on("close", () => finish(new Error("pipe closed before the answer")));
  });
}

/** The daemon's identity over the pipe: { pid, daemonVersion } from session.hello, or null when it does not answer. */
export async function helloDaemon({ pipePath, tokenPath, timeoutMs = 3_000, connect }) {
  let token;
  try {
    token = fs.readFileSync(tokenPath, "utf8").trim();
  } catch {
    return null;
  }
  if (token === "") return null;
  try {
    const [hello] = await pipeRequests({ pipePath, token, timeoutMs, connect });
    if (hello === null || typeof hello !== "object" || typeof hello.daemonVersion !== "string") return null;
    // `profile` is the profile the daemon serves (absolute); older daemons do not report it.
    return {
      pid: typeof hello.pid === "number" ? hello.pid : 0,
      daemonVersion: hello.daemonVersion,
      ...(typeof hello.profile === "string" ? { profile: hello.profile } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * helloDaemon, repeated until it answers or `withinMs` passes. A daemon that is still starting accepts the pipe before it
 * can answer; one that keeps refusing the hello is a daemon of another profile (its token is not this profile's).
 */
export async function helloDaemonPatient({ withinMs = 5_000, intervalMs = 250, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), hello = helloDaemon, ...rest }) {
  const deadline = Date.now() + withinMs;
  for (;;) {
    const answer = await hello(rest);
    if (answer !== null || Date.now() >= deadline) return answer;
    await sleep(intervalMs);
  }
}

/** Asks the daemon to park and exit (graceful). Resolves when the daemon answered the call. */
export async function parkDaemonOverPipe({ pipePath, tokenPath, timeoutMs = 5_000, connect }) {
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  await pipeRequests({
    pipePath,
    token,
    timeoutMs,
    connect,
    calls: [{ method: "daemon.parkAndExit", params: {}, opId: `park-${crypto.randomUUID()}` }],
  });
}

/** Whether a pid exists (EPERM means it exists under another user). */
export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error && error.code === "EPERM";
  }
}

/**
 * Retires a daemon whose version is not this build's, the way the plugin does (packages/ipc park, then terminate):
 * park it, wait a bounded time, then terminate that pid only, and only when harnessd.ready.json names the same pid and
 * version the hello reported. Throws when the pid still runs, so no replacement starts against a pipe that is still taken.
 */
export async function retireStaleDaemon({
  stale,
  runtime,
  park = parkDaemonOverPipe,
  alive = isPidAlive,
  terminate = (pid) => process.kill(pid),
  readReady = readReadyFile,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  gracefulMs = 10_000,
  terminateMs = 5_000,
  log = () => {},
}) {
  const tokenPath = path.join(runtime.profileDir, "session.token");
  await park({ pipePath: runtime.pipePath, tokenPath }).catch((error) => log(`park failed: ${error.message}`));
  if (await waitForPidExit(stale.pid, gracefulMs, { alive, sleep })) return;
  const ready = readReady(runtime.profileDir);
  if (!ready || ready.pid !== stale.pid || ready.daemonVersion !== stale.daemonVersion) {
    throw new Error(
      `harnessd pid ${stale.pid} (version ${stale.daemonVersion}) did not exit after park, and its ready file does not confirm that pid and version, so it was left running. Stop that process, then run ef again.`,
    );
  }
  terminate(stale.pid);
  if (await waitForPidExit(stale.pid, terminateMs, { alive, sleep })) return;
  throw new Error(
    `harnessd pid ${stale.pid} (version ${stale.daemonVersion}) is still running after park and terminate, so no replacement was started. Stop that process, then run ef again.`,
  );
}

async function waitForPidExit(pid, ms, { alive, sleep }) {
  const deadline = Date.now() + ms;
  while (alive(pid)) {
    if (Date.now() >= deadline) return false;
    await sleep(100);
  }
  return true;
}

/** Takes `--profile <dir>` (or `--profile=<dir>`) out of the arguments. The folder is explicit, never guessed. */
export function takeProfileFlag(args) {
  const rest = [];
  let profile = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--profile" || arg.startsWith("--profile=")) {
      const value = arg === "--profile" ? args[i + 1] : arg.slice("--profile=".length);
      if (arg === "--profile") i += 1;
      if (typeof value !== "string" || value.trim() === "" || (arg === "--profile" && value.startsWith("-"))) {
        throw new EfLaunchError("USAGE", "ef: --profile needs a folder, for example: ef --profile \"C:\\path\\to\\profile\"", EXIT.USAGE);
      }
      profile = value;
      continue;
    }
    rest.push(arg);
  }
  return { profile, rest };
}

/**
 * A profile or pipe inherited from the shell (EF_HARNESS_PROFILE / EF_HARNESS_PIPE) is refused unless `--profile` says which
 * profile to use: a stale shell variable silently started the backend on another profile's data (plan 24, incident 1).
 * Returns the message to print, or null when the start may go ahead.
 */
export function profileEnvRefusal({ env, profileFlag }) {
  if (profileFlag !== null) return null;
  const inherited = ["EF_HARNESS_PROFILE", "EF_HARNESS_PIPE"].filter((name) => nonEmpty(env[name]) !== undefined);
  if (inherited.length === 0) return null;
  const profile = nonEmpty(env.EF_HARNESS_PROFILE);
  const fix = profile !== undefined ? `ef --profile "${profile}"` : "unset the variable, or pass --profile";
  return `ef: ${inherited.join(" and ")} is set in this shell, so ef will not guess the profile.\nFix: ${fix}  (or unset ${inherited.join(" ")})`;
}

/** The environment a start uses: the inherited one, with EF_HARNESS_PROFILE set from --profile and the old pipe dropped. */
export function withProfileFlag(env, profileFlag) {
  if (profileFlag === null) return env;
  const next = { ...env, EF_HARNESS_PROFILE: profileFlag };
  delete next.EF_HARNESS_PIPE;
  return next;
}

/** The command line of a process, or null when it cannot be read. Windows asks CIM; elsewhere ps. Never throws. */
/**
 * True when a command line runs node on harnessd-main.js: the executable is node, and a later argument is that script.
 * A shell whose command text merely mentions the script does not match. Same rule as the plugin's isHarnessdCommandLine.
 */
export function isHarnessdCommandLine(commandLine) {
  const tokens = [];
  const token = /"([^"]*)"|(\S+)/g;
  let match;
  while ((match = token.exec(commandLine)) !== null) tokens.push(match[1] ?? match[2] ?? "");
  const base = (value) => (value.split(/[\\/]/).pop() ?? "").toLowerCase();
  const exe = tokens[0];
  if (exe === undefined || !/^node(\.exe)?$/.test(base(exe))) return false;
  return tokens.slice(1).some((value) => base(value) === "harnessd-main.js");
}

export function readProcessCommandLine(pid, platform = process.platform) {
  try {
    if (platform === "win32") {
      const out = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${String(pid)}").CommandLine`],
        { encoding: "utf8", timeout: 5_000, windowsHide: true },
      ).trim();
      return out === "" ? null : out;
    }
    const out = execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 5_000 }).trim();
    return out === "" ? null : out;
  } catch {
    return null;
  }
}

/**
 * `ef stop`: park the daemon of this profile over its pipe, wait, then terminate its pid only when that pid's command line
 * names harnessd-main.js AND harnessd.ready.json names this profile. Anything else is left running and says why.
 */
export async function stopDaemon({
  runtime,
  park = parkDaemonOverPipe,
  alive = isPidAlive,
  readReady = readReadyFile,
  readCommandLine = (pid) => readProcessCommandLine(pid),
  terminate = (pid) => process.kill(pid),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  gracefulMs = 10_000,
  terminateMs = 5_000,
}) {
  const ready = readReady(runtime.profileDir);
  if (!ready || typeof ready.pid !== "number") return { stopped: false, reason: "no harnessd.ready.json in this profile: nothing to stop" };
  if (!alive(ready.pid)) return { stopped: true, pid: ready.pid, how: "already exited" };
  const tokenPath = path.join(runtime.profileDir, "session.token");
  await park({ pipePath: runtime.pipePath, tokenPath }).catch(() => undefined);
  if (await waitForPidExit(ready.pid, gracefulMs, { alive, sleep })) return { stopped: true, pid: ready.pid, how: "graceful" };
  const commandLine = readCommandLine(ready.pid);
  const verified = commandLine !== null && isHarnessdCommandLine(commandLine) && ready.pid !== process.pid;
  if (!verified || !samePath(String(ready.profile ?? ""), runtime.profileDir)) {
    return { stopped: false, pid: ready.pid, reason: `pid ${ready.pid} did not exit after park, and it is not verified as this profile's harnessd (command line or profile does not match), so it was left running` };
  }
  terminate(ready.pid);
  if (await waitForPidExit(ready.pid, terminateMs, { alive, sleep })) return { stopped: true, pid: ready.pid, how: "terminated" };
  return { stopped: false, pid: ready.pid, reason: `pid ${ready.pid} is still running after terminate` };
}

/** Reads a SQLite file's integrity_check with node:sqlite, read-only. "ok", "missing", or the error text. */
export async function integrityOfFile(file) {
  if (!fs.existsSync(file)) return "missing";
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const rows = db.prepare("PRAGMA integrity_check").all();
      return rows.length === 1 && rows[0].integrity_check === "ok" ? "ok" : String(rows[0]?.integrity_check ?? "failed");
    } finally {
      db.close();
    }
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** The daemon the profile's files describe: the ready file's pid (alive or not), and the lock's pid. */
export function profileDaemonState(runtime, { alive = isPidAlive } = {}) {
  const ready = readReadyFile(runtime.profileDir);
  let lockPid = null;
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(runtime.profileDir, "daemon.lock"), "utf8"));
    if (typeof lock.pid === "number") lockPid = lock.pid;
  } catch {
    lockPid = null;
  }
  return {
    readyPid: ready?.pid ?? null,
    readyVersion: ready?.daemonVersion ?? null,
    readyAlive: ready?.pid !== undefined && alive(ready.pid),
    lockPid,
    lockAlive: lockPid !== null && alive(lockPid),
  };
}

/** `ef status` and `ef doctor` output for one profile. The doctor fails on a corrupt global.db or two live daemons. */
export async function lifecycleReport(command, runtime, { probe = probeNamedPipe, alive = isPidAlive } = {}) {
  const lines = [];
  const checks = [];
  const state = profileDaemonState(runtime, { alive });
  const answering = await probe(runtime.pipePath);
  const running = state.readyAlive ? `pid ${String(state.readyPid)} (version ${String(state.readyVersion)})` : "not running";
  lines.push(`profile: ${runtime.profileDir}`, `pipe:    ${runtime.pipePath}`, `harnessd: ${running}`, `pipe answering: ${answering ? "yes" : "no"}`);
  if (command === "status") return { lines, ok: true };
  const dbFile = path.join(runtime.profileDir, "global.db");
  const integrity = await integrityOfFile(dbFile);
  checks.push(["profile folder", fs.existsSync(runtime.profileDir) ? "ok" : "FAIL: folder is missing"]);
  checks.push(["global.db integrity", integrity === "missing" ? "ok (not created yet)" : integrity === "ok" ? "ok" : `FAIL: ${integrity}`]);
  checks.push(["one daemon per profile", state.lockAlive && state.readyAlive && state.lockPid !== state.readyPid ? `FAIL: lock pid ${String(state.lockPid)} and ready pid ${String(state.readyPid)} are both alive` : "ok"]);
  checks.push(["daemon answering", state.readyAlive && !answering ? "FAIL: harnessd is running but its pipe does not answer" : "ok"]);
  for (const [name, result] of checks) lines.push(`${result.startsWith("FAIL") ? "FAIL" : "ok  "} ${name}${result.startsWith("FAIL") ? `: ${result.slice(6)}` : result.startsWith("ok (") ? ` ${result.slice(2)}` : ""}`);
  return { lines, ok: checks.every(([, result]) => !result.startsWith("FAIL")) };
}

/** harnessd.ready.json in the profile: { pid, daemonVersion }, or null when missing or unreadable. */
export function readReadyFile(profileDir) {
  try {
    const body = JSON.parse(fs.readFileSync(path.join(profileDir, "harnessd.ready.json"), "utf8"));
    return typeof body.pid === "number" && typeof body.daemonVersion === "string" ? { pid: body.pid, daemonVersion: body.daemonVersion } : null;
  } catch {
    return null;
  }
}

/**
 * NODE_COMPILE_CACHE for the daemon (the same rule as daemonCompileCacheEnv in apps/opencode-plugin/src/server/harnessd/launch.ts):
 * a V8 cache folder under the profile, created lazily, never blocking a launch, and a value the user set is kept.
 */
export function daemonCompileCacheEnv(profileDir, env) {
  if (typeof env.NODE_COMPILE_CACHE === "string" && env.NODE_COMPILE_CACHE.length > 0) return {};
  const dir = path.join(profileDir, "cache", "v8");
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    // Node runs without a cache folder it cannot create; the launch goes on.
  }
  return { NODE_COMPILE_CACHE: dir };
}

export const SPAWN_LOCK_FILE = "harnessd-spawn.lock";
const SPAWN_LOCK_STALE_MS = 120_000; // = SPAWN_LOCK_STALE_MS (default boot 90 s + 30 s grace) in apps/opencode-plugin/src/server/harnessd/spawn-guard.ts (keep in step)

/**
 * The single-flight spawn lock (same file and format as apps/opencode-plugin/src/server/harnessd/spawn-guard.ts):
 * { pid, ts }, taken with an exclusive create, stale after 60 s or when its pid is dead. Null when a live owner holds it.
 */
export function acquireSpawnLock(profileDir, { alive = isPidAlive, now = Date.now(), fsImpl = fs } = {}) {
  const file = path.join(profileDir, SPAWN_LOCK_FILE);
  try {
    fsImpl.mkdirSync(profileDir, { recursive: true });
  } catch {
    return { handOver: () => {} };
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fsImpl.writeFileSync(file, JSON.stringify({ pid: process.pid, ts: now }), { flag: "wx" });
      return {
        handOver: (pid) => {
          if (Number.isInteger(pid)) {
            try {
              fsImpl.writeFileSync(file, JSON.stringify({ pid, ts: Date.now() }));
            } catch {
              // The lock is only a courtesy to other launchers.
            }
          }
        },
      };
    } catch (error) {
      if (error?.code !== "EEXIST") return { handOver: () => {} };
      let owner = {};
      try {
        owner = JSON.parse(fsImpl.readFileSync(file, "utf8"));
      } catch {
        // Unreadable: replaced below.
      }
      if (typeof owner.ts === "number" && now - owner.ts < SPAWN_LOCK_STALE_MS && typeof owner.pid === "number" && alive(owner.pid)) return null;
      try {
        fsImpl.rmSync(file, { force: true });
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Turns the pipe's "unauthorized" into advice: the daemon refuses an elevated (administrator) client. */
export function explainPipeError(message) {
  return /unauthorized/i.test(message) ? `${message} (run this from a normal, non-admin PowerShell: the daemon rejects a client started as administrator)` : message;
}

/**
 * Starts harnessd detached unless a matching one already runs. A daemon that answers the pipe is reused only when its
 * hello reports the stamp this build computes (the plugin compares the same value); any other daemon is retired first.
 * Throws when a stale daemon cannot be stopped (see retireStaleDaemon).
 */
export async function startHarnessd({
  env,
  repoRoot,
  runtime,
  spawnImpl = nodeSpawn,
  probePipe = probeNamedPipe,
  stat = defaultStat,
  stampOf = daemonStamp,
  nodeBin,
  hello = helloDaemonPatient,
  retire = retireStaleDaemon,
  alive = isPidAlive,
}) {
  const entry = resolveDaemonEntry({ env, repoRoot, stat });
  if (entry === undefined) return { status: "no-entry", entry: undefined, stamp: undefined, pid: undefined };
  const stamp = stampOf(entry);
  let replaced = false;
  if (await probePipe(runtime.pipePath)) {
    const running = await hello({ pipePath: runtime.pipePath, tokenPath: path.join(runtime.profileDir, "session.token") });
    // Something answers the pipe but its hello failed (token, starting up): a second daemon could not take the lock, so none starts.
    if (running === null) return { status: "unverified", entry, stamp, pid: undefined };
    // The pipe answers for another profile: that daemon is not used, and no second one may start on this pipe.
    const other = servedOtherProfile(running.profile, runtime.profileDir);
    if (other !== null) return { status: "other-profile", entry, stamp, pid: undefined, fatal: profileMismatchMessage(other) };
    if (stamp === undefined || running.daemonVersion === stamp) return { status: "running", entry, stamp, pid: undefined };
    await retire({ stale: running, runtime });
    replaced = true;
  }
  const node = nodeBin ?? nonEmpty(env.EF_HARNESS_NODE) ?? "node";
  const childEnv = {
    ...env,
    EF_HARNESS_PROFILE: runtime.profileDir,
    EF_HARNESS_PIPE: runtime.pipePath,
    ...(stamp !== undefined ? { EF_HARNESS_DAEMON_VERSION: stamp } : {}),
    ...daemonCompileCacheEnv(runtime.profileDir, env),
  };
  // One spawner at a time per profile (the plugin uses the same file): a second launcher joins instead of racing for the pipe.
  const guard = acquireSpawnLock(runtime.profileDir, { alive });
  if (guard === null) return { status: "joined", entry, stamp, pid: undefined };
  const child = spawnImpl(node, [entry], { detached: true, stdio: "ignore", windowsHide: true, env: childEnv });
  child.on?.("error", () => {});
  child.unref?.();
  // The lock now belongs to the daemon: it stays held while that pid lives (up to the stale limit), then lapses.
  guard.handOver(child.pid);
  return { status: replaced ? "replaced" : "started", entry, stamp, pid: child.pid };
}

/** Workspace packages keyed by name: { dir, deps } from each packages/<dir>/package.json (dependencies only). */
export function readWorkspacePackages(forkDir, { readdir = fs.readdirSync, readFile = fs.readFileSync } = {}) {
  const packages = new Map();
  const root = path.join(forkDir, "packages");
  let entries = [];
  try {
    entries = readdir(root, { withFileTypes: true });
  } catch {
    return packages;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    let manifest;
    try {
      manifest = JSON.parse(readFile(path.join(dir, "package.json"), "utf8"));
    } catch {
      continue;
    }
    if (typeof manifest.name !== "string") continue;
    const deps = Object.entries(manifest.dependencies ?? {})
      .filter(([, range]) => typeof range === "string" && range.startsWith("workspace:"))
      .map(([name]) => name);
    packages.set(manifest.name, { dir, deps });
  }
  return packages;
}

/** The package directories the CLI build bundles: the CLI and every workspace package it depends on, transitively. */
export function cliClosureDirs(packages, root = "@opencode/cli") {
  const seen = new Set();
  const stack = [root];
  const dirs = [];
  while (stack.length > 0) {
    const name = stack.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    const pkg = packages.get(name);
    if (!pkg) continue;
    dirs.push(pkg.dir);
    stack.push(...pkg.deps);
  }
  return dirs.sort();
}

/** Every file the CLI build may read, as { rel, abs } sorted by path: the closure's sources plus the root lockfiles. */
export function cliInputFiles(forkDir, dirs, { readdir = fs.readdirSync, exists = fs.existsSync } = {}) {
  const files = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!CLI_INPUT_SKIP_DIRS.has(entry.name)) walk(abs);
      } else if (entry.isFile() && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) {
        files.push(abs);
      }
    }
  };
  for (const dir of dirs) walk(dir);
  for (const name of ["package.json", "bun.lock", "tsconfig.base.json"]) {
    const abs = path.join(forkDir, name);
    if (exists(abs)) files.push(abs);
  }
  return files
    .map((abs) => ({ rel: path.relative(forkDir, abs).split(path.sep).join("/"), abs }))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

/** The CLI's input files for a fork checkout: the closure of workspace packages, read from disk. */
export function cliInputs(forkDir, deps = {}) {
  const packages = readWorkspacePackages(forkDir, deps);
  return cliInputFiles(forkDir, cliClosureDirs(packages), deps);
}

/**
 * A cheap fingerprint of the inputs (path, size, mtime). It only decides whether the content hash must be recomputed:
 * a fingerprint that matches the stored one means the bytes are the ones that were hashed before.
 */
export function fingerprintInputs(inputs, { statFile = fs.statSync } = {}) {
  const hash = crypto.createHash("sha256");
  for (const input of inputs) {
    const st = statFile(input.abs);
    hash.update(`${input.rel}|${st.size}|${Math.round(st.mtimeMs)}\n`);
  }
  return hash.digest("hex");
}

/** sha256 over each input's relative path, length and bytes, in path order. Changing any byte changes the hash. */
export function hashInputs(inputs, { readFile = fs.readFileSync } = {}) {
  const hash = crypto.createHash("sha256");
  for (const input of inputs) {
    const bytes = readFile(input.abs);
    hash.update(`${input.rel}\0${bytes.length}\0`);
    hash.update(bytes);
  }
  return hash.digest("hex");
}

/** The CLI source hash for a fork checkout: the hash the prebuilt binary is cached under. */
export function cliSourceHash(forkDir, deps = {}) {
  return hashInputs(cliInputs(forkDir, deps), deps);
}

/** The version the prebuilt CLI reports. It is fixed by the source hash, so warm launches reuse the staged copy. */
export function cliVersionFor(hash) {
  return `2.0.0-local-${hash.slice(0, 12)}`;
}

export function prebuiltExeName(platform) {
  return platform === "win32" ? "ef-cli-dev.exe" : "ef-cli-dev";
}

export function prebuiltPaths(forkDir, platform) {
  const dir = path.join(forkDir, ...CLI_PREBUILT_REL);
  return { dir, exe: path.join(dir, prebuiltExeName(platform)), state: path.join(dir, CLI_PREBUILT_STATE_NAME) };
}

/** The stored state: { hash, fingerprint }. Anything unreadable is "no state", which means the CLI is checked again. */
export function readPrebuiltState(file, { readFile = fs.readFileSync } = {}) {
  try {
    const parsed = JSON.parse(readFile(file, "utf8"));
    if (typeof parsed.hash === "string" && typeof parsed.fingerprint === "string") return parsed;
  } catch {
    // no state yet, or a partial write
  }
  return undefined;
}

/** Reuse only when the binary exists and was built from exactly this source hash. */
export function planPrebuiltCli({ hash, exeExists, storedHash }) {
  return exeExists && storedHash === hash ? "reuse" : "build";
}

/** Keeps the tail of a build log so a failure names what went wrong without flooding the terminal. */
function tailOf(text, lines = 25) {
  return text.trim().split(/\r?\n/).slice(-lines).join("\n");
}

/**
 * Builds the CLI once for this source hash with the installer's build script (packages/cli/script/build.ts), host
 * target only, no install, no web UI, and the ripgrep cache that already sits next to the CLI. The result replaces
 * resources/ef-cli-dev.exe. The state file is written last, so an interrupted build is built again.
 */
/** The CLI build's time limit: EF_HARNESS_CLI_BUILD_TIMEOUT_MS when it is a positive whole number of ms, else 180 s. */
export function cliBuildTimeoutMs(env) {
  const raw = nonEmpty(env[ENV_CLI_BUILD_TIMEOUT]);
  return raw !== undefined && /^\d+$/.test(raw) && Number(raw) > 0 ? Number(raw) : CLI_BUILD_TIMEOUT_MS;
}

export async function buildPrebuiltCli({
  forkDir,
  hash,
  fingerprint,
  version,
  env,
  platform,
  bun,
  spawnImpl = nodeSpawn,
  log = () => {},
  exists = fs.existsSync,
  killTree = (pid) => killProcessTree(pid, { platform }),
}) {
  const cliDir = path.join(forkDir, ...CLI_DIR_REL);
  const paths = prebuiltPaths(forkDir, platform);
  const scratch = path.join(paths.dir, ".cli-build");
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(paths.dir, { recursive: true });
  const flags = ["--single", "--skip-install", "--skip-web-ui", `--outdir=${scratch}`];
  const rgCache = path.join(cliDir, ".cache", "ripgrep");
  if (!exists(rgCache) || fs.readdirSync(rgCache).length === 0) flags.push("--skip-ripgrep");
  log(`ef: building the EF CLI once for this source (cached afterwards). Build flags: ${flags.join(" ")}`);
  const started = Date.now();
  const timeoutMs = cliBuildTimeoutMs(env);
  const output = await new Promise((resolve, reject) => {
    const child = spawnImpl(bun.command, [path.join(cliDir, "script", "build.ts"), ...flags], {
      cwd: cliDir,
      env: { ...env, OPENCODE_CHANNEL: "local", OPENCODE_VERSION: version },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let text = "";
    child.stdout?.on("data", (chunk) => (text += chunk.toString()));
    child.stderr?.on("data", (chunk) => (text += chunk.toString()));
    // Only this build's own process tree is stopped (by its pid), so nothing else running on the machine is touched.
    const limit = setTimeout(() => {
      killTree(child.pid);
      reject(
        new EfLaunchError(
          "CLI_BUILD_TIMEOUT",
          `ef: the CLI build did not finish within ${timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} s` : `${timeoutMs} ms`} (pid ${String(child.pid)}) and was stopped.\n${tailOf(text)}`,
          EXIT.SPAWN_FAILED,
        ),
      );
    }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(limit);
      reject(new EfLaunchError("CLI_BUILD_FAILED", `ef: could not start the CLI build: ${error.message}`, EXIT.SPAWN_FAILED));
    });
    child.once("close", (code) => {
      clearTimeout(limit);
      if (code === 0) resolve(text);
      else reject(new EfLaunchError("CLI_BUILD_FAILED", `ef: the CLI build exited with ${String(code)}:\n${tailOf(text)}`, EXIT.SPAWN_FAILED));
    });
  });
  const binName = platform === "win32" ? "ef-cli.exe" : "ef-cli";
  const built = fs.existsSync(scratch)
    ? fs.readdirSync(scratch).map((name) => path.join(scratch, name, "bin", binName)).find((file) => fs.existsSync(file))
    : undefined;
  if (built === undefined) {
    throw new EfLaunchError("CLI_BUILD_FAILED", `ef: the CLI build finished but produced no ${binName}:\n${tailOf(output)}`, EXIT.SPAWN_FAILED);
  }
  const tmpExe = `${paths.exe}.${process.pid}.tmp`;
  fs.copyFileSync(built, tmpExe);
  fs.renameSync(tmpExe, paths.exe);
  writePrebuiltState(paths.state, { hash, fingerprint });
  fs.rmSync(scratch, { recursive: true, force: true });
  return { exe: paths.exe, ms: Date.now() - started };
}

function writePrebuiltState(file, state) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(state)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

/**
 * The dev-run preparation: harnessd first (it runs while the CLI is checked and built), then the prebuilt CLI, then the
 * environment the window needs. Returns the env to merge into the GUI launch and the phase timings.
 */
export async function prepareDevRun({ env, platform, repoRoot, forkDir, homedir, username, deps = {} }) {
  const now = deps.now ?? (() => Date.now());
  const started = now();
  const phases = [];
  const mark = (name, detail) => phases.push({ name, ms: now() - started, detail });
  const runtime = devRuntime({ env, platform, username, homedir });
  const profileInfo = devProfileInfo({ env, homedir });
  // One profile, one pipe, one key vault: say so loudly when EF_HARNESS_PROFILE moves the run off the default dev profile.
  if (profileInfo.overridden) {
    (deps.err ?? (() => {}))(
      `ef: NOTE EF_HARNESS_PROFILE is set, so this run uses profile ${runtime.profileDir} and pipe ${runtime.pipePath} (not the default ${profileInfo.defaultProfile}). Its saved API keys and projects are separate from the default profile. Unset EF_HARNESS_PROFILE to use the default.`,
    );
  }
  const daemon = await startHarnessd({
    env,
    repoRoot,
    runtime,
    spawnImpl: deps.spawnImpl,
    probePipe: deps.probePipe,
    stat: deps.stat,
    nodeBin: deps.nodeBin,
    hello: deps.hello,
    retire: deps.retire,
  }).catch((error) => {
    // The stale daemon is still up and was not replaced. The window starts anyway and its plugin reports the same problem.
    (deps.err ?? (() => {}))(`${error.message}\nef: the window starts without a new harnessd.`);
    return { status: "stale-kept", entry: undefined, stamp: undefined, pid: undefined };
  });
  mark("harnessd", `${daemon.status}${daemon.pid !== undefined ? ` pid ${daemon.pid}` : ""}`);
  // The window gets the profile and pipe, and NOT the daemon stamp: a stamp frozen in the window's environment goes stale at
  // the next dist rebuild, and the plugin would then park every daemon that matches the new build. The plugin computes the
  // stamp from the daemon entry when it needs it. The plugin also logs to <profile>/logs/plugin.jsonl, which `ef --timing` reads.
  const guiEnv = {
    EF_HARNESS_PROFILE: runtime.profileDir,
    EF_HARNESS_PIPE: runtime.pipePath,
    EF_PLUGIN_LOG: nonEmpty(env.EF_PLUGIN_LOG) ?? path.join(runtime.profileDir, "logs", "plugin.jsonl"),
  };
  if (daemon.status === "unverified") {
    return {
      env: guiEnv,
      phases,
      daemon,
      prebuilt: false,
      fatal: `ef: a harnessd is listening on ${runtime.pipePath} but it did not accept the session token in ${path.join(runtime.profileDir, "session.token")}. It was started with a different profile than this run (${runtime.profileDir}), so the window could never connect to it.
Fix: stop that harnessd (node.exe running harnessd-main.js; check the pid in its profile's harnessd.ready.json), or unset EF_HARNESS_PROFILE / EF_HARNESS_PIPE so both use the default dev profile, then run ef again.
If this PowerShell is running as administrator, close it and run ef from a normal, non-admin PowerShell: the daemon refuses an elevated client, and that shows up as exactly this rejection.`,
    };
  }
  const paths = prebuiltPaths(forkDir, platform);
  const inputs = (deps.cliInputs ?? cliInputs)(forkDir);
  const fingerprint = fingerprintInputs(inputs, { statFile: deps.statFile });
  const stored = readPrebuiltState(paths.state);
  const hash = stored !== undefined && stored.fingerprint === fingerprint ? stored.hash : (deps.sourceHash ?? hashInputs)(inputs);
  mark("cli-hash", `${hash.slice(0, 12)} over ${inputs.length} files`);
  const version = cliVersionFor(hash);
  const exeExists = fs.existsSync(paths.exe);
  const decision = planPrebuiltCli({ hash, exeExists, storedHash: stored?.hash });
  const ready = { env: { ...guiEnv, [ENV_PREBUILT_FLAG]: "1", OPENCODE_VERSION: version }, phases, daemon };
  if (decision === "reuse") {
    if (stored === undefined || stored.fingerprint !== fingerprint) writePrebuiltState(paths.state, { hash, fingerprint });
    mark("cli-cache", "hit");
    return { ...ready, prebuilt: true };
  }
  const bun = resolveBun({ env, platform, stat: deps.stat ?? defaultStat });
  try {
    const built = await (deps.buildCli ?? buildPrebuiltCli)({ forkDir, hash, fingerprint, version, env, platform, bun, spawnImpl: deps.spawnImpl, log: deps.log });
    mark("cli-build", `built in ${built.ms} ms`);
    return { ...ready, prebuilt: true };
  } catch (error) {
    mark("cli-build", "failed");
    const message = error instanceof Error ? error.message : String(error);
    const next = error instanceof EfLaunchError && error.code === "CLI_BUILD_TIMEOUT" ? "The next run builds it again." : "Fix the build error, then run ef again.";
    (deps.err ?? (() => {}))(`${message}\nef: starting the window with the CLI from source instead (slower). ${next}`);
    return { env: guiEnv, phases, daemon, prebuilt: false };
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// One window. A second `ef` while the dev window runs used to start a second `bun run dev`: script/dev.ts then cloned the
// profile and opened a second Electron with its own background service (a duplicate window and a second plugin competing
// for the same daemon). The launcher now hands the folder to the running window the way the installed app does: it starts
// the same Electron app once more, which exits at the single-instance lock and delivers --project to the running window.
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The userData folder of the dev window: OPENCODE_DESKTOP_USER_DATA when set, else the dev app's folder (script/dev.ts).
 * On Windows the folder comes from APPDATA only; without it (a bare test environment) no running window can be told.
 */
export function devUserDataDir({ env, platform, homedir }) {
  const custom = nonEmpty(env.OPENCODE_DESKTOP_USER_DATA);
  if (custom !== undefined) return custom;
  if (platform === "win32") return nonEmpty(env.APPDATA) === undefined ? undefined : path.join(env.APPDATA.trim(), "com.efharness.desktop.dev");
  if (platform === "darwin") return path.join(homedir, "Library", "Application Support", "com.efharness.desktop.dev");
  return path.join(nonEmpty(env.XDG_CONFIG_HOME) ?? path.join(homedir, ".config"), "com.efharness.desktop.dev");
}

/**
 * Whether a dev window already runs on this userData folder. On Windows Chromium keeps `lockfile` open, so opening it
 * for update fails while the window lives (the same test script/dev.ts uses). Elsewhere the SingletonLock link names the pid.
 */
export function isDevWindowRunning({ userData, platform, openFile = fs.openSync, closeFile = fs.closeSync, exists = fs.existsSync, readLink = fs.readlinkSync, alive = isPidAlive }) {
  if (userData === undefined) return false;
  if (platform === "win32") {
    const lockfile = path.join(userData, "lockfile");
    if (!exists(lockfile)) return false;
    try {
      closeFile(openFile(lockfile, "r+"));
      return false;
    } catch {
      return true;
    }
  }
  try {
    const target = readLink(path.join(userData, "SingletonLock"));
    const dash = target.lastIndexOf("-");
    return dash <= 0 ? true : alive(Number(target.slice(dash + 1)));
  } catch {
    return false;
  }
}

/** The Electron executable the sibling dev app runs on, as its own package resolves it. Undefined when it cannot be found. */
export function resolveDevElectron(desktopDir, { requireFrom = (dir) => createRequire(path.join(dir, "package.json")) } = {}) {
  try {
    const exe = requireFrom(desktopDir)("electron");
    return typeof exe === "string" && exe !== "" ? exe : undefined;
  } catch {
    return undefined;
  }
}

/** The command that hands a folder to the running window: the dev app started once more with the same user data. */
export function buildHandoffPlan({ electron, desktopDir, folder, env }) {
  const childEnv = { ...env, OPENCODE_CHANNEL: "local" };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  return { command: electron, args: [desktopDir, ...(folder === null ? [] : ["--project", folder])], cwd: desktopDir, env: childEnv };
}

/** Runs the hand-over and waits (bounded) for the second Electron to exit. Resolves { exited, code }. */
export function runHandoff(plan, { spawnImpl = nodeSpawn, timeoutMs = 20_000, killTree = killProcessTree } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnImpl(plan.command, plan.args, { cwd: plan.cwd, env: plan.env, stdio: "ignore", windowsHide: true, shell: false });
    } catch (error) {
      reject(new EfLaunchError("SPAWN_FAILED", `ef: could not hand the folder to the running window: ${error.message}`, EXIT.SPAWN_FAILED));
      return;
    }
    const limit = setTimeout(() => {
      // Only the process this call started, by pid.
      killTree(child.pid);
      resolve({ exited: false, code: null });
    }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(limit);
      reject(new EfLaunchError("SPAWN_FAILED", `ef: could not hand the folder to the running window: ${error.message}`, EXIT.SPAWN_FAILED));
    });
    child.once("exit", (code) => {
      clearTimeout(limit);
      resolve({ exited: true, code });
    });
  });
}

/**
 * Waits for the launch phases and reports when each first held, in ms since \`startMs\`: the window announced by the dev
 * server, the background service ready (desktop main.log), the EF plugin ready and connected to harnessd (plugin.jsonl).
 * Used by \`ef --timing\`. A phase that never shows within \`timeoutMs\` is reported as null.
 */
export async function watchStartupPhases({
  startMs,
  launchLog,
  userData,
  pluginLog,
  timeoutMs = 60_000,
  pollMs = 250,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  readFile = (file) => fs.readFileSync(file, "utf8"),
  listDir = (dir) => fs.readdirSync(dir),
  statMs = (file) => fs.statSync(file).mtimeMs,
}) {
  const read = (file) => {
    try {
      return readFile(file);
    } catch {
      return "";
    }
  };
  const pluginHas = (kind) =>
    read(pluginLog)
      .split(/\r?\n/)
      .some((line) => {
        if (!line.includes(kind)) return false;
        try {
          const row = JSON.parse(line);
          return row.kind === kind && typeof row.t === "number" && row.t >= startMs;
        } catch {
          return false;
        }
      });
  const serviceReady = () => {
    let dirs = [];
    try {
      dirs = listDir(path.join(userData, "logs")).sort().reverse().slice(0, 3);
    } catch {
      return false;
    }
    return dirs.some((dir) => {
      const file = path.join(userData, "logs", dir, "main.log");
      try {
        if (statMs(file) < startMs - 1_000) return false;
      } catch {
        return false;
      }
      return /background service ready/.test(read(file));
    });
  };
  const checks = [
    { name: "electron", done: () => read(launchLog).includes(LAUNCH_READY_TEXT) },
    { name: "cli-service", done: serviceReady },
    { name: "plugin", done: () => pluginHas("supervisor.ready") },
    { name: "backend-connected", done: () => pluginHas("client.subscribed") },
  ];
  const seen = new Map();
  const deadline = now() + timeoutMs;
  for (;;) {
    for (const check of checks) if (!seen.has(check.name) && check.done()) seen.set(check.name, now() - startMs);
    if (seen.size === checks.length || now() >= deadline) break;
    await sleep(pollMs);
  }
  return checks.map((check) => ({ name: check.name, ms: seen.get(check.name) ?? null }));
}

/** Removes launcher-only flags from argv. parseArgs keeps its own shape. */
export function splitLauncherFlags(argv) {
  const launcher = { prepareOnly: false, timing: false };
  const rest = [];
  for (const arg of argv) {
    if (arg === "--prepare-only") launcher.prepareOnly = true;
    else if (arg === "--timing") launcher.timing = true;
    else rest.push(arg);
  }
  return { launcher, rest };
}

/**
 * Full CLI flow. Returns an exit code instead of calling process.exit so it can be tested.
 * @param {readonly string[]} argv
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   platform?: string,
 *   cwd?: string,
 *   repoRoot?: string,
 *   selfDir?: string | null,
 *   stat?: typeof defaultStat,
 *   spawnImpl?: typeof nodeSpawn,
 *   launchWatchMs?: number,  // how long the dev launch is watched for early death (default 10 s)
 *   killTree?: typeof killProcessTree,
 *   out?: (s: string) => void,
 *   err?: (s: string) => void,
 * }} [deps]
 * @returns {Promise<number>}
 */
/** Set to 1 to launch a desktop build whose sources are newer than its output (the plugin is always rebuilt). */
export const ENV_ALLOW_STALE = "EF_ALLOW_STALE";
const STALE_SKIP_DIRS = new Set(["node_modules", ".git", "dist", "out", "coverage", ".turbo"]);

/** The first file under `dir` modified after `thresholdMs`, or null. Stops at the first one found. */
export function firstFileNewerThan(dir, thresholdMs, { readdir = fs.readdirSync, statFile = fs.statSync } = {}) {
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!STALE_SKIP_DIRS.has(entry.name)) stack.push(full);
      } else if (entry.isFile()) {
        let mtimeMs;
        try {
          mtimeMs = statFile(full).mtimeMs;
        } catch {
          continue;
        }
        if (mtimeMs > thresholdMs) return full;
      }
    }
  }
  return null;
}

/** The oldest mtime among the build outputs, or null when any output is missing (the build never ran). */
export function buildTimeMs(outputs, { statFile = fs.statSync } = {}) {
  let oldest = Infinity;
  for (const file of outputs) {
    try {
      oldest = Math.min(oldest, statFile(file).mtimeMs);
    } catch {
      return null;
    }
  }
  return Number.isFinite(oldest) ? oldest : null;
}

/** Stale when an output is missing, or a source file is newer than the oldest output. `file` names what made it stale. */
export function buildStaleness({ srcDir, outputs, stamp }, deps = {}) {
  const oldest = buildTimeMs(outputs, deps);
  if (oldest === null) return { stale: true, reason: "missing", file: outputs[0] };
  // A build stamp, when the build writes one, says when the last whole build ended; without it the oldest output does.
  const built = (stamp ? buildTimeMs([stamp], deps) : null) ?? oldest;
  const newer = firstFileNewerThan(srcDir, built, deps);
  return newer === null ? { stale: false } : { stale: true, reason: "newer-source", file: newer };
}

export function pluginBuildCheck(repoRoot) {
  const pluginDir = path.join(repoRoot, "apps", "opencode-plugin");
  return {
    pluginDir,
    srcDir: path.join(pluginDir, "src"),
    outputs: [path.join(pluginDir, "dist", "gui-experimental.cjs"), path.join(pluginDir, "dist", "server", "index.js")],
    stamp: path.join(pluginDir, "dist", ".ef-built"),
  };
}

/** Runs the plugin's own build script (`pnpm run build`). Blocking is fine here: this is the launcher, not the daemon. */
export function rebuildPlugin(pluginDir, { platform = process.platform, run = spawnSync } = {}) {
  const result = run("pnpm", ["run", "build"], { cwd: pluginDir, stdio: "inherit", shell: platform === "win32", windowsHide: true });
  return result.status === 0;
}

/**
 * The first daemon or package source (apps/daemon/src and packages/<name>/src) modified after `buildMs`, or null. Stops at the
 * first hit; node_modules and build folders are skipped by firstFileNewerThan.
 */
export function backendSourcesNewer(repoRoot, buildMs, fsDeps = {}) {
  for (const dir of backendSourceDirs(repoRoot, fsDeps)) {
    const hit = firstFileNewerThan(dir, buildMs, fsDeps);
    if (hit !== null) return hit;
  }
  return null;
}

/** The daemon source folder and each packages/<name>/src folder: the sources the daemon build and bundle are made from. */
function backendSourceDirs(repoRoot, fsDeps = {}) {
  const readdir = fsDeps.readdir ?? fs.readdirSync;
  const packagesDir = path.join(repoRoot, "packages");
  let names = [];
  try {
    names = readdir(packagesDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    names = [];
  }
  return [path.join(repoRoot, "apps", "daemon", "src"), ...names.map((name) => path.join(packagesDir, name, "src"))];
}

/** The newest mtime among the backend sources (same folders as backendSourcesNewer), or null when there are none. Full scan. */
export function newestBackendSourceMs(repoRoot, fsDeps = {}) {
  const readdir = fsDeps.readdir ?? fs.readdirSync;
  const statFile = fsDeps.statFile ?? fs.statSync;
  let newest = null;
  for (const dir of backendSourceDirs(repoRoot, fsDeps)) {
    const stack = [dir];
    while (stack.length > 0) {
      const current = stack.pop();
      let entries;
      try {
        entries = readdir(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          if (!STALE_SKIP_DIRS.has(entry.name)) stack.push(full);
        } else if (entry.isFile()) {
          try {
            const mtimeMs = statFile(full).mtimeMs;
            if (newest === null || mtimeMs > newest) newest = mtimeMs;
          } catch {
            // an unreadable file cannot make the build newer; skip it
          }
        }
      }
    }
  }
  return newest;
}

/**
 * The daemon build the bundle needs: the same tsc run as `pnpm run build` in apps/daemon. Returns { ok, emitted, errors }.
 * emitted is true when dist/bootstrap/harnessd-main.js was written by this run, even if tsc reported errors (the bundle then
 * uses the new output). errors holds the first error lines of a failed run.
 */
export function runDaemonBuild(daemonDir, { run = spawnSync, statFile = fs.statSync } = {}) {
  const tsc = path.join(daemonDir, "node_modules", "typescript", "bin", "tsc");
  const entry = path.join(daemonDir, "dist", "bootstrap", "harnessd-main.js");
  const before = buildTimeMs([entry], { statFile });
  const result = run(process.execPath, [tsc, "-p", "tsconfig.json", "--pretty", "false"], {
    cwd: daemonDir,
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status === 0) return { ok: true, emitted: true, errors: [] };
  const after = buildTimeMs([entry], { statFile });
  const emitted = after !== null && (before === null || after > before);
  return { ok: false, emitted, errors: firstErrorLines(`${result.stdout ?? ""}\n${result.stderr ?? ""}`) };
}

/** The first 20 lines naming a compile error (or the first 20 non-empty lines when none do). */
function firstErrorLines(output) {
  const lines = String(output ?? "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
  const errors = lines.filter((line) => /error TS\d+/.test(line));
  return (errors.length > 0 ? errors : lines).slice(0, 20);
}

/**
 * Rebuilds the daemon backend: the daemon build (runDaemonBuild), then the bundle script with --skip-build. A build that failed
 * without emitting never reaches the bundle step. Returns { bundled, buildErrors }: buildErrors is null on a clean build, or the
 * error lines of a build that had errors. Blocking is fine here: this is the launcher.
 */
export function rebuildDaemonBundle(daemonDir, { run = spawnSync, statFile = fs.statSync } = {}) {
  const build = runDaemonBuild(daemonDir, { run, statFile });
  if (!build.ok && !build.emitted) return { bundled: false, buildErrors: build.errors };
  const result = run(process.execPath, ["scripts/bundle-daemon.mjs", "--skip-build"], {
    cwd: daemonDir,
    stdio: "inherit",
    windowsHide: true,
  });
  return { bundled: result.status === 0, buildErrors: build.ok ? null : build.errors };
}

/** Where a failed backend build is remembered: <profile>/cache/backend-build-failed.json. */
export const BACKEND_FAIL_STAMP_REL = ["cache", "backend-build-failed.json"];

/** The stamp of the last failed backend build: { newestSourceMs, errors, at }, or null when there is none. */
export function readBackendFailStamp(profileDir) {
  try {
    const body = JSON.parse(fs.readFileSync(path.join(profileDir, ...BACKEND_FAIL_STAMP_REL), "utf8"));
    return typeof body?.newestSourceMs === "number" ? body : null;
  } catch {
    return null;
  }
}

/** Remembers a failed backend build. A failure to write it only costs a retry on the next launch, so it never throws. */
export function writeBackendFailStamp(profileDir, { newestSourceMs, errors }) {
  try {
    const file = path.join(profileDir, ...BACKEND_FAIL_STAMP_REL);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ newestSourceMs, errors, at: new Date().toISOString() }, null, 2)}\n`, "utf8");
  } catch {
    // no stamp: the next launch retries the build
  }
}

/** A rebuild outcome as { bundled, buildErrors }; a boolean (the older contract) means bundled with a clean build or not. */
function normalizeBundleOutcome(outcome) {
  if (typeof outcome === "boolean") return { bundled: outcome, buildErrors: null };
  return { bundled: Boolean(outcome?.bundled), buildErrors: outcome?.buildErrors ?? null };
}

/** Removes the stamp after a successful backend build (or when there is nothing to remove). */
export function clearBackendFailStamp(profileDir) {
  try {
    fs.rmSync(path.join(profileDir, ...BACKEND_FAIL_STAMP_REL), { force: true });
  } catch {
    // nothing to clear
  }
}

/** Rebuilds the plugin when its sources are newer than its last build; returns whether it did. Throws when the build fails. */
export function ensureFreshPlugin({ repoRoot, out = () => {}, rebuild = rebuildPlugin, fsDeps = {} }) {
  const plugin = pluginBuildCheck(repoRoot);
  if (!buildStaleness(plugin, fsDeps).stale) return false;
  out("Rebuilding EF plugin…");
  if (!rebuild(plugin.pluginDir)) {
    throw new EfLaunchError("PLUGIN_BUILD_FAILED", `ef: the EF plugin build failed. Fix it, then run ef again (pnpm run build in ${plugin.pluginDir}).`, EXIT.SPAWN_FAILED);
  }
  return true;
}

/**
 * Before a dev launch: rebuilds the plugin when its sources are newer than its output (prints "Rebuilding EF plugin…").
 * A desktop build older than its sources stops the launch with the exact build command, unless EF_ALLOW_STALE=1.
 * Throws EfLaunchError when the launch must stop; otherwise returns what it did.
 */
export function ensureFreshDevBuilds({
  repoRoot,
  desktopDir,
  env = {},
  out = () => {},
  rebuild = rebuildPlugin,
  rebuildBundle = rebuildDaemonBundle,
  fsDeps = {},
  profileDir = null,
  // False when the caller runs ensureFreshPlugin itself, after it has started the daemon.
  withPlugin = true,
}) {
  const pluginRebuilt = withPlugin && ensureFreshPlugin({ repoRoot, out, rebuild, fsDeps });
  // The backend (daemon dist + bundle) is stale when a daemon or package source is newer than the last daemon build, or the
  // bundle is missing or older than dist. The rebuild runs the daemon build and then the bundle. A failed build is stamped
  // (<profile>/cache/backend-build-failed.json with the newest source mtime): later launches then skip the rebuild until a
  // source changes, and print one warning. A failure never blocks a launch: the launcher keeps using dist, the last good build.
  // With no daemon dist at all there is nothing to compare, so the check is skipped.
  const daemonDir = path.join(repoRoot, "apps", "daemon");
  const distEntry = path.join(daemonDir, "dist", "bootstrap", "harnessd-main.js");
  const buildMarker = buildTimeMs([path.join(daemonDir, "dist", ".tsbuildinfo")], fsDeps) ?? buildTimeMs([distEntry], fsDeps);
  const distBuilt = buildTimeMs([distEntry], fsDeps);
  const bundleBuilt = buildTimeMs([path.join(daemonDir, "dist-bundle", "harnessd.mjs")], fsDeps);
  let bundleRebuilt = false;
  if (buildMarker !== null) {
    const newerSource = backendSourcesNewer(repoRoot, buildMarker, fsDeps);
    const bundleOlder =
      bundleBuilt === null || (distBuilt !== null && bundleBuilt < distBuilt) || packageBuildNewer(repoRoot, bundleBuilt);
    if (newerSource !== null || bundleOlder) {
      const failed = profileDir ? readBackendFailStamp(profileDir) : null;
      const newestMs = failed ? newestBackendSourceMs(repoRoot, fsDeps) : null;
      if (failed && newestMs !== null && failed.newestSourceMs === newestMs) {
        out("Backend sources have build errors; using the last good build");
      } else {
        out("Rebuilding EF backend…");
        // rebuildBundle returns { bundled, buildErrors }; a plain boolean is accepted too (true = bundled, clean build).
        const outcome = normalizeBundleOutcome(rebuildBundle(daemonDir));
        bundleRebuilt = outcome.bundled;
        if (outcome.bundled && !outcome.buildErrors) {
          if (profileDir) clearBackendFailStamp(profileDir);
        } else {
          // Errors were reported (even when the build emitted and was bundled): stamp it, so the next launch does not rerun tsc
          // on every start while the sources are unchanged.
          if (outcome.bundled) {
            out(`ef: warning: the backend build has errors; bundled the build it emitted (${outcome.buildErrors.length} error lines).`);
          } else {
            out("ef: warning: the EF backend rebuild failed; the launch uses dist.");
            for (const line of (outcome.buildErrors ?? []).slice(0, 5)) out(`  ${line}`);
          }
          const stampNewest = newestBackendSourceMs(repoRoot, fsDeps);
          if (profileDir && stampNewest !== null) {
            writeBackendFailStamp(profileDir, { newestSourceMs: stampNewest, errors: outcome.buildErrors ?? [] });
          }
        }
      }
    }
  }
  const desktopStale = buildStaleness({ srcDir: path.join(desktopDir, "src"), outputs: [path.join(desktopDir, "out", "main", "index.js")] }, fsDeps);
  if (desktopStale.stale) {
    const buildCommand = `cd "${desktopDir}" && bun run build`;
    const why =
      desktopStale.reason === "missing"
        ? `the desktop build is missing (${desktopStale.file})`
        : `the desktop build is older than its source (${desktopStale.file})`;
    if (env[ENV_ALLOW_STALE] !== "1") {
      throw new EfLaunchError("DESKTOP_BUILD_STALE", `ef: ${why}.\nBuild it first: ${buildCommand}\nOr set ${ENV_ALLOW_STALE}=1 to launch it anyway.`, EXIT.SPAWN_FAILED);
    }
    out(`ef: warning: ${why}; launching anyway because ${ENV_ALLOW_STALE}=1.`);
  }
  return { pluginRebuilt, bundleRebuilt, desktopStale: desktopStale.stale };
}

/** Set to 1 to keep inspector flags (--inspect, --inspect-brk, --inspect-port) that the environment passes to Node. */
export const ENV_DEBUG = "EF_DEBUG";

/**
 * Removes inspector flags from a NODE_OPTIONS value, so a dev run does not start a debugger on port 9229 unless EF_DEBUG=1.
 * Returns the cleaned value, or null when there was nothing to remove.
 */
export function stripInspectFlags(nodeOptions) {
  if (typeof nodeOptions !== "string" || nodeOptions.trim() === "") return null;
  const parts = nodeOptions.split(/\s+/).filter((part) => part.length > 0);
  const kept = parts.filter((part) => !/^--inspect(-brk|-port)?(=|$)/.test(part));
  return kept.length === parts.length ? null : kept.join(" ");
}

export async function main(argv, deps = {}) {
  const inheritedEnv = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const cwd = deps.cwd ?? process.cwd();
  const repoRoot = deps.repoRoot ?? defaultRepoRoot();
  const selfDir = deps.selfDir ?? defaultSelfDir();
  const stat = deps.stat ?? defaultStat;
  const now = deps.now ?? (() => Date.now());
  const out = deps.out ?? ((s) => process.stdout.write(`${s}\n`));
  const err = deps.err ?? ((s) => process.stderr.write(`${s}\n`));
  try {
    const { launcher, rest: flagRest } = splitLauncherFlags(argv);
    const { profile: profileFlag, rest } = takeProfileFlag(flagRest);
    const { dir, help, version } = parseArgs(rest);
    if (help) {
      out(USAGE_TEXT);
      return EXIT.OK;
    }
    if (version) {
      out(`ef v${shippedEfVersion(selfDir, repoRoot)}`);
      return EXIT.OK;
    }
    const refusal = profileEnvRefusal({ env: inheritedEnv, profileFlag });
    if (refusal !== null) {
      err(refusal);
      return EXIT.USAGE;
    }
    const env = withProfileFlag(inheritedEnv, profileFlag);
    if (dir === "stop" || dir === "status" || dir === "doctor") {
      const runtime = devRuntime({ env, platform, username: deps.username ?? currentUsername(), homedir: deps.homedir ?? os.homedir() });
      if (dir === "stop") {
        // The window and its service first, so they do not spin against a daemon that is going away; then the daemon.
        // Only on a real run: tests inject spawnImpl and must never touch the processes of a running app.
        if (platform === "win32" && deps.spawnImpl === undefined) {
          const group = classifyAppProcesses(await (deps.listApp ?? listAppProcesses)(), { forkDir: path.resolve(repoRoot, "..", SIBLING_FORK_DIR_NAME) });
          const stoppedApp = await stopAppGroup(group, { kill: deps.killTree ?? ((pid) => killProcessTree(pid, { platform })) });
          if (stoppedApp.length > 0) out(`ef: stopped the app window and its service (${stoppedApp.length} process${stoppedApp.length === 1 ? "" : "es"})`);
        }
        const result = await stopDaemon({ runtime });
        out(result.stopped ? `ef: stopped harnessd pid ${String(result.pid)} (${result.how})` : `ef: ${result.reason}`);
        return result.stopped ? EXIT.OK : EXIT.SPAWN_FAILED;
      }
      const report = await lifecycleReport(dir, runtime);
      for (const line of report.lines) out(line);
      return dir === "doctor" && !report.ok ? EXIT.SPAWN_FAILED : EXIT.OK;
    }
    const folder = resolveFolder(dir, { cwd, stat });
    const target = resolveAppTarget({ env, platform, cwd, repoRoot, selfDir, stat });
    if (target.source === "sibling-dev") {
      ensureFreshDevBuilds({
        repoRoot,
        desktopDir: target.cwd,
        env,
        out,
        withPlugin: false,
        rebuildBundle: deps.rebuildBundle,
        fsDeps: deps.staleFs,
        profileDir: deps.profileDir ?? devRuntime({ env, platform: process.platform, username: currentUsername(), homedir: os.homedir() }).profileDir,
      });
    }
    const plan = buildLaunchPlan({ target, folder, env });
    const started = now();
    if (target.source === "sibling-dev" && env[ENV_PREBUILT_OFF] !== "1" && nonEmpty(env[ENV_DEV_COMMAND]) === undefined) {
      const prep = await prepareDevRun({
        env,
        platform,
        repoRoot,
        forkDir: path.resolve(repoRoot, "..", SIBLING_FORK_DIR_NAME),
        homedir: deps.homedir ?? os.homedir(),
        username: deps.username ?? currentUsername(),
        deps: { spawnImpl: deps.spawnImpl, probePipe: deps.probePipe, stat, nodeBin: deps.nodeBin, hello: deps.hello, retire: deps.retire, sourceHash: deps.sourceHash, buildCli: deps.buildCli, log: out, err, now },
      });
      if (prep.fatal !== undefined) {
        err(prep.fatal);
        return EXIT.SPAWN_FAILED;
      }
      plan.env = { ...(plan.env ?? env), ...prep.env };
      // Never inherit a stamp from the shell: it would go stale at the next rebuild (see prepareDevRun).
      delete plan.env.EF_HARNESS_DAEMON_VERSION;
      if (launcher.timing) out(`ef: [timing] ${prep.phases.map((p) => `${p.name} ${p.ms} ms (${p.detail})`).join(" | ")}`);
    }
    // The plugin is built after the daemon was started, so the two run side by side.
    if (target.source === "sibling-dev") {
      ensureFreshPlugin({ repoRoot, out, rebuild: deps.rebuildPlugin, fsDeps: deps.staleFs });
    }
    // A service that still runs an older plugin build would keep the old plugin: close the app so the launch below is a fresh one.
    if (target.source === "sibling-dev" && platform === "win32" && deps.spawnImpl === undefined) {
      await restartStaleApp({ repoRoot, forkDir: path.resolve(repoRoot, "..", SIBLING_FORK_DIR_NAME), kill: deps.killTree ?? ((pid) => killProcessTree(pid, { platform })), out, list: deps.listApp ?? listAppProcesses });
    }
    // BUG-045: a dev run starts no inspector unless EF_DEBUG=1. Only the inspector flags are removed from NODE_OPTIONS.
    if (target.source === "sibling-dev" && env[ENV_DEBUG] !== "1") {
      const cleaned = stripInspectFlags(env.NODE_OPTIONS);
      if (cleaned !== null) {
        plan.env = { ...(plan.env ?? env), NODE_OPTIONS: cleaned };
        if (cleaned === "") delete plan.env.NODE_OPTIONS;
        out(`ef: removed the inspector flags from NODE_OPTIONS for this dev run (set ${ENV_DEBUG}=1 to keep them).`);
      }
    }
    if (launcher.prepareOnly) {
      out("ef: prepared the dev runtime; the window was not opened (--prepare-only)");
      return EXIT.OK;
    }
    // A dev window is already open: hand it the folder (see devUserDataDir). A second dev run would open a second window.
    if (target.source === "sibling-dev" && nonEmpty(env[ENV_DEV_COMMAND]) === undefined) {
      const homedir = deps.homedir ?? os.homedir();
      const userData = devUserDataDir({ env, platform, homedir });
      if ((deps.isRunning ?? isDevWindowRunning)({ userData, platform })) {
        const electron = deps.electron ?? resolveDevElectron(target.cwd);
        if (electron === undefined) {
          throw new EfLaunchError("HANDOFF_UNAVAILABLE", `ef: an EF Harness window is already open, and its Electron could not be found under ${target.cwd}, so the folder could not be handed to it. Use the open window, or close it and run ef again.`, EXIT.NOT_FOUND);
        }
        const handoff = buildHandoffPlan({ electron, desktopDir: target.cwd, folder, env: plan.env ?? env });
        const result = await (deps.handoff ?? runHandoff)(handoff, { spawnImpl: deps.spawnImpl, killTree: deps.killTree });
        if (launcher.timing) out(`ef: [timing] handed over to the running window ${now() - started} ms after the launcher started`);
        out(
          folder === null
            ? "ef: EF Harness is already running; its window is focused. No second window was opened."
            : `ef: EF Harness is already running; it opens ${folder} in its existing window. No second window was opened.${result.exited ? "" : " (The hand-over did not finish within 20 s.)"}`,
        );
        return EXIT.OK;
      }
    }
    // The dev run's output goes to a log and its early death is watched; the installed app keeps the quick detached start.
    const launchLog =
      target.source === "sibling-dev"
        ? path.join(devRuntime({ env, platform, username: deps.username ?? currentUsername(), homedir: deps.homedir ?? os.homedir() }).profileDir, "logs", LAUNCH_LOG_NAME)
        : undefined;
    const launched = await launchDetached(plan, {
      spawnImpl: deps.spawnImpl,
      logFile: launchLog,
      watchMs: launchLog === undefined ? 0 : (deps.launchWatchMs ?? LAUNCH_WATCH_MS),
      killTree: deps.killTree,
    });
    if (launcher.timing) out(`ef: [timing] window process spawned ${now() - started} ms after the launcher started`);
    if (launcher.timing && launchLog !== undefined && target.source === "sibling-dev") {
      const runtime = devRuntime({ env, platform, username: deps.username ?? currentUsername(), homedir: deps.homedir ?? os.homedir() });
      const phases = await (deps.watchPhases ?? watchStartupPhases)({
        startMs: started,
        launchLog,
        userData: devUserDataDir({ env, platform, homedir: deps.homedir ?? os.homedir() }),
        pluginLog: nonEmpty(env.EF_PLUGIN_LOG) ?? path.join(runtime.profileDir, "logs", "plugin.jsonl"),
        now,
      });
      out(`ef: [timing] since launch: ${phases.map((p) => `${p.name} ${p.ms === null ? "not seen" : `${p.ms} ms`}`).join(" | ")}`);
    }
    const message =
      folder === null
        ? `ef: EF Harness started (${plan.source}). If it is already running, the existing window is focused.`
        : `ef: EF Harness started (${plan.source}) on ${folder}. If it is already running, the existing window opens this folder.`;
    out(launched.status === "running" ? `${message} It is still starting; if no window opens, see ${launchLog}.` : message);
    return EXIT.OK;
  } catch (error) {
    if (error instanceof EfLaunchError) {
      err(error.message);
      return error.exitCode;
    }
    err(`ef: unexpected error: ${error && error.message ? error.message : String(error)}`);
    return EXIT.SPAWN_FAILED;
  }
}

/**
 * The version the installer wrote beside the app's resources: resources/ef-cli.version, one level above bin/.
 * A dev checkout has no installer file. Then the version is the sibling fork's package.json (`../ef-harness-app`).
 * @param {string} selfDir  the folder holding this launcher (resources/bin when installed, scripts/bin in dev)
 * @param {string} repoRoot  this repo, used only for the dev fallback
 */
function shippedEfVersion(selfDir, repoRoot) {
  const file = path.join(selfDir, "..", "ef-cli.version");
  if (fs.existsSync(file)) return fs.readFileSync(file, "utf8").trim();
  const fallback = readForkPackageVersion(repoRoot);
  if (fallback !== null) return fallback;
  throw new EfLaunchError(
    "VERSION_NOT_FOUND",
    `ef: no ef-cli.version beside this launcher (${file}) and no version in the sibling ${SIBLING_FORK_DIR_NAME} package.json; reinstall EF Harness, or clone ${SIBLING_FORK_DIR_NAME} next to this repo`,
    EXIT.NOT_FOUND,
  );
}

/**
 * @param {string} repoRoot
 * @returns {string | null}
 */
function readForkPackageVersion(repoRoot) {
  const file = path.resolve(repoRoot, "..", SIBLING_FORK_DIR_NAME, "package.json");
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || typeof parsed.version !== "string") return null;
  const version = parsed.version.trim();
  return version.length > 0 ? version : null;
}

function defaultSelfDir() {
  return path.dirname(fileURLToPath(import.meta.url));
}

function defaultRepoRoot() {
  return path.resolve(defaultSelfDir(), "..", "..");
}

function isDirectInvocation() {
  if (!process.argv[1]) return false;
  return pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
}

if (isDirectInvocation()) {
  const code = await main(process.argv.slice(2));
  process.exitCode = code;
}
