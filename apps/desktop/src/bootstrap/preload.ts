/**
 * Sandboxed preload. The page receives the harnessd MessagePort and a tiny update
 * bridge. Node APIs stay in this isolated world.
 */
export const PRELOAD_CJS = `
const { contextBridge, ipcRenderer } = require("electron");
ipcRenderer.on("ef-port", (event) => {
  const port = event.ports && event.ports[0];
  if (!port) return;
  window.postMessage("ef-port", "*", [port]);
});
let latestUpdate = null;
let updateCallback = null;
ipcRenderer.on("ef-update-status", (_event, status) => {
  latestUpdate = status;
  if (typeof updateCallback === "function") updateCallback(status);
});
contextBridge.exposeInMainWorld("efHarnessUpdate", {
  apply() {
    ipcRenderer.send("ef-update-apply");
  },
  onStatus(callback) {
    updateCallback = typeof callback === "function" ? callback : null;
    if (updateCallback && latestUpdate) updateCallback(latestUpdate);
  },
});
`;

export interface M1PreloadContract {
  readonly channel: "ef-port";
  readonly pageEventData: "ef-port";
  readonly portIndex: 0;
}

export const M1_PRELOAD_CONTRACT: M1PreloadContract = {
  channel: "ef-port",
  pageEventData: "ef-port",
  portIndex: 0,
};
