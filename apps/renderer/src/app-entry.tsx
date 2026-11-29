import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createProductShell } from "./app/surfaces.js";
import type { LivePreloadPort } from "./app/live-port.js";
import type { SingleAppShell } from "./shell/shell.js";
import "./app/shell.css";

const root = document.getElementById("app");
if (!root) throw new Error("EF Harness shell root is missing");

root.innerHTML = renderToStaticMarkup(
  createElement("p", { "data-shell-status": "waiting" }, "EF Harness is connecting to harnessd."),
);

window.addEventListener("message", (event: MessageEvent) => {
  if (event.data !== "ef-port") return;
  const port = event.ports[0];
  if (!port || !(root instanceof HTMLElement)) return;
  let shell: SingleAppShell | null = null;
  let live: LivePreloadPort | null = null;
  let draftKey = "";
  let draftProvider = "deepseek";
  const paint = (): void => {
    if (!shell || !live) return;
    root.innerHTML = shell.renderHtml();
    const mounted = root.querySelector("#single-app-shell");
    if (!(mounted instanceof HTMLElement)) return;
    mounted.dataset.bridge = "live";
    mounted.dataset.rpcSent = live.sentMethods.join(" ");
    mounted.dataset.snapshot = live.snapshotApplied ? "ok" : "pending";
    mounted.dataset.subscribe = live.subscribeStatus;
    const field = root.querySelector("#provider-api-key");
    if (field instanceof HTMLInputElement) field.value = draftKey;
    const select = root.querySelector("#provider-select");
    if (select instanceof HTMLSelectElement) select.value = draftProvider;
  };
  const mounted = createProductShell(port, paint);
  shell = mounted.shell;
  live = mounted.live;
  mounted.shell.daemon.subscribe(paint);
  live.onRpcResult = (method, body) => {
    if (method !== "connections.saveKey" || !shell) return;
    shell.noteProviderKeySave(body);
    const record = body && typeof body === "object" ? (body as { outcome?: unknown }) : {};
    if (record.outcome === "saved") draftKey = "";
    paint();
  };
  root.addEventListener("input", (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.id === "provider-api-key") draftKey = target.value;
    if (target instanceof HTMLSelectElement && target.id === "provider-select") draftProvider = target.value;
  });
  root.addEventListener("click", (click) => {
    const target = click.target;
    if (!(target instanceof Element) || !shell) return;
    const command = target.closest("[data-command]")?.getAttribute("data-command");
    if (!command) return;
    if (command === "save-provider-key") {
      shell.saveProviderKey(draftProvider, draftKey);
      paint();
      return;
    }
    shell.activate(command);
    paint();
  });
  paint();
});
