// Bundles the harness daemon into one ESM file (dist-bundle/harnessd.mjs) so a cold start imports a handful of files instead of ~2,000 (BUG-003).
// The unbundled dist/ stays the fallback: the launchers use the bundle only when it is newer than dist/bootstrap/harnessd-main.js.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { lazyPackagesPlugin } from "./lazy-packages.mjs";

const DAEMON_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(DAEMON_DIR, "..", "..");
export const BUNDLE_DIR = path.join(DAEMON_DIR, "dist-bundle");
export const BUNDLE_ENTRY_NAME = "harnessd.mjs";
/** The backend itself. The entry stays small so it runs before this is read and compiled. */
export const BUNDLE_APP_NAME = "harnessd-app.mjs";

/**
 * esbuild is not a declared dependency of the daemon; it is installed in the workspace store and hoisted there. Resolve it
 * from the daemon first (if it is ever declared), then from the store, so no dependency is added.
 */
export function loadEsbuild() {
  const bases = [path.join(DAEMON_DIR, "noop.js"), path.join(REPO_ROOT, "node_modules", ".pnpm", "node_modules", "noop.js")];
  for (const base of bases) {
    try {
      return createRequire(base)("esbuild");
    } catch {
      // Not resolvable from this base; try the next.
    }
  }
  throw new Error("esbuild is not installed: run pnpm install at the repo root");
}

/**
 * Third-party packages that stay external: native addons, WASM, and packages that read files next to their own module
 * (typescript and ts-morph read their lib files, axe-core and playwright inject their own source into a page, pdfjs loads
 * its worker by name). Everything else, the workspace packages included, goes into the bundle.
 */
export const EXTERNAL_PACKAGES = [
  "@ast-grep/napi",
  "@parcel/watcher",
  "axe-core",
  "better-sqlite3",
  "electron",
  "esbuild",
  "jsdom",
  "mammoth",
  "pdfjs-dist",
  "playwright",
  "playwright-core",
  "sharp",
  "source-map",
  "tesseract.js",
  "ts-morph",
  "typescript",
  "web-tree-sitter",
  "z3-solver",
];

/** Bundled CommonJS still calls require() for Node builtins and externals, so the ESM output gets a real require. */
export const REQUIRE_SHIM_BANNER = [
  'import { createRequire as __efCreateRequire } from "node:module";',
  'import { fileURLToPath as __efFileURLToPath } from "node:url";',
  'import { dirname as __efDirname } from "node:path";',
  "const require = __efCreateRequire(import.meta.url);",
  "const __filename = __efFileURLToPath(import.meta.url);",
  "const __dirname = __efDirname(__filename);",
].join("\n");

const NODE_MODULES_SEGMENT = /[\\/]node_modules[\\/]/;

function packageName(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** `target` as a specifier relative to the bundle's folder, so no absolute path of this PC is written into the bundle. */
function relativeSpecifier(outDir, target) {
  const relative = path.relative(outDir, target).split(path.sep).join("/");
  if (path.isAbsolute(relative)) throw new Error(`the bundle folder and ${target} are on different drives`);
  return relative.startsWith(".") ? relative : `./${relative}`;
}

/** An import specifier is a URL (percent-decoded by Node); a require() argument is a plain path. */
function urlEncode(specifier) {
  return specifier.replaceAll("%", "%25").replaceAll("#", "%23").replaceAll("?", "%3F");
}

/**
 * The two rules that let workspace packages live inside one file:
 * - An external package is imported by its path from the bundle's folder, resolved from the file that asked for it (pnpm
 *   installs a package's dependencies where only that package can see them).
 * - Each module of this repository outside apps/daemon keeps the URL of its original file as import.meta.url, computed
 *   when the bundle runs, so the data files and worker files it reads next to itself are still found. The daemon's own
 *   modules keep the bundle's URL: its two workers and its entry check are beside the bundle.
 */
export function workspacePlugin({ outDir, repoRoot = REPO_ROOT, daemonDir = DAEMON_DIR }) {
  const external = new Set(EXTERNAL_PACKAGES);
  const realOutDir = path.resolve(outDir);
  return {
    name: "ef-workspace",
    setup(build) {
      build.onResolve({ filter: /^[^./]/ }, async (args) => {
        if (args.pluginData === "ef-resolving" || path.isAbsolute(args.path) || isBuiltin(args.path)) return undefined;
        if (!external.has(packageName(args.path))) return undefined;
        const found = await build.resolve(args.path, {
          kind: args.kind,
          importer: args.importer,
          resolveDir: args.resolveDir,
          pluginData: "ef-resolving",
        });
        // Not installed (an optional dependency): leave the name, so it fails where the unbundled daemon fails.
        if (found.errors.length > 0 || found.external || !path.isAbsolute(found.path)) return { path: args.path, external: true };
        const specifier = relativeSpecifier(realOutDir, found.path);
        const isRequire = args.kind === "require-call" || args.kind === "require-resolve";
        return { path: isRequire ? specifier : urlEncode(specifier), external: true };
      });

      build.onLoad({ filter: /\.[cm]?js$/ }, async (args) => {
        const fromRepo = path.relative(repoRoot, args.path);
        if (fromRepo.startsWith("..") || NODE_MODULES_SEGMENT.test(args.path)) return undefined;
        if (!path.relative(daemonDir, args.path).startsWith("..")) return undefined;
        const source = await fs.promises.readFile(args.path, "utf8");
        if (!source.includes("import.meta.") && !source.includes("await import(")) return undefined;
        const own = JSON.stringify(urlEncode(relativeSpecifier(realOutDir, args.path)));
        const contents = source
          .replace(/\bimport\.meta\.url\b/g, `__efAt(${own})`)
          .replace(/\bimport\.meta\.filename\b/g, `__efFileURLToPath(__efAt(${own}))`)
          .replace(/\bimport\.meta\.dirname\b/g, `__efDirname(__efFileURLToPath(__efAt(${own})))`)
          // A name only known at run time must be looked up from the package's own folder, not the bundle's.
          .replace(/\bawait import\(([A-Za-z_$][\w$]*)\)/g, `await import(__efFrom(__efAt(${own}), $1))`);
        return { contents, loader: "js" };
      });
    },
  };
}

/** The helpers the plugin's rewrites call, after the require shim. */
export const WORKSPACE_BANNER = [
  REQUIRE_SHIM_BANNER,
  'import { pathToFileURL as __efPathToFileURL } from "node:url";',
  "const __efAt = (relative) => new URL(relative, import.meta.url).href;",
  "const __efFrom = (from, name) => {",
  "  try { return __efPathToFileURL(__efCreateRequire(from).resolve(name)).href; } catch { return name; }",
  "};",
].join("\n");

/** The first 20 lines naming a compile error (or, when none do, the first 20 non-empty lines) of a failed tsc run. */
export function firstErrorLines(output) {
  const lines = String(output ?? "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
  const errors = lines.filter((line) => /error TS\d+/.test(line));
  return (errors.length > 0 ? errors : lines).slice(0, 20);
}

function mtimeOrNull(file, statFile = fs.statSync) {
  try {
    return statFile(file).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * The daemon's own build (tsc -p tsconfig.json, the same as `pnpm run build`), run first so the bundle is never made from a
 * stale dist. When tsc reports errors but still writes dist/bootstrap/harnessd-main.js in this run, the emitted build is
 * bundled (with a warning). When it fails without emitting, this throws and nothing is bundled.
 */
export function buildDaemonDist({ daemonDir = DAEMON_DIR, run = spawnSync, statFile = fs.statSync } = {}) {
  const tsc = path.join(daemonDir, "node_modules", "typescript", "bin", "tsc");
  const entry = path.join(daemonDir, "dist", "bootstrap", "harnessd-main.js");
  const before = mtimeOrNull(entry, statFile);
  const result = run(process.execPath, [tsc, "-p", "tsconfig.json", "--pretty", "false"], {
    cwd: daemonDir,
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status === 0) return { emitted: true, errors: [] };
  const after = mtimeOrNull(entry, statFile);
  const emitted = after !== null && (before === null || after > before);
  const errors = firstErrorLines(`${result.stdout ?? ""}\n${result.stderr ?? ""}`);
  if (!emitted) throw new Error(`daemon build failed and emitted nothing:\n${errors.join("\n")}`);
  console.warn(`daemon build has errors; bundling the build it emitted (${errors.length} error lines shown).`);
  return { emitted: true, errors };
}

/** Builds both outputs: the daemon and the startup-probe worker it spawns from its own folder. */
export async function bundleDaemon({ outDir = BUNDLE_DIR, daemonDir = DAEMON_DIR, skipBuild = false } = {}) {
  // The old bundle goes first: a run that fails must not leave one for a launcher to start.
  for (const name of [BUNDLE_ENTRY_NAME, BUNDLE_APP_NAME, "startup-probe-worker.js", "l0-scan-worker.js"]) fs.rmSync(path.join(outDir, name), { force: true });
  if (!skipBuild) buildDaemonDist({ daemonDir });
  const { build } = loadEsbuild();
  fs.mkdirSync(outDir, { recursive: true });
  const common = {
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    // No "module" export condition: an external must resolve to the same file Node would pick.
    conditions: [],
    plugins: [lazyPackagesPlugin(), workspacePlugin({ outDir, daemonDir })],
    banner: { js: WORKSPACE_BANNER },
    logLevel: "warning",
    absWorkingDir: daemonDir,
  };
  // The bundle is built from the compiled dist/ (the same code the unbundled launch runs), so it is only as fresh as dist.
  // It is used only when newer than dist/bootstrap/harnessd-main.js (see the launchers).
  const distEntry = path.join(daemonDir, "dist", "bootstrap", "harnessd-main.js");
  const distBundleEntry = path.join(daemonDir, "dist", "bootstrap", "bundle-entry.js");
  const distWorker = path.join(daemonDir, "dist", "bootstrap", "startup-probe-worker.js");
  const distL0Worker = path.join(daemonDir, "dist", "bootstrap", "l0-scan-worker.js");
  for (const file of [distEntry, distBundleEntry, distWorker, distL0Worker]) {
    if (!fs.existsSync(file)) throw new Error(`dist is not built (${file} is missing): run pnpm --filter @ef-harness/daemon build first`);
  }
  await build({
    ...common,
    entryPoints: [distEntry],
    outfile: path.join(outDir, BUNDLE_APP_NAME),
  });
  // The worker keeps its .js name: startup-probe-runner.ts resolves "./startup-probe-worker.js" next to the daemon.
  await build({
    ...common,
    entryPoints: [distWorker],
    outfile: path.join(outDir, "startup-probe-worker.js"),
  });
  // The L0 scan worker sits beside the daemon too (l0-scan-runner.ts resolves "./l0-scan-worker.js" from import.meta.url).
  await build({
    ...common,
    entryPoints: [distL0Worker],
    outfile: path.join(outDir, "l0-scan-worker.js"),
  });
  // Last: launchers look for the entry, so it appears only when everything it loads is there.
  await build({
    ...common,
    entryPoints: [distBundleEntry],
    outfile: path.join(outDir, BUNDLE_ENTRY_NAME),
  });
  return {
    outDir,
    outputs: [
      path.join(outDir, BUNDLE_ENTRY_NAME),
      path.join(outDir, BUNDLE_APP_NAME),
      path.join(outDir, "startup-probe-worker.js"),
      path.join(outDir, "l0-scan-worker.js"),
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  bundleDaemon({ skipBuild: process.argv.includes("--skip-build") }).then(
    ({ outputs }) => {
      for (const file of outputs) console.log(`bundled ${file} (${fs.statSync(file).size} bytes)`);
    },
    (error) => {
      console.error(`daemon bundle failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    },
  );
}
