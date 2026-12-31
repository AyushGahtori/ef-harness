/**
 * SLO 6 cold start, measured on what ships: the daemon bundle, from starting the process until it has answered
 * session.hello. Warm means the compiled code is kept from a start before, as in every start after the first one.
 * slo-startup-ipc measures the pipe server of packages/ipc, which the shipped backend does not use.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RpcChannel, tempDir, uniquePipe } from "@ef-harness/test-kit";

const daemon = fileURLToPath(new URL("../..", import.meta.url));
const BUNDLE = path.join(daemon, "dist-bundle", "harnessd.mjs");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Starts the bundle once. Returns the time until hello was answered; `stayMs` lets it go on before it is stopped. */
async function start(profile: string, cache: string, stayMs: number): Promise<number> {
  const pipe = uniquePipe("start");
  const began = performance.now();
  const child: ChildProcess = spawn(process.execPath, [BUNDLE], {
    env: { ...process.env, EF_HARNESS_PROFILE: profile, EF_HARNESS_PIPE: pipe, NODE_COMPILE_CACHE: cache },
    stdio: "ignore",
    windowsHide: true,
  });
  try {
    let channel: RpcChannel | undefined;
    while (!channel) {
      expect(child.exitCode, "the backend ended while starting").toBeNull();
      expect(performance.now() - began).toBeLessThan(60_000);
      channel = await RpcChannel.connect(pipe).catch(() => undefined);
      if (!channel) await sleep(10);
    }
    const token = fs.readFileSync(path.join(profile, "session.token"), "utf8").trim();
    await channel.request("session.hello", { token, protocol: "1.1", client: { name: "slo", version: "0" } });
    const took = performance.now() - began;
    await sleep(stayMs);
    await channel.end();
    return took;
  } finally {
    const gone = new Promise((resolve) => child.once("exit", resolve));
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await gone;
    }
  }
}

describe("SLO 6 — start of the shipped backend bundle", () => {
  it("answers within 800 ms, warm, median of 7 starts", async () => {
    // Always made anew from the build at hand: a bundle left from before would be measured instead.
    execFileSync(process.execPath, [path.join(daemon, "scripts", "bundle-daemon.mjs"), "--skip-build"], { stdio: "ignore", windowsHide: true });
    const profile = tempDir("slo-start");
    const cache = tempDir("slo-start-cache");
    // Two starts first: one makes the profile, and both leave time for the compiled code to be written.
    await start(profile, cache, 4_000);
    await start(profile, cache, 4_000);
    const times: number[] = [];
    for (let i = 0; i < 7; i += 1) times.push(Math.round(await start(profile, cache, 0)));
    const median = [...times].sort((a, b) => a - b)[3]!;
    console.log(`shipped backend start, warm: median ${String(median)} ms of ${times.join(", ")}`);
    expect(median).toBeLessThan(800);
  }, 180_000);
});
