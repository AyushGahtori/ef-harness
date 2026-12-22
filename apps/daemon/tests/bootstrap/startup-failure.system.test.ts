// covers: AREA-BOOT — a harnessd that cannot start (or exits non-zero) says why in logs/harnessd.jsonl, names the daemon that holds the pipe, and gives back the lock it took
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { LAST_FATAL_FILE, installHarnessdCrashHandlers, optionsFromEnv, recordStartupFailure, reportMainFailure } from "../../src/bootstrap/harnessd-main.js";
import { repoRoot } from "@ef-harness/test-kit";

let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-startup-failure-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const jsonl = (profile: string): Record<string, unknown>[] =>
  fs
    .readFileSync(path.join(profile, "logs", "harnessd.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe("recordStartupFailure", () => {
  it("writes one structured fatal line with the reason, the pipe, and who holds the pipe", () => {
    fs.writeFileSync(
      path.join(dir, "harnessd.ready.json"),
      JSON.stringify({ pid: process.pid, pipe: "\\\\.\\pipe\\held", daemonVersion: "0.0.0+holder.1", profile: dir, electronRunAsNode: false, readers: 2 }),
    );
    fs.writeFileSync(path.join(dir, "daemon.lock"), JSON.stringify({ pid: process.pid, processStartTime: "123" }));
    recordStartupFailure(dir, new Error("named pipe is already in use: \\\\.\\pipe\\held"), { EF_HARNESS_PIPE: "\\\\.\\pipe\\held", EF_HARNESS_DAEMON_VERSION: "0.0.0+new.2" });
    const [line] = jsonl(dir);
    expect(line).toMatchObject({
      level: "fatal",
      msg: "startup_failed",
      message: "named pipe is already in use: \\\\.\\pipe\\held",
      pipe: "\\\\.\\pipe\\held",
      daemonVersion: "0.0.0+new.2",
      readyPid: process.pid,
      readyPidAlive: true,
      readyVersion: "0.0.0+holder.1",
      lockPid: process.pid,
    });
    expect(line?.pid).toBe(process.pid);
    expect(fs.existsSync(path.join(dir, "logs", "harnessd-fatal.log"))).toBe(true);
  });

  it("is best effort: it does not throw when the profile folder cannot be written", () => {
    const blocker = path.join(dir, "not-a-folder");
    fs.writeFileSync(blocker, "x");
    expect(() => recordStartupFailure(path.join(blocker, "profile"), new Error("boom"))).not.toThrow();
  });
});

describe("the final non-zero exit line carries the reason", () => {
  it("adds the startup failure to process_exit_nonzero, so an exit is never reason-less", () => {
    const before = { exit: process.listeners("exit"), uncaught: process.listeners("uncaughtException"), rejection: process.listeners("unhandledRejection") };
    installHarnessdCrashHandlers(dir);
    const added = process.listeners("exit").filter((listener) => !before.exit.includes(listener));
    try {
      recordStartupFailure(dir, new Error("global broker single-writer lock is held: X"));
      for (const listener of added) (listener as (code: number) => void)(1);
    } finally {
      for (const listener of process.listeners("exit")) if (!before.exit.includes(listener)) process.off("exit", listener as never);
      for (const listener of process.listeners("uncaughtException")) if (!before.uncaught.includes(listener)) process.off("uncaughtException", listener as never);
      for (const listener of process.listeners("unhandledRejection")) if (!before.rejection.includes(listener)) process.off("unhandledRejection", listener as never);
    }
    const lines = jsonl(dir);
    const exit = lines.find((line) => line.msg === "process_exit_nonzero");
    expect(exit).toBeDefined();
    expect(String(exit?.reason)).toContain("single-writer lock is held");
    expect(lines.some((line) => line.msg === "startup_failed")).toBe(true);
  });
});

describe("a daemon whose start fails", () => {
  it("gives back the daemon.lock it took, so a dead owner's lock never hides the daemon that still holds the pipe", async () => {
    const profile = path.join(dir, "profile");
    // Another server holds the pipe, as a daemon that is still running would.
    const pipe = `\\\\.\\pipe\\efharness-startup-failure-test-${String(process.pid)}`;
    const holder = net.createServer();
    await new Promise<void>((resolve, reject) => holder.once("error", reject).listen(pipe, resolve));
    const daemon = createHarnessDaemon(optionsFromEnv({ EF_HARNESS_PROFILE: profile, EF_HARNESS_PIPE: pipe }));
    try {
      await expect(daemon.start()).rejects.toThrow();
      expect(fs.existsSync(path.join(profile, "daemon.lock"))).toBe(false);
      expect(fs.existsSync(path.join(profile, "harnessd.ready.json"))).toBe(false);
    } finally {
      // A real process exits here; in the test its open databases must be closed before the folder is removed.
      await daemon.shutdown("test");
      await new Promise<void>((resolve) => holder.close(() => resolve()));
    }
  }, 60_000);
});

describe("reportMainFailure (main() rejected)", () => {
  it("writes the reason to logs/harnessd.jsonl, the last-fatal file and the root log, and keeps it for the exit line", () => {
    const prior = process.exitCode;
    try {
      reportMainFailure(new Error("named pipe is already in use: \\.\pipe\held"), { EF_HARNESS_PROFILE: dir });
    } finally {
      process.exitCode = prior;
    }
    const line = jsonl(dir).find((entry) => entry.msg === "startup_failed");
    expect(String(line?.message)).toContain("already in use");
    const last = JSON.parse(fs.readFileSync(path.join(dir, LAST_FATAL_FILE), "utf8")) as { message: string; ts: number };
    expect(last.message).toContain("already in use");
    expect(fs.readFileSync(path.join(dir, "harnessd-fatal.log"), "utf8")).toContain("already in use");
  });
});
