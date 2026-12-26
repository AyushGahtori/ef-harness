import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const here = path.dirname(fileURLToPath(import.meta.url));
const rendererRoot = path.resolve(here, "..");
const outDir = path.join(rendererRoot, "dist", "app");
const serverBrowser = require.resolve("react-dom/server.browser");
const elkBrowser = require.resolve("elkjs/lib/elk.bundled.js");

// frame-ancestors is set on the response header. A meta policy cannot deliver it and Chromium logs an error.
// frame-src: the Preview shows the person's own app, which runs on this computer. Without it the box stays empty.
const SHELL_META_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src http://127.0.0.1:* http://localhost:*; object-src 'none'; base-uri 'none'; form-action 'none'";

const NODE_SHIM = `
const chain = new Proxy(function chain() { return chain; }, {
  get: () => chain,
  apply: () => chain,
});
export class AsyncLocalStorage {
  run(_store, fn, ...args) { return fn(...args); }
  getStore() { return undefined; }
}
export class StringDecoder {
  write(value) { return String(value ?? ""); }
  end() { return ""; }
}
export function createHash() { return chain; }
export function createHmac() { return chain; }
export function randomBytes(size = 0) { return new Uint8Array(size); }
export function fileURLToPath(value) { return String(value); }
export function pathToFileURL(value) { return String(value); }
export function join(...parts) { return parts.join("/"); }
export function resolve(...parts) { return parts.join("/"); }
export function dirname(value) { return String(value); }
export function basename(value) { return String(value); }
export function extname(value) { return String(value); }
export const performance = globalThis.performance;
export const Buffer = globalThis.Buffer;
export const promises = chain;
export const constants = {};
export function readFileSync() { return chain; }
export function existsSync() { return false; }
export function mkdirSync() { return undefined; }
export function writeFileSync() { return undefined; }
export function statSync() { return chain; }
export function homedir() { return "/"; }
export function tmpdir() { return "/tmp"; }
export function platform() { return "browser"; }
export const MessageChannel = chain;
export const EventEmitter = chain;
export const randomUUID = () => "00000000-0000-4000-8000-000000000000";
export const spawn = chain;
export const spawnSync = () => ({ status: 0, stdout: "", stderr: "" });
export const execFileSync = chain;
export const DatabaseSync = chain;
export const getRandomValues = (value) => value;
export const Worker = chain;
export const createRequire = () => chain;
export const setTimeout = chain;
export const setImmediate = chain;
export const access = chain;
export const chmod = chain;
export const chmodSync = chain;
export const timingSafeEqual = () => false;
export const zstdCompressSync = (value) => value;
export const zstdDecompressSync = (value) => value;
export const createZstdCompress = chain;
export const createZstdDecompress = chain;
export const open = chain;
export const Readable = chain;
export const Transform = chain;
export const Writable = chain;
export const pipeline = chain;
export const readdirSync = () => [];
export const renameSync = chain;
export const unlinkSync = chain;
export const mkdir = chain;
export const readdir = async () => [];
export const readFile = async () => "";
export const rename = chain;
export const rm = chain;
export const stat = chain;
export const unlink = chain;
export const once = chain;
export default chain;
`;

const nodeBuiltins =
  /^(node:.+|(fs|path|url|crypto|os|buffer|stream|util|events|string_decoder|async_hooks|perf_hooks|module|child_process|net|tls|http|https|zlib|assert|tty|worker_threads)(\/.+)?)$/;

const PROCESS_SHIM =
  'var process = globalThis.process || { env: { NODE_ENV: "production" }, platform: "browser", uptime: function () { return 0; }, cwd: function () { return "/"; }, versions: {}, nextTick: function (fn) { Promise.resolve().then(fn); } };';

await esbuild.build({
  absWorkingDir: rendererRoot,
  entryPoints: ["src/app-entry.tsx"],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  outfile: path.join(outDir, "app.js"),
  jsx: "automatic",
  legalComments: "none",
  define: {
    "process.env.NODE_ENV": '"production"',
  },
  banner: { js: PROCESS_SHIM },
  alias: {
    "react-dom/server": serverBrowser,
    elkjs: elkBrowser,
  },
  loader: {
    ".tmj": "text",
    ".css": "css",
    ".png": "dataurl",
    ".svg": "dataurl",
  },
  plugins: [
    {
      // shared-contracts' package exports map lists only the root, canonical and telemetry entries, so the subpath
      // imports the renderer uses resolve to its built files here.
      name: "shared-contracts-subpaths",
      setup(build) {
        const sharedDist = path.resolve(rendererRoot, "..", "..", "packages", "shared-contracts", "dist");
        build.onResolve({ filter: /^@ef-harness\/shared-contracts\/.+$/ }, (args) => ({
          path: path.join(sharedDist, args.path.slice("@ef-harness/shared-contracts/".length)),
        }));
      },
    },
    {
      name: "browser-node-shim",
      setup(build) {
        build.onResolve({ filter: nodeBuiltins }, (args) => ({
          path: args.path,
          namespace: "node-shim",
        }));
        build.onLoad({ filter: /.*/, namespace: "node-shim" }, () => ({
          contents: NODE_SHIM,
          loader: "js",
        }));
      },
    },
  ],
});

// Mermaid is not in app.js. It is its own IIFE, loaded by MermaidView the first time a diagram is drawn, so a Canvas
// with no diagram never parses it. It registers `globalThis.__efMermaid = { mermaid }`.
await esbuild.build({
  absWorkingDir: rendererRoot,
  entryPoints: ["src/canvas/mermaid-runtime-entry.ts"],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  outfile: path.join(outDir, "mermaid-runtime.js"),
  legalComments: "none",
  define: {
    "process.env.NODE_ENV": '"production"',
  },
  banner: { js: PROCESS_SHIM },
});
const runtimeBundle = fs.readFileSync(path.join(outDir, "mermaid-runtime.js"), "utf8");
const runtimeExecutable = runtimeBundle.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""');
if (/\bfrom\s+["']node:|\brequire\(\s*["']node:|import\s*\(\s*["']node:/.test(runtimeExecutable)) {
  throw new Error("mermaid runtime bundle imports node:");
}

const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${SHELL_META_CSP}" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>EF Harness</title>
    <link rel="stylesheet" href="./app.css" />
  </head>
  <body>
    <div id="app"></div>
    <script src="./app.js"></script>
  </body>
</html>
`;
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "index.html"), html);
const bundled = fs.readFileSync(path.join(outDir, "app.js"), "utf8");
const executable = bundled.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""');
if (/\bfrom\s+["']node:|\brequire\(\s*["']node:|import\s*\(\s*["']node:/.test(executable)) {
  throw new Error("renderer bundle still imports node:");
}
const cssPath = path.join(outDir, "app.css");
if (!fs.existsSync(cssPath)) {
  throw new Error("renderer bundle did not emit app.css");
}
