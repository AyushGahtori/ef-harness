// covers: AREA-SANDBOX — schedules a detached removal from the built script and reports whether its child is still running
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  detachedRemovalAvailable,
  resolveDetachedRemovalScript,
  scheduleAttemptTreeRemoval,
} from "../../src/attempt-folder/detached-removal.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("detached removal script", () => {
  it("names every place it looked when the script is missing, and is not available", () => {
    const dir = tempDir("detached-missing");
    const candidates = [path.join(dir, "a.js"), path.join(dir, "b.js")];
    expect(() => resolveDetachedRemovalScript(candidates)).toThrow(/not found .* run the sandbox build/);
    expect(() => resolveDetachedRemovalScript(candidates)).toThrow(candidates[0] ?? "");
    expect(detachedRemovalAvailable(candidates)).toBe(false);
  });

  it("starts nothing when the script is missing, so the caller can keep the tree", () => {
    const dir = tempDir("detached-nospawn");
    const spawn = vi.fn();
    expect(() =>
      scheduleAttemptTreeRemoval("/tree", { spawn: spawn as never, scriptCandidates: [path.join(dir, "missing.js")] }),
    ).toThrow(/not found/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("starts the script on the target, detached and unref'd, and reports liveness from the process table", () => {
    const dir = tempDir("detached-live");
    const script = path.join(dir, "removal.js");
    fs.writeFileSync(script, "");
    const child = { pid: 4242, on: vi.fn(), unref: vi.fn() };
    const spawn = vi.fn(() => child);
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    const removal = scheduleAttemptTreeRemoval("/tree", { spawn: spawn as never, scriptCandidates: [script] });
    expect(spawn).toHaveBeenCalledWith(process.execPath, [script, "/tree"], expect.objectContaining({ detached: true }));
    expect(child.unref).toHaveBeenCalledOnce();
    expect(removal.target).toBe("/tree");
    expect(removal.isRunning()).toBe(true);
    kill.mockImplementation(() => {
      throw Object.assign(new Error("no such process"), { code: "ESRCH" });
    });
    expect(removal.isRunning()).toBe(false);
  });

  it("refuses a child that did not start, so no pending removal is registered", () => {
    const dir = tempDir("detached-nopid");
    const script = path.join(dir, "removal.js");
    fs.writeFileSync(script, "");
    const spawn = vi.fn(() => ({ pid: undefined, on: vi.fn(), unref: vi.fn() }));
    expect(() => scheduleAttemptTreeRemoval("/tree", { spawn: spawn as never, scriptCandidates: [script] })).toThrow(
      /did not start/,
    );
  });
});
