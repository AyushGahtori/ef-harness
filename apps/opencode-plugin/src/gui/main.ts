import type { MainContext } from "@opencode/plugin/gui/main";
import type { MessagePortMain, WebContentsView } from "electron";
import { readSelectMessage } from "../chat-target.js";
import { EfEmbeds } from "./contract.js";
import type { EmbedRequest } from "./embed-request.js";
import { EmbedPipeBridge, type BridgePort, type BridgeSocket, type EmbedBridgeIo } from "./embed-bridge.js";
import { EmbedRegistry, type EmbedHandle } from "./embed-registry.js";
import { checkRequest, embedQuery, PROJECT_ID } from "./embed-request.js";
import { rendererSearchDirs, resolveEmbedPaths, type EmbedPaths } from "./paths.js";
import { EMBED_CHANNELS, EMBED_PRELOAD_CJS, PREVIEW_GUEST_PRELOAD_CJS } from "./preload.js";
import { enforceGuestPreferences, PREVIEW_PICK_CHANNEL, previewPickHandler, type PreviewOwner } from "./preview-pick.js";

/**
 * The EF plugin's Electron-main part (fusion plan D8, `src/gui/main.ts`). For each EF panel a window shows, it
 * creates one `WebContentsView` that loads the unchanged EF renderer in embed mode
 * (`index.html?embed=1&tab=<panel>&project=<id>&theme=<mode>`), with our own sandboxed preload, and hands the page a
 * `MessagePort` bridged to harnessd's pipe. The view is placed in the window's layout with `ctx.embeds.create`.
 *
 * Node built-ins and Electron load lazily inside `main`: the same bundle also loads in every window.
 */

function missingRendererPage(): string {
  const body =
    "<!doctype html><meta charset=utf-8><title>EF Harness</title>" +
    "<body style=\"font:14px system-ui;padding:24px\"><p>The EF Harness renderer build was not found.</p>" +
    "<p>Build it with <code>pnpm --filter @ef-harness/renderer build</code>, or set the plugin option <code>rendererDir</code>.</p></body>";
  return `data:text/html;charset=utf-8,${encodeURIComponent(body)}`;
}

export async function main(ctx: MainContext): Promise<void> {
  const electron = await load<typeof import("electron")>("electron");
  const fs = await load<typeof import("node:fs")>("node:fs");
  const net = await load<typeof import("node:net")>("node:net");
  const crypto = await load<typeof import("node:crypto")>("node:crypto");
  const os = await load<typeof import("node:os")>("node:os");
  const path = await load<typeof import("node:path")>("node:path");
  const here = typeof __dirname === "string" ? __dirname : process.cwd();
  const startDirs = rendererSearchDirs({
    pluginDir: process.env.EF_HARNESS_PLUGIN_DIR,
    here,
    execDir: path.dirname(process.execPath),
    resourcesDir: process.resourcesPath,
    cwd: process.cwd(),
  });
  const paths: EmbedPaths = resolveEmbedPaths(
    ctx.options,
    process.env,
    {
      platform: process.platform,
      homedir: os.homedir(),
      username: safeUsername(os),
      join: path.join,
      dirname: path.dirname,
      exists: (file) => fs.existsSync(file),
      resolve: path.resolve,
      sha256Hex: (text) => crypto.createHash("sha256").update(text).digest("hex"),
    },
    startDirs,
  );
  const log = (message: string, data?: Record<string, unknown>): void => ctx.log.write("info", message, data);
  if (!paths.rendererIndex) ctx.log.write("warn", "ef-harness renderer build not found", { startDirs });

  fs.mkdirSync(paths.profileDir, { recursive: true });
  const preloadPath = path.join(paths.profileDir, "opencode-embed-preload.cjs");
  fs.writeFileSync(preloadPath, EMBED_PRELOAD_CJS);
  const guestPreloadPath = path.join(paths.profileDir, "opencode-preview-guest-preload.cjs");
  fs.writeFileSync(guestPreloadPath, PREVIEW_GUEST_PRELOAD_CJS);

  const io: EmbedBridgeIo = {
    connect: (pipePath) => net.connect(pipePath) as unknown as BridgeSocket,
    readToken: (tokenPath) => {
      try {
        const token = fs.readFileSync(tokenPath, "utf8").trim();
        return token.length > 0 ? token : null;
      } catch {
        return null;
      }
    },
    log,
  };

  const registry = new EmbedRegistry<EmbedHandle>();
  // The Preview embeds, by their WebContents id: a pick from a Preview guest goes to the embed that hosts the guest.
  const previewOwners = new Map<number, PreviewOwner>();
  let counter = 0;
  // Each window's last backend report, so an embed made later knows the step at once.
  const windowBackends = new Map<number, { state: string; step: string; reason: string }>();
  // Each window's last theme colours, so an embed made later starts in them (R18).
  const windowColors = new Map<number, Readonly<Record<string, string>>>();
  const windowStill = new Map<number, boolean>();

  const createEmbed = (request: EmbedRequest, windowId: number): EmbedHandle => {
    const window = ctx.windows.get(windowId);
    if (!window) throw new Error("the calling window is gone");
    const view: WebContentsView = new electron.WebContentsView({
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        partition: "persist:ef-harness",
        // Preview and unified EF Center embeds may host the Preview <webview>; every other embed keeps the tag off.
        webviewTag: request.panel === "preview" || request.panel === "center",
      },
    });
    const contents = view.webContents;
    const ownerKey = contents.id;
    let bridge: EmbedPipeBridge | null = null;
    let theme: "light" | "dark" = request.theme;
    let colors = windowColors.get(windowId);
    let still = windowStill.get(windowId);
    const attachPort = (): void => {
      bridge?.stop();
      const channel = new electron.MessageChannelMain();
      bridge = new EmbedPipeBridge(electronPort(channel.port1), io, {
        pipePath: paths.pipePath,
        tokenPath: paths.tokenPath,
        clientName: `ef-opencode-${request.panel}`,
      });
      bridge.start();
      contents.postMessage(EMBED_CHANNELS.port, null, [channel.port2]);
      contents.send(EMBED_CHANNELS.theme, theme, colors, still);
      const backend = windowBackends.get(windowId);
      if (backend) contents.send(EMBED_CHANNELS.backend, backend);
    };
    // A reload (or a renderer crash and reload) gets a fresh port and a fresh harnessd session.
    contents.on("did-finish-load", attachPort);
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.ipc.on(EMBED_CHANNELS.openProject, (_event, projectId: unknown) => {
      if (typeof projectId !== "string" || !PROJECT_ID.test(projectId)) return;
      provider.emit("openProject", projectId, windowId);
    });
    contents.ipc.on(EMBED_CHANNELS.retryBackend, () => provider.emit("retryBackend", "", windowId));
    // Canvas and Preview pointing (P1.3): a message the page could not have made well is dropped here, not forwarded.
    contents.ipc.on(EMBED_CHANNELS.selectTarget, (_event, raw: unknown) => {
      const message = readSelectMessage(raw);
      if (!message) return;
      if (message.op === "select") {
        provider.emit("selectTarget", { projectId: request.projectId, target: message.target }, windowId);
        return;
      }
      provider.emit("targetGone", { projectId: request.projectId, kind: message.kind, id: message.id }, windowId);
    });
    if (request.panel === "preview" || request.panel === "center") {
      previewOwners.set(ownerKey, { projectId: request.projectId, windowId });
      contents.once("destroyed", () => previewOwners.delete(ownerKey));
      // The guest page the Preview shows gets our guest preload and sandbox, whatever the page's own tag asked for.
      contents.on("will-attach-webview", (_event, webPreferences) =>
        enforceGuestPreferences(webPreferences, guestPreloadPath),
      );
    }
    if (paths.rendererIndex) void contents.loadFile(paths.rendererIndex, { search: embedQuery({ ...request, theme }) });
    else void contents.loadURL(missingRendererPage());
    const embed = ctx.embeds.create(view, window);
    embed.show(true);
    counter += 1;
    log("ef-harness embed created", { panel: request.panel, count: counter });
    return {
      id: embed.id,
      setTheme(next, nextColors, nextStill) {
        theme = next;
        colors = nextColors ?? colors;
        still = nextStill ?? still;
        if (!contents.isDestroyed()) contents.send(EMBED_CHANNELS.theme, next, colors, still);
      },
      setBackend(next) {
        if (!contents.isDestroyed()) contents.send(EMBED_CHANNELS.backend, next);
      },
      dispose() {
        bridge?.stop();
        bridge = null;
        previewOwners.delete(ownerKey);
        embed.dispose();
        if (!contents.isDestroyed()) contents.close();
      },
    };
  };

  const provider = ctx.provide(EfEmbeds, {
    open: (input, caller) => {
      const request = checkRequest(input);
      return registry.open({ window: caller.window, panel: request.panel, projectId: request.projectId }, () => createEmbed(request, caller.window)).id;
    },
    release: (input, caller) => {
      registry.release({ window: caller.window, panel: input.panel, projectId: input.projectId });
    },
    theme: (next, caller) => {
      windowColors.set(caller.window, next.colors);
      windowStill.set(caller.window, next.still);
      for (const handle of registry.forWindow(caller.window)) handle.setTheme(next.mode, next.colors, next.still);
    },
    backend: (next, caller) => {
      windowBackends.set(caller.window, next);
      for (const handle of registry.forWindow(caller.window)) handle.setBackend?.(next);
    },
  });

  // Preview picks (P1.3): one listener for every Preview guest; a pick is routed by the guest's host embed.
  const onPreviewPick = previewPickHandler(previewOwners, (owner, target) =>
    provider.emit("selectTarget", { projectId: owner.projectId, target }, owner.windowId),
  );
  electron.ipcMain.on(PREVIEW_PICK_CHANNEL, onPreviewPick);

  ctx.windows.on("close", (window) => {
    registry.releaseWindow(window.id);
    windowColors.delete(window.id);
    windowStill.delete(window.id);
    windowBackends.delete(window.id);
  });
  ctx.onCleanup(() => {
    electron.ipcMain.removeListener(PREVIEW_PICK_CHANNEL, onPreviewPick);
    registry.disposeAll();
  });
}

/**
 * Loads Electron or a Node built-in when `main` runs, never when the bundle loads (the window loads it too). The app
 * loads this CommonJS bundle with a `require`; `import()` is the fallback outside it.
 */
async function load<T>(id: string): Promise<T> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- a lazy require is the point: see above
  if (typeof require === "function") return require(id) as T;
  return (await import(/* @vite-ignore */ id)) as T;
}

/** Electron's `MessagePortMain` as the bridge's port. */
function electronPort(port: MessagePortMain): BridgePort {
  return {
    start: () => port.start(),
    postMessage: (message) => port.postMessage(message),
    onMessage: (listener) => port.on("message", (event) => listener(event.data)),
    onClose: (listener) => port.on("close", listener),
    close: () => port.close(),
  };
}

function safeUsername(os: typeof import("node:os")): string {
  try {
    return os.userInfo().username;
  } catch {
    return "user";
  }
}

