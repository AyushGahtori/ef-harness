import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FrameCodec } from "@ef-harness/ipc";
import { afterEach, describe, expect, it } from "vitest";
import { embedSearch, parseEmbedParams, readThemeMessage } from "../../src/app/embed.js";
import { LivePreloadPort, type FramePort } from "../../src/app/live-port.js";
import { ProjectsSurface } from "../../src/app/projects-surface.js";
import { createProductShell } from "../../src/app/surfaces.js";

/**
 * Fusion Phase 2, renderer change R1 (embed mode) and milestone M1 (no hard-wired m1 project). The live tests run a
 * real harnessd child process over a real socket with the 5-byte frame codec, the same path the OpenCode plugin's
 * WebContentsView takes through its preload's MessagePort.
 */

function repoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
}

function tsxRegister(): string {
  const require = createRequire(path.join(repoRoot(), "package.json"));
  return pathToFileURL(require.resolve("tsx")).href;
}

function encodeJsonFrame(payload: Buffer): Buffer {
  const out = Buffer.allocUnsafe(5 + payload.byteLength);
  out.writeUInt32BE(payload.byteLength, 0);
  out[4] = 0;
  payload.copy(out, 5);
  return out;
}

async function startDaemon(profile: string, pipe: string): Promise<{ token: string; stop: () => Promise<void> }> {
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
      EF_HARNESS_SIM_TASK: "0",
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
  while (Date.now() < deadline && !fs.existsSync(readyPath)) {
    if (earlyExit !== null) throw new Error(`harnessd exited early (${String(earlyExit)})`);
    await new Promise((r) => setTimeout(r, 50));
  }
  if (!fs.existsSync(readyPath)) throw new Error("harnessd did not become ready");
  return {
    token: fs.readFileSync(path.join(profile, "session.token"), "utf8").trim(),
    stop: async () => {
      if (child.exitCode !== null) return;
      child.kill();
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        setTimeout(resolve, 3_000);
      });
    },
  };
}

/** A real socket to harnessd, handed to the page as the FramePort the preload's MessagePort would be. */
async function bridge(pipe: string, token: string, attach: (port: FramePort) => void): Promise<() => void> {
  const socket = net.connect(pipe);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("error", reject);
  });
  const codec = new FrameCodec();
  const listeners = new Set<(event: { data?: unknown }) => void>();
  let hello = false;
  const helloDone = new Promise<void>((resolve, reject) => {
    socket.on("data", (chunk: Buffer) => {
      if (hello) {
        for (const listener of listeners) listener({ data: `bytes:${chunk.toString("base64")}` });
        return;
      }
      for (const frame of codec.push(chunk)) {
        if (frame.channel !== 0) continue;
        const msg = JSON.parse(Buffer.from(frame.payload).toString("utf8")) as { id?: number; error?: { message?: string } };
        if (msg.id !== 1) continue;
        hello = true;
        if (msg.error) reject(new Error(msg.error.message ?? "session.hello failed"));
        else resolve();
      }
    });
  });
  attach({
    start() {},
    postMessage(message: unknown) {
      if (typeof message !== "string" || !message.startsWith("bytes:")) return;
      socket.write(Buffer.from(message.slice("bytes:".length), "base64"));
    },
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
  });
  socket.write(
    encodeJsonFrame(
      Buffer.from(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session.hello", params: { token, protocol: "1.1", client: "embed-mode-test" } }),
      ),
    ),
  );
  await helloDone;
  for (const listener of listeners) listener({ data: { type: "status", status: "connected" } });
  return () => socket.destroy();
}

function rpc(live: LivePreloadPort): (id: number, method: string, params: Record<string, unknown>) => Promise<unknown> {
  const pending = new Map<string, (body: unknown) => void>();
  live.rpcTaps.add((method, body) => {
    const resolve = pending.get(method);
    if (!resolve) return;
    pending.delete(method);
    resolve(body);
  });
  return (id, method, params) =>
    new Promise((resolve) => {
      pending.set(method, resolve);
      live.postMessage({ jsonrpc: "2.0", id, method, params } as never);
    });
}

async function waitFor<T>(what: string, probe: () => T | null | undefined | false, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("embed mode parameters", () => {
  it("reads tab, project and theme, and refuses anything but a known tab", () => {
    expect(parseEmbedParams("?embed=1&tab=board&project=proj-abc&theme=dark")).toEqual({
      tab: "board",
      projectId: "proj-abc",
      theme: "dark",
    });
    expect(parseEmbedParams("?embed=1")).toEqual({ tab: "office", projectId: null, theme: null });
    expect(parseEmbedParams("?embed=1&tab=projects")?.tab).toBe("projects");
    expect(parseEmbedParams("?tab=office")).toBeNull();
    expect(parseEmbedParams("?embed=1&tab=evil")).toBeNull();
    expect(parseEmbedParams("?embed=1&project=../../x")?.projectId).toBeNull();
    const round = { tab: "canvas" as const, projectId: "proj-1", theme: "light" as const };
    expect(parseEmbedParams(embedSearch(round))).toEqual(round);
    expect(readThemeMessage({ type: "ef-theme", theme: "dark" })).toBe("dark");
    expect(readThemeMessage({ type: "ef-theme", theme: "blue" })).toBeNull();
    expect(readThemeMessage("ef-port")).toBeNull();
  });

  it("renders the All projects rows and turns their buttons into project-named calls", () => {
    const sent: Array<{ method: string; params: Record<string, unknown> }> = [];
    const opened: string[] = [];
    const surface = new ProjectsSurface(
      { postMessage: (message) => sent.push(message as { method: string; params: Record<string, unknown> }) },
      () => undefined,
      { openProject: (id) => opened.push(id) },
    );
    expect(surface.render()).toContain("Reading projects");
    surface.accept({
      projects: [
        { projectId: "proj-a", title: "Kitchen <app>", workspaceDir: "/w/a", phase: "building", open: true, foreground: true,
          building: true, workers: 3, needsYou: 1, needsYouReasons: ["question"], spentMicroUsd: 1_820_000, lastActivityAt: 1 },
        { projectId: "proj-b", title: "Shop", workspaceDir: "/w/b", phase: "paused", open: false, foreground: false,
          building: false, workers: 0, needsYou: 1, needsYouReasons: ["build_paused"], spentMicroUsd: null, lastActivityAt: null },
      ],
    });
    const html = surface.render();
    expect(html).toContain('data-projects-count="2"');
    expect(html).toContain("Kitchen &lt;app&gt;");
    expect(html).toContain("$1.82");
    expect(html).toContain('data-command="projects:pause:proj-a"');
    expect(html).toContain('data-command="projects:resume:proj-b"');
    expect(surface.activate("projects:open:proj-b")).toBe(true);
    expect(surface.activate("projects:pause:proj-a")).toBe(true);
    expect(surface.activate("tab:office")).toBe(false);
    expect(opened).toEqual(["proj-b"]);
    expect(sent.filter((m) => m.method !== "projects.summary")).toEqual([
      expect.objectContaining({ method: "projects.setForeground", params: { projectId: "proj-b" } }),
      expect.objectContaining({ method: "build.pauseAll", params: { projectId: "proj-a" } }),
    ]);
  });
});

describe("embedded panels against a live harnessd", () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  it("a panel pinned to a background project shows that project while another is in front", async () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-embed-"));
    const pipe = path.join(os.tmpdir(), `efh-embed-${String(process.pid)}-${Math.random().toString(16).slice(2, 8)}.sock`);
    const daemon = await startDaemon(profile, pipe);
    cleanups.push(() => fs.rmSync(profile, { recursive: true, force: true }));
    cleanups.push(() => daemon.stop());

    // The plugin side: an unpinned client creates two projects. The second one becomes the foreground.
    const control = new LivePreloadPort();
    cleanups.push(await bridge(pipe, daemon.token, (port) => control.attach(port)));
    const call = rpc(control);
    const a = (await call(10, "project.create", { workspaceDir: path.join(profile, "ws", "a"), title: "Alpha" })) as {
      project: { projectId: string };
    };
    const b = (await call(11, "project.create", { workspaceDir: path.join(profile, "ws", "b"), title: "Beta" })) as {
      project: { projectId: string };
    };
    const alpha = a.project.projectId;
    const beta = b.project.projectId;
    expect(alpha).not.toBe(beta);

    // An unpinned snapshot follows the foreground (Beta); the old m1 identity is gone.
    const unpinnedSnapshots: string[] = [];
    control.onMessage((message) => {
      const params = (message as { method?: string; params?: { snapshot?: { project?: { id?: string } } } }).params;
      if ((message as { method?: string }).method === "snapshot" && params?.snapshot?.project?.id) {
        unpinnedSnapshots.push(params.snapshot.project.id);
      }
    });
    control.postMessage({ jsonrpc: "2.0", id: 12, method: "snapshot.get", params: {} } as never);
    await waitFor("the unpinned snapshot", () => unpinnedSnapshots.length > 0);
    expect(unpinnedSnapshots[0]).toBe(beta);

    // The OpenCode side panel: embed mode, pinned to Alpha, on the All projects tab.
    let shell: ReturnType<typeof createProductShell>["shell"] | null = null;
    let paints = 0;
    cleanups.push(
      await bridge(pipe, daemon.token, (port) => {
        shell = createProductShell(port, () => (paints += 1), {
          embed: { tab: "projects", projectId: alpha, theme: "dark" },
        }).shell;
      }),
    );
    const html = await waitFor("the pinned panel to show Alpha and both project rows", () => {
      const current = shell?.renderHtml() ?? "";
      return current.includes(`data-project="${alpha}"`) && current.includes(`data-project-row="${beta}"`) ? current : null;
    });
    expect(paints).toBeGreaterThan(0);
    expect(html).toContain('data-embed="true"');
    expect(html).toContain('data-theme="dark"');
    // Only the requested surface: no top bar, no left rail (chat), no composer, one tab panel.
    expect(html.match(/role="tabpanel"/g)).toHaveLength(1);
    expect(html).toContain('id="panel-projects"');
    expect(html).not.toContain('data-zone="left-rail"');
    expect(html).not.toContain('role="tablist"');
    expect(html).toContain(`data-project-row="${alpha}"`);
    // The foreground did not move: the pinned panel never switched it.
    const summary = (await call(13, "projects.summary", {})) as { foregroundProjectId: string };
    expect(summary.foregroundProjectId).toBe(beta);
  }, 120_000);
});
