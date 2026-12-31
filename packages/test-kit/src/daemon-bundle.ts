// Pre-bundles the daemon for the fast tier. Workspace source (apps/daemon and every packages/* it reaches) is bundled
// into one ESM file; every node_modules package stays external and is imported by its absolute file URL, so pnpm's
// strict layout still resolves it from the package that asked for it. Built once per source change (hash.json) and
// imported by inProcessDaemon in a few milliseconds instead of re-walking thousands of source files in every test file.
//
// Runs in the main vitest process (fast-global-setup.ts). esbuild's service is a child process, which is allowed there:
// the fast guard only applies inside test workers.
import fs from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type * as Esbuild from "esbuild";
import { repoRoot, workspaceAliases } from "./aliases.js";

const requireFromKit = createRequire(import.meta.url);
const esbuild = requireFromKit("esbuild") as typeof Esbuild;

/** Bump when the bundling rules change, so an old bundle is never reused. */
export const DAEMON_BUNDLE_VERSION = "1";
export const DAEMON_ENTRY = path.join("apps", "daemon", "src", "bootstrap", "daemon-server.ts");

export function daemonBundleDir(root: string = repoRoot()): string {
  return path.join(root, "test-results", "daemon-bundle");
}

export interface DaemonBundleResult {
  /** Absolute path of the bundle (ESM). */
  readonly file: string;
  /** True when the cached bundle was still valid and nothing was built. */
  readonly cached: boolean;
  /** Milliseconds spent building, or 0 when cached. */
  readonly buildMs: number;
  /** Number of workspace source files bundled. */
  readonly inputs: number;
}

interface HashFile {
  readonly version: string;
  readonly entry: string;
  /** Repo-relative input path to `mtimeMs:size` at build time. */
  readonly inputs: Readonly<Record<string, string>>;
}

function statKey(file: string): string {
  const stat = fs.statSync(file);
  return `${stat.mtimeMs}:${stat.size}`;
}

function inputsUnchanged(root: string, hash: HashFile): boolean {
  for (const [rel, key] of Object.entries(hash.inputs)) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) return false;
    if (statKey(full) !== key) return false;
  }
  return true;
}

/** Finds the package directory that `spec` names, starting at `fromDir` and walking up through node_modules. */
function packageDirFor(name: string, fromDir: string): string {
  let dir = fromDir;
  for (;;) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`daemon bundle: package ${name} not found from ${fromDir}`);
    dir = parent;
  }
}

type ExportTarget = string | null | { readonly [condition: string]: ExportTarget } | readonly ExportTarget[];
const CONDITIONS = ["import", "node", "default", "require"] as const;

function pickTarget(target: ExportTarget): string | null {
  if (target === null) return null;
  if (typeof target === "string") return target;
  if (Array.isArray(target)) {
    for (const item of target) {
      const picked = pickTarget(item as ExportTarget);
      if (picked) return picked;
    }
    return null;
  }
  for (const condition of CONDITIONS) {
    const candidate = (target as Record<string, ExportTarget>)[condition];
    if (candidate !== undefined) {
      const picked = pickTarget(candidate);
      if (picked) return picked;
    }
  }
  return null;
}

/**
 * Resolves a bare specifier the way Node's ESM loader would (the `import` condition first), from the directory of the
 * file that imports it. Returns an absolute path.
 */
export function resolveBare(spec: string, fromDir: string): string {
  const match = /^(@[^/]+\/[^/]+|[^/]+)(\/.*)?$/.exec(spec);
  if (!match) throw new Error(`daemon bundle: cannot parse ${spec}`);
  const name = match[1] ?? spec;
  const subpath = match[2] ?? "";
  const pkgDir = packageDirFor(name, fromDir);
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")) as {
    exports?: ExportTarget | Record<string, ExportTarget>;
    main?: string;
  };
  const key = `.${subpath}`;
  const exp = pkg.exports;
  let target: string | null = null;
  if (exp !== undefined) {
    const isSubpathMap = typeof exp === "object" && exp !== null && !Array.isArray(exp) && Object.keys(exp).some((k) => k.startsWith("."));
    if (!isSubpathMap) {
      target = key === "." ? pickTarget(exp as ExportTarget) : null;
    } else {
      const map = exp as Record<string, ExportTarget>;
      if (key in map) {
        target = pickTarget(map[key] ?? null);
      } else {
        // Wildcard patterns such as "./*" (the MCP SDK uses them): the text the * matches is spliced into the target.
        for (const [pattern, value] of Object.entries(map)) {
          const star = pattern.indexOf("*");
          if (star < 0) continue;
          const prefix = pattern.slice(0, star);
          const suffix = pattern.slice(star + 1);
          if (key.length >= prefix.length + suffix.length && key.startsWith(prefix) && key.endsWith(suffix)) {
            const captured = key.slice(prefix.length, key.length - suffix.length);
            const picked = pickTarget(value);
            if (picked) {
              target = picked.split("*").join(captured);
              break;
            }
          }
        }
      }
    }
  } else {
    target = subpath === "" ? (pkg.main ?? "index.js") : subpath.slice(1);
  }
  if (!target) throw new Error(`daemon bundle: ${spec} has no export for ${key}`);
  return path.resolve(pkgDir, target);
}

/** Builds the bundle. Returns the list of workspace inputs (repo-relative) that esbuild read. */
async function build(root: string, outfile: string): Promise<{ inputs: string[]; buildMs: number }> {
  const aliases = workspaceAliases(root);
  const started = performance.now();
  const result = await esbuild.build({
    absWorkingDir: root,
    entryPoints: [DAEMON_ENTRY],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    sourcemap: "inline",
    packages: "external",
    metafile: true,
    logLevel: "silent",
    banner: {
      js: [
        'import { createRequire as __cr } from "node:module";',
        'import { fileURLToPath as __fu } from "node:url";',
        'import { dirname as __dn } from "node:path";',
        "const require = __cr(import.meta.url);",
        "const __filename = __fu(import.meta.url);",
        "const __dirname = __dn(__filename);",
      ].join("\n"),
    },
    plugins: [
      {
        name: "efh-workspace-and-externals",
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /.*/ }, (args) => {
            if (args.path.startsWith(".") || path.isAbsolute(args.path)) return undefined;
            if (args.path.startsWith("node:") || isBuiltin(args.path)) return { path: args.path, external: true };
            for (const alias of aliases) {
              if (alias.find.test(args.path)) {
                const target = args.path.replace(alias.find, alias.replacement);
                // A subpath export names the built `.js`; the source beside it is `.ts`.
                const source = target.replace(/\.js$/, ".ts");
                return { path: !fs.existsSync(target) && fs.existsSync(source) ? source : target };
              }
            }
            const resolved = resolveBare(args.path, args.resolveDir || root);
            // A require() call needs a path; an import needs a URL (absolute Windows paths are not valid ESM specifiers).
            return { path: args.kind === "require-call" ? resolved : pathToFileURL(resolved).href, external: true };
          });
          // Modules locate repo files from import.meta.url (for example packages/intake/src/assets/engines.ts walks up
          // four folders). In the bundle that URL would be the bundle's own file, so each workspace file gets its real
          // URL back. The rewrite only touches the three import.meta properties.
          pluginBuild.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async (args) => {
            if (args.path.includes(`${path.sep}node_modules${path.sep}`)) return undefined;
            const source = await fs.promises.readFile(args.path, "utf8");
            if (!source.includes("import.meta.")) return undefined;
            const url = pathToFileURL(args.path).href;
            const contents = source
              .replaceAll("import.meta.url", JSON.stringify(url))
              .replaceAll("import.meta.filename", JSON.stringify(args.path))
              .replaceAll("import.meta.dirname", JSON.stringify(path.dirname(args.path)));
            const ext = path.extname(args.path);
            const loader: Esbuild.Loader = ext === ".tsx" ? "tsx" : ext === ".ts" || ext === ".mts" || ext === ".cts" ? "ts" : "js";
            return { contents, loader };
          });
        },
      },
    ],
  });
  const buildMs = performance.now() - started;
  const meta = result.metafile;
  if (!meta) throw new Error("daemon bundle: esbuild returned no metafile");
  const inputs = Object.keys(meta.inputs).filter((key) => !key.startsWith("<") && !key.includes("node_modules"));
  return { inputs, buildMs };
}

/**
 * Makes sure the daemon bundle matches the workspace source, rebuilding only when a bundled input changed (mtime or
 * size). Returns the bundle path.
 */
export async function ensureDaemonBundle(root: string = repoRoot()): Promise<DaemonBundleResult> {
  const dir = daemonBundleDir(root);
  const file = path.join(dir, "daemon.mjs");
  const hashFile = path.join(dir, "hash.json");

  if (fs.existsSync(file) && fs.existsSync(hashFile)) {
    const hash = JSON.parse(fs.readFileSync(hashFile, "utf8")) as HashFile;
    if (hash.version === DAEMON_BUNDLE_VERSION && hash.entry === DAEMON_ENTRY && inputsUnchanged(root, hash)) {
      return { file, cached: true, buildMs: 0, inputs: Object.keys(hash.inputs).length };
    }
  }

  fs.mkdirSync(dir, { recursive: true });
  const { inputs, buildMs } = await build(root, file);
  const hash: HashFile = {
    version: DAEMON_BUNDLE_VERSION,
    entry: DAEMON_ENTRY,
    inputs: Object.fromEntries(inputs.map((rel) => [rel, statKey(path.join(root, rel))])),
  };
  fs.writeFileSync(hashFile, `${JSON.stringify(hash, null, 2)}\n`);
  return { file, cached: false, buildMs, inputs: inputs.length };
}
