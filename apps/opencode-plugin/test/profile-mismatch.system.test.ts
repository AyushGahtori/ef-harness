// covers: AREA-PLUGIN — a pipe that answers for another profile is refused: the client does not use that daemon and says the one fix
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { EfPluginConfig } from "../src/server/config.js";
import { HarnessdClient } from "../src/server/harnessd/client.js";
import { ProfileMismatchError } from "../src/server/harnessd/profile-check.js";

const DAEMON_ENTRY = fileURLToPath(new URL("../../daemon/dist/bootstrap/harnessd-main.js", import.meta.url));
const children: ChildProcess[] = [];
const dirs: string[] = [];

afterEach(async () => {
  const exits: Promise<unknown>[] = [];
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      exits.push(new Promise((resolve) => child.once("exit", resolve)));
      child.kill();
    }
  }
  await Promise.all(exits);
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

async function waitFor(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return check();
}

function configFor(pipePath: string, profileDir: string, tokenDir: string): EfPluginConfig {
  return {
    pipePath,
    profileDir,
    tokenPath: path.join(tokenDir, "session.token"),
    autoLaunch: false,
    nodePath: process.execPath,
    daemonEntry: undefined,
    daemonVersion: undefined,
    launchTimeoutMs: 8_000,
    bootTimeoutMs: 1_000,
    turnTimeoutMs: 5_000,
    logFile: undefined,
  };
}

describe("a pipe that serves another profile is refused", () => {
  it("connect refuses a daemon of another profile with the one fix; the same profile connects", async () => {
    if (!fs.existsSync(DAEMON_ENTRY)) return; // built by `tsc -b apps/daemon`
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-profile-mismatch-"));
    dirs.push(root);
    const served = path.join(root, "served-profile");
    const other = path.join(root, "other-profile");
    fs.mkdirSync(served, { recursive: true });
    fs.mkdirSync(other, { recursive: true });
    const pipe =
      process.platform === "win32"
        ? `\\\\.\\pipe\\efharness-mismatch-${String(process.pid)}-${String(Date.now())}`
        : path.join(root, "harnessd.sock");
    const child = spawn(process.execPath, [DAEMON_ENTRY], {
      env: {
        ...process.env,
        EF_HARNESS_PROFILE: served,
        EF_HARNESS_PIPE: pipe,
        EF_HARNESS_PROBE_ON_STARTUP: "0",
        EF_HARNESS_INITIAL_IDLE_MS: "600000",
        EF_HARNESS_DAEMON_VERSION: "0.0.0+mismatch",
      },
      stdio: "ignore",
      windowsHide: true,
    });
    children.push(child);
    expect(await waitFor(() => fs.existsSync(path.join(served, "harnessd.ready.json")), 120_000)).toBe(true);

    // The plugin expects `other`, but the pipe belongs to `served`. Its token is the served profile's, as a real pipe would be.
    const mismatched = new HarnessdClient(configFor(pipe, other, served), () => undefined);
    const refusal = await mismatched.connect().then(
      () => null,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(ProfileMismatchError);
    expect((refusal as Error).message).toMatch(/EF backend on this pipe uses another profile \(.*served-profile\)\. Run `ef stop`, then `ef`\./);
    await mismatched.close();

    const matching = new HarnessdClient(configFor(pipe, served, served), () => undefined);
    await expect(matching.connect()).resolves.toBeUndefined();
    await matching.close();
  }, 180_000);
});
