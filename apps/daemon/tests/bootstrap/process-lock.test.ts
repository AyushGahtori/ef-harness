// covers: AREA-BOOT — daemon lock: no OS query on the boot path (pending token), exact token resolved afterwards, a reused pid is detected
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isUnverifiedStartToken, setProcessStartTimeReaderForTests } from "@ef-harness/db/state-db/process-identity.js";
import {
  daemonLockHeld,
  readDaemonLock,
  resolveDaemonLockStartTime,
  writeDaemonLock,
} from "../../src/bootstrap/process-lock.js";

let dir = "";
let lockFile = "";

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-lock-identity-"));
  lockFile = path.join(dir, "harnessd.lock");
});

afterEach(() => {
  setProcessStartTimeReaderForTests(undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The parent process is alive for the whole test run, so it stands in for "another live daemon". */
const otherLivePid = (): number => process.ppid;

describe("isUnverifiedStartToken", () => {
  it("marks pending and legacy uptime tokens as unverified, and not OS values", () => {
    expect(isUnverifiedStartToken("pending:4242")).toBe(true);
    expect(isUnverifiedStartToken("uptime:4242:1200")).toBe(true);
    expect(isUnverifiedStartToken("1796813782408")).toBe(false);
  });
});

describe("daemon lock identity", () => {
  it("writes the lock with a pending token and asks the OS for nothing on the boot path", () => {
    const reader = vi.fn(() => "should-not-be-read");
    setProcessStartTimeReaderForTests(reader);
    writeDaemonLock(lockFile);
    expect(reader).not.toHaveBeenCalled();
    const record = readDaemonLock(lockFile);
    expect(record?.pid).toBe(process.pid);
    expect(record?.processStartTime).toBe(`pending:${process.pid}`);
  });

  it("resolves the pending token to the exact OS start token, off the boot path", async () => {
    setProcessStartTimeReaderForTests(() => "1796813782408");
    writeDaemonLock(lockFile);
    // writeDaemonLock schedules the resolution; wait for it to finish before checking the file.
    await resolveDaemonLockStartTime(lockFile);
    expect(readDaemonLock(lockFile)?.processStartTime).toBe("1796813782408");
  });

  it("keeps the pending token when the OS cannot answer, so the lock stays held while the pid is alive", async () => {
    setProcessStartTimeReaderForTests(() => null);
    writeDaemonLock(lockFile);
    await resolveDaemonLockStartTime(lockFile);
    expect(readDaemonLock(lockFile)?.processStartTime).toBe(`pending:${process.pid}`);
  });

  it("does not rewrite a lock that now belongs to another pid", async () => {
    setProcessStartTimeReaderForTests(() => "999");
    fs.writeFileSync(lockFile, JSON.stringify({ pid: otherLivePid(), processStartTime: "pending:0" }));
    await resolveDaemonLockStartTime(lockFile);
    expect(readDaemonLock(lockFile)).toEqual({ pid: otherLivePid(), processStartTime: "pending:0" });
  });

  it("holds a lock from a live pid whose token is still pending", () => {
    setProcessStartTimeReaderForTests(() => "different-start");
    fs.writeFileSync(lockFile, JSON.stringify({ pid: otherLivePid(), processStartTime: `pending:${otherLivePid()}` }));
    expect(daemonLockHeld(lockFile)).toBe(true);
  });

  it("a pending lock is not held by a program that started after it was written: the dead backend's pid was reused", () => {
    fs.writeFileSync(lockFile, JSON.stringify({ pid: otherLivePid(), processStartTime: `pending:${otherLivePid()}` }));
    const written = fs.statSync(lockFile).mtimeMs;
    setProcessStartTimeReaderForTests(() => String(Math.ceil(written) + 1));
    expect(daemonLockHeld(lockFile)).toBe(false);
    setProcessStartTimeReaderForTests(() => String(Math.floor(written) - 500));
    expect(daemonLockHeld(lockFile)).toBe(true);
    setProcessStartTimeReaderForTests(() => null);
    expect(daemonLockHeld(lockFile)).toBe(true);
  });

  it("holds a lock whose pid still has the recorded start token", () => {
    setProcessStartTimeReaderForTests(() => "1796813782408");
    fs.writeFileSync(lockFile, JSON.stringify({ pid: otherLivePid(), processStartTime: "1796813782408" }));
    expect(daemonLockHeld(lockFile)).toBe(true);
  });

  it("detects a reused pid: the same pid with a different start token is not held", () => {
    setProcessStartTimeReaderForTests(() => "1796900000000");
    fs.writeFileSync(lockFile, JSON.stringify({ pid: otherLivePid(), processStartTime: "1796813782408" }));
    expect(daemonLockHeld(lockFile)).toBe(false);
  });
});
