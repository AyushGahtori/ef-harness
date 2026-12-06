/* eslint-disable @typescript-eslint/no-require-imports -- Electron main/preload run as CommonJS */
// S4 preload: stands in for the EF Office preload. It receives a MessagePort from the main process (the "pipe port")
// and echoes messages, and exposes a tiny read-only API to the embedded stock OpenCode page.
const { contextBridge, ipcRenderer } = require("electron");

let received = 0;
ipcRenderer.on("ef-port", (event) => {
  const [port] = event.ports;
  port.onmessage = (message) => {
    received += 1;
    port.postMessage({ echo: message.data, received });
  };
});

contextBridge.exposeInMainWorld("efSpike", { received: () => received });
