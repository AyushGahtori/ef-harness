import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FrameCodec } from "@ef-harness/ipc";
import { describe, expect, it } from "vitest";
import { LivePreloadPort, type FramePort } from "../../src/app/live-port.js";

function encodeJsonFrame(payload: Buffer): Buffer {
  const out = Buffer.allocUnsafe(5 + payload.byteLength);
  out.writeUInt32BE(payload.byteLength, 0);
  out[4] = 0;
  payload.copy(out, 5);
  return out;
}

function consoleKey(): string {
  return `${["sk", "-ant", "-api"].join("")}roundtrip9911`;
}

function repoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
}

function tsxRegister(): string {
  const require = createRequire(path.join(repoRoot(), "package.json"));
  return pathToFileURL(require.resolve("tsx")).href;
}

async function startTestDaemon(profile: string, pipe: string): Promise<{ token: string; stop: () => Promise<void> }> {
  fs.mkdirSync(profile, { recursive: true });
  const entry = path.join(repoRoot(), "apps", "daemon", "src", "bootstrap", "harnessd-main.ts");
  const logFd = fs.openSync(path.join(profile, "harnessd-spawn.log"), "a");
  const child = spawn(process.execPath, ["--import", tsxRegister(), entry], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      EF_HARNESS_PROFILE: profile,
      EF_HARNESS_PIPE: pipe,
      EF_HARNESS_DAEMON_VERSION: "0.0.0",
      EF_HARNESS_SIM_TASK: "1",
      EF_HARNESS_SIM_STEP_MS: "30",
      EF_HARNESS_IDLE_MS: "60000",
      EF_HARNESS_HANDSHAKE_MS: "5000",
      EF_HARNESS_ALLOW_SYSTEM_NODE: "1",
    },
    stdio: ["ignore", logFd, logFd],
    windowsHide: true,
  });
  fs.closeSync(logFd);

  let earlyExit: number | null = null;
  child.on("exit", (code) => {
    earlyExit = code ?? 1;
  });

  const readyPath = path.join(profile, "harnessd.ready.json");
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (fs.existsSync(readyPath)) break;
    if (earlyExit !== null) throw new Error(`harnessd exited early (${earlyExit})`);
    await new Promise((r) => setTimeout(r, 50));
  }
  if (!fs.existsSync(readyPath)) throw new Error("harnessd did not become ready");

  const token = fs.readFileSync(path.join(profile, "session.token"), "utf8").trim();
  return {
    token,
    stop: async () => {
      if (child.exitCode === null) {
        child.kill();
        await new Promise<void>((resolve) => {
          child.once("exit", () => resolve());
          setTimeout(resolve, 3_000);
        });
      }
    },
  };
}

async function connectFramedBridge(
  pipe: string,
  token: string,
  live: LivePreloadPort,
): Promise<{ close: () => void }> {
  const socket = net.connect(pipe);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("error", reject);
  });

  const codec = new FrameCodec();
  let helloResolved = false;
  let resolveHello!: () => void;
  let rejectHello!: (err: Error) => void;
  const helloPromise = new Promise<void>((resolve, reject) => {
    resolveHello = resolve;
    rejectHello = reject;
  });

  const listeners = new Set<(event: { data?: unknown }) => void>();
  const port: FramePort = {
    start() {},
    postMessage(message: unknown) {
      if (typeof message !== "string" || !message.startsWith("bytes:")) return;
      const frame = Buffer.from(message.slice("bytes:".length), "base64");
      socket.write(frame);
    },
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
  };
  live.attach(port);

  const emitPort = (data: unknown): void => {
    for (const listener of listeners) listener({ data });
  };

  socket.on("data", (chunk: Buffer) => {
    if (!helloResolved) {
      const frames = codec.push(chunk);
      for (const frame of frames) {
        if (frame.channel !== 0) continue;
        const msg = JSON.parse(Buffer.from(frame.payload).toString("utf8")) as {
          id?: number;
          error?: { message?: string };
        };
        if (msg.id === 1) {
          helloResolved = true;
          if (msg.error) {
            rejectHello(new Error(msg.error.message ?? "session.hello failed"));
          } else {
            resolveHello();
          }
        }
      }
      return;
    }
    emitPort(`bytes:${chunk.toString("base64")}`);
  });

  const helloPayload = Buffer.from(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "session.hello",
      params: { token, protocol: "1.1", client: "live-port-roundtrip-test" },
    }),
    "utf8",
  );
  socket.write(encodeJsonFrame(helloPayload));
  await helloPromise;

  emitPort({ type: "status", status: "connected" });

  return {
    close: () => {
      socket.destroy();
    },
  };
}

describe("daemon-to-renderer LivePreloadPort round-trip", () => {
  it("forwards connections.list, diagnostics, and inspector RPC replies without leaking raw keys", async () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-live-rt-"));
    const pipe = `\\\\.\\pipe\\efharness-rt-${process.pid}-${Math.random().toString(16).slice(2)}`;
    const artifactsDir = path.join(profile, "artifacts");
    fs.mkdirSync(artifactsDir, { recursive: true });
    fs.writeFileSync(path.join(artifactsDir, "log-rt-1"), "alpha\nbeta\ngamma\n", "utf8");
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    fs.writeFileSync(path.join(artifactsDir, "shot-rt-1.png"), pngBytes);

    const daemon = await startTestDaemon(profile, pipe);
    const live = new LivePreloadPort();
    const bridge = await connectFramedBridge(pipe, daemon.token, live);

    try {
      const stateDb = new DatabaseSync(path.join(profile, "projects", "m1", "state.db"));
      try {
        stateDb.exec("PRAGMA busy_timeout = 5000");
        stateDb.function("ef_search_text", { varargs: true }, (...args: unknown[]) =>
          args.filter((value) => typeof value === "string").join(" "),
        );
        stateDb
          .prepare("INSERT INTO change_sets(id, rev, origin, author, created_at) VALUES ('CS-RT', 1, 'kernel', 't9', 0)")
          .run();
        stateDb
          .prepare(
            `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, change_set, created_rev, updated_rev)
             VALUES ('T-RT-1', 'task', 1, 'h-T-RT-1', 'Roundtrip', 'Verify live pipe', '{}', 'CS-RT', 1, 1)`,
          )
          .run();
      } finally {
        stateDb.close();
      }

      const pending = new Map<string, (body: unknown) => void>();
      const callRpc = (id: number, method: string, params: Record<string, unknown>): Promise<unknown> =>
        new Promise((resolve) => {
          pending.set(method, resolve);
          live.postMessage({ jsonrpc: "2.0", id, method, params });
        });

      live.onRpcResult = (method, body) => {
        const resolve = pending.get(method);
        if (resolve) {
          pending.delete(method);
          resolve(body);
        }
      };

      const rawKey = consoleKey();
      if (process.platform === "win32") {
        const saved = (await callRpc(10, "connections.saveKey", {
          projectId: "m1",
          label: "Roundtrip Anthropic",
          rawKey,
          provider: "anthropic",
        })) as { outcome?: string };
        expect(saved.outcome).toBe("saved");
      }

      const connections = (await callRpc(11, "connections.list", {})) as Array<Record<string, unknown>>;
      expect(Array.isArray(connections)).toBe(true);
      expect(JSON.stringify(connections)).not.toContain(rawKey);
      expect(JSON.stringify(connections)).not.toContain("vaultRef");
      if (process.platform === "win32") {
        expect(connections.length).toBeGreaterThanOrEqual(1);
        const row = connections.find((c) => c.provider === "anthropic");
        expect(row).toBeDefined();
        expect(Object.keys(row!).sort()).toEqual([
          "authKind",
          "createdAt",
          "enabled",
          "expiresAt",
          "id",
          "label",
          "provider",
        ]);
        expect(row!.label).toBe("Roundtrip Anthropic");
        expect(row!.enabled).toBe(true);
        expect(row!.authKind).toBe("api_key");
      }

      const metrics = (await callRpc(12, "diagnostics.metrics", {})) as {
        generatedAt?: number;
        telemetryAvailable?: boolean;
      };
      expect(metrics.telemetryAvailable).toBe(true);
      expect(typeof metrics.generatedAt).toBe("number");

      const canary = "CANARY_ROUNDTRIP_SECRET_9911";
      const bundle = (await callRpc(13, "diagnostics.bundle", {
        canary,
        logLine: `auth=${canary}`,
      })) as { files?: unknown[]; secretCount?: number };
      expect(Array.isArray(bundle.files)).toBe(true);
      expect(bundle.files!.length).toBeGreaterThan(0);
      expect(bundle.secretCount).toBe(0);

      const diff = (await callRpc(14, "fetchDiffRange", {
        attemptId: "att-rt-1",
        filePath: "src/print.ts",
        hunkOffset: 0,
        limit: 1,
      })) as { hunks?: unknown[]; channel?: number };
      expect(diff.hunks).toHaveLength(1);
      expect(diff.channel).toBe(0);

      const logChunk = (await callRpc(15, "fetchLogChunk", {
        artifactId: "log-rt-1",
        byteOffset: 0,
        limit: 5,
      })) as { bytes?: string; totalBytes?: number; archived?: boolean };
      expect(logChunk.bytes).toBe(Buffer.from("alpha").toString("base64"));
      expect(logChunk.totalBytes).toBe(17);
      expect(logChunk.archived).toBe(true);

      const screenshot = (await callRpc(16, "fetchScreenshot", {
        artifactId: "shot-rt-1.png",
        byteOffset: 0,
        limit: 8,
      })) as { bytes?: string; totalBytes?: number };
      expect(screenshot.bytes).toBe(pngBytes.toString("base64"));
      expect(screenshot.totalBytes).toBe(8);

      const slice = (await callRpc(17, "sliceForTask", {
        taskId: "T-RT-1",
      })) as { taskId?: string; sliceSha256?: string; text?: string };
      expect(slice.taskId).toBe("T-RT-1");
      expect(typeof slice.sliceSha256).toBe("string");
      expect(slice.sliceSha256!.length).toBeGreaterThan(8);
      expect(slice.text).toContain("Verify live pipe");
    } finally {
      bridge.close();
      await daemon.stop();
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }, 60_000);
});
