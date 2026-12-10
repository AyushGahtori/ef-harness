// covers: AREA-IPC — named pipe EADDRINUSE and current-user-only ACL on a real Windows pipe
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { encodeJsonRpc } from "../../src/transport/json-rpc.js";
import {
  FrameCodec,
  FrameTooLargeError,
  LocalSecretRedactor,
  MessagePortBridge,
  NamedPipeClient,
  NamedPipeServer,
  OutboundBufferLimitError,
  PipeInUseError,
  RPC_AUTH_FAILED,
  RPC_PROTOCOL_MISMATCH,
  SessionTokenStore,
  createRedactingLogger,
  currentUserSid,
  listTcpUdpListeners,
  readNamedPipeSddl,
  securityTrustees,
  testPipePath,
  warmWindowsSecurity,
  type PipeSession,
} from "../../src/transport/index.js";

const cleanup: Array<() => Promise<void>> = [];

beforeAll(async () => {
  await warmWindowsSecurity();
}, 30_000);

afterEach(async () => {
  for (const job of cleanup.splice(0)) await job();
});

function remember(job: () => Promise<void>): void {
  cleanup.push(job);
}

async function boot(options?: { handshakeTimeoutMs?: number; maxOutboundBytes?: number }) {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ef-pipe-"));
  const pipePath = testPipePath();
  const redactor = new LocalSecretRedactor();
  const lines: string[] = [];
  const logger = createRedactingLogger(redactor, (line) => lines.push(line));
  const tokenStore = new SessionTokenStore({ directory, redactor, logger });
  const server = new NamedPipeServer({
    pipePath,
    tokenStore,
    logger,
    daemonVersion: "0.0.0-test",
    ...(options?.handshakeTimeoutMs === undefined ? {} : { handshakeTimeoutMs: options.handshakeTimeoutMs }),
    ...(options?.maxOutboundBytes === undefined ? {} : { maxOutboundBytes: options.maxOutboundBytes }),
  });
  remember(async () => {
    await server.close();
    await fs.promises.rm(directory, { recursive: true, force: true });
  });
  await server.listen();
  return { directory, pipePath, lines, logger, tokenStore, server };
}

function helloFrame(id: number, token: string, protocol = "1.1"): Buffer {
  return encodeJsonRpc({
    jsonrpc: "2.0",
    id,
    method: "session.hello",
    params: { token, protocol, client: { name: "test-client", version: "1" } },
  });
}

function decodeError(buffer: Buffer): { code?: number; data?: { name?: string; protocol?: string } } {
  const frame = new FrameCodec().push(buffer)[0];
  const parsed = JSON.parse(Buffer.from(frame?.payload ?? new Uint8Array()).toString("utf8")) as {
    error?: { code?: number; data?: { name?: string; protocol?: string } };
  };
  return parsed.error ?? {};
}

async function collectUntilClose(socket: net.Socket, write: () => void): Promise<Buffer> {
  const chunks: Buffer[] = [];
  socket.on("data", (chunk: Buffer) => chunks.push(chunk));
  const closed = once(socket, "close");
  write();
  await closed;
  return Buffer.concat(chunks);
}

describe("transport named pipe", () => {
  it("reports EADDRINUSE and restricts the pipe to the current user and SYSTEM", async () => {
    const { pipePath, tokenStore } = await boot({ handshakeTimeoutMs: 1_000 });
    const second = new NamedPipeServer({ pipePath, tokenStore, handshakeTimeoutMs: 1_000 });
    await expect(second.listen()).rejects.toBeInstanceOf(PipeInUseError);
    await second.close();
    if (process.platform !== "win32") return;
    const sid = await currentUserSid();
    const leaf = pipePath.slice(pipePath.lastIndexOf("\\") + 1);
    const descriptors = await readNamedPipeSddl(leaf);
    expect(descriptors.length).toBeGreaterThan(0);
    for (const sddl of descriptors) {
      expect([...securityTrustees(sddl)].sort()).toEqual([sid, "SY"].sort());
    }
  }, 20_000);

});
