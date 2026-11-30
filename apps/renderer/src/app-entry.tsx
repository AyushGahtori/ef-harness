import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { bindProductPage, type ProductPageUpdate } from "./app/bind-page.js";
import { createProductShell } from "./app/surfaces.js";
import "./app/shell.css";

function updateBridge(): ProductPageUpdate | null {
  const host = window as Window & { efHarnessUpdate?: ProductPageUpdate };
  return host.efHarnessUpdate ?? null;
}

/**
 * The product shell is mounted **once** into one React root. React owns the root; the string shell
 * renders inside a single stable host element and repaints only that host (see `paint-plan.ts`), so
 * React never re-renders the whole document and live surfaces keep their DOM identity.
 */
function ProductHost() {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return undefined;
    const onMessage = (event: MessageEvent): void => {
      if (event.data !== "ef-port") return;
      const port = event.ports[0];
      if (!port) return;
      const paintHolder: { run: () => void } = { run() {} };
      const mounted = createProductShell(port, () => {
        paintHolder.run();
      });
      paintHolder.run = bindProductPage(host, {
        shell: mounted.shell,
        live: mounted.live,
        update: updateBridge(),
      });
      paintHolder.run();
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
    };
  }, []);

  return (
    <div id="ef-product-host" ref={hostRef} data-shell-status="waiting">
      <p data-shell-status="waiting">EF Harness is connecting to harnessd.</p>
    </div>
  );
}

const container = document.getElementById("app");
if (!container) throw new Error("EF Harness shell root is missing");

createRoot(container).render(<ProductHost />);
