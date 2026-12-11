// covers: AREA-TOOLING — the launcher, the daemon and the plugin derive the same pipe for the same profile (one shared rule), and a pipe that serves another profile is refused
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultPipePath as daemonPipePath, defaultProfileDir as daemonProfileDir } from "../../apps/daemon/src/bootstrap/paths.ts";
import { defaultPipePath as pluginPipePath, defaultProfileDir as pluginProfileDir } from "../../apps/opencode-plugin/src/server/config.ts";
import { pipeLeafForProfile, servedOtherProfile, profileMismatchMessage } from "../../packages/ipc/src/transport/pipe-name.mjs";
import { devRuntime, startHarnessd } from "./ef.mjs";

const WIN = process.platform === "win32";
const LOCAL = path.join(os.tmpdir(), "ef-parity-local");
const USER = os.userInfo().username;
const homedir = os.homedir();

describe("one pipe name per profile, in the launcher, the daemon and the plugin", () => {
  const profiles = [
    ["the dev profile", path.join(LOCAL, "EFHarness-dev")],
    ["the installed profile", path.join(LOCAL, "EFHarness")],
    ["a custom profile", path.join(LOCAL, "scratch", "Profile-One")],
  ];
  for (const [label, profile] of profiles) {
    it.runIf(WIN)(`${label}: launcher, daemon and plugin name the same pipe when EF_HARNESS_PROFILE is set and EF_HARNESS_PIPE is unset`, () => {
      const env = { LOCALAPPDATA: LOCAL, EF_HARNESS_PROFILE: profile };
      const launcher = devRuntime({ env, platform: "win32", username: USER, homedir }).pipePath;
      const daemon = daemonPipePath(env, "win32");
      const plugin = pluginPipePath(profile, env);
      expect(daemon).toBe(launcher);
      expect(plugin).toBe(launcher);
      expect(launcher).toBe(`\\\\.\\pipe\\${pipeLeafForProfile({ profileDir: profile, userName: USER, localAppData: LOCAL })}`);
    });
  }

  it.runIf(WIN)("the dev profile keeps the name the owner's setup uses today: efharness-dev-<user>, with no hash", () => {
    const pipe = devRuntime({ env: { LOCALAPPDATA: LOCAL }, platform: "win32", username: USER, homedir }).pipePath;
    expect(pipe).toBe(`\\\\.\\pipe\\efharness-dev-${USER.replace(/[^A-Za-z0-9._-]/g, "_")}`);
  });

  it.runIf(WIN)("with nothing set, the daemon and the plugin agree on the installed profile's pipe: efharness-<user>", () => {
    const env = { LOCALAPPDATA: LOCAL };
    expect(daemonProfileDir(env)).toBe(pluginProfileDir(env));
    expect(daemonPipePath(env, "win32")).toBe(pluginPipePath(pluginProfileDir(env), env));
    expect(daemonPipePath(env, "win32")).toBe(`\\\\.\\pipe\\efharness-${USER.replace(/[^A-Za-z0-9._-]/g, "_")}`);
  });

  it.runIf(WIN)("an explicit EF_HARNESS_PIPE wins in all three", () => {
    const env = { LOCALAPPDATA: LOCAL, EF_HARNESS_PROFILE: path.join(LOCAL, "x"), EF_HARNESS_PIPE: "\\\\.\\pipe\\explicit-one" };
    expect(devRuntime({ env, platform: "win32", username: USER, homedir }).pipePath).toBe("\\\\.\\pipe\\explicit-one");
    expect(daemonPipePath(env, "win32")).toBe("\\\\.\\pipe\\explicit-one");
    expect(pluginPipePath(path.join(LOCAL, "x"), env)).toBe("\\\\.\\pipe\\explicit-one");
  });

  it("two different profiles never share a pipe name", () => {
    const a = pipeLeafForProfile({ profileDir: path.join(LOCAL, "a"), userName: USER, localAppData: LOCAL });
    const b = pipeLeafForProfile({ profileDir: path.join(LOCAL, "b"), userName: USER, localAppData: LOCAL });
    expect(a).not.toBe(b);
    expect(a).toMatch(/^efharness-dev-.+-[0-9a-f]{8}$/);
  });
});

describe("a pipe that serves another profile is refused", () => {
  it("servedOtherProfile names the other profile, and is null for the same profile or a daemon that reports none", () => {
    expect(servedOtherProfile(path.join(LOCAL, "A"), path.join(LOCAL, "A"))).toBeNull();
    expect(servedOtherProfile(undefined, path.join(LOCAL, "A"))).toBeNull();
    expect(servedOtherProfile(path.join(LOCAL, "B"), path.join(LOCAL, "A"))).toBe(path.resolve(path.join(LOCAL, "B")));
  });

  it("the message is the one line with the one fix", () => {
    expect(profileMismatchMessage("C:\\p")).toBe("EF backend on this pipe uses another profile (C:\\p). Run `ef stop`, then `ef`.");
  });

  it("startHarnessd does not reuse or spawn when the pipe answers for another profile", async () => {
    const profile = path.join(LOCAL, "expected");
    const spawned = [];
    const entry = path.join(LOCAL, "harnessd-main.js");
    const result = await startHarnessd({
      env: { LOCALAPPDATA: LOCAL, EF_HARNESS_PROFILE: profile, EF_HARNESS_DAEMON_ENTRY: entry },
      repoRoot: LOCAL,
      runtime: devRuntime({ env: { LOCALAPPDATA: LOCAL, EF_HARNESS_PROFILE: profile }, platform: "win32", username: USER, homedir }),
      probePipe: async () => true,
      hello: async () => ({ pid: 4242, daemonVersion: "0.0.0+other", profile: path.join(LOCAL, "served") }),
      stat: () => ({ isFile: () => true, mtimeMs: 1, size: 1 }),
      spawnImpl: (...args) => {
        spawned.push(args);
        return { pid: 1, on() {}, unref() {} };
      },
      retire: async () => {
        throw new Error("retire must not run for another profile");
      },
      alive: () => false,
    });
    expect(spawned).toHaveLength(0);
    expect(result.status).toBe("other-profile");
    expect(result.fatal).toMatch(/uses another profile \(.*served\)\. Run `ef stop`, then `ef`\./);
  });
});
