// Minimal Node client for the harnessd named pipe, built on the repo's real FrameCodec and JSON-RPC helpers.
// Used by the spike drivers (Node side). The Bun side lives in probe-plugin/s1-pipe-bridge.ts.
//
// Why not @ef-harness/ipc's NamedPipeClient: against the current daemon it cannot even finish `session.hello`
// (the daemon answers `capabilities` as an array, the client requires an object), and it discards
// notifications such as `events.batch`. Spike S1 records both as findings. The desktop app uses its own
// apps/desktop/src/bootstrap/pipe-client.ts instead.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spikeRoot } from "./opencode-server.mjs";

const repoRoot = path.resolve(spikeRoot, "..", "..");
const ipc = (file) =>
  import(pathToFileURL(path.join(repoRoot, "packages", "ipc", "dist", "transport", file)).href);

export async function connectPipe({ pipePath, tokenPath, onNotification }) {
  const { FrameCodec } = await ipc("frame-codec.js");
  const { decodeJsonPayload, encodeJsonRpc } = await ipc("json-rpc.js");
  const socket = await new Promise((resolve, reject) => {
    const s = net.connect(pipePath);
    s.once("connect", () => resolve(s));
    s.once("error", reject);
  });
  const codec = new FrameCodec();
  const pending = new Map();
  let nextId = 1;
  socket.on("data", (chunk) => {
    for (const frame of codec.push(chunk)) {
      if (frame.channel !== 0) continue;
      const message = decodeJsonPayload(frame);
      if (typeof message.id !== "number") {
        onNotification?.(message);
        continue;
      }
      const waiter = pending.get(message.id);
      if (!waiter) continue;
      pending.delete(message.id);
      if (message.error)
        waiter.reject(new Error(`${message.error.message} (${message.error.code})`));
      else waiter.resolve(message.result);
    }
  });
  socket.on("close", () => {
    for (const waiter of pending.values()) waiter.reject(new Error("pipe closed"));
    pending.clear();
  });
  const request = (method, params = {}, opId) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, 15_000);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      socket.write(
        encodeJsonRpc({ jsonrpc: "2.0", id, method, params, ...(opId ? { op_id: opId } : {}) }),
      );
    });
  const token = fs.readFileSync(tokenPath, "utf8").trim().toLowerCase();
  const hello = await request("session.hello", {
    token,
    protocol: "1.1",
    client: { name: "spike-node", version: "0.0.0" },
  });
  return { request, hello, close: () => socket.destroy() };
}
