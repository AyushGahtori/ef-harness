import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { InMemoryMainShell, InMemoryScreenPort, InMemoryTrayLifecycle } from "../windows/electron-ports.js";
import { PopOutWindowCoordinator } from "../windows/pop-out-window-coordinator.js";
import { SharedHarnessdStream } from "../windows/shared-harnessd-stream.js";
import { MAX_POP_OUT_WINDOWS, type DipRect, type HarnessdEvent, type ManagedWindow, type PopOutResult, type PopOutView, type ThemeName } from "../windows/types.js";
import { bindBranchUpdates, type UpdateStatus } from "../updater/branch-update.js";
import { mountDesktopLifecycle, type MountedDesktopLifecycle } from "../main.js";
import { ensureHarnessd, launchDetachedAsync } from "./launch.js";
import { callDaemon, probeDaemon } from "./probe.js";
import { M1_PRELOAD_CONTRACT, PRELOAD_CJS } from "./preload.js";
import {
  ELECTRON_SECURITY_DEFAULTS,
  M1_CONTENT_SECURITY_POLICY,
  PRELOAD_EXPOSES,
  SHELL_CONTENT_SECURITY_POLICY,
} from "./security.js";

export interface DesktopOptions {
  readonly appVersion: string;
  readonly appName: string;
  readonly profileDir: string;
  readonly pipePath: string;
  readonly viewerRoot: string;
  readonly daemonScript: string;
  readonly execPath: string;
  readonly idleMs: number;
  readonly simStepMs: number;
  readonly sandboxTier: string;
  readonly diffNote: string;
  readonly simTask: boolean;
  readonly surface: "shell" | "m1";
  readonly repoRoot?: string;
}

interface WebContentsLike {
  postMessage(channel: string, message: unknown, transfer?: readonly unknown[]): void;
  send?(channel: string, message: unknown): void;
  isDestroyed?(): boolean;
  on(event: "did-finish-load", listener: () => void): void;
  on(
    event: "did-fail-load",
    listener: (event: unknown, errorCode: number, errorDescription: string, validatedURL: string) => void,
  ): void;
  on(
    event: "render-process-gone",
    listener: (event: unknown, details?: { readonly reason?: string }) => void,
  ): void;
  forcefullyCrashRenderer?: () => void;
}

interface BrowserWindowLike {
  webContents: WebContentsLike;
  loadURL(url: string): Promise<void>;
  focus(): void;
  show(): void;
  hide(): void;
  restore(): void;
  isMinimized(): boolean;
  isVisible(): boolean;
  isDestroyed(): boolean;
  close(): void;
  destroy(): void;
  getBounds(): DipRect;
  setBounds(bounds: DipRect): void;
  on(event: "closed", listener: () => void): void;
}

interface UtilityLike {
  postMessage(message: unknown, transfer?: readonly unknown[]): void;
  on(event: "message", listener: (event: unknown) => void): void;
  on(event: "exit", listener: (code: number) => void): void;
  stderr?: NodeJS.ReadableStream;
  kill(): void;
}

export interface ElectronHost {
  app: {
    setName(name: string): void;
    setPath(name: string, value: string): void;
    requestSingleInstanceLock(): boolean;
    quit(): void;
    exit(code: number): void;
    whenReady(): Promise<void>;
    on(event: "second-instance", listener: () => void): void;
    on(event: "window-all-closed", listener: () => void): void;
    on(event: "render-process-gone", listener: () => void): void;
    relaunch?(): void;
  };
  ipcMain?: {
    on(channel: string, listener: () => void): void;
  };
  protocol: {
    registerSchemesAsPrivileged(
      schemes: ReadonlyArray<{ scheme: string; privileges: Record<string, boolean> }>,
    ): void;
    handle(scheme: string, handler: (request: { url: string }) => Response): void;
  };
  BrowserWindow: new (options: {
    x?: number;
    y?: number;
    width: number;
    height: number;
    show: boolean;
    webPreferences: {
      contextIsolation: boolean;
      nodeIntegration: boolean;
      sandbox: boolean;
      preload: string;
    };
  }) => BrowserWindowLike;
  utilityProcess: {
    fork(
      modulePath: string,
      args: readonly string[],
      options: { serviceName: string; stdio: "pipe"; env: NodeJS.ProcessEnv },
    ): UtilityLike;
  };
  MessageChannelMain: new () => { port1: unknown; port2: unknown };
}

export interface DesktopRuntime {
  readonly security: typeof ELECTRON_SECURITY_DEFAULTS;
  focusCount(): number;
  crashRenderer(): void;
  popOut(view: PopOutView): PopOutResult;
}

const VIEWER_FILES = new Set(["index.html", "viewer.css", "viewer-client.js"]);
const SHELL_FILES = new Set(["index.html", "app.js", "app.css"]);

export async function startDesktopMain(host: ElectronHost, options: DesktopOptions): Promise<DesktopRuntime> {
  host.protocol.registerSchemesAsPrivileged([
    {
      scheme: "ef-m1",
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
    },
  ]);
  host.app.setPath("userData", path.join(options.profileDir, "electron-user-data"));
  host.app.setName(options.appName);
  const locked = host.app.requestSingleInstanceLock();
  if (!locked) {
    host.app.quit();
    host.app.exit(0);
    return {
      security: ELECTRON_SECURITY_DEFAULTS,
      focusCount: () => 0,
      crashRenderer: () => undefined,
      popOut: (view) => ({
        ok: false,
        action: "rejected",
        reason: "popout-cap",
        limit: MAX_POP_OUT_WINDOWS,
        view,
      }),
    };
  }
  let focusCount = 0;
  let windowRef: BrowserWindowLike | null = null;
  let utility: UtilityLike | null = null;
  let crashes = 0;
  let recovering = false;
  let windowsReady = false;
  let pendingFocus = false;
  let quitting = false;
  let windowSeq = 0;
  let daemonReadyPromise: Promise<void> | null = null;
  const pendingPorts: Array<{ windowId: string; port: unknown }> = [];
  let openWindow: () => Promise<BrowserWindowLike> = () => Promise.reject(new Error("window is not ready"));
  let restart: () => Promise<void> = () => Promise.resolve();

  const attachPortToUtility = (windowId: string, port: unknown): void => {
    if (utility) {
      utility.postMessage({ type: "renderer-port", windowId }, [port]);
      return;
    }
    pendingPorts.push({ windowId, port });
  };

  host.app.on("second-instance", () => {
    focusCount += 1;
    logBoot(options.profileDir, "second_instance");
    const file = path.join(options.profileDir, "logs", "second-instance.log");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${Date.now()} focus\n`);
    if (!windowsReady) {
      pendingFocus = true;
      return;
    }
    void restart().catch(() => undefined);
    const win = windowRef;
    if (!win || win.isDestroyed()) {
      void openWindow();
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  host.app.on("window-all-closed", () => {
    logBoot(options.profileDir, "window_all_closed");
    const file = path.join(options.profileDir, "logs", "window-closed.log");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${Date.now()} window closed; harnessd stays detached\n`);
    if (process.platform !== "darwin") {
      quitting = true;
      try {
        utility?.kill();
      } catch {
        // Utility may already be stopped.
      }
      host.app.quit();
    }
  });
  host.app.on("render-process-gone", () => {
    const file = path.join(options.profileDir, "logs", "renderer-crash.log");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${Date.now()} app render-process-gone\n`);
  });
  await host.app.whenReady();
  logBoot(options.profileDir, "app_ready", { surface: options.surface, appVersion: options.appVersion });
  host.protocol.handle("ef-m1", (request) => serveViewer(options, request.url));
  const preloadPath = writePreload(options.profileDir);
  const tokenFile = path.join(options.profileDir, "session.token");
  restart = () => {
    if (!daemonReadyPromise) {
      daemonReadyPromise = ensureRunning(options, tokenFile).finally(() => {
        daemonReadyPromise = null;
      });
    }
    return daemonReadyPromise;
  };
  const bootDaemon = restart();
  const stream = new SharedHarnessdStream();
  let coordinator: PopOutWindowCoordinator | null = null;
  const updateTargets = new Set<WebContentsLike>();
  let latestUpdate: UpdateStatus | null = null;
  const rememberContents = (contents: WebContentsLike): void => {
    if (contents.isDestroyed?.()) return;
    updateTargets.add(contents);
    if (latestUpdate) contents.send?.("ef-update-status", latestUpdate);
  };
  const sendUpdate = (status: UpdateStatus): void => {
    latestUpdate = status;
    for (const contents of updateTargets) {
      if (contents.isDestroyed?.()) {
        updateTargets.delete(contents);
        continue;
      }
      contents.send?.("ef-update-status", status);
    }
  };
  openWindow = async () => {
    const created = new host.BrowserWindow({
      width: 1100,
      height: 800,
      show: true,
      webPreferences: {
        ...ELECTRON_SECURITY_DEFAULTS,
        preload: preloadPath,
      },
    });
    windowRef = created;
    // Capture webContents up front: Electron destroys the BrowserWindow before firing "closed",
    // so reading created.webContents inside "closed" throws TypeError: Object has been destroyed.
    const contents = created.webContents;
    created.on("closed", () => {
      if (windowRef === created) windowRef = null;
      updateTargets.delete(contents);
    });
    contents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
      logBoot(options.profileDir, "did_fail_load", { errorCode, errorDescription, validatedURL });
    });
    contents.on("render-process-gone", (_event, details) => {
      if (details?.reason === "clean-exit" || recovering) return;
      crashes += 1;
      if (crashes > 3) return;
      recovering = true;
      const logFile = path.join(options.profileDir, "logs", "renderer-crash.log");
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      fs.appendFileSync(logFile, `${Date.now()} webContents render-process-gone\n`);
      const crashed = created;
      let replacement = false;
      void openWindow()
        .then(() => {
          replacement = true;
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : "renderer reopen failed";
          const file = path.join(options.profileDir, "logs", "renderer-reopen.log");
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.appendFileSync(file, `${message}\n`);
        })
        .finally(() => {
          if (replacement && !crashed.isDestroyed()) crashed.destroy();
          recovering = false;
        });
    });
    contents.on("did-finish-load", () => {
      logBoot(options.profileDir, "did_finish_load");
      rememberContents(contents);
      const channel = new host.MessageChannelMain();
      windowSeq += 1;
      const windowId = `window-${windowSeq}`;
      attachPortToUtility(windowId, channel.port1);
      contents.postMessage(M1_PRELOAD_CONTRACT.channel, null, [channel.port2]);
    });
    await created.loadURL("ef-m1://viewer/index.html");
    return created;
  };
  windowsReady = true;
  const primary = await openWindow();
  logBoot(options.profileDir, "window_opened");
  if (pendingFocus) {
    pendingFocus = false;
    if (primary.isMinimized()) primary.restore();
    primary.show();
    primary.focus();
  }
  await bootDaemon;
  logBoot(options.profileDir, "daemon_ready");

  const startUtility = (): UtilityLike => {
    const nextUtility = forkUtility(host, options);
    logBoot(options.profileDir, "utility_forked");
    while (pendingPorts.length > 0) {
      const nextPort = pendingPorts.shift();
      if (nextPort) {
        nextUtility.postMessage({ type: "renderer-port", windowId: nextPort.windowId }, [nextPort.port]);
      }
    }
    nextUtility.on("message", (event: unknown) => {
      const data = messageData(event);
      if (data && typeof data === "object" && (data as { type?: string }).type === "daemon-down") {
        void restart();
      }
      if (data && typeof data === "object" && (data as { type?: string }).type === "harnessd-event") {
        const harnessEvent = (data as { event?: unknown }).event;
        if (isHarnessdEvent(harnessEvent)) stream.publish(harnessEvent);
      }
    });
    nextUtility.on("exit", (code: number) => {
      logBoot(options.profileDir, "utility_exit", { code, quitting });
      if (quitting || utility !== nextUtility) return;
      utility = null;
      void restart()
        .then(() => {
          if (!quitting && !utility) utility = startUtility();
        })
        .catch(() => undefined);
    });
    if (nextUtility.stderr) {
      nextUtility.stderr.on("data", (chunk: string | Buffer) => {
        const file = path.join(options.profileDir, "logs", "utility.stderr.log");
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, chunk);
      });
    }
    return nextUtility;
  };
  utility = startUtility();
  const screen = new InMemoryScreenPort([
    {
      id: 1,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      scaleFactor: 1,
      primary: true,
    },
  ]);
  const managedMain = new ElectronManagedWindow("main", primary);
  primary.on("closed", () => {
    coordinator?.onPrimaryWindowClose();
  });
  coordinator = new PopOutWindowCoordinator({
    screen,
    factory: {
      create(spec) {
        const native = new host.BrowserWindow({
          x: spec.bounds.x,
          y: spec.bounds.y,
          width: spec.bounds.width,
          height: spec.bounds.height,
          show: true,
          webPreferences: {
            ...ELECTRON_SECURITY_DEFAULTS,
            preload: preloadPath,
          },
        });
        const nativeContents = native.webContents;
        native.on("closed", () => {
          updateTargets.delete(nativeContents);
        });
        nativeContents.on("did-finish-load", () => {
          rememberContents(nativeContents);
          const channel = new host.MessageChannelMain();
          attachPortToUtility(spec.id, channel.port1);
          nativeContents.postMessage(M1_PRELOAD_CONTRACT.channel, null, [channel.port2]);
        });
        void native.loadURL("ef-m1://viewer/index.html");
        return new ElectronManagedWindow(spec.id, native);
      },
    },
    stream,
    shell: new InMemoryMainShell(),
    tray: new InMemoryTrayLifecycle(),
    main: managedMain,
  });
  const security = {
    ...ELECTRON_SECURITY_DEFAULTS,
    preload: preloadPath,
    csp: options.surface === "shell" ? SHELL_CONTENT_SECURITY_POLICY : M1_CONTENT_SECURITY_POLICY,
    preloadExposes: PRELOAD_EXPOSES,
    preloadContract: M1_PRELOAD_CONTRACT,
  };
  (globalThis as { __EF_M1_SECURITY__?: unknown }).__EF_M1_SECURITY__ = security;
  (globalThis as { __EF_DESKTOP_LIFECYCLE__?: MountedDesktopLifecycle }).__EF_DESKTOP_LIFECYCLE__ =
    mountDesktopLifecycle({
      profileDir: options.profileDir,
      appVersion: options.appVersion,
      pipePath: options.pipePath,
    });
  bindBranchUpdates({
    repoRoot: options.repoRoot,
    ipcMain: host.ipcMain,
    send: sendUpdate,
    parkDaemon: async () => {
      await callDaemon(options.pipePath, tokenFile, "daemon.parkAndExit", { op_id: `update-${Date.now()}` }, 10_000);
    },
    relaunch: () => {
      if (!host.app.relaunch) {
        sendUpdate({
          phase: "error",
          branch: "",
          behind: 0,
          message: "Update is built. Restart EF Harness to use it.",
        });
        return;
      }
      process.env.EF_HARNESS_FORCE_DAEMON_RESTART = "1";
      host.app.relaunch();
      host.app.quit();
    },
  });
  return {
    security: ELECTRON_SECURITY_DEFAULTS,
    focusCount: () => focusCount,
    crashRenderer: () => {
      windowRef?.webContents.forcefullyCrashRenderer?.();
    },
    popOut: (view) =>
      coordinator?.popOut(view) ?? {
        ok: false,
        action: "rejected",
        reason: "popout-cap",
        limit: MAX_POP_OUT_WINDOWS,
        view,
      },
  };
}

async function ensureRunning(options: DesktopOptions, tokenFile: string): Promise<void> {
  logBoot(options.profileDir, "daemon_ensure_start");
  await ensureHarnessd({
    appVersion: options.appVersion,
    // A cold Electron-as-Node load of harnessd on Windows can pass 2 minutes before the pipe listens.
    timeoutMs: 240_000,
    forceRestart: process.env.EF_HARNESS_FORCE_DAEMON_RESTART === "1",
    probe: () => probeDaemon(options.pipePath, tokenFile),
    parkAndExit: async () => {
      logBoot(options.profileDir, "daemon_park_existing");
      await callDaemon(options.pipePath, tokenFile, "daemon.parkAndExit", { op_id: `park-${Date.now()}` });
    },
    waitUntilGone: async (pid: number) => {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        if (!alive(pid)) return;
        await delay(50);
      }
    },
    spawn: async () => {
      logBoot(options.profileDir, "daemon_spawn");
      await launchDetachedAsync({
        command: options.execPath,
        args: [options.daemonScript],
        env: daemonEnv(options),
      });
    },
  });
}

function daemonEnv(options: DesktopOptions): NodeJS.ProcessEnv {
  return {
    ...process.env,
    EF_HARNESS_PROFILE: options.profileDir,
    EF_HARNESS_PIPE: options.pipePath,
    EF_HARNESS_DAEMON_VERSION: options.appVersion,
    EF_HARNESS_APP_VERSION: options.appVersion,
    EF_HARNESS_SIM_TASK: options.simTask ? "1" : "0",
    EF_HARNESS_SIM_STEP_MS: String(options.simStepMs),
    EF_HARNESS_IDLE_MS: String(options.idleMs),
    EF_HARNESS_SANDBOX_TIER: options.sandboxTier,
    EF_HARNESS_DIFF_NOTE: options.diffNote,
    ELECTRON_RUN_AS_NODE: "1",
  };
}

function forkUtility(host: ElectronHost, options: DesktopOptions): UtilityLike {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    EF_HARNESS_PROFILE: options.profileDir,
    EF_HARNESS_PIPE: options.pipePath,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const bundled = path.join(path.dirname(fileURLToPath(import.meta.url)), "pipe-client.js");
  const modulePath = bundled;
  return host.utilityProcess.fork(modulePath, [], {
    serviceName: "ef-m1-pipe",
    stdio: "pipe",
    env,
  });
}

function writePreload(profileDir: string): string {
  const file = path.join(profileDir, "preload.cjs");
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(file, PRELOAD_CJS);
  return file;
}

function serveViewer(options: DesktopOptions, requestUrl: string): Response {
  const allowed = options.surface === "shell" ? SHELL_FILES : VIEWER_FILES;
  const name = path.basename(new URL(requestUrl).pathname);
  if (!allowed.has(name)) return new Response("not found", { status: 404 });
  const file = path.join(options.viewerRoot, name);
  const type = name.endsWith(".css") ? "text/css" : name.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8";
  const policy = options.surface === "shell" ? SHELL_CONTENT_SECURITY_POLICY : M1_CONTENT_SECURITY_POLICY;
  return new Response(fs.readFileSync(file), {
    headers: {
      "content-type": type,
      "content-security-policy": policy,
    },
  });
}

class ElectronManagedWindow implements ManagedWindow {
  theme: ThemeName = "light";
  focusMode = false;
  focusCount = 0;

  constructor(
    readonly id: string,
    private readonly native: BrowserWindowLike,
  ) {}

  focus(): void {
    this.focusCount += 1;
    this.native.focus();
  }

  close(): void {
    this.native.close();
  }

  destroy(): void {
    this.native.destroy();
  }

  hide(): void {
    this.native.hide();
  }

  show(): void {
    this.native.show();
  }

  isDestroyed(): boolean {
    return this.native.isDestroyed();
  }

  isVisible(): boolean {
    return this.native.isVisible();
  }

  getBounds(): DipRect {
    return this.native.getBounds();
  }

  setBounds(bounds: DipRect): void {
    this.native.setBounds(bounds);
  }

  setTheme(theme: ThemeName): void {
    this.theme = theme;
  }

  setFocusMode(enabled: boolean): void {
    this.focusMode = enabled;
  }

  on(event: "closed", listener: () => void): void {
    this.native.on(event, listener);
  }
}

function isHarnessdEvent(value: unknown): value is HarnessdEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.seq === "number" &&
    Number.isInteger(record.seq) &&
    typeof record.type === "string" &&
    typeof record.projectId === "string" &&
    record.payload !== null &&
    typeof record.payload === "object" &&
    !Array.isArray(record.payload)
  );
}

function messageData(event: unknown): unknown {
  if (event && typeof event === "object" && "data" in event) return (event as { data: unknown }).data;
  return event;
}

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function logBoot(profileDir: string, step: string, detail?: Record<string, unknown>): void {
  try {
    const file = path.join(profileDir, "logs", "desktop-boot.jsonl");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ ts: Date.now(), step, ...detail })}\n`);
  } catch {
    // Diagnostics must never prevent app startup.
  }
}
