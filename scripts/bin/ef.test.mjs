// covers: AREA-TOOLING — ef launcher: argument parsing, folder and app resolution order, bun resolution, detached launch and exit codes (fake fs and fake spawn)
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ENV_OPEN_FOLDER,
  EXIT,
  EfLaunchError,
  LAUNCH_LOG_NAME,
  buildLaunchPlan,
  cliBuildTimeoutMs,
  killProcessTree,
  launchDetached,
  main,
  parseArgs,
  parseDevCommand,
  resolveAppTarget,
  resolveBun,
  resolveFolder,
  withPrepended,
} from "./ef.mjs";

// These read Windows paths with the real path module, so they only mean something on Windows.
const onWindows = it.skipIf(process.platform !== "win32");

// Windows-style fixtures are plain strings; resolveAppTarget only calls the injected stat().
const WIN_REPO = "C:\\Users\\Ayush\\Desktop\\ef harness\\ef-harness";
const WIN_LOCAL = "C:\\Users\\Ayush\\AppData\\Local";
const WIN_PF = "C:\\Program Files";
const INSTALLED_EXE = path.join(WIN_LOCAL, "Programs", "EF Harness", "EF Harness.exe");
const PF_EXE = path.join(WIN_PF, "EF Harness", "EF Harness.exe");
const SIBLING = path.resolve(WIN_REPO, "..", "ef-harness-app");

/** Builds a stat() fake from a set of known files and directories. */
function fakeFs({ files = [], dirs = [] } = {}) {
  const f = new Set(files.map((p) => path.resolve(p)));
  const d = new Set(dirs.map((p) => path.resolve(p)));
  return (p) => {
    const abs = path.resolve(p);
    if (f.has(abs)) return { isFile: () => true, isDirectory: () => false };
    if (d.has(abs)) return { isFile: () => false, isDirectory: () => true };
    return null;
  };
}

function fakeSpawn(behaviour = "spawn") {
  const calls = [];
  const spawnImpl = (command, args, options) => {
    calls.push({ command, args, options });
    const child = new EventEmitter();
    child.pid = 4242;
    child.unref = () => {
      child.unrefCalled = true;
    };
    queueMicrotask(() => {
      if (behaviour === "error") child.emit("error", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }));
      else child.emit("spawn");
    });
    return child;
  };
  return { spawnImpl, calls };
}

describe("parseArgs", () => {
  it("returns no dir for no arguments", () => {
    expect(parseArgs([])).toStrictEqual({ dir: null, help: false, version: false });
  });
  it("accepts exactly one positional directory, including spaces and unicode", () => {
    expect(parseArgs(["My Projects/café"]).dir).toBe("My Projects/café");
  });
  it("recognises -h and --help", () => {
    expect(parseArgs(["--help"]).help).toBe(true);
    expect(parseArgs(["-h"]).help).toBe(true);
  });
  it("recognises --version without treating it as a directory", () => {
    expect(parseArgs(["--version"])).toStrictEqual({ dir: null, help: false, version: true });
  });
  it("prints the version beside the launcher and starts nothing", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-version-"));
    const selfDir = path.join(root, "resources", "bin");
    fs.mkdirSync(selfDir, { recursive: true });
    fs.writeFileSync(path.join(root, "resources", "ef-cli.version"), "0.0.0-ef-main-test\n");
    const lines = [];
    let spawned = false;
    const code = await main(["--version"], {
      selfDir,
      out: (s) => lines.push(s),
      err: (s) => lines.push(s),
      spawnImpl: () => {
        spawned = true;
        throw new Error("--version must not spawn the app");
      },
    });
    expect(code).toBe(EXIT.OK);
    expect(lines).toStrictEqual(["ef v0.0.0-ef-main-test"]);
    expect(spawned).toBe(false);
  });
  it("fails with NOT_FOUND when the install has no ef-cli.version and no sibling fork", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-noversion-"));
    const selfDir = path.join(root, "bin");
    const repoRoot = path.join(root, "repo");
    fs.mkdirSync(selfDir);
    fs.mkdirSync(repoRoot);
    const lines = [];
    const code = await main(["--version"], { selfDir, repoRoot, out: () => {}, err: (s) => lines.push(s) });
    expect(code).toBe(EXIT.NOT_FOUND);
    expect(lines.join("\n")).toMatch(/ef-cli\.version/);
  });
  it("prints the sibling fork package.json version when ef-cli.version is missing", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-forkversion-"));
    const selfDir = path.join(root, "bin");
    const repoRoot = path.join(root, "ef-harness");
    const fork = path.join(root, "ef-harness-app");
    fs.mkdirSync(selfDir);
    fs.mkdirSync(repoRoot);
    fs.mkdirSync(fork);
    fs.writeFileSync(path.join(fork, "package.json"), JSON.stringify({ name: "opencode", version: "9.9.9-fork-test" }));
    const lines = [];
    const code = await main(["--version"], {
      selfDir,
      repoRoot,
      out: (s) => lines.push(s),
      err: (s) => lines.push(s),
      spawnImpl: () => {
        throw new Error("--version must not spawn the app");
      },
    });
    expect(code).toBe(EXIT.OK);
    expect(lines).toStrictEqual(["ef v9.9.9-fork-test"]);
  });
  it("rejects unknown options with USAGE", () => {
    expect(thrownBy(() => parseArgs(["--bogus"]))).toSatisfy((e) => e instanceof EfLaunchError && e.exitCode === EXIT.USAGE);
  });
  it("rejects two positional directories", () => {
    expect(thrownBy(() => parseArgs(["a", "b"]))).toSatisfy((e) => e.code === "USAGE");
  });
  it("rejects an empty directory argument", () => {
    expect(thrownBy(() => parseArgs(["   "]))).toSatisfy((e) => e.code === "USAGE");
  });
  it("treats everything after -- as a positional, even if it starts with a dash", () => {
    expect(parseArgs(["--", "-weird dir"]).dir).toBe("-weird dir");
  });
});

describe("resolveFolder", () => {
  const cwd = path.join(os.tmpdir(), "ef launcher cwd");

  it("returns null when no dir was given (app default / last project)", () => {
    expect(resolveFolder(null, { cwd, stat: fakeFs() })).toBe(null);
  });
  it("resolves a relative dir against cwd to an absolute path", () => {
    const abs = path.resolve(cwd, "proj");
    expect(resolveFolder("proj", { cwd, stat: fakeFs({ dirs: [abs] }) })).toBe(abs);
  });
  it("keeps spaces and unicode in the resolved absolute path", () => {
    const abs = path.resolve(cwd, "Mi Proyecto ñ");
    expect(resolveFolder("Mi Proyecto ñ", { cwd, stat: fakeFs({ dirs: [abs] }) })).toBe(abs);
  });
  it("errors with DIR_NOT_FOUND for a missing folder and does not create it", () => {
    expect(thrownBy(() => resolveFolder("nope", { cwd, stat: fakeFs() }))).toSatisfy((e) => e.code === "DIR_NOT_FOUND" && e.exitCode === EXIT.USAGE && e.message.includes(path.resolve(cwd, "nope")));
  });
  it("errors with NOT_A_DIRECTORY when the path is a file", () => {
    const abs = path.resolve(cwd, "notes.txt");
    expect(thrownBy(() => resolveFolder("notes.txt", { cwd, stat: fakeFs({ files: [abs] }) }))).toSatisfy((e) => e.code === "NOT_A_DIRECTORY");
  });
});

describe("resolveAppTarget", () => {
  onWindows("honours EF_HARNESS_APP first, even when an installed app also exists", () => {
    const envExe = "D:\\builds\\EF Harness dev\\EF Harness.exe";
    const target = resolveAppTarget({
      env: { EF_HARNESS_APP: `"${envExe}"`, LOCALAPPDATA: WIN_LOCAL },
      platform: "win32",
      cwd: WIN_REPO,
      repoRoot: WIN_REPO,
      stat: fakeFs({ files: [envExe, INSTALLED_EXE] }),
    });
    expect(target.source).toBe("env");
    expect(target.command).toBe(envExe);
    expect(target.cwd).toBe(path.dirname(envExe));
  });

  it("errors with ENV_APP_MISSING instead of silently falling back when EF_HARNESS_APP is missing", () => {
    expect(thrownBy(() =>
        resolveAppTarget({
          env: { EF_HARNESS_APP: "C:\\nope\\EF Harness.exe", LOCALAPPDATA: WIN_LOCAL },
          platform: "win32",
          cwd: WIN_REPO,
          repoRoot: WIN_REPO,
          stat: fakeFs({ files: [INSTALLED_EXE] }),
        }))).toSatisfy((e) => e.code === "ENV_APP_MISSING" && e.exitCode === EXIT.NOT_FOUND);
  });

  it("treats a whitespace-only EF_HARNESS_APP as unset", () => {
    const target = resolveAppTarget({
      env: { EF_HARNESS_APP: "   ", LOCALAPPDATA: WIN_LOCAL },
      platform: "win32",
      cwd: WIN_REPO,
      repoRoot: WIN_REPO,
      stat: fakeFs({ files: [INSTALLED_EXE] }),
    });
    expect(target.source).toBe("installed");
  });

  it("finds the per-user installed app under %LOCALAPPDATA%\\Programs\\EF Harness", () => {
    const target = resolveAppTarget({
      env: { LOCALAPPDATA: WIN_LOCAL },
      platform: "win32",
      cwd: WIN_REPO,
      repoRoot: WIN_REPO,
      stat: fakeFs({ files: [INSTALLED_EXE] }),
    });
    expect(target.source).toBe("installed");
    expect(target.command).toBe(INSTALLED_EXE);
  });

  it("falls back to a Program Files copy (not produced by our per-user installer) only when the per-user one is absent", () => {
    const target = resolveAppTarget({
      env: { LOCALAPPDATA: WIN_LOCAL, ProgramFiles: WIN_PF },
      platform: "win32",
      cwd: WIN_REPO,
      repoRoot: WIN_REPO,
      stat: fakeFs({ files: [PF_EXE] }),
    });
    expect(target.command).toBe(PF_EXE);
  });

  onWindows("prefers the shipped layout (resources\\bin -> ..\\..\\EF Harness.exe) over env-based probes", () => {
    const install = path.join(WIN_LOCAL, "Programs", "EF Harness");
    const selfDir = path.join(install, "resources", "bin");
    const shipped = path.join(install, "EF Harness.exe");
    const target = resolveAppTarget({
      env: { LOCALAPPDATA: WIN_LOCAL },
      platform: "win32",
      cwd: WIN_REPO,
      repoRoot: WIN_REPO,
      selfDir,
      stat: fakeFs({ files: [shipped, INSTALLED_EXE] }),
    });
    expect(target.command).toBe(shipped);
  });

  it("does not treat a repo scripts/bin directory as a shipped layout", () => {
    const repoBin = path.join(WIN_REPO, "scripts", "bin");
    const wrong = path.resolve(repoBin, "..", "..", "EF Harness.exe");
    // The shipped-layout probe is skipped for a repo checkout, so the file above is never chosen.
    expect(thrownBy(() =>
        resolveAppTarget({
          env: {},
          platform: "win32",
          cwd: WIN_REPO,
          repoRoot: WIN_REPO,
          selfDir: repoBin,
          stat: fakeFs({ files: [wrong] }),
        }))).toSatisfy((e) => e.code === "APP_NOT_FOUND");
  });

  it("ignores the installed probe off Windows and says so in the error", () => {
    expect(thrownBy(() =>
        resolveAppTarget({
          env: { LOCALAPPDATA: "/home/u/.local/share" },
          platform: "linux",
          cwd: "/repo/ef-harness",
          repoRoot: "/repo/ef-harness",
          stat: fakeFs({ files: [path.join("/home/u/.local/share", "Programs", "EF Harness", "EF Harness.exe")] }),
        }))).toSatisfy((e) => e.code === "APP_NOT_FOUND" && /Windows-only/.test(e.message));
  });

  const SIBLING_DESKTOP = path.join(SIBLING, "packages", "desktop");
  const SIBLING_PKG = path.join(SIBLING_DESKTOP, "package.json");
  const BUN_ON_PATH = "C:\\Tools\\bun\\bun.exe";

  onWindows("runs `bun run dev` in ../ef-harness-app/packages/desktop with bun found on PATH", () => {
    const target = resolveAppTarget({
      env: { PATH: "C:\\Windows;C:\\Tools\\bun" },
      platform: "win32",
      cwd: WIN_REPO,
      repoRoot: WIN_REPO,
      stat: fakeFs({ files: [SIBLING_PKG, BUN_ON_PATH] }),
    });
    expect(target.source).toBe("sibling-dev");
    expect(target.command).toBe(BUN_ON_PATH);
    expect(target.prefixArgs).toStrictEqual(["run", "dev"]);
    expect(target.cwd).toBe(SIBLING_DESKTOP);
    expect(target.extraPath).toBe(path.dirname(BUN_ON_PATH));
    expect(target.folderVia).toBe("env");
  });

  it("does not use the sibling fork when packages/desktop/package.json is absent", () => {
    expect(thrownBy(() =>
        resolveAppTarget({
          env: { PATH: "C:\\Tools\\bun", EF_HARNESS_APP_DEV_COMMAND: '["bun","run","dev"]' },
          platform: "win32",
          cwd: WIN_REPO,
          repoRoot: WIN_REPO,
          stat: fakeFs({ files: [BUN_ON_PATH] }),
        }))).toSatisfy((e) => e.code === "APP_NOT_FOUND");
  });

  it("uses EF_HARNESS_APP_DEV_COMMAND in place of the default bun launch when set", () => {
    const target = resolveAppTarget({
      env: { EF_HARNESS_APP_DEV_COMMAND: '["C:\\\\my tools\\\\run.exe","--flag"]' },
      platform: "win32",
      cwd: WIN_REPO,
      repoRoot: WIN_REPO,
      stat: fakeFs({ files: [SIBLING_PKG] }),
    });
    expect(target.command).toBe("C:\\my tools\\run.exe");
    expect(target.prefixArgs).toStrictEqual(["--flag"]);
    expect(target.cwd).toBe(SIBLING_DESKTOP);
    expect(target.extraPath).toBe(null);
    expect(target.folderVia).toBe(undefined);
  });

  onWindows("fails with BUN_NOT_FOUND listing every location checked when the sibling exists but bun does not", () => {
    expect(thrownBy(() =>
        resolveAppTarget({
          env: { PATH: "C:\\Windows", LOCALAPPDATA: WIN_LOCAL, USERPROFILE: "C:\\Users\\Ayush" },
          platform: "win32",
          cwd: WIN_REPO,
          repoRoot: WIN_REPO,
          stat: fakeFs({ files: [SIBLING_PKG] }),
        }))).toSatisfy((e) =>
        e.code === "BUN_NOT_FOUND" &&
        e.exitCode === EXIT.NOT_FOUND &&
        e.message.includes(path.join("C:\\Windows", "bun.exe")) &&
        e.message.includes(path.join("C:\\Users\\Ayush", ".bun", "bin", "bun.exe")) &&
        e.message.includes("winget install Oven-sh.Bun"));
  });

  it("says what to fix when the sibling fork folder is missing entirely", () => {
    expect(thrownBy(() =>
        resolveAppTarget({
          env: { LOCALAPPDATA: WIN_LOCAL },
          platform: "win32",
          cwd: WIN_REPO,
          repoRoot: WIN_REPO,
          stat: fakeFs(),
        }))).toSatisfy((e) =>
        e.code === "APP_NOT_FOUND" &&
        e.message.includes(`expected at ${SIBLING}`) &&
        e.exitCode === EXIT.NOT_FOUND);
  });

  it("says the fork is incomplete when the folder exists without packages/desktop/package.json", () => {
    expect(thrownBy(() =>
        resolveAppTarget({
          env: { LOCALAPPDATA: WIN_LOCAL },
          platform: "win32",
          cwd: WIN_REPO,
          repoRoot: WIN_REPO,
          stat: fakeFs({ dirs: [SIBLING] }),
        }))).toSatisfy((e) => e.code === "APP_NOT_FOUND" && e.message.includes(SIBLING) && e.message.includes("package.json"));
  });

  it("never resolves to the legacy apps/desktop shell", () => {
    const legacy = path.join(WIN_REPO, "apps", "desktop", "node_modules", "electron", "dist", "electron.exe");
    expect(thrownBy(() =>
        resolveAppTarget({
          env: {},
          platform: "win32",
          cwd: WIN_REPO,
          repoRoot: WIN_REPO,
          stat: fakeFs({ files: [legacy] }),
        }))).toSatisfy((e) => e.code === "APP_NOT_FOUND");
  });
});

describe("parseDevCommand", () => {
  it("accepts a non-empty JSON array of strings", () => {
    expect(parseDevCommand('["bun","run","dev"]')).toStrictEqual(["bun", "run", "dev"]);
  });
  it("keeps an argument with spaces as one element", () => {
    expect(parseDevCommand('["C:\\\\Tools\\\\bun.exe","--cwd","my dir"]')).toStrictEqual(["C:\\Tools\\bun.exe", "--cwd", "my dir"]);
  });
  it("rejects non-JSON, empty arrays, non-strings and blank entries", () => {
    for (const bad of ["bun run dev", "[]", '["bun", 1]', '["", "x"]', "{}"]) {
      expect(thrownBy(() => parseDevCommand(bad))).toSatisfy((e) => e.code === "DEV_COMMAND_INVALID");
    }
  });
});

describe("resolveBun", () => {
  const winget = path.join(WIN_LOCAL, "Microsoft", "WinGet", "Packages", "Oven-sh.Bun_Microsoft.Winget.Source_8wekyb3d8bbwe", "bun-windows-x64", "bun.exe");
  const userBun = path.join("C:\\Users\\Ayush", ".bun", "bin", "bun.exe");
  const pathBun = "D:\\bun-here\\bun.exe";

  it("prefers bun on PATH over the winget install and %USERPROFILE%\\.bun", () => {
    const res = resolveBun({
      env: { PATH: "D:\\bun-here", LOCALAPPDATA: WIN_LOCAL, USERPROFILE: "C:\\Users\\Ayush" },
      platform: "win32",
      stat: fakeFs({ files: [pathBun, winget, userBun] }),
    });
    expect(res.command).toBe(pathBun);
    expect(res.found).toBe("PATH");
    expect(res.dir).toBe("D:\\bun-here");
  });

  onWindows("falls back to the winget install, then %USERPROFILE%\\.bun\\bin", () => {
    const viaWinget = resolveBun({
      env: { PATH: "C:\\Windows", LOCALAPPDATA: WIN_LOCAL, USERPROFILE: "C:\\Users\\Ayush" },
      platform: "win32",
      stat: fakeFs({ files: [winget, userBun] }),
    });
    expect(viaWinget.command).toBe(winget);
    expect(viaWinget.found).toBe("winget");
    const viaUser = resolveBun({
      env: { PATH: "C:\\Windows", LOCALAPPDATA: WIN_LOCAL, USERPROFILE: "C:\\Users\\Ayush" },
      platform: "win32",
      stat: fakeFs({ files: [userBun] }),
    });
    expect(viaUser.command).toBe(userBun);
    expect(viaUser.found).toBe("USERPROFILE\\.bun");
  });

  it("matches the PATH variable regardless of its case and strips quotes around PATH entries", () => {
    const res = resolveBun({
      env: { Path: '"D:\\bun-here";C:\\Windows' },
      platform: "win32",
      stat: fakeFs({ files: [pathBun] }),
    });
    expect(res.command).toBe(pathBun);
  });

  it("throws BUN_NOT_FOUND with an install hint when bun is nowhere", () => {
    expect(thrownBy(() => resolveBun({ env: { PATH: "C:\\Windows" }, platform: "win32", stat: fakeFs() }))).toSatisfy((e) => e instanceof EfLaunchError && e.code === "BUN_NOT_FOUND" && e.exitCode === EXIT.NOT_FOUND && /winget install Oven-sh\.Bun/.test(e.message));
  });
});

describe("withPrepended", () => {
  it("puts the directory first on PATH and keeps the other variables", () => {
    const out = withPrepended({ PATH: "C:\\Windows", FOO: "1" }, "D:\\bun");
    expect(out.PATH).toBe(`D:\\bun${path.delimiter}C:\\Windows`);
    expect(out.FOO).toBe("1");
  });
  it("updates an existing mixed-case Path key instead of adding a second one", () => {
    const out = withPrepended({ Path: "C:\\Windows" }, "D:\\bun");
    expect(Object.keys(out).filter((k) => k.toUpperCase() === "PATH").length).toBe(1);
    expect(out.Path).toBe(`D:\\bun${path.delimiter}C:\\Windows`);
  });
  it("does not mutate the input env", () => {
    const input = { PATH: "C:\\Windows" };
    withPrepended(input, "D:\\bun");
    expect(input.PATH).toBe("C:\\Windows");
  });
});

describe("buildLaunchPlan", () => {
  const target = { source: "installed", command: INSTALLED_EXE, prefixArgs: [], cwd: path.dirname(INSTALLED_EXE) };
  it("adds the bun directory to PATH for the sibling dev launch and leaves other launches' env unset", () => {
    const devTarget = { source: "sibling-dev", command: "D:\\bun\\bun.exe", prefixArgs: ["run", "dev"], cwd: SIBLING, extraPath: "D:\\bun", folderVia: "env" };
    const dev = buildLaunchPlan({ target: devTarget, folder: "C:\\a b", env: { PATH: "C:\\Windows" } });
    expect(dev.env.PATH).toBe(`D:\\bun${path.delimiter}C:\\Windows`);
    expect(buildLaunchPlan({ target, folder: null, env: { PATH: "x" } }).env).toBe(undefined);
  });
  it("hands the sibling dev folder over in OPENCODE_DESKTOP_OPEN_FOLDER, never as a dev argument", () => {
    const folder = "C:\\Users\\Ayush\\Desktop\\ef harness\\Mi Proyecto ñ";
    const devTarget = { source: "sibling-dev", command: "D:\\bun\\bun.exe", prefixArgs: ["run", "dev"], cwd: SIBLING, extraPath: "D:\\bun", folderVia: "env" };
    const dev = buildLaunchPlan({ target: devTarget, folder, env: { PATH: "C:\\Windows" } });
    expect(dev.args).toStrictEqual(["run", "dev"]);
    expect(dev.env[ENV_OPEN_FOLDER]).toBe(folder);
    expect(dev.env.PATH).toBe(`D:\\bun${path.delimiter}C:\\Windows`);
    expect(buildLaunchPlan({ target: devTarget, folder: null, env: { PATH: "x" } }).env[ENV_OPEN_FOLDER]).toBe(undefined);
  });
  it("keeps the --project argument for a custom dev command (it does not read the variable)", () => {
    const custom = { source: "sibling-dev", command: "C:\\run.exe", prefixArgs: ["--flag"], cwd: SIBLING, extraPath: null };
    const plan = buildLaunchPlan({ target: custom, folder: "C:\\a b", env: { PATH: "x" } });
    expect(plan.args).toStrictEqual(["--flag", "--project", "C:\\a b"]);
    expect(plan.env).toBe(undefined);
  });
  it("passes no arguments when no folder is given", () => {
    const plan = buildLaunchPlan({ target, folder: null });
    expect(plan.args).toStrictEqual([]);
  });
  it("passes the folder as one --project argv element so spaces survive", () => {
    const folder = path.resolve("C:\\Users\\Ayush\\Desktop\\ef harness\\my app");
    const plan = buildLaunchPlan({ target, folder });
    expect(plan.args).toStrictEqual(["--project", folder]);
    expect(plan.args[1].includes(" ")).toBe(true);
  });
  it("puts dev-command prefix args before the folder args", () => {
    const plan = buildLaunchPlan({
      target: { source: "sibling-dev", command: "bun", prefixArgs: ["run", "dev"], cwd: SIBLING },
      folder: "D:\\p",
    });
    expect(plan.args).toStrictEqual(["run", "dev", "--project", "D:\\p"]);
  });
});

describe("launchDetached", () => {
  it("spawns detached with an argv array (no shell) and unrefs the child", async () => {
    const { spawnImpl, calls } = fakeSpawn("spawn");
    const res = await launchDetached({ command: "C:\\x y\\EF Harness.exe", args: ["--project", "C:\\a b"], cwd: "C:\\x y" }, { spawnImpl });
    expect(res.pid).toBe(4242);
    expect(calls[0].options.detached).toBe(true);
    expect(calls[0].options.shell).toBe(false);
    expect(calls[0].options.stdio).toBe("ignore");
  });
  it("passes the plan env to the child only when the plan carries one", async () => {
    const { spawnImpl, calls } = fakeSpawn("spawn");
    await launchDetached({ command: "bun.exe", args: ["run", "dev"], cwd: ".", env: { PATH: "D:\\bun" } }, { spawnImpl });
    expect(calls[0].options.env).toStrictEqual({ PATH: "D:\\bun" });
    const { spawnImpl: plain, calls: plainCalls } = fakeSpawn("spawn");
    await launchDetached({ command: "x.exe", args: [], cwd: "." }, { spawnImpl: plain });
    expect("env" in plainCalls[0].options).toBe(false);
  });
  it("rejects with SPAWN_FAILED when the OS cannot start the program", async () => {
    const { spawnImpl } = fakeSpawn("error");
    await expect(launchDetached({ command: "missing.exe", args: [], cwd: "." }, { spawnImpl })).rejects.toSatisfy(
      (e) => e.code === "SPAWN_FAILED" && e.exitCode === EXIT.SPAWN_FAILED,
    );
  });
});

describe("launch log and early-death watch", () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-launch-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const logFile = () => path.join(dir, "logs", LAUNCH_LOG_NAME);

  /**
   * A child that appends `output` to the log, then optionally exits with `exitCode`. It writes by path: the launcher
   * closes its copy of the log handle once spawn returns, and a real child keeps its own.
   */
  function scriptedSpawn({ output = "", exitCode = null, exitAfterMs = 10, log = logFile() }) {
    const calls = [];
    const spawnImpl = (command, args, options) => {
      calls.push({ command, args, options });
      const child = new EventEmitter();
      child.pid = 777;
      child.unref = () => {
        child.unrefCalled = true;
      };
      queueMicrotask(() => {
        child.emit("spawn");
        // A test that stops watching first must not leave this timer behind it.
        setTimeout(() => {
          // The test may be over and its folder gone by now.
          if (output !== "" && fs.existsSync(path.dirname(log))) fs.appendFileSync(log, output);
          if (exitCode !== null) child.emit("exit", exitCode);
        }, exitAfterMs).unref?.();
      });
      return child;
    };
    return { spawnImpl, calls };
  }

  const plan = { command: "bun.exe", args: ["run", "dev"], cwd: "." };

  it("sends the child's output to the log file instead of ignoring it, and resolves ready at the dev server's line", async () => {
    const { spawnImpl, calls } = scriptedSpawn({ output: "vite ready\nstarting electron app...\n" });
    const res = await launchDetached(plan, { spawnImpl, logFile: logFile(), watchMs: 2_000 });
    expect(res).toMatchObject({ pid: 777, status: "ready" });
    expect(calls[0].options.stdio[0]).toBe("ignore");
    expect(typeof calls[0].options.stdio[1]).toBe("number");
    expect(fs.readFileSync(logFile(), "utf8")).toMatch(/starting electron app/);
  });

  it("rejects with the exit code and the log tail when the dev run exits non-zero before the window", async () => {
    const { spawnImpl } = scriptedSpawn({ output: "bun: starting\nAn entry point is required in the electron vite main config\n", exitCode: 1 });
    const err = await launchDetached(plan, { spawnImpl, logFile: logFile(), watchMs: 2_000, killTree: () => {} }).catch((e) => e);
    expect(err).toBeInstanceOf(EfLaunchError);
    expect(err.code).toBe("LAUNCH_FAILED");
    expect(err.exitCode).toBe(EXIT.SPAWN_FAILED);
    expect(err.message).toMatch(/exited with code 1 before its window opened/);
    expect(err.message).toMatch(/An entry point is required/);
    expect(err.message).toContain(logFile());
  });

  it("stops the launch and reports when it prints an error before the window is announced", async () => {
    const killed = [];
    const { spawnImpl } = scriptedSpawn({ output: "error during start dev server and electron app\n" });
    const err = await launchDetached(plan, { spawnImpl, logFile: logFile(), watchMs: 2_000, killTree: (pid) => killed.push(pid) }).catch((e) => e);
    expect(err.code).toBe("LAUNCH_FAILED");
    expect(err.message).toMatch(/reported an error/);
    expect(killed).toStrictEqual([777]);
  });

  it("ignores Chromium ERROR lines printed after the window is announced", async () => {
    const { spawnImpl } = scriptedSpawn({ output: "starting electron app...\n[1:2:ERROR:gpu_process_host.cc] GPU process\n" });
    const res = await launchDetached(plan, { spawnImpl, logFile: logFile(), watchMs: 2_000, killTree: () => {} });
    expect(res.status).toBe("ready");
  });

  it("reports exited (not an error) when the run exits 0, as a second instance does after handing over its folder", async () => {
    const { spawnImpl } = scriptedSpawn({ output: "EF Harness Dev is already running\n", exitCode: 0 });
    const res = await launchDetached(plan, { spawnImpl, logFile: logFile(), watchMs: 2_000 });
    expect(res.status).toBe("exited");
  });

  it("reports running, not an error, when neither the window line nor a death comes within the watch", async () => {
    const { spawnImpl } = scriptedSpawn({ output: "install-electron ok\n", exitAfterMs: 60_000 });
    const res = await launchDetached(plan, { spawnImpl, logFile: logFile(), watchMs: 300 });
    expect(res.status).toBe("running");
  });

  onWindows("main fails with SPAWN_FAILED, prints the log tail, and writes the dev run's output to <profile>/logs/ef-launch.log", async () => {
    const profile = path.join(dir, "profile");
    const log = path.join(profile, "logs", LAUNCH_LOG_NAME);
    const bun = "C:\\Tools\\bun\\bun.exe";
    const sibling = path.join(path.resolve(WIN_REPO, "..", "ef-harness-app"), "packages", "desktop", "package.json");
    const { spawnImpl, calls } = scriptedSpawn({ output: "An entry point is required in the electron vite main config\n", exitCode: 1, log });
    const errs = [];
    // The profile is named with --profile: a profile inherited from the shell is refused without it (plan 24, item 2).
    const code = await main(["--profile", profile, "C:\\Mi Proyecto"], {
      platform: "win32",
      cwd: WIN_REPO,
      repoRoot: WIN_REPO,
      selfDir: path.join(WIN_REPO, "scripts", "bin"),
      env: { PATH: path.dirname(bun), EF_HARNESS_PROFILE: profile, EF_HARNESS_NO_PREBUILT: "1", EF_ALLOW_STALE: "1" },
      stat: fakeFs({ files: [sibling, bun], dirs: ["C:\\Mi Proyecto"] }),
      spawnImpl,
      // The fixture repository is not on disk: no real build and no look for a running window.
      rebuildPlugin: () => true,
      isRunning: () => false,
      launchWatchMs: 2_000,
      out: () => {},
      err: (s) => errs.push(s),
    });
    expect(code).toBe(EXIT.SPAWN_FAILED);
    expect(calls, errs.join("\n")).toHaveLength(1);
    expect(calls[0].args).toStrictEqual(["run", "dev"]);
    expect(calls[0].options.env[ENV_OPEN_FOLDER]).toBe("C:\\Mi Proyecto");
    expect(errs[0]).toMatch(/exited with code 1/);
    expect(errs[0]).toMatch(/An entry point is required/);
    expect(fs.readFileSync(log, "utf8")).toMatch(/An entry point is required/);
  });

  it("does not watch when no log file is given (the installed app keeps the quick detached start)", async () => {
    const { spawnImpl, calls } = scriptedSpawn({ exitCode: 1 });
    const res = await launchDetached({ command: "EF Harness.exe", args: [], cwd: "." }, { spawnImpl, watchMs: 2_000 });
    expect(res).toMatchObject({ pid: 777, status: "started" });
    expect(calls[0].options.stdio).toBe("ignore");
  });
});

describe("killProcessTree", () => {
  it("runs taskkill on the one pid with /T /F on Windows", () => {
    const calls = [];
    killProcessTree(4321, { platform: "win32", execFile: (...args) => calls.push(args) });
    expect(calls).toStrictEqual([["taskkill", ["/PID", "4321", "/T", "/F"], { stdio: "ignore", windowsHide: true }]]);
  });
  it("ignores a pid that is not a positive integer", () => {
    const calls = [];
    killProcessTree(0, { platform: "win32", execFile: (...args) => calls.push(args) });
    killProcessTree(Number.NaN, { platform: "win32", execFile: (...args) => calls.push(args) });
    expect(calls).toStrictEqual([]);
  });
});

describe("cliBuildTimeoutMs", () => {
  it("defaults to 180 s and accepts only a positive whole number of milliseconds", () => {
    expect(cliBuildTimeoutMs({})).toBe(180_000);
    expect(cliBuildTimeoutMs({ EF_HARNESS_CLI_BUILD_TIMEOUT_MS: "250" })).toBe(250);
    for (const bad of ["0", "-5", "abc", "1.5", "  "]) {
      expect(cliBuildTimeoutMs({ EF_HARNESS_CLI_BUILD_TIMEOUT_MS: bad })).toBe(180_000);
    }
  });
});

describe("main", () => {
  const repoRoot = WIN_REPO;
  const base = { platform: "win32", cwd: WIN_REPO, repoRoot, selfDir: path.join(repoRoot, "scripts", "bin") };

  it("opens the app with no folder argument (app default) and returns 0", async () => {
    const { spawnImpl, calls } = fakeSpawn();
    const lines = [];
    const code = await main([], {
      ...base,
      env: { LOCALAPPDATA: WIN_LOCAL },
      stat: fakeFs({ files: [INSTALLED_EXE] }),
      spawnImpl,
      out: (s) => lines.push(s),
      err: () => {},
    });
    expect(code).toBe(EXIT.OK);
    expect(calls[0].args).toStrictEqual([]);
    expect(lines[0]).toMatch(/started \(installed\)/);
  });

  onWindows("opens the given folder and passes it as an absolute --project argument", async () => {
    const folder = path.resolve(WIN_REPO, "..", "Mi Proyecto");
    const { spawnImpl, calls } = fakeSpawn();
    const code = await main(["..\\Mi Proyecto"], {
      ...base,
      env: { EF_HARNESS_APP: INSTALLED_EXE },
      stat: fakeFs({ files: [INSTALLED_EXE], dirs: [folder] }),
      spawnImpl,
      out: () => {},
      err: () => {},
    });
    expect(code).toBe(EXIT.OK);
    expect(calls[0].args).toStrictEqual(["--project", folder]);
  });

  it("returns USAGE (2) and does not spawn when the folder is missing", async () => {
    const { spawnImpl, calls } = fakeSpawn();
    const errs = [];
    const code = await main(["does-not-exist"], {
      ...base,
      env: { EF_HARNESS_APP: INSTALLED_EXE },
      stat: fakeFs({ files: [INSTALLED_EXE] }),
      spawnImpl,
      out: () => {},
      err: (s) => errs.push(s),
    });
    expect(code).toBe(EXIT.USAGE);
    expect(calls.length).toBe(0);
    expect(errs[0]).toMatch(/folder does not exist/);
  });

  it("returns NOT_FOUND (3) with an actionable message when no app is found", async () => {
    const { spawnImpl, calls } = fakeSpawn();
    const errs = [];
    const code = await main([], {
      ...base,
      env: {},
      stat: fakeFs(),
      spawnImpl,
      out: () => {},
      err: (s) => errs.push(s),
    });
    expect(code).toBe(EXIT.NOT_FOUND);
    expect(calls.length).toBe(0);
    expect(errs[0]).toMatch(/no EF Harness app found/);
    expect(errs[0]).toMatch(/EF_HARNESS_APP/);
  });

  it("returns 0 for --help without touching the filesystem or spawning", async () => {
    const { spawnImpl, calls } = fakeSpawn();
    const out = [];
    const code = await main(["--help"], { ...base, env: {}, stat: fakeFs(), spawnImpl, out: (s) => out.push(s), err: () => {} });
    expect(code).toBe(EXIT.OK);
    expect(calls.length).toBe(0);
    expect(out[0]).toMatch(/Usage: ef \[dir\]/);
  });

  onWindows("returns SPAWN_FAILED (1) when the app exists but cannot start", async () => {
    const { spawnImpl } = fakeSpawn("error");
    const errs = [];
    const code = await main([], {
      ...base,
      env: { EF_HARNESS_APP: INSTALLED_EXE },
      stat: fakeFs({ files: [INSTALLED_EXE] }),
      spawnImpl,
      out: () => {},
      err: (s) => errs.push(s),
    });
    expect(code).toBe(EXIT.SPAWN_FAILED);
    expect(errs[0]).toMatch(/could not start/);
  });
});

describe("temp-dir folder resolution (real filesystem, no launches)", () => {
  it("accepts a real folder whose path contains spaces and unicode, and rejects a real file", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef launcher ñ "));
    try {
      const dir = path.join(root, "Mi Proyecto");
      fs.mkdirSync(dir);
      const file = path.join(root, "readme.txt");
      fs.writeFileSync(file, "x");
      expect(resolveFolder(dir, { cwd: root })).toBe(dir);
      expect(thrownBy(() => resolveFolder("readme.txt", { cwd: root }))).toSatisfy((e) => e.code === "NOT_A_DIRECTORY");
      expect(thrownBy(() => resolveFolder("nope dir", { cwd: root }))).toSatisfy((e) => e.code === "DIR_NOT_FOUND");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

/** Runs fn and returns what it threw. Fails the test when nothing is thrown. */
function thrownBy(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the function to throw");
}
