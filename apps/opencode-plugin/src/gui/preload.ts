import { PREVIEW_PICK_CHANNEL } from "./preview-pick.js";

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

/**
 * The Canvas pointing (P1.3). It only reads DOM facts and sends them to the main part, which validates them
 * (`chat-target.ts` `readSelectMessage`) before the window sees them:
 *
 * - Canvas (`tab=canvas`): a click on a node (`data-node-id`) selects it. The target carries the node's file and line
 *   when the node's markup names them (`data-file`, `data-line`, set by `canvas-node-component.ts`). When the selected
 *   node leaves the page and does not come back within 1.5 s, a `gone` message drops the target. The label is the
 *   node's own text, not its aria label.
 *
 * The Preview's pick does not come through here: the Preview is a webview, so its pick goes from its guest preload
 * (`PREVIEW_GUEST_PRELOAD_CJS`) to the main part directly (`preview-pick.ts`).
 */
const SELECT_TARGET_PRELOAD = `
(function () {
  var tab = new URLSearchParams(window.location.search).get("tab");
  var selected = null;
  var pending = null;
  function send(message) { ipcRenderer.send("ef-select-target", message); }
  function nodeFor(from) {
    var el = from;
    while (el && el.nodeType === 1) {
      if (el.hasAttribute("data-node-id")) return el;
      el = el.parentElement;
    }
    return null;
  }
  function labelOf(node) {
    var head = node.firstElementChild;
    if (!head) return node.getAttribute("aria-label") || "";
    var text = head.childNodes.length > 1 ? head.lastChild.textContent : head.textContent;
    return text || "";
  }
  function placeOf(node) {
    var file = node.getAttribute("data-file");
    var line = Number(node.getAttribute("data-line"));
    var place = {};
    if (file) place.filePath = file;
    if (file && line >= 1 && Number.isInteger(line)) place.line = line;
    return place;
  }
  function isPresent(id) {
    var nodes = document.querySelectorAll("[data-node-id]");
    for (var i = 0; i < nodes.length; i += 1) {
      if (nodes[i].getAttribute("data-node-id") === id) return true;
    }
    return false;
  }
  if (tab === "canvas") {
    document.addEventListener("click", function (event) {
      var node = nodeFor(event.target);
      var id = node ? node.getAttribute("data-node-id") : null;
      if (!id) return;
      selected = id;
      var target = { kind: "canvas_node", id: id, label: labelOf(node) };
      var place = placeOf(node);
      if (place.filePath !== undefined) target.filePath = place.filePath;
      if (place.line !== undefined) target.line = place.line;
      send({ op: "select", target: target });
    }, true);
    new MutationObserver(function () {
      if (selected === null || pending !== null || isPresent(selected)) return;
      pending = setTimeout(function () {
        pending = null;
        if (selected === null || isPresent(selected)) return;
        send({ op: "gone", kind: "canvas_node", id: selected });
        selected = null;
      }, 1500);
    }).observe(document, { childList: true, subtree: true });
  }
})();
`;

/**
 * The Preview guest's preload (P1.3). It runs in the webview's page before the page's own scripts, sandboxed, and
 * exposes one narrow function, `window.__efPickSend(pick)`, which the picker script calls for a click. The function
 * sends the pick to the main part on `PREVIEW_PICK_CHANNEL`; the main part validates it (`preview-pick.ts`). Nothing
 * else of Node or Electron reaches the page.
 */
export const PREVIEW_GUEST_PRELOAD_CJS = `
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("__efPickSend", function (pick) {
  if (typeof pick !== "object" || pick === null) return;
  ipcRenderer.send(${JSON.stringify(PREVIEW_PICK_CHANNEL)}, pick);
});
`;

export const EMBED_PRELOAD_CJS = `${EF_PORT_PRELOAD}
ipcRenderer.on("ef-theme", (_event, theme, colors, still) => {
  if (theme !== "light" && theme !== "dark") return;
  const message = colors ? { type: "ef-theme", theme, colors } : { type: "ef-theme", theme };
  if (typeof still === "boolean") message.still = still;
  window.postMessage(message, "*");
});
ipcRenderer.on("ef-backend", (_event, backend) => {
  if (!backend || typeof backend.state !== "string") return;
  window.postMessage({ type: "ef-backend", state: backend.state, step: backend.step, reason: backend.reason }, "*");
});
contextBridge.exposeInMainWorld("efHost", {
  retryBackend() {
    ipcRenderer.send("ef-retry-backend");
  },
  openProject(projectId) {
    if (typeof projectId !== "string" || projectId.length === 0 || projectId.length > 128) return;
    ipcRenderer.send("ef-open-project", projectId);
  },
});
${SELECT_TARGET_PRELOAD}`;

/** The IPC channels between the preload and the plugin's main part. */
export const EMBED_CHANNELS = {
  port: "ef-port",
  theme: "ef-theme",
  openProject: "ef-open-project",
  backend: "ef-backend",
  retryBackend: "ef-retry-backend",
  selectTarget: "ef-select-target",
} as const;
