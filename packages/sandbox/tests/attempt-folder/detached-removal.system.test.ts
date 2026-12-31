// covers: AREA-SANDBOX — removes a renamed-out tree in a real detached process, started from the built removal script
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { spawn, spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { resolveDetachedRemovalScript, scheduleAttemptTreeRemoval, startAttemptTreeRemover } from "../../src/attempt-folder/detached-removal.js";

describe("detached removal, real process", () => {
  it("deletes a tree from the built script (run the sandbox build first when this fails to start)", async () => {
    const root = tempDir("detached-real");
    const tree = path.join(root, "tree");
    fs.mkdirSync(path.join(tree, "nested"), { recursive: true });
    fs.writeFileSync(path.join(tree, "nested", "file.txt"), "x");
    const removal = scheduleAttemptTreeRemoval(tree);
    expect(removal.target).toBe(tree);
    const deadline = Date.now() + 20_000;
    while (fs.existsSync(tree) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    expect(fs.existsSync(tree)).toBe(false);
  });
});

const gone = async (what: string, ms = 20_000) => {
  const until = Date.now() + ms;
  while (fs.existsSync(what) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
  return !fs.existsSync(what);
};

describe("one remover for a whole build, real process", () => {
  it("removes each tree that arrives with one process, leaves other names and links alone, and ends when told", async () => {
    const root = tempDir("remover");
    const folder = path.join(root, "removing");
    const lease = path.join(root, "slots", ".lease");
    const outside = path.join(root, "outside");
    const put = (name: string) => {
      const tree = path.join(folder, name);
      fs.mkdirSync(path.join(tree, "nested"), { recursive: true });
      fs.writeFileSync(path.join(tree, "nested", "file.txt"), "x");
      return tree;
    };
    const other = put("other-1");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "keep.txt"), "x");
    fs.symlinkSync(outside, path.join(folder, "mine-link"), "junction");
    const start = vi.fn(spawn);
    const remover = startAttemptTreeRemover({ folder, prefix: "mine-", lease }, { spawn: start as never });
    for (const name of ["mine-1", "mine-2", "mine-3"]) {
      const tree = put(name);
      remover.arrived(tree);
      expect(await gone(tree), name).toBe(true);
    }
    expect(start).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(other)).toBe(true);
    expect(fs.readFileSync(path.join(outside, "keep.txt"), "utf8")).toBe("x");
    const ended = new Promise((resolve) => (start.mock.results[0]!.value as ReturnType<typeof spawn>).once("exit", resolve));
    remover.finish();
    expect(await ended).toBe(0);

    // A tree after the end gets a process of its own.
    const late = put("mine-4");
    remover.arrived(late);
    expect(await gone(late)).toBe(true);
    expect(start).toHaveBeenCalledTimes(2);
    remover.finish();
  });

  it("finishes its trees and ends when the process that owns it is gone", async () => {
    const root = tempDir("remover-owner");
    const tree = path.join(root, "removing", "mine-1");
    const lease = path.join(root, ".lease");
    fs.mkdirSync(tree, { recursive: true });
    fs.writeFileSync(lease, "");
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    const run = spawn(process.execPath, [resolveDetachedRemovalScript(), path.dirname(tree), "mine-", lease, String(dead)]);
    expect(await new Promise((resolve) => run.once("exit", resolve))).toBe(0);
    expect(fs.existsSync(tree)).toBe(false);
    expect(fs.existsSync(lease)).toBe(false);
  });
});
