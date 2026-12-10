// Test-only page code for mermaid-csp.system.test.ts. It calls the real MermaidView code path: the same loader (which
// resolves mermaid-runtime.js beside this script), the same renderer, and the same sanitiser the Canvas uses.
import { loadMermaidRuntime, renderMermaidSvg, sanitizeMermaidSvg } from "../../src/canvas/MermaidView.js";

(globalThis as unknown as { __efDraw: (id: string, source: string) => Promise<string> }).__efDraw = async (
  id: string,
  source: string,
) => {
  const api = await loadMermaidRuntime();
  return renderMermaidSvg(api, id, source, sanitizeMermaidSvg);
};
