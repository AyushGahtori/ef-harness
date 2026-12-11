// covers: AREA-DAEMON — a pre-started harnessd waits initialIdleMs (default 5 min) for its first window before the idle shutdown; after a window has connected, the normal idleMs applies
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHarnessDaemon, type HarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { optionsFromEnv } from "../../src/bootstrap/harnessd-main.js";
import { repoRoot } from "@ef-harness/test-kit";

const started: HarnessDaemon[] = [];
const profiles: string[] = [];

afterEach(async () => {
  for (const daemon of started.splice(0)) await daemon.shutdown("test-cleanup").catch(() => undefined);
  for (const dir of profiles.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function bootIdleDaemon(options: { idleMs: number; initialIdleMs?: number }) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-idle-grace-"));
  profiles.push(profile);
  const exits: number[] = [];
  const daemon = createHarnessDaemon({
    profileDir: profile,
    pipePath: `\\\\.\\pipe\\efharness-idle-grace-${process.pid}-${Math.random().toString(16).slice(2)}`,
    daemonVersion: "idle-grace",
    simTask: false,
    simStepMs: 0,
    handshakeMs: 2_000,
    diffNote: "idle grace",
    largeDiffBytes: 0,
    probeOnStartup: false,
    sandboxProbe: async () => ({}),
    exitProcess: (code) => exits.push(code),
    ...options,
  });
  started.push(daemon);
  return { daemon, exits };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until the shutdown has run and exited, or fails after the bound. Shutdown itself takes a moment. */
async function untilExit(exits: number[], bound = 8_000): Promise<void> {
  const deadline = Date.now() + bound;
  while (exits.length === 0 && Date.now() < deadline) await sleep(50);
}

describe("idle shutdown before the first window", () => {
  it("waits initialIdleMs, not idleMs, when no window has connected", async () => {
    const { daemon, exits } = bootIdleDaemon({ idleMs: 150, initialIdleMs: 1_500 });
    await daemon.start();
    await sleep(700);
    // Past idleMs but inside the initial grace: the daemon is still up.
    expect(exits).toEqual([]);
    await untilExit(exits);
    expect(exits).toEqual([0]);
  });

  it("keeps the old behaviour when initialIdleMs is not set: idle shutdown after idleMs", async () => {
    const { daemon, exits } = bootIdleDaemon({ idleMs: 150 });
    await daemon.start();
    await untilExit(exits);
    expect(exits).toEqual([0]);
  });

  it("reads EF_HARNESS_INITIAL_IDLE_MS with a 5 minute default", () => {
    const base = { EF_HARNESS_PROFILE: path.join(os.tmpdir(), "ef-idle-env") };
    expect(optionsFromEnv(base).initialIdleMs).toBe(300_000);
    expect(optionsFromEnv({ ...base, EF_HARNESS_INITIAL_IDLE_MS: "90000" }).initialIdleMs).toBe(90_000);
    expect(optionsFromEnv({ ...base, EF_HARNESS_IDLE_MS: "2000" }).idleMs).toBe(2_000);
  });
});
