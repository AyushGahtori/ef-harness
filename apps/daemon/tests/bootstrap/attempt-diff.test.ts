// covers: AREA-DAEMON — the live attempt diff runs off the event loop, is bounded at 20 s, and a timed-out or failed git gives null (the shape liveDiff already handled)
import { describe, expect, it } from "vitest";
import { ATTEMPT_DIFF_TIMEOUT_MS, readAttemptDiff } from "../../src/bootstrap/attempt-diff.js";
import type { ExecFileRunner } from "../../src/bootstrap/exec-file-async.js";

type Callback = Parameters<ExecFileRunner>[3];

function runner(outcome: (callback: Callback) => void, seen: { args?: readonly string[]; timeout?: number } = {}): ExecFileRunner {
  return (_file, args, options, callback) => {
    seen.args = args;
    seen.timeout = options.timeout;
    outcome(callback);
  };
}

describe("readAttemptDiff", () => {
  it("returns the diff text and runs base..sha in the workspace with a 20 s bound", async () => {
    const seen: { args?: readonly string[]; timeout?: number } = {};
    const text = await readAttemptDiff("/work", "base1", "sha2", {
      run: runner((cb) => cb(null, "diff --git a/x b/x\n", ""), seen),
    });
    expect(text).toBe("diff --git a/x b/x\n");
    expect(seen.args).toEqual(["-C", "/work", "diff", "base1..sha2"]);
    expect(seen.timeout).toBe(ATTEMPT_DIFF_TIMEOUT_MS);
    expect(ATTEMPT_DIFF_TIMEOUT_MS).toBe(20_000);
  });

  it("a timed-out git is null, not a rejection, so liveDiff returns no live diff", async () => {
    const timeout = Object.assign(new Error("spawnSync git ETIMEDOUT"), { killed: true, signal: "SIGTERM" });
    const text = await readAttemptDiff("/work", "base1", "sha2", {
      run: runner((cb) => cb(timeout as never, "partial", "")),
    });
    expect(text).toBeNull();
  });

  it("a non-zero git exit is null, the same failure shape as before", async () => {
    const failed = Object.assign(new Error("exit 128"), { code: 128 });
    const text = await readAttemptDiff("/work", "base1", "sha2", {
      run: runner((cb) => cb(failed, "", "fatal: bad revision")),
    });
    expect(text).toBeNull();
  });
});
