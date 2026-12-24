// Test helper: a package registry on this computer, as the stand-in for npm. A new web app's starter asks for React,
// Vite and TypeScript, and the default Start installs them. They are served from the copies this workspace already has
// (newer versions, stamped with the numbers the starter asks for), so nothing leaves the machine. The Vite package only
// starts the workspace's own Vite, and its React plugin does nothing: Vite compiles the JSX itself.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import zlib from "node:zlib";

const STORE = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../../node_modules/.pnpm");

/** The folder of a package this workspace has installed. */
function installed(name: string): string {
  const prefix = `${name.replace("/", "+")}@`;
  const found = fs.readdirSync(STORE).find((entry) => entry.startsWith(prefix));
  if (found === undefined) throw new Error(`${name} is not installed in this workspace`);
  return path.join(STORE, found, "node_modules", ...name.split("/"));
}

type Files = ReadonlyMap<string, Buffer>;

function filesIn(root: string, folder = ""): Map<string, Buffer> {
  const found = new Map<string, Buffer>();
  for (const entry of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const file = folder === "" ? entry.name : `${folder}/${entry.name}`;
    if (entry.isDirectory()) for (const [name, bytes] of filesIn(root, file)) found.set(name, bytes);
    else found.set(file, fs.readFileSync(path.join(root, file)));
  }
  return found;
}

interface Package {
  readonly version: string;
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly files: () => Files;
}

const copy = (name: string, version: string, fields: Record<string, unknown> = {}): Package => ({ version, fields, files: () => filesIn(installed(name)) });
const made = (version: string, fields: Record<string, unknown>, files: () => Record<string, string>): Package => ({
  version,
  fields,
  files: () => new Map(Object.entries(files()).map(([name, text]) => [name, Buffer.from(text)])),
});

const viteUrl = (file: string): string => pathToFileURL(fs.realpathSync(path.join(installed("vite"), file))).href;

const PACKAGES: Readonly<Record<string, Package>> = {
  typescript: copy("typescript", "5.9.0"),
  // The real types: the starter's server file uses node:http, and a feature lands only when it type checks.
  "@types/node": copy("@types/node", "22.0.0", { dependencies: { "undici-types": "7.0.0" } }),
  "undici-types": copy("undici-types", "7.0.0"),
  react: copy("react", "18.3.1"),
  "react-dom": copy("react-dom", "18.3.1", { dependencies: { scheduler: "1.0.0" }, peerDependencies: { react: "^18.3.0" } }),
  scheduler: copy("scheduler", "1.0.0"),
  "@types/react": copy("@types/react", "18.3.0", { dependencies: { csstype: "1.0.0" } }),
  "@types/react-dom": copy("@types/react-dom", "18.3.0", { peerDependencies: { "@types/react": "^18.0.0" } }),
  csstype: copy("csstype", "1.0.0"),
  vite: made("5.4.0", { type: "module", bin: { vite: "./bin.mjs" }, exports: { ".": "./index.mjs" } }, () => ({
    "bin.mjs": `#!/usr/bin/env node\nawait import(${JSON.stringify(viteUrl("bin/vite.js"))});\n`,
    "index.mjs": `export * from ${JSON.stringify(viteUrl("dist/node/index.js"))};\n`,
  })),
  "@vitejs/plugin-react": made("4.3.0", { type: "module", exports: { ".": "./index.mjs" } }, () => ({
    "index.mjs": 'export default () => ({ name: "react-stand-in" });\n',
  })),
};

/** One ustar entry: the header block and the content padded to whole blocks. */
function entry(name: string, body: Buffer): Buffer {
  const header = Buffer.alloc(512);
  const put = (at: number, text: string) => header.write(text, at, "utf8");
  const cut = name.length > 100 ? name.indexOf("/", name.length - 101) : -1;
  put(0, cut < 0 ? name : name.slice(cut + 1));
  if (cut >= 0) put(345, name.slice(0, cut));
  put(100, "0000755\0");
  put(108, "0000000\0");
  put(116, "0000000\0");
  put(124, `${body.length.toString(8).padStart(11, "0")}\0`);
  put(136, "00000000000\0");
  put(148, "        ");
  put(156, "0");
  put(257, "ustar\u000000");
  put(148, `${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `);
  return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}

function manifestOf(name: string, from: Package, files: Files): Record<string, unknown> {
  const own = JSON.parse(files.get("package.json")?.toString("utf8") ?? "{}") as Record<string, unknown>;
  delete own.scripts;
  delete own.devDependencies;
  return { ...own, ...from.fields, name, version: from.version };
}

function pack(name: string, from: Package): { readonly manifest: Record<string, unknown>; readonly bytes: Buffer } {
  const files = from.files();
  const manifest = manifestOf(name, from, files);
  const all = new Map(files).set("package.json", Buffer.from(JSON.stringify(manifest)));
  const blocks = [...all].map(([file, body]) => entry(`package/${file}`, body));
  return { manifest, bytes: zlib.gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]), { level: 1 }) };
}

/** Starts the registry and points pnpm at it through the environment; `close` puts everything back. */
export async function startRegistry(): Promise<{ readonly asked: readonly string[]; close(): Promise<void> }> {
  const asked: string[] = [];
  const packed = new Map<string, ReturnType<typeof pack>>();
  const server = http.createServer((request, response) => {
    const url = decodeURIComponent((request.url ?? "/").split("?")[0]!).slice(1);
    asked.push(url);
    const name = url.split("/-/")[0]!;
    const from = PACKAGES[name];
    if (from === undefined) {
      response.writeHead(404).end("{}");
      return;
    }
    const built = packed.get(name) ?? pack(name, from);
    packed.set(name, built);
    if (url.includes("/-/")) {
      response.writeHead(200, { "content-type": "application/octet-stream" }).end(built.bytes);
      return;
    }
    const version = from.version;
    const dist = {
      tarball: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/${name}/-/${name.split("/").at(-1)!}-${version}.tgz`,
      shasum: crypto.createHash("sha1").update(built.bytes).digest("hex"),
      integrity: `sha512-${crypto.createHash("sha512").update(built.bytes).digest("base64")}`,
    };
    const when = "2020-01-01T00:00:00.000Z";
    response.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        name,
        "dist-tags": { latest: version },
        versions: { [version]: { ...built.manifest, dist } },
        time: { created: when, modified: when, [version]: when },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ef-registry-"));
  fs.writeFileSync(path.join(scratch, "npmrc"), "");
  const env: Readonly<Record<string, string>> = {
    npm_config_registry: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`,
    // The person's own npm settings, and pnpm's cache of them, stay out of the test.
    npm_config_userconfig: path.join(scratch, "npmrc"),
    npm_config_cache_dir: path.join(scratch, "cache"),
    npm_config_update_notifier: "false",
  };
  const before = Object.keys(env).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  return {
    asked,
    async close() {
      for (const [key, value] of before) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}
