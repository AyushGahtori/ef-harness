/**
 * The sandboxed preload of every EF panel page (fusion plan D8: "our own preload"). Its `ef-port` part is the EF
 * desktop app's `PRELOAD_CJS` (apps/desktop/src/bootstrap/preload.ts) unchanged, so the renderer receives its
 * harnessd MessagePort the same way; `test/gui.test.ts` checks that part stays identical. What it adds for OpenCode:
 *
 * - `window.efHost.openProject(projectId)`: the All projects panel's Open button, forwarded to the plugin's main part,
 *   which asks the window to open that project's session.
 * - `ef-theme`: OpenCode's light or dark mode, posted into the page as `{ type: "ef-theme", theme }`, which the
 *   renderer's embed mode reads (`apps/renderer/src/app/embed.ts` `readThemeMessage`).
 *
 * Node APIs stay in the isolated world; the page sees only these two narrow bridges.
 */
export const EF_PORT_PRELOAD = `
const { contextBridge, ipcRenderer } = require("electron");
ipcRenderer.on("ef-port", (event) => {
  const port = event.ports && event.ports[0];
  if (!port) return;
  window.postMessage("ef-port", "*", [port]);
});
`;

export const EMBED_PRELOAD_CJS = `${EF_PORT_PRELOAD}
ipcRenderer.on("ef-theme", (_event, theme) => {
  if (theme !== "light" && theme !== "dark") return;
  window.postMessage({ type: "ef-theme", theme }, "*");
});
contextBridge.exposeInMainWorld("efHost", {
  openProject(projectId) {
    if (typeof projectId !== "string" || projectId.length === 0 || projectId.length > 128) return;
    ipcRenderer.send("ef-open-project", projectId);
  },
});
`;

/** The IPC channels between the preload and the plugin's main part. */
export const EMBED_CHANNELS = {
  port: "ef-port",
  theme: "ef-theme",
  openProject: "ef-open-project",
} as const;
