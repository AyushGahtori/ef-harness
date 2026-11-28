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
  const paint = (): void => {
    if (!shell || !live) return;
    root.innerHTML = shell.renderHtml();
    const mounted = root.querySelector("#single-app-shell");
    if (!(mounted instanceof HTMLElement)) return;
    mounted.dataset.bridge = "live";
    mounted.dataset.rpcSent = live.sentMethods.join(" ");
    mounted.dataset.snapshot = live.snapshotApplied ? "ok" : "pending";
    mounted.dataset.subscribe = live.subscribeStatus;
  };
  const mounted = createProductShell(port, paint);
  shell = mounted.shell;
  live = mounted.live;
  mounted.shell.daemon.subscribe(paint);
  root.addEventListener("click", (click) => {
    const target = click.target;
    if (!(target instanceof Element) || !shell) return;
    const command = target.closest("[data-command]")?.getAttribute("data-command");
    if (!command) return;
    shell.activate(command);
    paint();
  });
  paint();
});
