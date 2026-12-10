// covers: AREA-DAEMON — a git or other helper command runs off the event loop and is bounded: a timed-out command returns the same failure shape a failed git returns, and never rejects
import { describe, expect, it } from "vitest";
import { DEFAULT_EXEC_TIMEOUT_MS, runCommandAsync, type ExecFileRunner } from "../../src/bootstrap/exec-file-async.js";

type Callback = Parameters<ExecFileRunner>[3];

function fakeRunner(
  outcome: (callback: Callback) => void,
  seen: { options?: { timeout: number; encoding: string } } = {},
): ExecFileRunner {
  return (_file, _args, options, callback) => {
    seen.options = { timeout: options.timeout, encoding: options.encoding };
    outcome(callback);
  };
}

describe("runCommandAsync", () => {
  it("returns status 0 and stdout on success, with the default 10 s bound", async () => {
    const seen: { options?: { timeout: number; encoding: string } } = {};
    const result = await runCommandAsync("git", ["rev-parse", "HEAD"], {
      run: fakeRunner((cb) => cb(null, "abc123\n", ""), seen),
    });
    expect(result).toEqual({ status: 0, stdout: "abc123\n", stderr: "", timedOut: false });
    expect(seen.options).toEqual({ timeout: DEFAULT_EXEC_TIMEOUT_MS, encoding: "utf8" });
    expect(DEFAULT_EXEC_TIMEOUT_MS).toBe(10_000);
  });

  it("keeps a non-zero exit code as the status, like spawnSync did", async () => {
    const error = Object.assign(new Error("exit 128"), { code: 128 });
    const result = await runCommandAsync("git", ["show", "x:y"], {
      run: fakeRunner((cb) => cb(error, "", "fatal: bad object")),
    });
    expect(result.status).toBe(128);
    expect(result.timedOut).toBe(false);
    expect(result.stderr).toBe("fatal: bad object");
  });

  it("a timed-out command is a failure with empty stdout, and never rejects", async () => {
    const error = Object.assign(new Error("spawnSync git ETIMEDOUT"), { killed: true, signal: "SIGTERM", code: undefined });
    const result = await runCommandAsync("git", ["diff", "a..b"], {
      run: fakeRunner((cb) => cb(error as never, "partial output", "")),
      timeoutMs: 50,
    });
    expect(result.timedOut).toBe(true);
    expect(result.status).toBeNull();
    expect(result.stdout).toBe("");
    // Callers test `status === 0`, so this takes the same failure branch as a failed git.
    expect(result.status === 0).toBe(false);
  });

  it("a missing binary (ENOENT) is a failure with no status and no timeout flag", async () => {
    const error = Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" });
    const result = await runCommandAsync("git", ["status"], { run: fakeRunner((cb) => cb(error as never, "", "")) });
    expect(result).toEqual({ status: null, stdout: "", stderr: "", timedOut: false });
  });

  it("passes the caller's timeout through instead of the default", async () => {
    const seen: { options?: { timeout: number; encoding: string } } = {};
    await runCommandAsync("git", ["status"], { timeoutMs: 1_234, run: fakeRunner((cb) => cb(null, "", ""), seen) });
    expect(seen.options?.timeout).toBe(1_234);
  });
});
