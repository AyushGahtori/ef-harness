import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { bindProductPage, type ProductPageUpdate } from "./app/bind-page.js";
import { createProductShell } from "./app/surfaces.js";
import "./app/shell.css";

function updateBridge(): ProductPageUpdate | null {
  const host = window as Window & { efHarnessUpdate?: ProductPageUpdate };
  return host.efHarnessUpdate ?? null;
}

const root = document.getElementById("app");
if (!root) throw new Error("EF Harness shell root is missing");

root.innerHTML = renderToStaticMarkup(
  createElement("p", { "data-shell-status": "waiting" }, "EF Harness is connecting to harnessd."),
);

window.addEventListener("message", (event: MessageEvent) => {
  if (event.data !== "ef-port") return;
  const port = event.ports[0];
  if (!port || !(root instanceof HTMLElement)) return;
  const paintHolder: { run: () => void } = { run() {} };
  const mounted = createProductShell(port, () => {
    paintHolder.run();
  });
  paintHolder.run = bindProductPage(root, {
    shell: mounted.shell,
    live: mounted.live,
    update: updateBridge(),
  });
  paintHolder.run();
});
