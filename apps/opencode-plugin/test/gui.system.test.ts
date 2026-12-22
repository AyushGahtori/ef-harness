import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { MessageChannel, type MessagePort } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inProcessDaemon, type TestDaemon } from "@ef-harness/test-kit";
import { PRELOAD_CJS } from "../../desktop/src/bootstrap/preload.js";
import { parseEmbedParams } from "../../renderer/src/app/embed.js";
import { PANELS, type EfStatus } from "../src/rpc.js";
import { resolveConfig } from "../src/server/config.js";
import { HarnessdClient } from "../src/server/harnessd/client.js";
import { ProjectMap } from "../src/server/project-map.js";
import { bytesFromPage, EmbedPipeBridge, encodeJsonFrame, FrameSplitter, type BridgePort, type BridgeSocket } from "../src/gui/embed-bridge.js";
import { EmbedRegistry, type EmbedHandle } from "../src/gui/embed-registry.js";
import { checkRequest, embedQuery } from "../src/gui/embed-request.js";
import { rendererSearchDirs, resolveEmbedPaths, type HostPieces } from "../src/gui/paths.js";
import { EF_PORT_PRELOAD, EMBED_PRELOAD_CJS } from "../src/gui/preload.js";
import { notification, pillView, projectBadgeLine, readNotice, readOpenPanel, readRoles, readStatus, statusLine } from "../src/gui/view-model.js";

/**
 * Fusion Phase 2, EF surfaces inside OpenCode: the plugin's GUI and TUI parts. What can run without an OpenCode
 * window runs here: the wording of the header slot and pill, the embed bookkeeping, the preload and embed query
 * against the desktop app's and the renderer's own code, and the panel's harnessd bridge against a real harnessd
 * over a real MessagePort. The WebContentsView itself needs the OpenCode desktop app (pending on Windows).
 */
const quiet = (): void => undefined;

const status = (overrides: Partial<EfStatus> = {}): EfStatus => ({
  connected: true,
  directory: "/work/kitchen",
  projectId: "p-kitchen",
  title: "kitchen-app",
  phase: "building",
  workers: 4,
  needsYou: 2,
  spentMicroUsd: 1_820_000,
  building: true,
  sequence: 12,
  backend: { state: "ready", attempt: 1, maxAutoAttempts: 4, reason: null, code: null, nextRetryAt: null, autoRetry: true },
  models: { known: true, roleModels: 2, connections: 0 },
  budget: { usdSpent: 1.82, usdLimit: null, allowancePct: null, parked: false, parkedReason: null },
  ...overrides,
});

describe("header slot, composer pill and notices", () => {
  it("writes the plan's status line, and says when the backend is not there yet", () => {
    expect(statusLine(status())).toBe("EF · kitchen-app · Build · 4 workers · $1.82 · Inbox 2");
    expect(statusLine(status({ workers: 1, needsYou: 0, spentMicroUsd: null, phase: "plan_preview" }))).toBe("EF · kitchen-app · Plan ready · 1 worker");
    expect(statusLine(undefined)).toBe("EF · starting backend…");
    expect(statusLine(status({ connected: false }))).toBe("EF · reconnecting to the backend…");
    expect(statusLine(status({ projectId: null }))).toBe("EF · ready");
  });

  it("names the model team on the pill and colours it by what the project needs", () => {
    expect(pillView(status(), { discoveryPrimary: "deepseek-v4-pro", worker: "deepseek-v4-flash" })).toEqual({
      label: "Team: deepseek-v4-pro · Workers: deepseek-v4-flash",
      tone: "warning",
    });
    expect(pillView(status({ needsYou: 0 }), {}).tone).toBe("success");
    expect(pillView(status({ needsYou: 0, building: false }), {}).tone).toBeUndefined();
    expect(pillView(undefined, {}).tone).toBe("danger");
  });

  it("writes the sidebar badge from the live project status", () => {
    expect(projectBadgeLine({ phase: "building", workers: 4, needsYou: 2 })).toBe("Build · 4 workers running · 2 needs you");
    expect(projectBadgeLine({ phase: "plan_preview", workers: 1, needsYou: 0 })).toBe("Plan ready · 1 worker running · 0 needs you");
    expect(projectBadgeLine({ phase: null, workers: 0, needsYou: 0 })).toBe("Project · 0 workers running · 0 needs you");
  });

  it("reads RPC answers defensively", () => {
    expect(readStatus({ connected: true, directory: "/d", projectId: "p", workers: "x" })?.workers).toBe(0);
    expect(readStatus({ directory: "/d" })).toBeUndefined();
    const notice = readNotice({ projectId: "p", title: "kitchen-app", reason: "plan_ready", text: "EF needs you: the plan is ready to start.", sessionID: "s1" });
    expect(notice && notification(notice)).toEqual({ title: "kitchen-app needs you", message: "EF needs you: the plan is ready to start." });
    expect(readNotice({ title: "x" })).toBeUndefined();
    expect(readRoles({ roles: { worker: "flash", planner: 3 } })).toEqual({ worker: "flash" });
    expect(readOpenPanel({ panel: "office", directory: "/d" }, PANELS)).toEqual({ panel: "office", directory: "/d", sessionID: null });
    expect(readOpenPanel({ panel: "terminal" }, PANELS)).toBeUndefined();
  });
});

describe("embedded pages", () => {
  it("keeps the desktop app's ef-port preload unchanged and adds only efHost and the theme bridge", () => {
    expect(PRELOAD_CJS.startsWith(EF_PORT_PRELOAD)).toBe(true);
    expect(EMBED_PRELOAD_CJS.startsWith(EF_PORT_PRELOAD)).toBe(true);
    const added = EMBED_PRELOAD_CJS.slice(EF_PORT_PRELOAD.length);
    expect(added).toContain('exposeInMainWorld("efHost"');
    expect(added).toContain('ipcRenderer.send("ef-open-project"');
    expect(added).toContain('{ type: "ef-theme", theme }');
    expect(added).not.toMatch(/require\(|nodeIntegration|process\./);
  });

  it("loads every panel with a query the renderer's embed mode accepts", () => {
    for (const panel of PANELS) {
      const query = embedQuery({ panel, projectId: "proj-1", theme: "dark" });
      const expectedTab = panel === "center" ? "canvas" : panel;
      expect(parseEmbedParams(`?${query}`)).toEqual({ tab: expectedTab, projectId: "proj-1", theme: "dark" });
    }
    expect(parseEmbedParams(`?${embedQuery({ panel: "office", projectId: null, theme: "light" })}`)).toEqual({ tab: "office", projectId: null, theme: "light" });
    expect(() => checkRequest({ panel: "terminal", projectId: null, theme: "light" })).toThrow(/unknown EF panel/);
    expect(() => checkRequest({ panel: "office", projectId: "../x", theme: "light" })).toThrow(/invalid/);
  });

  it("keeps one page per window, panel and project, so a reopened panel keeps its state", () => {
    const disposed: string[] = [];
    let made = 0;
    const handle = (): EmbedHandle => {
      made += 1;
      const id = `e${made}`;
      return { id, dispose: () => disposed.push(id), setTheme: () => undefined };
    };
    const registry = new EmbedRegistry(2);
    const office = registry.open({ window: 1, panel: "office", projectId: "a" }, handle);
    expect(registry.open({ window: 1, panel: "office", projectId: "a" }, handle)).toBe(office);
    registry.open({ window: 1, panel: "office", projectId: "b" }, handle);
    registry.open({ window: 2, panel: "office", projectId: "a" }, handle);
    expect(made).toBe(3);
    // Over the per-window limit, the least recently used page goes first.
    registry.open({ window: 1, panel: "board", projectId: "a" }, handle);
    expect(disposed).toEqual(["e1"]);
    expect(registry.releaseWindow(1)).toBe(2);
    expect(registry.size).toBe(1);
  });

  it("finds harnessd where the server part does", () => {
    const host: HostPieces = {
      platform: "linux",
      homedir: "/home/someone",
      username: "some one",
      join: path.join,
      dirname: path.dirname,
      exists: () => false,
      resolve: path.resolve,
      sha256Hex: (value) => createHash("sha256").update(value).digest("hex"),
    };
    // The server part follows the real platform and home folder; with the same overrides, both must agree exactly.
    // The installed profile, the dev profile, some other folder, and an explicit pipe.
    const local = path.join(os.tmpdir(), "ef-local");
    for (const env of [
      { LOCALAPPDATA: local, EF_HARNESS_PROFILE: path.join(local, "EFHarness") },
      { LOCALAPPDATA: local, EF_HARNESS_PROFILE: path.join(local, "EFHarness-dev") },
      { EF_HARNESS_PROFILE: "/p" },
      { EF_HARNESS_PROFILE: "/p", EF_HARNESS_PIPE: "/p/x.sock" },
    ]) {
      const server = resolveConfig({}, env, []);
      const gui = resolveEmbedPaths({}, env, { ...host, platform: process.platform, username: os.userInfo().username }, []);
      expect(gui.profileDir).toBe(server.profileDir);
      expect(gui.pipePath).toBe(server.pipePath);
      expect(gui.tokenPath).toBe(server.tokenPath);
    }
    expect(resolveEmbedPaths({}, {}, host, []).profileDir).toBe(path.join("/home/someone", ".local", "share", "EFHarness"));
    const windows = resolveEmbedPaths({}, { LOCALAPPDATA: "C:/Users/a/AppData/Local" }, { ...host, platform: "win32" }, []);
    expect(windows.pipePath).toBe("\\\\.\\pipe\\efharness-some_one");
    const found = resolveEmbedPaths({}, {}, { ...host, exists: (file) => file === path.join("/opt/ef", "resources", "ef-renderer", "index.html") }, ["/opt/ef/bin"]);
    expect(found.rendererIndex).toBe(path.join("/opt/ef", "resources", "ef-renderer", "index.html"));
  });

  it("finds the source renderer from the plugin directory when the packaged renderer dir is missing", () => {
    const pluginDir = path.join("/work", "ef-harness", "apps", "opencode-plugin");
    const index = path.join("/work", "ef-harness", "apps", "renderer", "dist", "app", "index.html");
    const host: HostPieces = {
      platform: "win32",
      homedir: "/home/someone",
      username: "someone",
      join: path.join,
      dirname: path.dirname,
      exists: (file) => file === index,
      resolve: path.resolve,
      sha256Hex: (value) => createHash("sha256").update(value).digest("hex"),
    };
    const dirs = rendererSearchDirs({
      pluginDir,
      here: "/home/someone",
      execDir: path.join("/electron", "dist"),
      resourcesDir: path.join("/electron", "dist", "resources"),
      cwd: "/home/someone",
    });
    expect(dirs[0]).toBe(pluginDir);
    const found = resolveEmbedPaths({}, { EF_HARNESS_RENDERER_DIR: path.join("/missing", "ef-renderer") }, host, dirs);
    expect(found.rendererIndex).toBe(index);
  });

  it("splits framed bytes across chunk boundaries", () => {
    const frames = [encodeJsonFrame({ a: 1 }), encodeJsonFrame({ b: "two" })];
    const joined = new Uint8Array(frames[0]!.byteLength + frames[1]!.byteLength);
    joined.set(frames[0]!, 0);
    joined.set(frames[1]!, frames[0]!.byteLength);
    const splitter = new FrameSplitter();
    expect(splitter.push(joined.subarray(0, 7))).toEqual([]);
    const out = splitter.push(joined.subarray(7));
    expect(out.map((frame) => JSON.parse(new TextDecoder().decode(frame.payload)) as unknown)).toEqual([{ a: 1 }, { b: "two" }]);
    expect(bytesFromPage({ type: "bytes", encoding: "base64", payload: Buffer.from([1, 2]).toString("base64") })).toEqual(new Uint8Array([1, 2]));
    expect(bytesFromPage("bytes:AQI=")).toEqual(new Uint8Array([1, 2]));
    expect(bytesFromPage({ type: "status" })).toBeNull();
  });
});

/** A Node `MessagePort` as the bridge's port: the same message shape as Electron's `MessagePortMain`. */
function nodePort(port: MessagePort): BridgePort {
  return {
    start: () => port.start(),
    postMessage: (message) => port.postMessage(message),
    onMessage: (listener) => port.on("message", listener),
    onClose: (listener) => port.on("close", listener),
    close: () => port.close(),
  };
}

/** The page's end: what the renderer's `LivePreloadPort` sends and reads. */
class PageSide {
  readonly statuses: string[] = [];
  private readonly splitter = new FrameSplitter();
  private readonly replies = new Map<number, Record<string, unknown>>();
  private readonly waiters = new Map<number, (message: Record<string, unknown>) => void>();
  readonly batches: Array<Record<string, unknown>> = [];

  constructor(private readonly port: MessagePort) {
    port.on("message", (data: unknown) => {
      const record = data as { type?: string; status?: string; payload?: string };
      if (record.type === "status" && record.status) this.statuses.push(record.status);
      if (record.type !== "bytes" || !record.payload) return;
      for (const frame of this.splitter.push(new Uint8Array(Buffer.from(record.payload, "base64")))) {
        const message = JSON.parse(new TextDecoder().decode(frame.payload)) as Record<string, unknown>;
        if (typeof message.id === "number") {
          this.replies.set(message.id, message);
          this.waiters.get(message.id)?.(message);
          this.waiters.delete(message.id);
        }
        if (message.method === "events.batch") this.batches.push(message.params as Record<string, unknown>);
      }
    });
  }

  send(id: number, method: string, params: Record<string, unknown> = {}): void {
    const frame = encodeJsonFrame({ jsonrpc: "2.0", id, method, params });
    this.port.postMessage({ type: "bytes", encoding: "base64", payload: Buffer.from(frame).toString("base64") });
  }

  /** Resolves when the page receives the reply to `id` (at once if it already arrived). */
  reply(id: number): Promise<Record<string, unknown>> {
    const known = this.replies.get(id);
    if (known) return Promise.resolve(known);
    return new Promise((resolve) => this.waiters.set(id, resolve));
  }
}

describe("an EF panel's line to a real harnessd", () => {
  let daemon: TestDaemon;
  const bridges: EmbedPipeBridge[] = [];
  const clients: HarnessdClient[] = [];

  // One daemon per test, closed in afterEach: the kit removes the daemon's profile folder right after each test.
  beforeEach(async () => {
    daemon = await inProcessDaemon();
  });
  afterEach(async () => {
    for (const bridge of bridges.splice(0)) bridge.stop();
    for (const client of clients.splice(0)) await client.close().catch(() => undefined);
    await daemon?.close();
  });

  function openPanel(): PageSide {
    const channel = new MessageChannel();
    const bridge = new EmbedPipeBridge(
      nodePort(channel.port1),
      {
        connect: (pipePath) => net.connect(pipePath) as unknown as BridgeSocket,
        readToken: (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : null),
      },
      { pipePath: daemon.pipePath, tokenPath: path.join(daemon.profileDir, "session.token"), retryMs: 100 },
    );
    bridges.push(bridge);
    const page = new PageSide(channel.port2);
    bridge.start();
    return page;
  }

  it("answers a page's calls, including one sent before the hello finished", async () => {
    const page = openPanel();
    page.send(7, "daemon.status");
    const reply = await page.reply(7);
    expect(page.statuses).toContain("connected");
    expect(typeof (reply.result as Record<string, unknown>).latestSeq).toBe("number");
  });

  it("shows a background project's own snapshot while another project is in front", async () => {
    const folders = ["front", "back"].map((name) => {
      const folder = path.join(daemon.profileDir, "folders", name);
      // project.create runs `git init` when the folder has no .git; a fast test may not spawn, so the folder carries a marker.
      fs.mkdirSync(path.join(folder, ".git"), { recursive: true });
      return folder;
    });
    const ids: string[] = [];
    for (const folder of folders) {
      const client = new HarnessdClient(
        {
          pipePath: daemon.pipePath,
          profileDir: daemon.profileDir,
          tokenPath: path.join(daemon.profileDir, "session.token"),
          autoLaunch: false,
          nodePath: process.execPath,
          daemonEntry: undefined,
          daemonVersion: undefined,
          launchTimeoutMs: 30_000,
          turnTimeoutMs: 60_000,
          logFile: undefined,
        },
        quiet,
      );
      clients.push(client);
      await client.connect();
      const projects = new ProjectMap(client, folder, quiet);
      await projects.ensureKnown();
      ids.push(projects.projectId as string);
    }
    const [front, back] = ids as [string, string];
    expect(front).not.toBe(back);

    // The window brings `front` forward; the panel was opened for `back` and names it on every call.
    const page = openPanel();
    page.send(1, "projects.setForeground", { projectId: front });
    await page.reply(1);
    page.send(2, "snapshot.get", { projectId: back });
    const snapshot = (await page.reply(2)).result as Record<string, unknown>;
    expect(JSON.stringify(snapshot)).toContain(back);
    page.send(3, "projects.summary");
    const summary = (await page.reply(3)).result as { foregroundProjectId?: string; projects: Array<{ projectId: string; foreground: boolean }> };
    expect(summary.projects.find((row) => row.foreground)?.projectId).toBe(front);
  });
});
