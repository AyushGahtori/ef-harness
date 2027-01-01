// covers: AREA-IPC — named pipe EADDRINUSE and current-user-only ACL on a real Windows pipe
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  LocalSecretRedactor,
  NamedPipeServer,
  PipeInUseError,
  SessionTokenStore,
  createRedactingLogger,
  currentUserSid,
  readNamedPipeSddl,
  securityTrustees,
  testPipePath,
  warmWindowsSecurity,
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
