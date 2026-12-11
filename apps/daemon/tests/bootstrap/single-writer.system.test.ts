// covers: AREA-RPC — one harnessd per profile: a second process on the same profile exits at once, naming the holder, and logs nothing past the refusal (no database is opened)
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ENTRY = fileURLToPath(new URL("../../dist/bootstrap/harnessd-main.js", import.meta.url));
const children: ChildProcess[] = [];
const dirs: string[] = [];

afterEach(async () => {
  // Kill the daemons and wait for them to exit before the profile folder is removed (open files block removal on Windows).
  const exits: Promise<unknown>[] = [];
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      exits.push(exitOf(child, 15_000));
      child.kill();
    }
  }
  await Promise.all(exits);
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

function waitFor(check: () => boolean, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const deadline = Date.now() + ms;
    const tick = (): void => {
      if (check()) return resolve(true);
      if (Date.now() >= deadline) return resolve(false);
      setTimeout(tick, 200);
    };
    tick();
  });
}

function exitOf(child: ChildProcess, ms: number): Promise<number | null | "timeout"> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), ms);
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

function logLines(profile: string): Array<Record<string, unknown>> {
  const file = path.join(profile, "logs", "harnessd.jsonl");
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("single writer per profile", () => {
  it("a second harnessd on a profile with a live one exits before it opens any database", async () => {
    if (!fs.existsSync(ENTRY)) return; // the built daemon is produced by `tsc -b apps/daemon`
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-single-writer-"));
    dirs.push(profile);
    const pipe =
      process.platform === "win32"
        ? `\\\\.\\pipe\\efharness-single-${String(process.pid)}-${String(Date.now())}`
        : path.join(profile, "harnessd.sock");
    const env = {
      ...process.env,
      EF_HARNESS_PROFILE: profile,
      EF_HARNESS_PIPE: pipe,
      EF_HARNESS_PROBE_ON_STARTUP: "0",
      EF_HARNESS_INITIAL_IDLE_MS: "600000",
      EF_HARNESS_DAEMON_VERSION: "0.0.0+single-writer",
    };

    const first = spawn(process.execPath, [ENTRY], { env, stdio: "ignore", windowsHide: true });
    children.push(first);
    expect(await waitFor(() => fs.existsSync(path.join(profile, "harnessd.ready.json")), 120_000)).toBe(true);

    const second = spawn(process.execPath, [ENTRY], { env, stdio: "ignore", windowsHide: true });
    children.push(second);
    const code = await exitOf(second, 60_000);
    expect(code).not.toBe("timeout");
    expect(code).not.toBe(0);

    const mine = logLines(profile).filter((line) => line.pid === second.pid);
    const messages = mine.map((line) => String(line.msg));
    expect(messages).toContain("startup.begin");
    expect(messages).toContain("startup_failed");
    // Nothing after the refusal: the second process never reached a database open or a listen.
    expect(messages.filter((msg) => !["startup.begin", "startup_failed", "process_exit_nonzero", "startup.progress"].includes(msg))).toEqual([]);
    const refusal = mine.find((line) => line.msg === "startup_failed");
    expect(String(refusal?.message)).toMatch(new RegExp(`already running, pid ${String(first.pid)}`));
  }, 240_000);
});
