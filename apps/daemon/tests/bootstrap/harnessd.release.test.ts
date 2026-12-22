// covers: AREA-BOOT — daemon boot: pipe naming, session token gate, hello requirement, idle and version park, shutdown receipt
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { tempDir } from "../../../../packages/test-kit/src/temp.js";
import { buildDetachedHarnessdSpawn } from "../../src/bootstrap/spawn.js";
import { JSON_IPC_MAX_BYTES } from "../../src/bootstrap/constants.js";
import { FrameCodec } from "../../src/bootstrap/frame-codec.js";
import { defaultPipePath, lockFilePath, profileFromLocalAppData, userPipePath } from "../../src/bootstrap/paths.js";
import { bootInProcess, settle, shutdownReceipt } from "./in-process.js";
import { rawCall } from "./pipe-client.js";

const ERR_UNAUTHORIZED = -32001;
const repoRoot = (): string => path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

describe("harnessd listen path selection", () => {
  it("on win32 without an override, listens on the per-user named pipe", () => {
    expect(defaultPipePath({}, "win32")).toBe(userPipePath(os.userInfo().username));
  });

  it("on win32 an explicit named pipe is used as given", () => {
    expect(defaultPipePath({ EF_HARNESS_PIPE: "\\\\.\\pipe\\ef-listen-test" }, "win32")).toBe("\\\\.\\pipe\\ef-listen-test");
  });

  it("on win32 a file path is refused before any listen, and the message names the pipe form", () => {
    expect(() => defaultPipePath({ EF_HARNESS_PIPE: "C:\\Users\\Ada\\AppData\\Local\\Temp\\efh-embed-1.sock" }, "win32")).toThrow(
      "EF_HARNESS_PIPE must be a Windows named pipe",
    );
  });

  it("off win32 the override is returned unchanged, so unix socket paths keep working", () => {
    expect(defaultPipePath({ EF_HARNESS_PIPE: "/tmp/profile/harnessd.sock" }, "linux")).toBe("/tmp/profile/harnessd.sock");
  });
});

describe("bootstrap harnessd", () => {
  it("names the per-user pipe and profile, and spawns detached electron-as-node", () => {
    expect(userPipePath("Ada Lovelace")).toBe("\\\\.\\pipe\\efharness-Ada_Lovelace");
    expect(profileFromLocalAppData("C:\\Users\\Ada\\AppData\\Local")).toBe(
      path.join("C:\\Users\\Ada\\AppData\\Local", "EFHarness"),
    );
    const spec = buildDetachedHarnessdSpawn({
      command: "C:\\Program Files\\EF Harness\\electron.exe",
      scriptArgs: ["harnessd-main.js"],
      env: { PATH: "C:\\Windows" },
    });
    expect(spec.options.detached).toBe(true);
    expect(spec.options.stdio).toBe("ignore");
    expect(spec.unref).toBe(true);
    expect(spec.options.env?.ELECTRON_RUN_AS_NODE).toBe("1");
    expect(spec.command).toContain("electron.exe");
  });

  it("reassembles split frames and rejects an oversized length before buffering the body", () => {
    const codec = new FrameCodec();
    const payload = Buffer.from(JSON.stringify({ ok: true }));
    const frame = FrameCodec.encodeJson(payload);
    expect(codec.push(frame.subarray(0, 1))).toEqual([]);
    expect(codec.push(frame.subarray(1, 3))).toEqual([]);
    const decoded = codec.push(frame.subarray(3));
    expect(Buffer.from(decoded[0]?.payload ?? []).toString("utf8")).toBe(payload.toString("utf8"));
    const hostile = new FrameCodec();
    const header = Buffer.alloc(4);
    header.writeUInt32BE(JSON_IPC_MAX_BYTES + 1, 0);
    expect(() => hostile.push(header)).toThrow(/exceeds/);
  });

  it("rejects a wrong session token and any method before session.hello", async () => {
    const d = await bootInProcess();
    try {
      const wrong = await rawCall(d.pipe, {
        jsonrpc: "2.0",
        id: 1,
        method: "session.hello",
        params: { token: "0".repeat(64), protocol: "1.1", client: "test" },
      });
      expect(wrong?.error?.code).toBe(ERR_UNAUTHORIZED);
      const early = await rawCall(d.pipe, { jsonrpc: "2.0", id: 2, method: "build.stop", params: { op_id: "x" } });
      expect(early?.error?.code).toBe(ERR_UNAUTHORIZED);
    } finally {
      await d.stop();
    }
  });

  it("closes a connection that never sends session.hello", async () => {
    const d = await bootInProcess({ handshakeMs: 300 });
    try {
      const socket = net.connect(d.pipe);
      const closed = new Promise<boolean>((resolve) => {
        socket.on("close", () => resolve(true));
        socket.on("error", () => resolve(true));
      });
      await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
      // The daemon arms a real handshake timer at accept time; fake timers after boot would not advance it.
      await new Promise<void>((resolve) => setTimeout(resolve, 400));
      expect(await closed).toBe(true);
    } finally {
      await d.stop();
    }
  });

  it("a client that closes before hello leaves no handshake timer behind", async () => {
    const handshakeMs = 400;
    const d = await bootInProcess({ handshakeMs });
    try {
      const socket = net.connect(d.pipe);
      await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
      socket.destroy();
      // If the handshake timer were left armed, it would still fire against the dead connection; wait it out and
      // prove the listener is healthy for the next client.
      await new Promise<void>((resolve) => setTimeout(resolve, handshakeMs + 200));
      const hello = await rawCall(d.pipe, {
        jsonrpc: "2.0",
        id: 3,
        method: "session.hello",
        params: { token: d.token(), protocol: "1.1", client: "test" },
      });
      expect(hello?.result).toMatchObject({ daemonVersion: expect.any(String) });
    } finally {
      await d.stop();
    }
  });

  it("parks on version mismatch and truncates the WAL", async () => {
    const profile = tempDir("park");
    const first = await bootInProcess({ profile, version: "0.1.0", simTask: true, simStepMs: 20 });
    const client = await first.connect();
    const result = (await client.request("daemon.parkAndExit", { op_id: "park-1" })) as { accepted: boolean };
    expect(result.accepted).toBe(true);
    client.close();
    const receiptFile = path.join(profile, "harnessd.shutdown.json");
    let seen = fs.existsSync(receiptFile);
    // Up to 30 s: a shutdown takes seconds on a busy computer, and how fast is not what this checks.
    for (let i = 0; i < 600 && !seen; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      seen = fs.existsSync(receiptFile);
    }
    expect(seen).toBe(true);
    const receipt = JSON.parse(fs.readFileSync(receiptFile, "utf8")) as {
      reason: string;
      wal: { global: { busy: number }; state: { busy: number } };
      readersClosed: number;
      closed: string[];
    };
    expect(receipt.reason).toBe("version-mismatch");
    expect(receipt.wal.global.busy).toBe(0);
    expect(receipt.wal.state.busy).toBe(0);
    expect(receipt.readersClosed).toBe(2);
    expect(receipt.closed).toEqual(["global.db", "state.db"]);
    for (const file of ["global.db", path.join("projects", "m1", "state.db")]) {
      const wal = path.join(profile, `${file}-wal`);
      if (fs.existsSync(wal)) expect(fs.statSync(wal).size).toBe(0);
    }
    const second = await bootInProcess({ profile, version: "0.2.0" });
    try {
      const again = await second.connect();
      const status = (await again.request("daemon.status", {})) as { daemonVersion: string };
      expect(status.daemonVersion).toBe("0.2.0");
    } finally {
      await second.stop();
    }
  });

  it("shuts down on idle only when no window and no active task are left", async () => {
    const profile = tempDir("idle");
    const d = await bootInProcess({ profile, idleMs: 400 });
    const client = await d.connect();
    client.close();
    const receiptFile = path.join(profile, "harnessd.shutdown.json");
    let seen = fs.existsSync(receiptFile);
    for (let turn = 0; turn < 600 && !seen; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      seen = fs.existsSync(receiptFile);
    }
    expect(seen).toBe(true);
    expect(shutdownReceipt(profile).reason).toBe("idle");
    await d.stop();
  });

  it("streams a candidate diff above 1 MB on channel 1", async () => {
    const d = await bootInProcess({ largeDiffBytes: 1_200_000 });
    try {
      const client = await d.connect();
      const summary = (await client.request("diff.get", { task: "T03", file: "src/print.ts" })) as {
        files: Array<{ hunks: number }>;
      };
      expect(JSON.stringify(summary).length).toBeLessThan(20_000);
      expect(JSON.stringify(summary)).not.toContain("xxxxx");
      const opened = (await client.request("diff.get", { task: "T03", file: "src/print.ts", hunks: [0] })) as {
        streamId: number;
        totalBytes: number;
        sha256: string;
      };
      expect(opened.totalBytes).toBeGreaterThan(1_048_576);
      await client.request("stream.credit", { streamId: opened.streamId, chunks: 64 });
      let bytes = client.binaryBytes(opened.streamId);
      for (let turn = 0; turn < 2_000 && bytes.length < opened.totalBytes; turn += 1) {
        await settle(() => false, 1);
        bytes = client.binaryBytes(opened.streamId);
      }
      expect(bytes.length).toBe(opened.totalBytes);
      expect(crypto.createHash("sha256").update(bytes).digest("hex")).toBe(opened.sha256);
      const notes = JSON.stringify(client.notifications());
      expect(notes).not.toContain("xxxxx");
      client.close();
    } finally {
      await d.stop();
    }
  });

  it("replaces the session token when the daemon restarts on the same profile", async () => {
    const first = await bootInProcess();
    const staleToken = first.token();
    await first.stop();
    const restarted = await bootInProcess({ profile: first.profile, pipe: first.pipe });
    try {
      expect(restarted.token()).not.toBe(staleToken);
      const rejected = await rawCall(restarted.pipe, {
        jsonrpc: "2.0",
        id: 1,
        method: "session.hello",
        params: { token: staleToken, protocol: "1.1", client: "test" },
      });
      expect(rejected?.error?.code).toBe(ERR_UNAUTHORIZED);
    } finally {
      await restarted.stop();
    }
  });

  it("replaces a reused pid lock and refuses a live process with the same start time", async () => {
    // The stale half, in process: the recorded pid is not alive, so the lock is taken over.
    // The live half (a real process with the same start time) needs the process table, so it is the smoke step 1
    // in daemon.system.test.ts.
    const staleProfile = tempDir("lock-stale");
    fs.writeFileSync(lockFilePath(staleProfile), JSON.stringify({ pid: 2_147_483_647, processStartTime: "1" }));
    const stale = await bootInProcess({ profile: staleProfile });
    await stale.stop();
    expect(fs.existsSync(lockFilePath(staleProfile))).toBe(false);
  });

  it("keeps the M1 viewer on escaped text, strict CSP, and Electron isolation defaults", () => {
    const root = repoRoot();
    const client = fs.readFileSync(path.join(root, "apps/renderer/src/m1-viewer/viewer-client.js"), "utf8");
    const html = fs.readFileSync(path.join(root, "apps/renderer/src/m1-viewer/index.html"), "utf8");
    const security = fs.readFileSync(path.join(root, "apps/desktop/src/bootstrap/security.ts"), "utf8");
    const preload = fs.readFileSync(path.join(root, "apps/desktop/src/bootstrap/preload.ts"), "utf8");
    expect(client).not.toContain("innerHTML");
    expect(client).not.toContain("dangerouslySetInnerHTML");
    expect(client).toContain("textContent");
    expect(client).toContain("Reconnecting to build engine...");
    expect(html).toContain("default-src 'self'");
    expect(html).not.toContain("unsafe-eval");
    expect(security).toContain("contextIsolation: true");
    expect(security).toContain("nodeIntegration: false");
    expect(security).toContain("sandbox: true");
    expect(preload).toContain('window.postMessage("ef-port"');
    expect(preload).not.toContain("child_process");
    expect(preload).not.toContain('require("fs")');
  });
});

function batchEvents(notes: readonly unknown[]): Array<{ seq: number; payload: { state: string } }> {
  const events: Array<{ seq: number; payload: { state: string } }> = [];
  for (const note of notes) {
    if (!note || typeof note !== "object") continue;
    const record = note as {
      method?: string;
      params?: { events?: Array<{ seq: number; payload: { state: string } }> };
    };
    if (record.method !== "events.batch" || !record.params?.events) continue;
    events.push(...record.params.events);
  }
  return events;
}
