// covers: AREA-TOOLING — ef dev launch: profile and pipe defaults, daemon stamp and detached start, cached prebuilt CLI (fingerprint, state, build), and the --prepare-only flow (temp folders and fake spawn)
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  EXIT,
  EfLaunchError,
  buildPrebuiltCli,
  cliClosureDirs,
  cliInputFiles,
  cliVersionFor,
  daemonStamp,
  devRuntime,
  fingerprintInputs,
  hashInputs,
  main,
  planPrebuiltCli,
  prebuiltPaths,
  prepareDevRun,
  cliInputs,
  fingerprintInputs,
  readPrebuiltState,
  readWorkspacePackages,
  resolveDaemonEntry,
  sanitizeName,
  splitLauncherFlags,
  startHarnessd,
} from "./ef.mjs";

// These read Windows paths and a Windows PATH with the real path module, so they only mean something on Windows.
const onWindows = it.skipIf(process.platform !== "win32");

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-dev-runtime-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** The launcher refuses to start without a built desktop app and EF plugin. */
function writeBuiltOutputs(fork, repo) {
  write(path.join(fork, "packages", "desktop", "out", "main", "index.js"), "");
  for (const file of ["gui-experimental.cjs", path.join("server", "index.js"), ".ef-built"]) write(path.join(repo, "apps", "opencode-plugin", "dist", file), "");
}

/** A fork checkout with a CLI that depends on `core`, which depends on `schema`; `ui` is unrelated. */
function makeFork(base) {
  write(path.join(base, "package.json"), JSON.stringify({ name: "fork", version: "2.4.5" }));
  write(path.join(base, "bun.lock"), "lock\n");
  const pkg = (dir, name, deps = {}) => write(path.join(base, "packages", dir, "package.json"), JSON.stringify({ name, dependencies: deps }));
  pkg("cli", "@opencode/cli", { "@opencode/core": "workspace:*", "left-pad": "1.0.0" });
  pkg("core", "@opencode/core", { "@opencode/schema": "workspace:*" });
  pkg("schema", "@opencode/schema");
  pkg("ui", "@opencode/ui", { "@opencode/schema": "workspace:*" });
  write(path.join(base, "packages", "cli", "src", "index.ts"), "export {}\n");
  write(path.join(base, "packages", "cli", "src", "index.test.ts"), "test\n");
  write(path.join(base, "packages", "cli", "script", "build.ts"), "// build\n");
  write(path.join(base, "packages", "core", "src", "core.ts"), "export const core = 1\n");
  write(path.join(base, "packages", "core", "dist", "built.js"), "built\n");
  write(path.join(base, "packages", "schema", "src", "schema.ts"), "export const s = 1\n");
  write(path.join(base, "packages", "ui", "src", "ui.tsx"), "export const u = 1\n");
  return base;
}

describe("profile, pipe and daemon stamp (same defaults as script/dev.ts and the plugin)", () => {
  it("names the dev profile under LOCALAPPDATA and a per-user dev pipe on Windows", () => {
    const runtime = devRuntime({ env: { LOCALAPPDATA: "C:\\Users\\Ayush\\AppData\\Local" }, platform: "win32", username: "Ayush", homedir: "C:\\Users\\Ayush" });
    expect(runtime.profileDir).toBe(path.join("C:\\Users\\Ayush\\AppData\\Local", "EFHarness-dev"));
    expect(runtime.pipePath).toBe("\\\\.\\pipe\\efharness-dev-Ayush");
  });

  it("falls back to the home AppData folder and honours overrides", () => {
    const fallback = devRuntime({ env: {}, platform: "win32", username: "Ayush", homedir: "C:\\Users\\Ayush" });
    expect(fallback.profileDir).toBe(path.join("C:\\Users\\Ayush", "AppData", "Local", "EFHarness-dev"));
    const custom = devRuntime({ env: { EF_HARNESS_PROFILE: "D:\\p", EF_HARNESS_PIPE: "\\\\.\\pipe\\x" }, platform: "win32", username: "Ayush", homedir: "C:\\u" });
    expect(custom).toEqual({ profileDir: "D:\\p", pipePath: "\\\\.\\pipe\\x" });
  });

  it("sanitises the user name for the pipe", () => {
    expect(sanitizeName("Ayush Kumar")).toBe("Ayush_Kumar");
    expect(sanitizeName("")).toBe("user");
  });

  it("computes the daemon stamp from the whole build: any changed file changes it", () => {
    const dist = path.join(root, "stamp-build", "dist", "bootstrap");
    fs.mkdirSync(dist, { recursive: true });
    const entry = path.join(dist, "harnessd-main.js");
    fs.writeFileSync(entry, "//\n");
    fs.writeFileSync(path.join(dist, "paths.js"), "//\n");
    const before = daemonStamp(entry);
    expect(before).toMatch(/^0\.0\.0\+[0-9a-z]+\.[0-9a-z]+$/);
    // A file other than the entry or paths.js changes: tsc leaves the entry alone, and the stamp must still move.
    fs.writeFileSync(path.join(dist, "other.js"), "// a later change\n");
    fs.utimesSync(path.join(dist, "other.js"), new Date(), new Date(Date.now() + 5_000));
    expect(daemonStamp(entry)).not.toBe(before);
    expect(daemonStamp(undefined)).toBeUndefined();
    expect(daemonStamp(path.join(root, "no-such", "dist", "x.js"))).toBeUndefined();
  });

  it("finds the built daemon entry, and refuses a configured entry that is missing", () => {
    const repo = path.join(root, "repo");
    const entry = path.join(repo, "apps", "daemon", "dist", "bootstrap", "harnessd-main.js");
    write(entry, "//\n");
    const stat = (p) => {
      try {
        return fs.statSync(p);
      } catch {
        return null;
      }
    };
    expect(resolveDaemonEntry({ env: {}, repoRoot: repo, stat })).toBe(entry);
    expect(resolveDaemonEntry({ env: { EF_HARNESS_DAEMON_ENTRY: path.join(root, "nope.js") }, repoRoot: repo, stat })).toBeUndefined();
  });
});

describe("startHarnessd", () => {
  const runtime = { profileDir: "P", pipePath: "PIPE" };
  const fileStat = (entries) => (p) => (entries.has(path.normalize(p)) ? { isFile: () => true, size: 36, mtimeMs: 1000 } : null);

  it("starts harnessd detached with the window's profile, pipe and stamp, then unrefs it", async () => {
    const entry = path.join("R", "apps", "daemon", "dist", "bootstrap", "harnessd-main.js");
    const stat = fileStat(new Set([path.normalize(entry), path.normalize(path.join(path.dirname(entry), "paths.js"))]));
    const calls = [];
    let unref = 0;
    const spawnImpl = (command, args, options) => {
      calls.push({ command, args, options });
      return Object.assign(new EventEmitter(), { pid: 4242, unref: () => unref++ });
    };
    const result = await startHarnessd({ env: { PATH: "x" }, repoRoot: "R", runtime, spawnImpl, probePipe: async () => false, stat, stampOf: () => "0.0.0+t.1", nodeBin: "node" });
    expect(result.status).toBe("started");
    expect(result.pid).toBe(4242);
    expect(calls).toHaveLength(1);
    expect(calls[0].command).toBe("node");
    expect(calls[0].args).toEqual([entry]);
    expect(calls[0].options).toMatchObject({ detached: true, stdio: "ignore", windowsHide: true });
    expect(calls[0].options.env).toMatchObject({ EF_HARNESS_PROFILE: "P", EF_HARNESS_PIPE: "PIPE", EF_HARNESS_DAEMON_VERSION: result.stamp });
    expect(unref).toBe(1);
  });

  it("does not start a second daemon when one already answers on the pipe", async () => {
    const stat = fileStat(new Set([path.normalize(path.join("R", "apps", "daemon", "dist", "bootstrap", "harnessd-main.js"))]));
    let spawned = 0;
    const result = await startHarnessd({
      env: {},
      repoRoot: "R",
      runtime,
      spawnImpl: () => ((spawned += 1), new EventEmitter()),
      probePipe: async () => true,
      stat,
      hello: async () => null,
    });
    expect(result.status).toBe("unverified");
    expect(spawned).toBe(0);
  });

  it("starts nothing when the daemon was never built", async () => {
    let spawned = 0;
    const result = await startHarnessd({ env: {}, repoRoot: "R", runtime, spawnImpl: () => ((spawned += 1), new EventEmitter()), probePipe: async () => false, stat: () => null });
    expect(result.status).toBe("no-entry");
    expect(spawned).toBe(0);
  });
});

describe("the CLI input closure and fingerprint", () => {
  it("collects the CLI and its workspace dependencies, transitively, and nothing unrelated", () => {
    const fork = makeFork(path.join(root, "fork"));
    const packages = readWorkspacePackages(fork);
    const dirs = cliClosureDirs(packages).map((d) => path.basename(d));
    expect(dirs).toEqual(["cli", "core", "schema"]);
  });

  it("lists source files, skips tests and build output, and keeps the root lockfiles", () => {
    const fork = makeFork(path.join(root, "fork"));
    const dirs = cliClosureDirs(readWorkspacePackages(fork));
    const rels = cliInputFiles(fork, dirs).map((f) => f.rel);
    expect(rels).toContain("packages/cli/src/index.ts");
    expect(rels).toContain("packages/core/src/core.ts");
    expect(rels).toContain("bun.lock");
    expect(rels).not.toContain("packages/cli/src/index.test.ts");
    expect(rels).not.toContain("packages/core/dist/built.js");
    expect(rels).not.toContain("packages/ui/src/ui.tsx");
  });

  it("changes the content hash when any input byte changes and not otherwise", () => {
    const fork = makeFork(path.join(root, "fork"));
    const inputs = cliInputFiles(fork, cliClosureDirs(readWorkspacePackages(fork)));
    const before = hashInputs(inputs);
    expect(hashInputs(inputs)).toBe(before);
    write(path.join(fork, "packages", "core", "src", "core.ts"), "export const core = 2\n");
    expect(hashInputs(inputs)).not.toBe(before);
    // Editing a file the CLI does not read leaves the hash alone.
    const again = hashInputs(inputs);
    write(path.join(fork, "packages", "ui", "src", "ui.tsx"), "export const u = 2\n");
    expect(hashInputs(inputs)).toBe(again);
  });

  it("changes the fingerprint when a file's size or mtime changes", () => {
    const inputs = [{ rel: "a.ts", abs: "/x/a.ts" }];
    const at = (size, mtimeMs) => fingerprintInputs(inputs, { statFile: () => ({ size, mtimeMs }) });
    expect(at(10, 1000)).toBe(at(10, 1000));
    expect(at(10, 1000)).not.toBe(at(11, 1000));
    expect(at(10, 1000)).not.toBe(at(10, 2000));
  });
});

describe("the prebuilt CLI cache decision and state", () => {
  it("reuses only an existing binary built from the same source hash", () => {
    expect(planPrebuiltCli({ hash: "h", exeExists: true, storedHash: "h" })).toBe("reuse");
    expect(planPrebuiltCli({ hash: "h", exeExists: true, storedHash: "old" })).toBe("build");
    expect(planPrebuiltCli({ hash: "h", exeExists: false, storedHash: "h" })).toBe("build");
    expect(planPrebuiltCli({ hash: "h", exeExists: true, storedHash: undefined })).toBe("build");
  });

  it("keys the version by the hash prefix, so the staged copy is reused on warm launches", () => {
    expect(cliVersionFor("0123456789abcdef")).toBe("2.0.0-local-0123456789ab");
  });

  it("reads a valid state file and treats a partial or foreign one as absent", () => {
    const good = path.join(root, "good.json");
    write(good, JSON.stringify({ hash: "h", fingerprint: "f" }));
    expect(readPrebuiltState(good)).toEqual({ hash: "h", fingerprint: "f" });
    const partial = path.join(root, "partial.json");
    write(partial, '{"hash": "h", "fing');
    expect(readPrebuiltState(partial)).toBeUndefined();
    expect(readPrebuiltState(path.join(root, "missing.json"))).toBeUndefined();
  });
});

describe("buildPrebuiltCli", () => {
  function fakeBuildSpawn({ code = 0, output = "building cli-win32-x64\n", produce = true } = {}) {
    const calls = [];
    const spawnImpl = (command, args, options) => {
      calls.push({ command, args, options });
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
      const outdir = args.find((a) => a.startsWith("--outdir=")).slice("--outdir=".length);
      setImmediate(() => {
        child.stdout.emit("data", Buffer.from(output));
        if (code === 0 && produce) {
          const bin = path.join(outdir, "cli-windows-x64", "bin");
          fs.mkdirSync(bin, { recursive: true });
          fs.writeFileSync(path.join(bin, "ef-cli.exe"), "BINARY");
        }
        child.emit("close", code);
      });
      return child;
    };
    return { spawnImpl, calls };
  }

  it("builds with the installer script (host only, no install, no web UI), then stages the binary and writes the state", async () => {
    const fork = makeFork(path.join(root, "fork"));
    const bunCommand = "C:\\bun\\bun.exe";
    const { spawnImpl, calls } = fakeBuildSpawn();
    const built = await buildPrebuiltCli({
      forkDir: fork,
      hash: "H",
      fingerprint: "F",
      version: "2.0.0-local-H",
      env: { PATH: "x" },
      platform: "win32",
      bun: { command: bunCommand },
      spawnImpl,
    });
    expect(calls[0].command).toBe(bunCommand);
    expect(calls[0].args[0]).toBe(path.join(fork, "packages", "cli", "script", "build.ts"));
    expect(calls[0].args).toEqual(expect.arrayContaining(["--single", "--skip-install", "--skip-web-ui"]));
    expect(calls[0].options.env).toMatchObject({ OPENCODE_CHANNEL: "local", OPENCODE_VERSION: "2.0.0-local-H" });
    const paths = prebuiltPaths(fork, "win32");
    expect(built.exe).toBe(paths.exe);
    expect(fs.readFileSync(paths.exe, "utf8")).toBe("BINARY");
    expect(readPrebuiltState(paths.state)).toEqual({ hash: "H", fingerprint: "F" });
    expect(fs.existsSync(path.join(paths.dir, ".cli-build"))).toBe(false);
  });

  it("stops a build that runs past EF_HARNESS_CLI_BUILD_TIMEOUT_MS by its own pid, fails with CLI_BUILD_TIMEOUT, and stages nothing", async () => {
    const fork = makeFork(path.join(root, "fork"));
    const killed = [];
    const spawnImpl = () => Object.assign(new EventEmitter(), { pid: 4321, stdout: new EventEmitter(), stderr: new EventEmitter() });
    let caught;
    try {
      await buildPrebuiltCli({
        forkDir: fork,
        hash: "H",
        fingerprint: "F",
        version: "v",
        env: { EF_HARNESS_CLI_BUILD_TIMEOUT_MS: "30" },
        platform: "win32",
        bun: { command: "bun" },
        spawnImpl,
        killTree: (pid) => killed.push(pid),
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EfLaunchError);
    expect(caught.code).toBe("CLI_BUILD_TIMEOUT");
    expect(caught.message).toMatch(/did not finish within 30 ms \(pid 4321\) and was stopped/);
    expect(killed).toStrictEqual([4321]);
    expect(fs.existsSync(prebuiltPaths(fork, "win32").exe)).toBe(false);
  });

  it("fails with the build log tail when the build exits non-zero, and stages nothing", async () => {
    const fork = makeFork(path.join(root, "fork"));
    const { spawnImpl } = fakeBuildSpawn({ code: 1, output: "error: cannot resolve ./missing\n" });
    let caught;
    try {
      await buildPrebuiltCli({ forkDir: fork, hash: "H", fingerprint: "F", version: "v", env: {}, platform: "win32", bun: { command: "bun" }, spawnImpl });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EfLaunchError);
    expect(caught.code).toBe("CLI_BUILD_FAILED");
    expect(caught.message).toMatch(/cannot resolve/);
    expect(fs.existsSync(prebuiltPaths(fork, "win32").exe)).toBe(false);
  });
});

describe("prepareDevRun", () => {
  /** A fork plus a fake already-built CLI, and a fake probe/spawn so no process starts. */
  function setup({ withExe, storedHash, storedFingerprint }) {
    const fork = makeFork(path.join(root, "fork"));
    const repo = path.join(root, "repo");
    write(path.join(repo, "apps", "daemon", "dist", "bootstrap", "harnessd-main.js"), "//\n");
    write(path.join(repo, "apps", "daemon", "dist", "bootstrap", "paths.js"), "//\n");
    const paths = prebuiltPaths(fork, "win32");
    if (withExe) write(paths.exe, "OLD");
    if (storedHash !== undefined) write(paths.state, JSON.stringify({ hash: storedHash, fingerprint: storedFingerprint }));
    write(path.join(root, "bin", "bun.exe"), "");
    const spawned = [];
    const deps = {
      spawnImpl: (command, args) => {
        spawned.push({ command, args });
        return Object.assign(new EventEmitter(), { pid: 7, unref() {} });
      },
      probePipe: async () => false,
      now: (() => {
        let t = 0;
        return () => (t += 5);
      })(),
    };
    return { fork, repo, paths, deps, spawned };
  }
  const run = (s, extra = {}) =>
    prepareDevRun({
      env: { LOCALAPPDATA: path.join(root, "local"), PATH: path.join(root, "bin") },
      platform: "win32",
      repoRoot: s.repo,
      forkDir: s.fork,
      homedir: "C:\\u",
      username: "Ayush",
      deps: { ...s.deps, ...extra },
    });

  it("reuses the cached binary when the stored fingerprint matches, without rehashing or building", async () => {
    const s = setup({ withExe: true });
    write(s.paths.state, JSON.stringify({ hash: "H", fingerprint: fingerprintInputs(cliInputs(s.fork)) }));
    let hashed = 0;
    const result = await run(s, { sourceHash: () => ((hashed += 1), "H"), buildCli: async () => ((hashed += 100), {}) });
    expect(hashed).toBe(0);
    expect(result.prebuilt).toBe(true);
    expect(result.phases.map((p) => p.name)).toContain("cli-cache");
    expect(result.env.OPENCODE_DESKTOP_PREBUILT_CLI).toBe("1");
  });

  it("hashes and reuses when the fingerprint changed but the content did not, and refreshes the fingerprint", async () => {
    const s = setup({ withExe: true, storedHash: "H", storedFingerprint: "stale" });
    const result = await run(s, { sourceHash: () => "H", buildCli: async () => ({}) });
    expect(result.phases.map((p) => p.name)).toContain("cli-cache");
    expect(readPrebuiltState(s.paths.state).fingerprint).not.toBe("stale");
  });

  onWindows("builds when the source hash changed, and points the window at the fixed version", async () => {
    const s = setup({ withExe: true, storedHash: "OLD", storedFingerprint: "stale" });
    let built;
    const result = await run(s, {
      sourceHash: () => "NEWHASH000000000",
      buildCli: async (args) => ((built = args), { exe: s.paths.exe, ms: 1 }),
    });
    expect(built.hash).toBe("NEWHASH000000000");
    expect(result.env.OPENCODE_VERSION).toBe(cliVersionFor("NEWHASH000000000"));
    expect(result.env.OPENCODE_DESKTOP_PREBUILT_CLI).toBe("1");
    expect(result.phases.map((p) => p.name)).toContain("cli-build");
  });

  onWindows("starts the window from source when the CLI build is stopped by its time limit, and says the next run builds it again", async () => {
    const s = setup({ withExe: false });
    const messages = [];
    const result = await run(s, {
      sourceHash: () => "H",
      buildCli: async () => {
        throw new EfLaunchError("CLI_BUILD_TIMEOUT", "ef: the CLI build did not finish within 180 s (pid 9) and was stopped.");
      },
      err: (m) => messages.push(m),
    });
    expect(result.prebuilt).toBe(false);
    expect(messages.join("\n")).toMatch(/did not finish within 180 s/);
    expect(messages.join("\n")).toMatch(/starting the window with the CLI from source instead \(slower\)\. The next run builds it again\./);
  });

  onWindows("starts the window from source (no prebuilt flag) when the build fails, and says why", async () => {
    const s = setup({ withExe: false });
    const messages = [];
    const result = await run(s, {
      sourceHash: () => "H",
      buildCli: async () => {
        throw new EfLaunchError("CLI_BUILD_FAILED", "ef: the CLI build exited with 1:\nboom");
      },
      err: (m) => messages.push(m),
    });
    expect(result.prebuilt).toBe(false);
    expect(result.env.OPENCODE_DESKTOP_PREBUILT_CLI).toBeUndefined();
    expect(messages.join("\n")).toMatch(/boom/);
    expect(result.phases.find((p) => p.name === "cli-build").detail).toBe("failed");
  });

  it("starts harnessd with the window's profile and pipe before it hashes the CLI", async () => {
    const s = setup({ withExe: true, storedHash: "H", storedFingerprint: "x" });
    const order = [];
    await run(s, {
      sourceHash: () => (order.push("hash"), "H"),
      spawnImpl: (command, args, options) => {
        order.push(`spawn:${path.basename(args[0])}`);
        expect(options.env).toMatchObject({ EF_HARNESS_PROFILE: path.join(root, "local", "EFHarness-dev"), EF_HARNESS_PIPE: "\\\\.\\pipe\\efharness-dev-Ayush" });
        return Object.assign(new EventEmitter(), { pid: 9, unref() {} });
      },
    });
    expect(order[0]).toBe("spawn:harnessd-main.js");
  });
});

describe("main with --prepare-only and --timing", () => {
  it("splits the launcher flags out of argv", () => {
    expect(splitLauncherFlags(["--timing", "proj", "--prepare-only"])).toEqual({ launcher: { prepareOnly: true, timing: true }, rest: ["proj"] });
  });

  onWindows("prepares the dev runtime and returns without opening the window", async () => {
    const fork = makeFork(path.join(root, "ef-harness-app"));
    const repo = path.join(root, "ef-harness");
    write(path.join(root, "ef-harness-app", "packages", "desktop", "package.json"), "{}");
    writeBuiltOutputs(path.join(root, "ef-harness-app"), repo);
    write(path.join(repo, "apps", "daemon", "dist", "bootstrap", "harnessd-main.js"), "//\n");
    write(path.join(repo, "apps", "daemon", "dist", "bootstrap", "paths.js"), "//\n");
    write(path.join(root, "bin", "bun.exe"), "");
    const spawned = [];
    const out = [];
    const code = await main(["--prepare-only", "--timing"], {
      env: { PATH: path.join(root, "bin"), LOCALAPPDATA: path.join(root, "local") },
      platform: "win32",
      cwd: root,
      repoRoot: repo,
      selfDir: path.join(repo, "scripts", "bin"),
      homedir: root,
      username: "tester",
      out: (s) => out.push(s),
      err: (s) => out.push(`ERR ${s}`),
      stat: undefined,
      probePipe: async () => false,
      spawnImpl: (command, args) => {
        spawned.push({ command, args });
        return Object.assign(new EventEmitter(), { pid: 11, unref() {} });
      },
      sourceHash: () => "PREP0000000000000",
      buildCli: async () => ({ exe: "x", ms: 1 }),
    });
    expect(code).toBe(EXIT.OK);
    expect(spawned.map((s) => path.basename(s.args[0]))).toEqual(["harnessd-main.js"]);
    expect(out.some((line) => /window was not opened/.test(line))).toBe(true);
    expect(out.some((line) => /\[timing\] .*harnessd/.test(line))).toBe(true);
    void fork;
  });

  onWindows("keeps the old launch when EF_HARNESS_NO_PREBUILT=1 (no daemon pre-start, no CLI build)", async () => {
    const repo = path.join(root, "ef-harness");
    write(path.join(root, "ef-harness-app", "packages", "desktop", "package.json"), "{}");
    writeBuiltOutputs(path.join(root, "ef-harness-app"), repo);
    write(path.join(root, "bin", "bun.exe"), "");
    const spawned = [];
    const code = await main([], {
      env: { PATH: path.join(root, "bin"), EF_HARNESS_NO_PREBUILT: "1", LOCALAPPDATA: path.join(root, "local") },
      platform: "win32",
      cwd: root,
      repoRoot: repo,
      selfDir: path.join(repo, "scripts", "bin"),
      homedir: root,
      launchWatchMs: 20,
      out: () => {},
      err: () => {},
      spawnImpl: (command, args, options) => {
        spawned.push({ command, args, options });
        const child = Object.assign(new EventEmitter(), { pid: 12, unref() {} });
        setImmediate(() => child.emit("spawn"));
        return child;
      },
      buildCli: async () => {
        throw new Error("must not build");
      },
    });
    expect(code).toBe(EXIT.OK);
    expect(spawned).toHaveLength(1);
    expect(path.basename(spawned[0].command)).toBe("bun.exe");
    expect(spawned[0].args).toEqual(["run", "dev"]);
    expect(spawned[0].options.env.OPENCODE_DESKTOP_PREBUILT_CLI).toBeUndefined();
  });
});
