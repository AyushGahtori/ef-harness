// covers: AREA-TOOLING — ef opens ONE window and one backend: a second ef hands the folder to the running window, a pipe held by another profile stops the launch loudly, the profile and pipe move together, and the window never inherits a frozen daemon stamp
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildHandoffPlan,
  devProfileInfo,
  devRuntime,
  devUserDataDir,
  EXIT,
  helloDaemonPatient,
  isDevWindowRunning,
  main,
  prepareDevRun,
  runHandoff,
  samePath,
  watchStartupPhases,
} from "./ef.mjs";

// These read Windows paths and a Windows PATH with the real path module, so they only mean something on Windows.
const onWindows = it.skipIf(process.platform !== "win32");

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-one-window-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** A repo + fork + bun layout under `root`, with a built daemon entry and a cached prebuilt CLI. */
function layout() {
  const repo = path.join(root, "ef-harness");
  const fork = path.join(root, "ef-harness-app");
  write(path.join(fork, "package.json"), JSON.stringify({ name: "fork", version: "2.4.5" }));
  write(path.join(fork, "packages", "desktop", "package.json"), "{}");
  // The launcher checks that the desktop app is built before it starts anything.
  write(path.join(fork, "packages", "desktop", "out", "main", "index.js"), "");
  write(path.join(fork, "packages", "cli", "package.json"), JSON.stringify({ name: "@opencode/cli" }));
  write(path.join(fork, "packages", "cli", "src", "index.ts"), "export {}\n");
  write(path.join(repo, "apps", "daemon", "dist", "bootstrap", "harnessd-main.js"), "//\n");
  write(path.join(repo, "apps", "daemon", "dist", "bootstrap", "paths.js"), "//\n");
  write(path.join(root, "bin", "bun.exe"), "");
  // ... and that the EF plugin is built.
  for (const file of ["gui-experimental.cjs", path.join("server", "index.js"), ".ef-built"]) write(path.join(repo, "apps", "opencode-plugin", "dist", file), "");
  write(path.join(fork, "packages", "desktop", "resources", "ef-cli-dev.exe"), "exe");
  return { repo, fork, desktop: path.join(fork, "packages", "desktop") };
}

function baseDeps(l, extra = {}) {
  const out = [];
  const err = [];
  return {
    out,
    err,
    deps: {
      platform: "win32",
      cwd: root,
      repoRoot: l.repo,
      selfDir: path.join(l.repo, "scripts", "bin"),
      homedir: root,
      username: "tester",
      out: (s) => out.push(s),
      err: (s) => err.push(s),
      probePipe: async () => false,
      sourceHash: () => "H0000000000000000",
      buildCli: async () => ({ exe: "x", ms: 1 }),
      launchWatchMs: 20,
      ...extra,
    },
  };
}

const env = (extra = {}) => ({ PATH: path.join(root, "bin"), LOCALAPPDATA: path.join(root, "local"), APPDATA: path.join(root, "roaming"), ...extra });

describe("one profile, one pipe", () => {
  onWindows("keeps the default dev pipe for the default profile and gives any other profile its own pipe", () => {
    const base = { platform: "win32", username: "Ayush", homedir: "C:\\Users\\Ayush" };
    const normal = devRuntime({ ...base, env: { LOCALAPPDATA: "C:\\L" } });
    const same = devRuntime({ ...base, env: { LOCALAPPDATA: "C:\\L", EF_HARNESS_PROFILE: "c:\\l\\efharness-dev\\" } });
    const other = devRuntime({ ...base, env: { LOCALAPPDATA: "C:\\L", EF_HARNESS_PROFILE: "D:\\temp\\scratch" } });
    const another = devRuntime({ ...base, env: { LOCALAPPDATA: "C:\\L", EF_HARNESS_PROFILE: "D:\\temp\\scratch2" } });
    expect(normal.pipePath).toBe("\\\\.\\pipe\\efharness-dev-Ayush");
    expect(same.pipePath).toBe(normal.pipePath);
    expect(other.pipePath).not.toBe(normal.pipePath);
    expect(other.pipePath).toMatch(/^\\\\\.\\pipe\\efharness-dev-Ayush-[0-9a-f]{8}$/);
    expect(another.pipePath).not.toBe(other.pipePath);
  });

  it("lets an explicit EF_HARNESS_PIPE win, and reports whether the profile moved off the default", () => {
    const custom = devRuntime({ env: { EF_HARNESS_PROFILE: "D:\\p", EF_HARNESS_PIPE: "\\\\.\\pipe\\mine" }, platform: "win32", username: "A", homedir: "C:\\h" });
    expect(custom.pipePath).toBe("\\\\.\\pipe\\mine");
    expect(devProfileInfo({ env: { LOCALAPPDATA: "C:\\L" }, homedir: "C:\\h" }).overridden).toBe(false);
    expect(devProfileInfo({ env: { LOCALAPPDATA: "C:\\L", EF_HARNESS_PROFILE: "D:\\x" }, homedir: "C:\\h" }).overridden).toBe(true);
    expect(samePath("C:\\A\\B\\", "c:\\a\\b")).toBe(true);
  });

  onWindows("says loudly that an overridden profile is in use, and hands the window the same profile and pipe", async () => {
    const l = layout();
    const { deps, err } = baseDeps(l, { spawnImpl: () => Object.assign(new EventEmitter(), { pid: 5, unref() {} }) });
    const profile = path.join(root, "scratch-profile");
    const result = await prepareDevRun({ env: env({ EF_HARNESS_PROFILE: profile }), platform: "win32", repoRoot: l.repo, forkDir: l.fork, homedir: root, username: "tester", deps });
    expect(err.join("\n")).toMatch(/EF_HARNESS_PROFILE is set/);
    expect(err.join("\n")).toContain(profile);
    expect(result.env.EF_HARNESS_PROFILE).toBe(profile);
    expect(result.env.EF_HARNESS_PIPE).toMatch(/efharness-dev-tester-[0-9a-f]{8}$/);
  });
});

describe("the window gets no frozen daemon stamp", () => {
  onWindows("passes profile, pipe and a plugin log path, and no EF_HARNESS_DAEMON_VERSION", async () => {
    const l = layout();
    const { deps } = baseDeps(l, { spawnImpl: () => Object.assign(new EventEmitter(), { pid: 5, unref() {} }) });
    const result = await prepareDevRun({ env: env(), platform: "win32", repoRoot: l.repo, forkDir: l.fork, homedir: root, username: "tester", deps });
    expect(result.daemon.stamp).toBeDefined();
    expect(result.env.EF_HARNESS_DAEMON_VERSION).toBeUndefined();
    expect(result.env.EF_PLUGIN_LOG).toBe(path.join(root, "local", "EFHarness-dev", "logs", "plugin.jsonl"));
  });

  onWindows("removes a stamp inherited from the shell before the window starts", async () => {
    const l = layout();
    const spawned = [];
    const { deps } = baseDeps(l, {
      spawnImpl: (command, args, options) => {
        spawned.push({ command, args, options });
        const child = Object.assign(new EventEmitter(), { pid: 12, unref() {} });
        setImmediate(() => child.emit("spawn"));
        return child;
      },
      isRunning: () => false,
    });
    const code = await main([], { ...deps, env: env({ EF_HARNESS_DAEMON_VERSION: "0.0.0+stale.1" }) });
    expect(code).toBe(EXIT.OK);
    const window = spawned.find((call) => call.args[0] === "run");
    expect(window?.options.env.EF_HARNESS_DAEMON_VERSION).toBeUndefined();
    const daemon = spawned.find((call) => String(call.args[0]).endsWith("harnessd-main.js"));
    expect(daemon?.options.env.EF_HARNESS_DAEMON_VERSION).toMatch(/^0\.0\.0\+/);
  });
});

describe("a pipe held by a daemon of another profile", () => {
  onWindows("stops ef with the reason and opens no window, instead of a window that can never connect", async () => {
    const l = layout();
    const spawned = [];
    const { deps, err } = baseDeps(l, {
      probePipe: async () => true,
      hello: async () => null,
      spawnImpl: (command, args) => {
        spawned.push({ command, args });
        return Object.assign(new EventEmitter(), { pid: 1, unref() {} });
      },
    });
    const code = await main([], { ...deps, env: env() });
    expect(code).toBe(EXIT.SPAWN_FAILED);
    expect(spawned).toEqual([]);
    const text = err.join("\n");
    expect(text).toMatch(/did not accept the session token/);
    expect(text).toMatch(/different profile/);
    expect(text).toContain(path.join(root, "local", "EFHarness-dev"));
  });

  it("helloDaemonPatient waits for a daemon that is still starting, and gives up on one that never answers", async () => {
    let calls = 0;
    const starting = await helloDaemonPatient({ withinMs: 1_000, intervalMs: 1, sleep: async () => undefined, hello: async () => (++calls >= 3 ? { pid: 1, daemonVersion: "v" } : null), pipePath: "P", tokenPath: "T" });
    expect(starting).toEqual({ pid: 1, daemonVersion: "v" });
    const never = await helloDaemonPatient({ withinMs: 30, intervalMs: 5, hello: async () => null, pipePath: "P", tokenPath: "T" });
    expect(never).toBeNull();
  });
});

describe("a second ef while the window runs", () => {
  it("detects the running window from its userData lock, and the userData folder from APPDATA or an override", () => {
    expect(devUserDataDir({ env: { APPDATA: "C:\\R" }, platform: "win32", homedir: "C:\\h" })).toBe(path.join("C:\\R", "com.efharness.desktop.dev"));
    expect(devUserDataDir({ env: { APPDATA: "C:\\R", OPENCODE_DESKTOP_USER_DATA: "D:\\clone" }, platform: "win32", homedir: "C:\\h" })).toBe("D:\\clone");
    expect(devUserDataDir({ env: {}, platform: "win32", homedir: "C:\\h" })).toBeUndefined();
    const locked = () => {
      throw Object.assign(new Error("busy"), { code: "EBUSY" });
    };
    expect(isDevWindowRunning({ userData: "U", platform: "win32", exists: () => true, openFile: locked })).toBe(true);
    expect(isDevWindowRunning({ userData: "U", platform: "win32", exists: () => true, openFile: () => 3, closeFile: () => undefined })).toBe(false);
    expect(isDevWindowRunning({ userData: "U", platform: "win32", exists: () => false })).toBe(false);
    expect(isDevWindowRunning({ userData: undefined, platform: "win32" })).toBe(false);
  });

  onWindows("hands the folder to the running window and starts no second dev run", async () => {
    const l = layout();
    const folder = path.join(root, "project one");
    fs.mkdirSync(folder);
    const spawned = [];
    const handoffs = [];
    const { deps, out } = baseDeps(l, {
      spawnImpl: (command, args) => {
        spawned.push({ command, args });
        return Object.assign(new EventEmitter(), { pid: 7, unref() {} });
      },
      isRunning: () => true,
      electron: "C:\\electron\\electron.exe",
      handoff: async (plan) => {
        handoffs.push(plan);
        return { exited: true, code: 0 };
      },
    });
    const code = await main([folder], { ...deps, env: env() });
    expect(code).toBe(EXIT.OK);
    // Only harnessd's pre-start may spawn; never `bun run dev`.
    expect(spawned.some((call) => call.args[0] === "run")).toBe(false);
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0].command).toBe("C:\\electron\\electron.exe");
    expect(handoffs[0].args).toEqual([l.desktop, "--project", folder]);
    expect(out.join("\n")).toMatch(/No second window was opened/);
  });

  onWindows("says what to do when the running window's Electron cannot be found", async () => {
    const l = layout();
    const { deps, err } = baseDeps(l, { isRunning: () => true, electron: undefined, spawnImpl: () => Object.assign(new EventEmitter(), { pid: 7, unref() {} }) });
    const code = await main([], { ...deps, env: env() });
    expect(code).toBe(EXIT.NOT_FOUND);
    expect(err.join("\n")).toMatch(/already open/);
  });

  it("builds the hand-over as the app started once more with the dev channel, a --project folder and no run-as-node", () => {
    const plan = buildHandoffPlan({ electron: "E", desktopDir: "D", folder: "F", env: { ELECTRON_RUN_AS_NODE: "1", X: "1" } });
    expect(plan).toMatchObject({ command: "E", args: ["D", "--project", "F"], cwd: "D" });
    expect(plan.env.OPENCODE_CHANNEL).toBe("local");
    expect(plan.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(buildHandoffPlan({ electron: "E", desktopDir: "D", folder: null, env: {} }).args).toEqual(["D"]);
  });

  it("stops only its own hand-over process, by pid, when it does not exit in time", async () => {
    const killed = [];
    const child = Object.assign(new EventEmitter(), { pid: 321 });
    const result = await runHandoff({ command: "E", args: [], cwd: ".", env: {} }, { spawnImpl: () => child, timeoutMs: 20, killTree: (pid) => killed.push(pid) });
    expect(result).toEqual({ exited: false, code: null });
    expect(killed).toEqual([321]);
    const quick = Object.assign(new EventEmitter(), { pid: 9 });
    const pending = runHandoff({ command: "E", args: [], cwd: ".", env: {} }, { spawnImpl: () => quick, timeoutMs: 1_000, killTree: (pid) => killed.push(pid) });
    quick.emit("exit", 0);
    await expect(pending).resolves.toEqual({ exited: true, code: 0 });
    expect(killed).toEqual([321]);
  });
});

describe("ef --timing phases", () => {
  it("reports when the window, the service, the plugin and the backend connection were each first seen", async () => {
    let clock = 1_000;
    const mainLog = path.join("U", "logs", "20261209T100000", "main.log");
    const files = new Map();
    const stats = new Map();
    const timeline = [
      [1_300, () => files.set("launch", "... starting electron app ...")],
      [2_500, () => {
        files.set(mainLog, "v2 CLI background service ready {");
        stats.set(mainLog, 2_500);
      }],
      [3_200, () => files.set("plugin", `${JSON.stringify({ t: 3_200, kind: "supervisor.ready" })}\n`)],
      [3_400, () => files.set("plugin", `${files.get("plugin")}${JSON.stringify({ t: 3_400, kind: "client.subscribed" })}\n`)],
    ];
    const result = await watchStartupPhases({
      startMs: 1_000,
      launchLog: "launch",
      userData: "U",
      pluginLog: "plugin",
      timeoutMs: 10_000,
      pollMs: 100,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        for (const [at, apply] of timeline) if (clock >= at && !apply.done) {
          apply();
          apply.done = true;
        }
      },
      readFile: (file) => {
        if (!files.has(file)) throw new Error("ENOENT");
        return files.get(file);
      },
      listDir: () => ["20261209T100000"],
      statMs: (file) => {
        if (!stats.has(file)) throw new Error("ENOENT");
        return stats.get(file);
      },
    });
    expect(result.map((phase) => phase.name)).toEqual(["electron", "cli-service", "plugin", "backend-connected"]);
    expect(result.every((phase) => phase.ms !== null && phase.ms >= 0)).toBe(true);
    expect(result[0].ms).toBeLessThanOrEqual(result[1].ms);
    expect(result[2].ms).toBeLessThanOrEqual(result[3].ms);
  });

  it("ignores plugin lines from before this launch and reports a phase that never shows as null", async () => {
    let clock = 5_000;
    const result = await watchStartupPhases({
      startMs: 5_000,
      launchLog: "launch",
      userData: "U",
      pluginLog: "plugin",
      timeoutMs: 300,
      pollMs: 100,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      readFile: (file) => (file === "plugin" ? `${JSON.stringify({ t: 10, kind: "supervisor.ready" })}\n` : ""),
      listDir: () => [],
      statMs: () => 0,
    });
    expect(result.find((phase) => phase.name === "plugin").ms).toBeNull();
    expect(result.find((phase) => phase.name === "electron").ms).toBeNull();
  });
});
