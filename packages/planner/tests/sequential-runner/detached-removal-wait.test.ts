// covers: AREA-WORKTREE — stops waiting for a detached removal once its child has exited, and reports the tree it left
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { describe, expect, it } from "vitest";
import { waitForDetachedRemovals } from "../../src/sequential-runner/git-workspace.js";

function fakeRemoval(target: string, running: () => boolean) {
  return { target, isRunning: running };
}

describe("waitForDetachedRemovals", () => {
  it("does not wait on a tree whose child has already exited, and reports the tree it left", () => {
    const dir = tempDir("wait-exited");
    const trash = path.join(dir, "trash-1");
    fs.mkdirSync(trash);
    const pauses: number[] = [];
    const logs: string[] = [];
    waitForDetachedRemovals(
      new Map([[trash, fakeRemoval(trash, () => false)]]),
      Date.now() + 60_000,
      (ms) => pauses.push(ms),
      (message) => logs.push(message),
    );
    expect(pauses).toEqual([]);
    expect(logs).toEqual([`detached removal exited, tree left: ${trash}`]);
  });

  it("waits while the child runs, then returns quietly once the tree is gone", () => {
    const dir = tempDir("wait-running");
    const trash = path.join(dir, "trash-2");
    fs.mkdirSync(trash);
    let ticks = 0;
    const pauses: number[] = [];
    const logs: string[] = [];
    waitForDetachedRemovals(
      new Map([[trash, fakeRemoval(trash, () => true)]]),
      Date.now() + 60_000,
      (ms) => {
        pauses.push(ms);
        ticks += 1;
        if (ticks === 3) fs.rmSync(trash, { recursive: true, force: true });
      },
      (message) => logs.push(message),
    );
    expect(pauses).toEqual([250, 250, 250]);
    expect(logs).toEqual([]);
  });

  it("stops at the wait bound while the child still runs, and reports the tree it left", () => {
    const dir = tempDir("wait-bound");
    const trash = path.join(dir, "trash-3");
    fs.mkdirSync(trash);
    const logs: string[] = [];
    waitForDetachedRemovals(
      new Map([[trash, fakeRemoval(trash, () => true)]]),
      Date.now() - 1,
      () => {
        throw new Error("must not pause past the bound");
      },
      (message) => logs.push(message),
    );
    expect(logs).toEqual([`detached removal still running at the wait bound, tree left: ${trash}`]);
  });

  it("skips trees that are already gone without asking the child", () => {
    const dir = tempDir("wait-gone");
    const trash = path.join(dir, "absent");
    let asked = 0;
    waitForDetachedRemovals(
      new Map([[trash, fakeRemoval(trash, () => (asked += 1) > 0)]]),
      Date.now() + 60_000,
      () => {
        throw new Error("must not pause for an absent tree");
      },
      () => {
        throw new Error("must not log for an absent tree");
      },
    );
    expect(asked).toBe(0);
  });
});
