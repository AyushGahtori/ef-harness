import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FrameCodec } from "../../src/bootstrap/frame-codec.js";
import { startDesktopMain, type ElectronHost } from "../../src/bootstrap/main.js";

describe("startDesktopMain lifecycle", () => {
  const dirs: string[] = [];
  const servers: net.Server[] = [];

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
          }),
      ),
    );
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function createFakeDaemonPipe(pipePath: string, version: string): Promise<void> {
    return new Promise((resolve) => {
      const server = net.createServer((socket) => {
        const codec = new FrameCodec();
        socket.on("data", (chunk) => {
          for (const frame of codec.push(chunk)) {
            if (frame.channel !== 0) continue;
            const msg = JSON.parse(Buffer.from(frame.payload).toString("utf8")) as { id: number; method: string };
            const result =
              msg.method === "session.hello" ? { daemonVersion: version, pid: process.pid } : { ok: true };
            socket.write(FrameCodec.encodeJson(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }))));
          }
        });
      });
      servers.push(server);
      server.listen(pipePath, () => resolve());
    });
  }

  function createFakeHost(locked = true) {
    const appEvents = new Map<string, Array<() => void>>();
    const winEvents = new Map<string, Array<(...args: unknown[]) => void>>();
    const webEvents = new Map<string, Array<(...args: unknown[]) => void>>();
    const utilityEvents = new Map<string, Array<(...args: unknown[]) => void>>();
    const postedToUtility: unknown[] = [];
    const postedToWeb: unknown[] = [];
    let quitCalls = 0;
    let exitCalls = 0;
    let windowsCreated = 0;

    let destroyedWindow = false;
    const rawWebContents = {
      postMessage: (channel: string, message: unknown) => {
        postedToWeb.push({ channel, message });
      },
      isDestroyed: () => destroyedWindow,
      on: (event: string, listener: (...args: unknown[]) => void) => {
        const list = webEvents.get(event) ?? [];
        list.push(listener);
        webEvents.set(event, list);
      },
    };

    const host: ElectronHost = {
      app: {
        setName: () => undefined,
        setPath: () => undefined,
        requestSingleInstanceLock: () => locked,
        quit: () => {
          quitCalls += 1;
        },
        exit: () => {
          exitCalls += 1;
        },
        whenReady: async () => undefined,
        on: (event, listener) => {
          const list = appEvents.get(event) ?? [];
          list.push(listener);
          appEvents.set(event, list);
        },
      },
      protocol: {
        registerSchemesAsPrivileged: () => undefined,
        handle: () => undefined,
      },
      BrowserWindow: class {
        get webContents() {
          if (destroyedWindow) {
            throw new TypeError("Object has been destroyed");
          }
          return rawWebContents;
        }
        constructor() {
          windowsCreated += 1;
        }
        async loadURL(): Promise<void> {
          for (const listener of webEvents.get("did-finish-load") ?? []) {
            listener();
          }
        }
        focus(): void {}
        show(): void {}
        hide(): void {}
        restore(): void {}
        isMinimized(): boolean {
          return false;
        }
        isVisible(): boolean {
          return true;
        }
        isDestroyed(): boolean {
          return destroyedWindow;
        }
        close(): void {
          destroyedWindow = true;
          for (const listener of winEvents.get("closed") ?? []) {
            listener();
          }
        }
        destroy(): void {
          destroyedWindow = true;
          for (const listener of winEvents.get("closed") ?? []) {
            listener();
          }
        }
        getBounds() {
          return { x: 0, y: 0, width: 1100, height: 800 };
        }
        setBounds(): void {}
        on(event: string, listener: (...args: unknown[]) => void): void {
          const list = winEvents.get(event) ?? [];
          list.push(listener);
          winEvents.set(event, list);
        }
      },
      utilityProcess: {
        fork: () => ({
          postMessage: (message: unknown) => {
            postedToUtility.push(message);
          },
          on: (event: string, listener: (...args: unknown[]) => void) => {
            const list = utilityEvents.get(event) ?? [];
            list.push(listener);
            utilityEvents.set(event, list);
          },
          kill: () => undefined,
        }),
      },
      MessageChannelMain: class {
        port1 = { id: 1 };
        port2 = { id: 2 };
      },
    };

    return {
      host,
      emitApp: (event: string) => {
        for (const listener of appEvents.get(event) ?? []) listener();
      },
      emitWindowClosed: () => {
        destroyedWindow = true;
        for (const listener of winEvents.get("closed") ?? []) listener();
      },
      postedToUtility,
      postedToWeb,
      quitCalls: () => quitCalls,
      exitCalls: () => exitCalls,
      windowsCreated: () => windowsCreated,
    };
  }

  it("opens the primary window before daemon ready, flushes queued port to utility, and quits on window-all-closed", async () => {
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-desktop-main-"));
    dirs.push(profileDir);
    fs.writeFileSync(path.join(profileDir, "session.token"), "tok-test\n", "utf8");
    const pipePath =
      process.platform === "win32"
        ? `\\\\.\\pipe\\ef-test-${process.pid}-${Date.now()}`
        : path.join(profileDir, "daemon.sock");
    await createFakeDaemonPipe(pipePath, "0.0.0+test");

    const fake = createFakeHost(true);
    const runtime = await startDesktopMain(fake.host, {
      appVersion: "0.0.0+test",
      appName: "EF Harness",
      profileDir,
      pipePath,
      viewerRoot: profileDir,
      daemonScript: path.join(profileDir, "missing.js"),
      execPath: process.execPath,
      idleMs: 10_000,
      simStepMs: 50,
      sandboxTier: "C",
      diffNote: "note",
      simTask: false,
      surface: "shell",
    });

    expect(fake.windowsCreated()).toBe(1);
    expect(fake.postedToWeb).toHaveLength(1);
    expect(fake.postedToUtility).toEqual([{ type: "renderer-port", windowId: "window-1" }]);

    fake.emitApp("second-instance");
    expect(runtime.focusCount()).toBe(1);

    expect(() => fake.emitWindowClosed()).not.toThrow();

    fake.emitApp("window-all-closed");
    if (process.platform !== "darwin") {
      expect(fake.quitCalls()).toBe(1);
    }
  });
});
