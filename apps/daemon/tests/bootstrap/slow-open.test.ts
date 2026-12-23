// covers: AREA-BOOT — hello is answered while the databases open, and nothing else is served until they are (S2 step 4)
import fs from "node:fs";
import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir, uniquePipe } from "@ef-harness/test-kit/temp.js";
import { HarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { FrameCodec } from "../../src/bootstrap/frame-codec.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { sessionTokenPath } from "../../src/bootstrap/paths.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

interface Reply {
  readonly id: number;
  readonly result?: Record<string, unknown>;
  readonly error?: unknown;
}

describe("a slow database open", () => {
  it("answers hello at once and holds every other call until the databases are ready", async () => {
    const profileDir = tempDir("ef-slow-open");
    dirs.push(profileDir);
    const pipePath = uniquePipe("ef-slow-open");
    let release = (): void => {};
    let reached = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const atOpen = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const daemon = new HarnessDaemon({
      profileDir,
      pipePath,
      daemonVersion: "test",
      sandboxTier: "off",
      idleMs: 60_000,
      handshakeMs: 5_000,
      simTask: false,
      simStepMs: 1,
      diffNote: "",
      largeDiffBytes: 1,
      probeOnStartup: false,
      beforeDatabasesServed: () => {
        reached();
        return held;
      },
    });
    let started = false;
    const starting = daemon.start().then(() => {
      started = true;
    });
    await atOpen;
    const socket = net.connect(pipePath);
    const codec = new FrameCodec();
    const replies: Reply[] = [];
    socket.on("data", (chunk: Buffer) => {
      for (const frame of codec.push(chunk)) replies.push(JSON.parse(Buffer.from(frame.payload).toString("utf8")) as Reply);
    });
    const send = (id: number, method: string, params: unknown): void => {
      socket.write(FrameCodec.encodeJson(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method, params }))));
    };
    const reply = async (id: number): Promise<Reply> => {
      for (let tries = 0; tries < 600; tries += 1) {
        const hit = replies.find((item) => item.id === id);
        if (hit) return hit;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`no reply ${id}`);
    };
    try {
      send(1, "session.hello", { token: readSessionToken(sessionTokenPath(profileDir)), protocol: "1.1" });
      expect((await reply(1)).result).toMatchObject({ pid: process.pid, starting: true });
      send(3, "session.ping", {});
      expect((await reply(3)).result).toEqual({ ok: true });
      send(2, "daemon.status", {});
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(replies.find((item) => item.id === 2)).toBeUndefined();
      expect(started).toBe(false);
      release();
      await starting;
      expect((await reply(2)).error).toBeUndefined();
    } finally {
      release();
      socket.destroy();
      await starting.catch(() => undefined);
      await daemon.shutdown("test");
    }
  }, 120_000);
});
