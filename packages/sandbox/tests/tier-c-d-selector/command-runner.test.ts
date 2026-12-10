// covers: AREA-SANDBOX — a timed-out or aborted command has its whole process tree stopped, not just the shell
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { spawnCommand, type ProcessPort } from "../../src/tier-c-d-selector/command-runner.js";

type SpawnOptions = Parameters<ProcessPort["spawn"]>[2];
type KillTarget = Parameters<ProcessPort["killTree"]>[0];

class FakeChild extends EventEmitter {
  readonly pid = 4242;
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly directKills: string[] = [];
  kill(signal?: string): boolean {
    this.directKills.push(signal ?? "SIGTERM");
    return true;
  }
}

function fakePort(child: FakeChild): ProcessPort & { spawnOptions: SpawnOptions[]; treeKills: KillTarget[] } {
  const spawnOptions: SpawnOptions[] = [];
  const treeKills: KillTarget[] = [];
  return {
    spawnOptions,
    treeKills,
    spawn(_command, _args, options) {
      spawnOptions.push(options);
      return child as unknown as KillTarget;
    },
    async killTree(target) {
      treeKills.push(target);
    },
  };
}

describe("spawnCommand timeout and abort", () => {
  it("stops the whole process tree when the timeout fires, and reports timedOut", async () => {
    const child = new FakeChild();
    const port = fakePort(child);
    const result = await spawnCommand("vite.cmd", [], { timeoutMs: 5 }, port);
    expect(result.timedOut).toBe(true);
    expect(result.code).toBeNull();
    expect(port.treeKills).toEqual([child]);
    expect(child.directKills).toEqual([]);
  });

  it("stops the whole process tree when the abort signal fires", async () => {
    const child = new FakeChild();
    const port = fakePort(child);
    const controller = new AbortController();
    const pending = spawnCommand("vite.cmd", [], { timeoutMs: 60_000, signal: controller.signal }, port);
    controller.abort();
    const result = await pending;
    expect(result.timedOut).toBe(true);
    expect(port.treeKills).toEqual([child]);
  });

  it("does not stop anything when the command exits on its own", async () => {
    const child = new FakeChild();
    const port = fakePort(child);
    const pending = spawnCommand("node", ["-v"], { timeoutMs: 60_000 }, port);
    child.stdout.write("v22.0.0\n");
    await new Promise((resolve) => setImmediate(resolve));
    child.emit("close", 0);
    const result = await pending;
    expect(result).toMatchObject({ code: 0, stdout: "v22.0.0\n", timedOut: false });
    expect(port.treeKills).toEqual([]);
  });

  it("passes shell and detached through to the spawn", async () => {
    const child = new FakeChild();
    const port = fakePort(child);
    const pending = spawnCommand("run.cmd", [], { timeoutMs: 60_000, shell: true }, port);
    child.emit("close", 0);
    await pending;
    expect(port.spawnOptions[0]).toMatchObject({ shell: true, windowsHide: true });
    expect(port.spawnOptions[0]?.detached).toBe(process.platform !== "win32");
  });
});

describe("spawnCommand when the shell exits during the tree kill", () => {
  it("still reports timedOut, because the shell's close arrives while the kill is in progress", async () => {
    const child = new FakeChild();
    const port: ProcessPort = {
      spawn: () => child as unknown as ChildProcess,
      async killTree(target) {
        setImmediate(() => target.emit("close", 1));
        await new Promise((resolve) => setImmediate(resolve));
      },
    };
    const result = await spawnCommand("vite.cmd", [], { timeoutMs: 5 }, port);
    expect(result).toMatchObject({ code: null, timedOut: true });
  });
});
