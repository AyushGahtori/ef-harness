// covers: AREA-BOOT — the backend stops at once, also while the app keeps connecting to it again
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createHarnessDaemon } from "../../src/bootstrap/daemon-server.js";

it("does not wait for connections opened while it is stopping", async () => {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-quick-stop-"));
  const pipePath = process.platform === "win32" ? `\\\\.\\pipe\\efharness-quick-stop-${String(process.pid)}` : path.join(profileDir, "h.sock");
  // A connection that says nothing may stay a minute, so only the stop itself can end it.
  const daemon = createHarnessDaemon({ profileDir, pipePath, daemonVersion: "0.0.0", idleMs: 0, handshakeMs: 60_000, simTask: false, simStepMs: 0, diffNote: "unused", largeDiffBytes: 0, probeOnStartup: false, sandboxProbe: async () => ({}) });
  await daemon.start();
  const sockets: net.Socket[] = [];
  const connect = (): Promise<void> =>
    new Promise((resolve) => {
      const socket = net.connect(pipePath, () => resolve());
      socket.on("error", () => resolve());
      sockets.push(socket);
    });
  // In the middle of the stop, as a build that is being saved takes its time, the app connects again.
  const { brownfieldServices } = daemon as unknown as { brownfieldServices: { settle: () => Promise<void> } };
  const settle = vi.spyOn(brownfieldServices, "settle").mockImplementation(async () => {
    await connect();
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
  try {
    const began = Date.now();
    const late = Symbol("late");
    const ended = await Promise.race([daemon.shutdown("test"), new Promise((resolve) => setTimeout(() => resolve(late), 10_000))]);
    expect(ended).not.toBe(late);
    expect(Date.now() - began).toBeLessThan(10_000);
    expect(settle).toHaveBeenCalled();
  } finally {
    for (const socket of sockets) socket.destroy();
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  }
}, 60_000);
