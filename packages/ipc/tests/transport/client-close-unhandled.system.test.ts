// covers: AREA-IPC — closing a pipe client that nobody awaited never raises an unhandled rejection in the host process (a plugin instance disposed during a reload)
import net from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NamedPipeClient, testPipePath } from "../../src/transport/index.js";
import { repoRoot } from "@ef-harness/test-kit";

const rejections: unknown[] = [];
const onRejection = (reason: unknown): void => {
  rejections.push(reason);
};

beforeEach(() => {
  rejections.length = 0;
  process.on("unhandledRejection", onRejection);
});
afterEach(() => {
  process.off("unhandledRejection", onRejection);
});

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50));

describe("NamedPipeClient close", () => {
  it("raises no unhandled rejection when it is closed before start() was ever awaited", async () => {
    const client = new NamedPipeClient({ pipePath: testPipePath("never-started"), token: "t".repeat(64), heartbeatMs: 0, maxRetries: 0 });
    await client.close();
    await settle();
    expect(rejections).toEqual([]);
  });

  it("raises no unhandled rejection when start() is not awaited and the client is closed mid-connect", async () => {
    const client = new NamedPipeClient({ pipePath: testPipePath("mid-connect"), token: "t".repeat(64), heartbeatMs: 0, requestTimeoutMs: 200 });
    void client.start().catch(() => undefined);
    await client.close();
    await settle();
    expect(rejections).toEqual([]);
  });

  it("still rejects start() for a caller that awaits it", async () => {
    const client = new NamedPipeClient({ pipePath: testPipePath("awaited"), token: "t".repeat(64), heartbeatMs: 0, requestTimeoutMs: 200 });
    const started = client.start();
    await client.close();
    await expect(started).rejects.toThrow(/client closed/);
  });

  it("raises no unhandled rejection when the server drops the socket before the hello is answered", async () => {
    const pipePath = testPipePath("drops-before-hello");
    const server = net.createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => server.listen(pipePath, resolve));
    try {
      const client = new NamedPipeClient({ pipePath, token: "t".repeat(64), heartbeatMs: 0, requestTimeoutMs: 100, backoffBaseMs: 10, backoffMaxMs: 20 });
      void client.start().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 150));
      await client.close();
      await settle();
      expect(rejections).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
