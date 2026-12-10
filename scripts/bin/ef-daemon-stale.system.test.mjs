// covers: AREA-TOOLING — ef dev launch against a running harnessd: reused only when its hello matches this build's stamp, a stale one is parked or terminated by its own confirmed pid, and no replacement starts while that pid runs
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  daemonStamp,
  decodeFrames,
  encodeJsonFrame,
  helloDaemon,
  isPidAlive,
  parkDaemonOverPipe,
  readReadyFile,
  retireStaleDaemon,
  startHarnessd,
} from "./ef.mjs";

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-stale-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** A pipe server that answers session.hello with `hello` and each other call with `answer(method, params)`. */
function fakeDaemon({ hello, answer = () => ({ accepted: true }) }) {
  const pipePath = process.platform === "win32" ? `\\\\.\\pipe\\ef-stale-${crypto.randomUUID()}` : path.join(root, "harnessd.sock");
  const calls = [];
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 5 && buffer.length >= 5 + buffer.readUInt32BE(0)) {
        const length = buffer.readUInt32BE(0);
        const message = JSON.parse(buffer.subarray(5, 5 + length).toString("utf8"));
        buffer = buffer.subarray(5 + length);
        calls.push(message);
        const result = message.method === "session.hello" ? hello : answer(message.method, message.params);
        socket.write(encodeJsonFrame({ jsonrpc: "2.0", id: message.id, result }));
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(pipePath, () =>
      resolve({
        pipePath,
        calls,
        close: () => new Promise((done) => server.close(() => done())),
      }),
    );
  });
}

/** A real process that stays alive until it is terminated: the stand-in for a stale daemon's pid. */
function liveChild() {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  return { child, exited };
}

describe("the pipe protocol the launcher speaks", () => {
  it("round-trips frames, waits for a partial frame, and skips binary frames", () => {
    const first = encodeJsonFrame({ jsonrpc: "2.0", id: 1, result: { a: 1 } });
    const second = encodeJsonFrame({ jsonrpc: "2.0", id: 2, result: { b: "ñ" } });
    const binary = Buffer.concat([Buffer.from([0, 0, 0, 2]), Buffer.from([1]), Buffer.from([0, 0, 0, 9]), Buffer.from("xx")]);
    const all = Buffer.concat([first, binary, second]);
    const partial = decodeFrames(all.subarray(0, first.length + 3));
    expect(partial.messages).toEqual([{ jsonrpc: "2.0", id: 1, result: { a: 1 } }]);
    const whole = decodeFrames(Buffer.concat([partial.rest, all.subarray(first.length + 3)]));
    expect(whole.messages.map((m) => m.id)).toEqual([2]);
    expect(whole.rest.length).toBe(0);
  });

  it("reads the daemon's pid and version from session.hello, and sends the token with it", async () => {
    const daemon = await fakeDaemon({ hello: { protocol: "1.1", daemonVersion: "0.0.0+old.1", pid: 4321 } });
    const tokenPath = path.join(root, "session.token");
    fs.writeFileSync(tokenPath, "SECRET-TOKEN\n");
    try {
      const identity = await helloDaemon({ pipePath: daemon.pipePath, tokenPath });
      expect(identity).toEqual({ pid: 4321, daemonVersion: "0.0.0+old.1" });
      expect(daemon.calls[0].method).toBe("session.hello");
      expect(daemon.calls[0].params.token).toBe("SECRET-TOKEN");
    } finally {
      await daemon.close();
    }
  });

  it("returns null from helloDaemon when no token exists or nothing answers the pipe", async () => {
    expect(await helloDaemon({ pipePath: path.join(root, "none.sock"), tokenPath: path.join(root, "missing.token") })).toBeNull();
    fs.writeFileSync(path.join(root, "t.token"), "x");
    expect(await helloDaemon({ pipePath: path.join(root, "none.sock"), tokenPath: path.join(root, "t.token"), timeoutMs: 300 })).toBeNull();
  });

  it("sends the park with an op_id in its params, after the hello", async () => {
    const daemon = await fakeDaemon({ hello: { protocol: "1.1", daemonVersion: "V", pid: 1 }, answer: () => ({ accepted: true, pid: 1 }) });
    const tokenPath = path.join(root, "session.token");
    fs.writeFileSync(tokenPath, "TOKEN");
    try {
      await parkDaemonOverPipe({ pipePath: daemon.pipePath, tokenPath });
      expect(daemon.calls.map((m) => m.method)).toEqual(["session.hello", "daemon.parkAndExit"]);
      expect(daemon.calls[1].params.op_id).toMatch(/^park-/);
    } finally {
      await daemon.close();
    }
  });
});

describe("startHarnessd with a daemon already on the pipe", () => {
  /** A repo whose built daemon exists, so the stamp is real: paths.js sits beside the entry. */
  function builtRepo() {
    const dist = path.join(root, "apps", "daemon", "dist", "bootstrap");
    fs.mkdirSync(dist, { recursive: true });
    const entry = path.join(dist, "harnessd-main.js");
    fs.writeFileSync(entry, "//\n");
    fs.writeFileSync(path.join(dist, "paths.js"), "// built\n");
    return { entry, stamp: daemonStamp(fs.statSync(path.join(dist, "paths.js"))) };
  }
  const runtime = () => ({ profileDir: root, pipePath: "pipe-under-test" });

  it("reuses a daemon whose hello reports this build's stamp, and starts nothing", async () => {
    const { entry, stamp } = builtRepo();
    let spawned = 0;
    const result = await startHarnessd({
      env: { EF_HARNESS_DAEMON_ENTRY: entry },
      repoRoot: root,
      runtime: runtime(),
      probePipe: async () => true,
      hello: async () => ({ pid: 1, daemonVersion: stamp }),
      retire: async () => {
        throw new Error("must not retire a matching daemon");
      },
      spawnImpl: () => ((spawned += 1), new EventEmitter()),
    });
    expect(result).toMatchObject({ status: "running", stamp });
    expect(spawned).toBe(0);
  });

  it("retires a daemon with another version first, then starts this build's", async () => {
    const { entry, stamp } = builtRepo();
    const retired = [];
    let spawned = 0;
    const result = await startHarnessd({
      env: { EF_HARNESS_DAEMON_ENTRY: entry },
      repoRoot: root,
      runtime: runtime(),
      probePipe: async () => true,
      hello: async () => ({ pid: 77, daemonVersion: "0.0.0+old.1" }),
      retire: async ({ stale }) => {
        retired.push(stale);
      },
      spawnImpl: () => ((spawned += 1), Object.assign(new EventEmitter(), { pid: 88, unref() {} })),
    });
    expect(retired).toEqual([{ pid: 77, daemonVersion: "0.0.0+old.1" }]);
    expect(spawned).toBe(1);
    expect(result).toMatchObject({ status: "replaced", pid: 88, stamp });
  });

  it("starts nothing and rejects when the stale daemon cannot be retired", async () => {
    const { entry } = builtRepo();
    let spawned = 0;
    await expect(
      startHarnessd({
        env: { EF_HARNESS_DAEMON_ENTRY: entry },
        repoRoot: root,
        runtime: runtime(),
        probePipe: async () => true,
        hello: async () => ({ pid: 77, daemonVersion: "0.0.0+old.1" }),
        retire: async () => {
          throw new Error("harnessd pid 77 is still running");
        },
        spawnImpl: () => ((spawned += 1), new EventEmitter()),
      }),
    ).rejects.toThrow(/still running/);
    expect(spawned).toBe(0);
  });

  it("starts nothing when something answers the pipe but its hello fails (it could not take the lock)", async () => {
    const { entry } = builtRepo();
    let spawned = 0;
    const result = await startHarnessd({
      env: { EF_HARNESS_DAEMON_ENTRY: entry },
      repoRoot: root,
      runtime: runtime(),
      probePipe: async () => true,
      hello: async () => null,
      spawnImpl: () => ((spawned += 1), new EventEmitter()),
    });
    expect(result.status).toBe("unverified");
    expect(spawned).toBe(0);
  });
});

describe("retireStaleDaemon on a real process", () => {
  it("terminates the stale pid when the ready file names that pid and version, and the park did not stop it", async () => {
    const { child, exited } = liveChild();
    try {
      await retireStaleDaemon({
        stale: { pid: child.pid, daemonVersion: "0.0.0+old.1" },
        runtime: { profileDir: root, pipePath: "x" },
        park: async () => {
          throw new Error("op_id required");
        },
        readReady: () => ({ pid: child.pid, daemonVersion: "0.0.0+old.1" }),
        gracefulMs: 200,
        terminateMs: 5_000,
      });
      await exited;
      expect(isPidAlive(child.pid)).toBe(false);
    } finally {
      child.kill();
    }
  });

  it("does not terminate a pid the ready file does not confirm, and throws before anything replaces it", async () => {
    const { child, exited } = liveChild();
    try {
      await expect(
        retireStaleDaemon({
          stale: { pid: child.pid, daemonVersion: "0.0.0+old.1" },
          runtime: { profileDir: root, pipePath: "x" },
          park: async () => {},
          readReady: () => ({ pid: child.pid, daemonVersion: "0.0.0+other" }),
          gracefulMs: 100,
          terminateMs: 100,
        }),
      ).rejects.toThrow(/does not confirm that pid and version/);
      expect(isPidAlive(child.pid)).toBe(true);
    } finally {
      child.kill();
      await exited;
    }
  });

  it("reads the ready file the daemon writes, and treats a missing one as no identity", () => {
    fs.writeFileSync(path.join(root, "harnessd.ready.json"), JSON.stringify({ pid: 5, daemonVersion: "0.0.0+x", pipe: "p" }));
    expect(readReadyFile(root)).toEqual({ pid: 5, daemonVersion: "0.0.0+x" });
    expect(readReadyFile(path.join(root, "nothing-here"))).toBeNull();
  });
});
