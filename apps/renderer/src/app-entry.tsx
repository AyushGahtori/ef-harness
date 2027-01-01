import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { bindProductPage, type ProductPageUpdate } from "./app/bind-page.js";
import { hostColorsCss, isOwnPortMessage, parseEmbedParams, readBackendMessage, readStillMessage, readThemeMessage } from "./app/embed.js";
import { createProductShell } from "./app/surfaces.js";
import type { BackendReport } from "./shell/link-state.js";
import "./app/shell.css";
import "./canvas/canvas.css";
import "./dashboard/dashboard.css";
import "./ocean/ocean.css";

function updateBridge(): ProductPageUpdate | null {
  const host = window as Window & { efHarnessUpdate?: ProductPageUpdate };
  return host.efHarnessUpdate ?? null;
}

/** What an embedding host (the OpenCode plugin's preload) offers: open a project's EF session. */
function embedHost(): { openProject?: (projectId: string) => void } | null {
  const host = window as Window & { efHost?: { openProject?: (projectId: string) => void } };
  return host.efHost ?? null;
}

/** The app's theme colours over the built-in ones (R18). */
function applyHostColors(css: string): void {
  let style = document.getElementById("ef-host-colors");
  if (!style) {
    style = document.createElement("style");
    style.id = "ef-host-colors";
    document.head.append(style);
  }
  style.textContent = css;
}

/** Embed mode (`?embed=1&tab=office&project=<id>`): one surface for an OpenCode side panel. */
const embed = parseEmbedParams(window.location.search);
if (embed) document.documentElement.dataset.embed = embed.tab;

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
    let shell: { setSystemTheme(theme: "light" | "dark"): void } | null = null;
    let repaint: () => void = () => undefined;
    let noteBackend: ((report: BackendReport) => void) | null = null;
    // The report can come before the port does.
    let early: BackendReport | null = null;
    const onMessage = (event: MessageEvent): void => {
      const theme = readThemeMessage(event.data);
      if (theme !== null) {
        const css = hostColorsCss(event.data);
        if (css !== null) applyHostColors(css);
        const still = readStillMessage(event.data);
        if (still !== null) document.documentElement.dataset.motion = still ? "reduce" : "full";
        shell?.setSystemTheme(theme);
        repaint();
        return;
      }
      const report = event.source === window ? readBackendMessage(event.data) : null;
      if (report !== null) {
        early = report;
        noteBackend?.(report);
        return;
      }
      if (!isOwnPortMessage(event, window)) return;
      const port = event.ports[0];
      if (!port) return;
      const paintHolder: { run: () => void } = { run() {} };
      const mounted = createProductShell(
        port,
        () => {
          paintHolder.run();
        },
        { embed, host: embedHost() },
      );
      shell = mounted.shell;
      noteBackend = (next) => mounted.shell.daemon.store.setBackendReport(next);
      if (early !== null) noteBackend(early);
      repaint = () => {
        paintHolder.run();
      };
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
      <p data-shell-status="waiting">EF Harness is connecting to the EF backend.</p>
    </div>
  );
}

const container = document.getElementById("app");
if (!container) throw new Error("EF Harness shell root is missing");

createRoot(container).render(<ProductHost />);
