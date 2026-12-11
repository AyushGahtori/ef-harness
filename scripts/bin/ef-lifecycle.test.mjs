// covers: AREA-TOOLING — ef lifecycle: --profile, the refusal of an inherited profile, ef stop only for a verified pid, and ef doctor's integrity check (plan 24, items 1-2)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  EXIT,
  EfLaunchError,
  isHarnessdCommandLine,
  lifecycleReport,
  main,
  profileEnvRefusal,
  stopDaemon,
  takeProfileFlag,
  withProfileFlag,
} from "./ef.mjs";

const dirs = [];
function tempProfile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-lifecycle-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("--profile", () => {
  it("takes the folder from both forms and leaves the other arguments alone", () => {
    expect(takeProfileFlag(["--profile", "C:\\p", "proj"])).toEqual({ profile: "C:\\p", rest: ["proj"] });
    expect(takeProfileFlag(["--profile=C:\\p"])).toEqual({ profile: "C:\\p", rest: [] });
    expect(takeProfileFlag(["proj"])).toEqual({ profile: null, rest: ["proj"] });
  });

  it("refuses --profile with no folder", () => {
    expect(() => takeProfileFlag(["--profile"])).toThrow(EfLaunchError);
    expect(() => takeProfileFlag(["--profile", "--timing"])).toThrow(EfLaunchError);
  });
});

describe("an inherited profile is refused without --profile", () => {
  it("refuses EF_HARNESS_PROFILE from the shell and prints the one-line fix", () => {
    const message = profileEnvRefusal({ env: { EF_HARNESS_PROFILE: "D:\\other" }, profileFlag: null });
    expect(message).toMatch(/EF_HARNESS_PROFILE is set/);
    expect(message).toMatch(/ef --profile "D:\\other"/);
  });

  it("refuses EF_HARNESS_PIPE alone too", () => {
    expect(profileEnvRefusal({ env: { EF_HARNESS_PIPE: "\\\\.\\pipe\\x" }, profileFlag: null })).toMatch(/EF_HARNESS_PIPE is set/);
  });

  it("allows the start with --profile, and with nothing inherited", () => {
    expect(profileEnvRefusal({ env: { EF_HARNESS_PROFILE: "D:\\other" }, profileFlag: "D:\\other" })).toBeNull();
    expect(profileEnvRefusal({ env: {}, profileFlag: null })).toBeNull();
  });

  it("--profile sets the profile and drops an inherited pipe, so the pipe follows the profile", () => {
    const next = withProfileFlag({ EF_HARNESS_PIPE: "\\\\.\\pipe\\old", PATH: "p" }, "D:\\new");
    expect(next).toEqual({ EF_HARNESS_PROFILE: "D:\\new", PATH: "p" });
  });

  it("main refuses before it resolves any folder or starts anything", async () => {
    const errs = [];
    const code = await main(["."], { env: { EF_HARNESS_PROFILE: "D:\\other" }, err: (s) => errs.push(s), out: () => {} });
    expect(code).toBe(EXIT.USAGE);
    expect(errs.join("\n")).toMatch(/--profile/);
  });
});

describe("ef stop", () => {
  /** A daemon whose pid is alive until `terminate` or the park has run. */
  function fakeDaemon({ exitsOnPark, commandLine, readyProfile }) {
    const state = { alive: true, parked: false, terminated: false };
    // The profile this `ef stop` runs for is always C:\p; the ready file may name a different one.
    const runtime = { profileDir: "C:\\p", pipePath: "\\\\.\\pipe\\test" };
    const deps = {
      runtime,
      park: async () => {
        state.parked = true;
        if (exitsOnPark) state.alive = false;
      },
      alive: () => state.alive,
      readReady: () => ({ pid: 777, daemonVersion: "0.0.0+t", profile: readyProfile }),
      readCommandLine: () => commandLine,
      terminate: () => {
        state.terminated = true;
        state.alive = false;
      },
      sleep: async () => undefined,
      gracefulMs: 0,
      terminateMs: 0,
    };
    return { deps, state };
  }

  it("stops a daemon that exits after the park, without terminating anything", async () => {
    const { deps, state } = fakeDaemon({ exitsOnPark: true, commandLine: "node harnessd-main.js", readyProfile: "C:\\p" });
    const result = await stopDaemon(deps);
    expect(result).toMatchObject({ stopped: true, how: "graceful" });
    expect(state.terminated).toBe(false);
  });

  it("terminates the pid only when its command line names harnessd-main.js and the ready file names this profile", async () => {
    const { deps, state } = fakeDaemon({ exitsOnPark: false, commandLine: "node C:\\app\\harnessd-main.js", readyProfile: "C:\\p" });
    const result = await stopDaemon(deps);
    expect(result).toMatchObject({ stopped: true, how: "terminated" });
    expect(state.terminated).toBe(true);
  });

  it("a shell whose command text only mentions harnessd-main.js is not a harnessd, so it is not terminated", async () => {
    expect(isHarnessdCommandLine('powershell.exe -Command "echo harnessd-main.js"')).toBe(false);
    expect(isHarnessdCommandLine('"C:\\nodejs\\node.exe" "C:\\ef\\harnessd-main.js"')).toBe(true);
    const shell = fakeDaemon({ exitsOnPark: false, commandLine: 'powershell.exe -Command "harnessd-main.js"', readyProfile: "C:\\p" });
    expect((await stopDaemon(shell.deps)).stopped).toBe(false);
    expect(shell.state.terminated).toBe(false);
  });

  it("leaves a pid running whose command line is not harnessd, or whose ready file names another profile", async () => {
    const notHarnessd = fakeDaemon({ exitsOnPark: false, commandLine: "notepad.exe", readyProfile: "C:\\p" });
    expect((await stopDaemon(notHarnessd.deps)).stopped).toBe(false);
    expect(notHarnessd.state.terminated).toBe(false);

    const otherProfile = fakeDaemon({ exitsOnPark: false, commandLine: "node harnessd-main.js", readyProfile: "D:\\elsewhere" });
    expect((await stopDaemon(otherProfile.deps)).stopped).toBe(false);
    expect(otherProfile.state.terminated).toBe(false);
  });
});

describe("ef doctor and status", () => {
  it("reports a corrupt global.db as FAIL, and a clean profile as ok", async () => {
    const profile = tempProfile();
    const runtime = { profileDir: profile, pipePath: "\\\\.\\pipe\\test" };
    const probe = async () => false;
    const clean = await lifecycleReport("doctor", runtime, { probe });
    expect(clean.ok).toBe(true);

    fs.writeFileSync(path.join(profile, "global.db"), Buffer.alloc(4096, 7));
    const broken = await lifecycleReport("doctor", runtime, { probe });
    expect(broken.ok).toBe(false);
    expect(broken.lines.join("\n")).toMatch(/FAIL global\.db integrity/);
  });

  it("status lists the profile, pipe and whether the pipe answers, and never fails", async () => {
    const profile = tempProfile();
    const runtime = { profileDir: profile, pipePath: "\\\\.\\pipe\\test" };
    const report = await lifecycleReport("status", runtime, { probe: async () => true });
    expect(report.ok).toBe(true);
    expect(report.lines.join("\n")).toMatch(/pipe answering: yes/);
  });
});
