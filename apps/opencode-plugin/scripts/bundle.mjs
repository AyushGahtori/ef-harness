// Bundles the server plugin into one ESM file OpenCode (Bun) can load from `.opencode/plugins/` or a package.
// `@opencode/plugin` and `effect` are provided by OpenCode itself, so they stay external.
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outfile = path.join(root, "dist", "ef-harness.plugin.js");
fs.mkdirSync(path.dirname(outfile), { recursive: true });
// The plugin only uses @ef-harness/ipc's transport client. The package barrel also re-exports DB-bound
// server code that imports @ef-harness/db (node:sqlite); stub that layer so the sidecar never loads it.
// Named exports ipc's db-bind module imports; a new one makes the build fail loudly rather than load SQLite.
const DB_STUB = [
  "OPERATIONS_RETENTION_MS",
  "bindCoordinatorWriteQueue",
  "bindOutbox",
  "bindReadModels",
]
  .map((name) => `export const ${name} = undefined;`)
  .join("\n");
const stubDb = {
  name: "stub-ef-db",
  setup(b) {
    b.onResolve({ filter: /^@ef-harness\/db$/ }, () => ({ path: "ef-db-stub", namespace: "ef-stub" }));
    b.onLoad({ filter: /.*/, namespace: "ef-stub" }, () => ({ contents: DB_STUB, loader: "js" }));
  },
};
const result = await build({
  plugins: [stubDb],
  entryPoints: [path.join(root, "src", "server", "index.ts")],
  outfile,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  external: ["@opencode/plugin", "effect", "electron"],
  sourcemap: false,
  logLevel: "warning",
  metafile: true,
});
const bytes = fs.statSync(outfile).size;
const inputs = Object.keys(result.metafile.inputs).filter((file) => file.includes("packages/") && !file.includes("ipc/")).slice(0, 8);
console.log(`bundled ${path.relative(process.cwd(), outfile)} (${(bytes / 1024).toFixed(0)} KiB)`);
if (inputs.length > 0) console.log("non-ipc workspace inputs pulled in:", inputs.join(", "));

// The terminal part (fusion plan section 7, `./tui`): ESM for OpenCode's Bun TUI. Solid, opentui and @opencode/*
// are the TUI's own instances, so they stay external like in the GUI bundle.
const tuiOut = path.join(root, "dist", "tui.js");
await build({
  entryPoints: [path.join(root, "src", "tui", "index.tsx")],
  outfile: tuiOut,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  external: ["@opencode/plugin", "@opencode/plugin/*", "@opentui/*", "solid-js", "solid-js/*", "effect"],
  sourcemap: false,
  logLevel: "warning",
});
console.log(`bundled ${path.relative(process.cwd(), tuiOut)} (${(fs.statSync(tuiOut).size / 1024).toFixed(0)} KiB)`);
