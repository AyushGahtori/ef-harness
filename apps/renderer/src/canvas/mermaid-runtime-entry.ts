// Bundled by scripts/bundle-app.mjs into dist/app/mermaid-runtime.js. It is loaded by MermaidView on first use, never by
// app.js, so a Canvas with no diagram does not parse mermaid.
import mermaid from "mermaid";

(globalThis as { __efMermaid?: { mermaid: typeof mermaid } }).__efMermaid = { mermaid };
