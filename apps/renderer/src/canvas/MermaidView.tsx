// A Mermaid diagram drawn in the Canvas. mermaid is not in app.js: it lives in mermaid-runtime.js, which is fetched once,
// beside app.js, the first time a diagram is drawn (BUG-021). Every failure ends in a <pre> of the source; nothing throws
// into the canvas.
import DOMPurify from "dompurify";
import { useEffect, useState } from "react";

export const MERMAID_RUNTIME_FILE = "mermaid-runtime.js";

/** The subset of mermaid's API the view uses. */
export interface MermaidApi {
  initialize(config: Record<string, unknown>): void;
  render(id: string, text: string): Promise<{ svg: string }>;
}

interface MermaidRuntimeGlobal {
  readonly mermaid: MermaidApi;
}

const FALLBACK_NOTE = "This diagram could not be drawn. Its Mermaid source is shown instead.";

// document.currentScript is app.js while the bundle runs, so the runtime sits beside it whatever the page URL is.
const APP_SCRIPT_URL = (() => {
  const current = typeof document !== "undefined" ? (document.currentScript as HTMLScriptElement | null) : null;
  return current && typeof current.src === "string" ? current.src : "";
})();

/** The URL of mermaid-runtime.js: beside app.js when known, else beside the page. */
export function resolveMermaidRuntimeUrl(appScriptUrl: string, pageUrl: string): string {
  return new URL(MERMAID_RUNTIME_FILE, appScriptUrl || pageUrl).href;
}

function registeredRuntime(): MermaidApi | null {
  const registered = (globalThis as { __efMermaid?: MermaidRuntimeGlobal }).__efMermaid;
  return registered ? registered.mermaid : null;
}

// One promise for the page. A failed load stays failed for this page (no retry per diagram); the source view shows it.
let runtimePromise: Promise<MermaidApi> | null = null;

/** Injects mermaid-runtime.js once and resolves with mermaid. Never throws synchronously. */
export function loadMermaidRuntime(url?: string): Promise<MermaidApi> {
  runtimePromise ??= new Promise<MermaidApi>((resolve, reject) => {
    const already = registeredRuntime();
    if (already) {
      resolve(already);
      return;
    }
    const src = url ?? resolveMermaidRuntimeUrl(APP_SCRIPT_URL, document.baseURI);
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.onload = () => {
      const api = registeredRuntime();
      if (api) resolve(api);
      else reject(new Error("mermaid runtime loaded but did not register"));
    };
    script.onerror = () => reject(new Error(`mermaid runtime could not be loaded from ${src}`));
    document.head.appendChild(script);
  });
  return runtimePromise;
}

/** DOMPurify options for a Mermaid SVG: the SVG profile only, so scripts, event handlers and HTML labels are removed. */
export const MERMAID_SVG_SANITIZE_OPTIONS = { USE_PROFILES: { svg: true, svgFilters: true } } as const;

export function sanitizeMermaidSvg(svg: string): string {
  return DOMPurify.sanitize(svg, { ...MERMAID_SVG_SANITIZE_OPTIONS });
}

const initializedApis = new WeakSet<MermaidApi>();
let renderCount = 0;

/**
 * Draws one diagram and returns its sanitised SVG. Every call gets a fresh render id, because mermaid keeps the id in the
 * document while it draws. Strict security level: no click handlers or HTML labels from the source.
 */
export async function renderMermaidSvg(
  api: MermaidApi,
  id: string,
  source: string,
  sanitize: (svg: string) => string = sanitizeMermaidSvg,
): Promise<string> {
  if (!initializedApis.has(api)) {
    // htmlLabels false: labels are SVG <text>. The default HTML labels sit in <foreignObject>, which the SVG-profile
    // sanitiser strips, so every node label would vanish.
    api.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "dark",
      htmlLabels: false,
      flowchart: { htmlLabels: false },
    });
    initializedApis.add(api);
  }
  renderCount += 1;
  const renderId = `m-${id.replace(/[^\w-]/g, "_")}-${String(renderCount)}`;
  const { svg } = await api.render(renderId, source);
  return sanitize(svg);
}

export function MermaidFallback({ source, note = FALLBACK_NOTE }: { source: string; note?: string }) {
  return (
    <div className="mermaid-fallback-wrap">
      <p role="note">{note}</p>
      <pre className="mermaid-fallback">{source}</pre>
    </div>
  );
}

type DiagramState =
  | { readonly kind: "pending" }
  | { readonly kind: "ready"; readonly svg: string }
  | { readonly kind: "fallback" };

export function MermaidView({ id, source }: { id: string; source: string }) {
  const [state, setState] = useState<DiagramState>({ kind: "pending" });

  useEffect(() => {
    let live = true;
    setState({ kind: "pending" });
    loadMermaidRuntime()
      .then((api) => renderMermaidSvg(api, id, source))
      .then(
        (svg) => {
          if (live) setState({ kind: "ready", svg });
        },
        () => {
          if (live) setState({ kind: "fallback" });
        },
      );
    return () => {
      live = false;
    };
  }, [id, source]);

  if (state.kind === "fallback") return <MermaidFallback source={source} />;
  if (state.kind === "pending") return <div role="status">Rendering diagram…</div>;
  return <div className="mermaid-view" dangerouslySetInnerHTML={{ __html: state.svg }} />;
}
