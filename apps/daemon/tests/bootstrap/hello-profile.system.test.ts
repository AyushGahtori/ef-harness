// covers: AREA-RPC — harnessd's session.hello reply and harnessd.ready.json name the profile it serves, absolute and normalized, so a client can refuse another profile's pipe
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { NamedPipeClient } from "@ef-harness/ipc";

const ENTRY = fileURLToPath(new URL("../../dist/bootstrap/harnessd-main.js", import.meta.url));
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

describe("the daemon names the profile it serves", () => {
  it("session.hello and harnessd.ready.json report the resolved profile, even when the env path has a trailing separator", async () => {
    if (!fs.existsSync(ENTRY)) return; // the built daemon comes from `tsc -b apps/daemon`
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-hello-profile-"));
    dirs.push(root);
    const profile = path.join(root, "profile");
    fs.mkdirSync(profile, { recursive: true });
    const pipe =
      process.platform === "win32"
        ? `\\\\.\\pipe\\efharness-hello-${String(process.pid)}-${String(Date.now())}`
        : path.join(root, "harnessd.sock");
    const env = {
      ...process.env,
      // A trailing separator: the daemon must still report the normalized folder.
      EF_HARNESS_PROFILE: `${profile}${path.sep}`,
      EF_HARNESS_PIPE: pipe,
      EF_HARNESS_PROBE_ON_STARTUP: "0",
      EF_HARNESS_INITIAL_IDLE_MS: "600000",
      EF_HARNESS_DAEMON_VERSION: "0.0.0+hello-profile",
    };
    const child = spawn(process.execPath, [ENTRY], { env, stdio: "ignore", windowsHide: true });
    children.push(child);
    const readyFile = path.join(profile, "harnessd.ready.json");
    expect(await waitFor(() => fs.existsSync(readyFile), 120_000)).toBe(true);

    const ready = JSON.parse(fs.readFileSync(readyFile, "utf8")) as { profile: string };
    expect(ready.profile).toBe(path.resolve(profile));

    const client = new NamedPipeClient({
      pipePath: pipe,
      tokenPath: path.join(profile, "session.token"),
      clientName: "hello-profile-test",
      requestTimeoutMs: 10_000,
      heartbeatMs: 0,
      maxRetries: 0,
    });
    try {
      await client.start();
      expect(client.hello?.profile).toBe(path.resolve(profile));
    } finally {
      await client.close().catch(() => undefined);
    }
  }, 180_000);
});
