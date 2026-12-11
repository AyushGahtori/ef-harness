// covers: AREA-PLUGIN — a launch never hangs: a pipe held by another profile is named, a connect that never completes fails the attempt, and a failed attempt can be retried
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EfPluginConfig } from "../src/server/config.js";
import { withinMs } from "../src/server/harnessd/bounded.js";
import { verifyPipeHolder } from "../src/server/harnessd/launch.js";
import { DaemonSupervisor, classifyLaunchError } from "../src/server/harnessd/supervisor.js";
import { createFileLog, defaultLogFile } from "../src/server/log.js";
import { repoRoot } from "@ef-harness/test-kit";

const holderConfig = { pipePath: "\\\\.\\pipe\\efharness-test-a", profileDir: "C:/profile-a", tokenPath: "C:/profile-a/session.token" };
const probeOf = { daemonVersion: "0.0.0+x", pid: 4242 };
const noSleep = async (): Promise<void> => undefined;

describe("verifyPipeHolder: what holds the pipe", () => {
  it("returns the daemon that answers the first hello", async () => {
    const answer = await verifyPipeHolder(holderConfig, { probe: async () => probeOf, accepts: async () => true, sleep: noSleep, withinMs: 50 });
    expect(answer).toEqual(probeOf);
  });

  it("returns null when nothing listens, so a daemon may start", async () => {
    const answer = await verifyPipeHolder(holderConfig, { probe: async () => null, accepts: async () => false, sleep: noSleep, withinMs: 50 });
    expect(answer).toBeNull();
  });

  it("waits for a daemon that listens but is still starting", async () => {
    let calls = 0;
    const answer = await verifyPipeHolder(holderConfig, {
      probe: async () => {
        calls += 1;
        return calls >= 3 ? probeOf : null;
      },
      accepts: async () => true,
      sleep: async () => new Promise((resolve) => setTimeout(resolve, 5)),
      withinMs: 2_000,
    });
    expect(answer).toEqual(probeOf);
  });

  it("throws, naming the profile and the pipe, when a listening daemon never accepts this plugin's token", async () => {
    const run = verifyPipeHolder(holderConfig, {
      probe: async () => null,
      accepts: async () => true,
      sleep: async () => new Promise((resolve) => setTimeout(resolve, 5)),
      withinMs: 40,
    });
    await expect(run).rejects.toThrow(/did not accept this plugin's session token/);
    await expect(run).rejects.toThrow(/C:\/profile-a/);
  });

  it("treats a holder that went away while parking as a free pipe, not a foreign daemon", async () => {
    let accepting = true;
    const answer = await verifyPipeHolder(holderConfig, {
      probe: async () => null,
      accepts: async () => {
        const now = accepting;
        accepting = false;
        return now;
      },
      sleep: noSleep,
      withinMs: 1_000,
    });
    expect(answer).toBeNull();
  });

  it("is reported to the banner as a busy pipe that names the profile", () => {
    const config = { ...holderConfig, daemonEntry: "x", nodePath: "node", launchTimeoutMs: 30_000 } as unknown as EfPluginConfig;
    const failure = classifyLaunchError(new Error("a harnessd is already listening on P but did not accept this plugin's session token (T)"), config);
    expect(failure.code).toBe("port_busy");
    expect(failure.reason).toContain("C:/profile-a");
    expect(failure.reason).toContain("EF_HARNESS_PROFILE");
  });
});

describe("withinMs", () => {
  it("passes a value that arrives in time and a rejection that arrives in time", async () => {
    await expect(withinMs(Promise.resolve(7), 50, "late")).resolves.toBe(7);
    await expect(withinMs(Promise.reject(new Error("boom")), 50, "late")).rejects.toThrow("boom");
  });

  it("rejects with the message when the promise never settles", async () => {
    await expect(withinMs(new Promise<never>(() => undefined), 20, "did not become ready: no connection")).rejects.toThrow("did not become ready: no connection");
  });
});

let pipeSeq = 0;
const supervisorConfig = (): EfPluginConfig => {
  pipeSeq += 1;
  return {
    pipePath: `\\\\.\\pipe\\efharness-reliability-${String(pipeSeq)}`,
    profileDir: "C:/tmp/ef-profile",
    tokenPath: "C:/tmp/ef-profile/session.token",
    autoLaunch: true,
    nodePath: "node",
    daemonEntry: "C:/tmp/harnessd-main.js",
    daemonVersion: "0.0.0+test",
    launchTimeoutMs: 30_000,
    turnTimeoutMs: 1_000,
    logFile: undefined,
  };
};

describe("DaemonSupervisor with a launch that never settles", () => {
  it("fails the attempt as a timeout instead of staying 'starting' for ever, and a retry runs a new launch", async () => {
    const config = supervisorConfig();
    let launches = 0;
    const supervisor = new DaemonSupervisor({
      resolve: () => config,
      isConnected: () => true,
      launch: () => {
        launches += 1;
        return launches === 1 ? new Promise<void>(() => undefined) : Promise.resolve();
      },
      log: () => undefined,
      attemptTimeoutMs: 30,
      maxAutoAttempts: 1,
    });
    await expect(supervisor.ensureReady()).rejects.toThrow(/did not answer within 30 s/);
    expect(supervisor.snapshot.state).toBe("failed");
    expect(supervisor.snapshot.code).toBe("timeout");
    // The hung attempt no longer blocks: the banner's Retry starts a second launch, which succeeds.
    const after = await supervisor.retry();
    expect(launches).toBe(2);
    expect(after.state).toBe("ready");
  });
});

describe("the plugin log", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("defaults to <profile>/logs/plugin.jsonl, creates its folder, and writes one JSON line per event", () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plugin-log-"));
    dirs.push(profile);
    const file = defaultLogFile(profile);
    expect(file).toBe(path.join(profile, "logs", "plugin.jsonl"));
    const log = createFileLog(file);
    log("supervisor.attempt", { attempt: 1 });
    log("supervisor.ready", { attempt: 1 });
    const rows = fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { kind: string; t: number });
    expect(rows.map((row) => row.kind)).toEqual(["supervisor.attempt", "supervisor.ready"]);
    expect(typeof rows[0]?.t).toBe("number");
  });

  it("rotates a log past 2 MB to plugin.jsonl.1 once, when the first line of a process is written", () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plugin-log-"));
    dirs.push(profile);
    const file = defaultLogFile(profile);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "x".repeat(2 * 1024 * 1024 + 10));
    createFileLog(file)("setup.done");
    expect(fs.existsSync(`${file}.1`)).toBe(true);
    expect(fs.readFileSync(file, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("never throws when the folder cannot be created", () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plugin-log-"));
    dirs.push(profile);
    const blocker = path.join(profile, "logs");
    fs.writeFileSync(blocker, "a file where the folder should be");
    expect(() => createFileLog(path.join(blocker, "plugin.jsonl"))("x")).not.toThrow();
  });
});
