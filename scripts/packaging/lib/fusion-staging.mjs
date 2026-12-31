import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { REQUIRE_SHIM_BANNER } from "../../../apps/daemon/scripts/bundle-daemon.mjs";
import { lazyPackagesPlugin } from "../../../apps/daemon/scripts/lazy-packages.mjs";
import { writeIntegrityManifest } from "./integrity-manifest.mjs";
import { buildFusionNsisInclude, writeFusionNsisInclude } from "./nsis-fusion.mjs";
import { ensureDir, repoRoot, walkFiles } from "./paths.mjs";
import {
  assertNonEmptyDir,
  copyCorpus,
  copyFiltered,
  copyOffice,
  copyPolicy,
  copyWasm,
  packageRoots,
} from "./staging.mjs";
import { stageTools } from "./tools-staging.mjs";

const MIN_NODE_BINARY_BYTES = 10 * 1024 * 1024;
const NODE24_VERSION_RE = /^v24\./;

function loadEsbuild() {
  const require = createRequire(import.meta.url);
  const candidates = [
    path.join(repoRoot(), "node_modules", "esbuild"),
    path.join(repoRoot(), "apps", "opencode-plugin", "node_modules", "esbuild"),
    path.join(repoRoot(), "apps", "renderer", "node_modules", "esbuild"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return require(candidate);
    }
  }
  return require("esbuild");
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

/**
 * Stages the real Node 24 runtime binary into `resources/harnessd/node(.exe)`.
 * Required because the OpenCode fork disables ELECTRON_RUN_AS_NODE (F3).
 *
 * @param {string} harnessdRoot
 * @param {{ nodeBin?: string }} [options]
 */
export function stageNode24Binary(harnessdRoot, options = {}) {
  const nodeBin = options.nodeBin ?? process.env.EF_NODE24_BIN ?? process.execPath;
  if (!fs.existsSync(nodeBin) || !fs.statSync(nodeBin).isFile()) {
    throw new Error(`Node 24 binary not found at ${nodeBin}`);
  }
  const stat = fs.statSync(nodeBin);
  if (stat.size < MIN_NODE_BINARY_BYTES) {
    throw new Error(`Node binary at ${nodeBin} is too small (${stat.size} bytes); refusing stub`);
  }
  const version = execFileSync(nodeBin, ["-v"], { encoding: "utf8", windowsHide: true }).trim();
  if (!NODE24_VERSION_RE.test(version)) {
    throw new Error(`Expected Node 24 binary, got ${version} at ${nodeBin}`);
  }
  ensureDir(harnessdRoot);
  const targetName = process.platform === "win32" ? "node.exe" : "node";
  const dest = path.join(harnessdRoot, targetName);
  fs.copyFileSync(nodeBin, dest);
  fs.chmodSync(dest, 0o755);
  const sourceMeta = {
    platform: process.platform,
    arch: process.arch,
    binary: targetName,
    version,
    sizeBytes: fs.statSync(dest).size,
    sha256: sha256File(dest),
  };
  fs.writeFileSync(
    path.join(harnessdRoot, "node-source.json"),
    `${JSON.stringify(sourceMeta, null, 2)}\n`,
    "utf8",
  );
  return { nodePath: dest, ...sourceMeta };
}

function copyDereferenced(src, dest) {
  fs.cpSync(fs.realpathSync(src), dest, {
    recursive: true,
    force: true,
    dereference: true,
    filter: (source) => {
      const base = path.basename(source);
      return base !== "node_modules" && !base.endsWith(".tsbuildinfo");
    },
  });
}

function stageNativePackage(harnessdRoot, scope, pkgName, platformPkgPrefix) {
  const destModules = path.join(harnessdRoot, "node_modules");
  const roots = packageRoots(pkgName);
  if (roots.length === 0) {
    throw new Error(`${pkgName} was not found under node_modules`);
  }
  copyDereferenced(roots[0], path.join(destModules, scope, pkgName.split("/")[1]));

  const pnpmDir = path.join(repoRoot(), "node_modules", ".pnpm");
  if (fs.existsSync(pnpmDir)) {
    const escapedPrefix = `${platformPkgPrefix.replaceAll("/", "+")}`;
    for (const entry of fs.readdirSync(pnpmDir)) {
      if (!entry.startsWith(escapedPrefix)) continue;
      const pkgShort = entry.split("@")[0].replace(`${scope}+`, "");
      const src = path.join(pnpmDir, entry, "node_modules", scope, pkgShort);
      if (fs.existsSync(src)) {
        copyDereferenced(src, path.join(destModules, scope, pkgShort));
      }
    }
  }
}

// Libraries the service loads by name while it runs, which bundling does not pick up: type checks at the merge step,
// screen checks, image and font work, and reading Word files and source maps.
const RUNTIME_LIBRARIES = ["typescript", "playwright", "sharp", "fontkit", "dompurify", "mammoth", "source-map", "yaml", "@parcel/watcher"];

/** The installed folder of `name` as seen from `from`, or null. */
function installedDir(name, from) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
    if (path.dirname(dir) === dir) return null;
  }
}

/** Copies each library and everything it depends on into harnessd/node_modules, nesting a second version of one name. */
function stageRuntimeLibraries(harnessdRoot) {
  const root = repoRoot();
  const users = ["packages/intake", "packages/integrator", "packages/verifier", "apps/daemon", "."].map((dir) => path.join(root, dir));
  const placed = new Map();
  const place = (source, name, parent) => {
    const version = JSON.parse(fs.readFileSync(path.join(source, "package.json"), "utf8")).version;
    let target = path.join(harnessdRoot, "node_modules", name);
    if (placed.has(target) && placed.get(target) !== version) target = path.join(parent, "node_modules", name);
    if (placed.get(target) === version) return;
    placed.set(target, version);
    copyDereferenced(source, target);
    const manifest = JSON.parse(fs.readFileSync(path.join(source, "package.json"), "utf8"));
    for (const dependency of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies })) {
      const found = installedDir(dependency, source);
      // An optional dependency for another platform is simply not installed here.
      if (found) place(found, dependency, target);
      else if (manifest.dependencies?.[dependency]) throw new Error(`${name} depends on ${dependency}, which is not installed`);
    }
  };
  for (const name of RUNTIME_LIBRARIES) {
    const source = users.map((from) => installedDir(name, from)).find(Boolean);
    if (!source) throw new Error(`${name} was not found under node_modules`);
    place(source, name, harnessdRoot);
  }
}

function stageNativeAddons(harnessdRoot) {
  const destModules = path.join(harnessdRoot, "node_modules");
  stageNativePackage(
    harnessdRoot,
    "@parcel",
    "@parcel/watcher",
    `@parcel/watcher-${process.platform}-${process.arch}`,
  );
  if (packageRoots("@ast-grep/napi").length > 0) {
    stageNativePackage(
      harnessdRoot,
      "@ast-grep",
      "@ast-grep/napi",
      `@ast-grep/napi-${process.platform}-${process.arch}`,
    );
  }
  // The PDF reader works only from its own folder: it loads its worker and its drawing addon by name at run time.
  copyDereferenced(packageRoots("pdfjs-dist")[0], path.join(destModules, "pdfjs-dist"));
  stageNativePackage(harnessdRoot, "@napi-rs", "@napi-rs/canvas", `@napi-rs/canvas-${process.platform}-${process.arch}`);
  const nodeFiles = walkFiles(destModules, (full) => full.endsWith(".node"));
  if (nodeFiles.length === 0) {
    throw new Error("No native .node binary staged under harnessd/node_modules");
  }
  return nodeFiles;
}

function stageDaemonBuildAssets(harnessdRoot) {
  const root = repoRoot();
  const assetPairs = [
    [
      path.join(root, "packages", "dictation", "src", "vocabulary", "gpt2.tiktoken"),
      path.join(harnessdRoot, "assets", "dictation", "vocabulary", "gpt2.tiktoken"),
    ],
    [
      path.join(root, "packages", "sandbox", "src", "job-objects", "win32-job-helper.cs"),
      path.join(harnessdRoot, "assets", "sandbox", "job-objects", "win32-job-helper.cs"),
    ],
    [
      path.join(root, "packages", "sandbox", "src", "harness-run", "job-host.cs"),
      path.join(harnessdRoot, "assets", "sandbox", "harness-run", "job-host.cs"),
    ],
    [
      path.join(root, "packages", "sandbox", "src", "tier-c-d-selector", "tier-c-broker.ps1"),
      path.join(harnessdRoot, "assets", "sandbox", "tier-c-d-selector", "tier-c-broker.ps1"),
    ],
  ];
  for (const [src, dest] of assetPairs) {
    if (!fs.existsSync(src)) {
      throw new Error(`Missing required daemon build asset: ${src}`);
    }
    ensureDir(path.dirname(dest));
    fs.copyFileSync(src, dest);
  }
  const fixturesSrc = path.join(root, "packages", "meta-lab", "src", "benchmarks", "fixtures");
  assertNonEmptyDir(fixturesSrc, "packages/meta-lab/src/benchmarks/fixtures");
  copyFiltered(fixturesSrc, path.join(harnessdRoot, "assets", "meta-lab", "benchmarks", "fixtures"));

  const schemaSrc = path.join(root, "schema");
  const schemaDest = path.join(harnessdRoot, "app", "schema");
  ensureDir(schemaDest);
  for (const sqlFile of ["state.sql", "global.sql", "telemetry.sql", "code-index.sql", "queries.sql"]) {
    const src = path.join(schemaSrc, sqlFile);
    if (!fs.existsSync(src)) throw new Error(`Missing schema file: ${src}`);
    fs.copyFileSync(src, path.join(schemaDest, sqlFile));
  }
}

/**
 * Code finds its data files next to its own module, or a fixed number of folders up from it. In one bundled file every
 * module would be the bundle itself, so each module of this repository keeps the address it has in the source tree
 * (the technique packages/test-kit/src/daemon-bundle.ts uses). The daemon's own start code is left alone: its workers
 * and its version stamp sit beside the bundle.
 */
function keepModuleAddresses(root) {
  return {
    name: "ef-module-addresses",
    setup(build) {
      build.onLoad({ filter: /\.(ts|js|mjs)$/ }, async (args) => {
        const file = path.relative(root, args.path).split(path.sep).join("/");
        if (file.startsWith("..") || file.includes("node_modules/") || file.startsWith("apps/daemon/src/bootstrap/")) return undefined;
        const source = await fs.promises.readFile(args.path, "utf8");
        if (!source.includes("import.meta.url")) return undefined;
        return {
          contents: source.replaceAll("import.meta.url", `__efAt(${JSON.stringify(file)})`),
          loader: file.endsWith(".ts") ? "ts" : "js",
        };
      });
    },
  };
}

/**
 * The code scan asks a short-lived child process for git by package name (packages/brownfield l0-scan/git-exec.ts),
 * and a child process sees only what is installed beside the app, not what was bundled into it.
 */
async function stageSpawnedPackages(esbuild, appDir) {
  const root = repoRoot();
  const target = path.join(appDir, "node_modules", "@ef-harness", "git-engine");
  await esbuild.build({
    absWorkingDir: root,
    entryPoints: [path.join(root, "packages", "git-engine", "dist", "index.js")],
    outfile: path.join(target, "index.js"),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    banner: {
      js: `${REQUIRE_SHIM_BANNER}\nconst __efRoot = new URL("../../../", import.meta.url); const __efAt = (file) => new URL(file, __efRoot).href;`,
    },
    plugins: [keepModuleAddresses(root)],
    logLevel: "warning",
  });
  fs.writeFileSync(
    path.join(target, "package.json"),
    `${JSON.stringify({ name: "@ef-harness/git-engine", private: true, type: "module", exports: "./index.js" }, null, 2)}\n`,
    "utf8",
  );
}

/** Copies the files that are read rather than imported to the same places under the app folder as in the source tree. */
function stageModuleData(appDir) {
  const root = repoRoot();
  for (const name of ["corpus", "skills", "schema"]) copyFiltered(path.join(root, name), path.join(appDir, name));
  fs.copyFileSync(path.join(root, "opening-prompts.md"), path.join(appDir, "opening-prompts.md"));
  const compiled = /\.(ts|tsx|mts|cts|js|map|tsbuildinfo)$/;
  for (const name of fs.readdirSync(path.join(root, "packages"))) {
    // A package loads from dist, so its data files are needed there too, whether or not its build copied them.
    for (const folder of ["src", "dist"]) {
      const from = path.join(root, "packages", name, folder);
      if (!fs.existsSync(from)) continue;
      for (const file of walkFiles(from, (full) => !compiled.test(full))) {
        for (const into of folder === "src" ? ["src", "dist"] : ["dist"]) {
          const target = path.join(appDir, "packages", name, into, path.relative(from, file));
          ensureDir(path.dirname(target));
          fs.copyFileSync(file, target);
        }
      }
    }
  }
  const fixtures = path.join(root, "packages", "meta-lab", "src", "benchmarks", "fixtures");
  for (const into of ["src", "dist"]) copyFiltered(fixtures, path.join(appDir, "packages", "meta-lab", into, "benchmarks", "fixtures"));
}

/**
 * Bundles `apps/daemon/src/bootstrap/harnessd-main.ts` with esbuild into
 * `resources/harnessd/app/harnessd-main.js` and stages native/build assets.
 *
 * @param {string} harnessdRoot
 */
export async function bundleHarnessDaemon(harnessdRoot) {
  const esbuild = loadEsbuild();
  const root = repoRoot();
  const entryPoint = path.join(root, "apps", "daemon", "src", "bootstrap", "harnessd-main.ts");
  if (!fs.existsSync(entryPoint)) {
    throw new Error(`Missing daemon entrypoint: ${entryPoint}`);
  }
  const appDir = path.join(harnessdRoot, "app");
  ensureDir(appDir);
  const outfile = path.join(appDir, "harnessd-main.js");

  // Worker programs are separate files the service starts by address: beside it for its own two, and at their
  // source-tree place for the two that belong to a package.
  const workers = [
    ["apps/daemon/src/bootstrap/startup-probe-worker.ts", "startup-probe-worker.js"],
    ["apps/daemon/src/bootstrap/l0-scan-worker.ts", "l0-scan-worker.js"],
    ["packages/intake/dist/converters/worker-main.js", "packages/intake/dist/converters/worker-main.js"],
    ["packages/sandbox/dist/tier-c-d-selector/tier-c-release-worker.js", "packages/sandbox/dist/tier-c-d-selector/tier-c-release-worker.js"],
  ];
  for (const [source, target] of [["apps/daemon/src/bootstrap/harnessd-main.ts", "harnessd-main.js"], ...workers]) {
    const up = "../".repeat(target.split("/").length - 1) || "./";
    await esbuild.build({
      absWorkingDir: root,
      entryPoints: [path.join(root, source)],
      outfile: path.join(appDir, target),
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node24",
      external: [
        "@parcel/watcher",
        "@parcel/watcher-*",
        "@ast-grep/napi",
        "@ast-grep/napi-*",
        "sharp",
        "embedded-postgres",
        "esbuild",
        "electron",
        "pdfjs-dist",
        "pdfjs-dist/*",
      ],
      // The names the daemon's own bundler provides (apps/daemon/scripts/bundle-daemon.mjs): bundled CommonJS calls
      // require(), and typescript reads __filename as it loads, neither of which an ES module has. __efAt gives a
      // module the address it has in the source tree, rooted at this app folder.
      banner: {
        js: `${REQUIRE_SHIM_BANNER}\nconst __efRoot = new URL(${JSON.stringify(up)}, import.meta.url); const __efAt = (file) => new URL(file, __efRoot).href;`,
      },
      plugins: [lazyPackagesPlugin(), keepModuleAddresses(root)],
      sourcemap: false,
      logLevel: "warning",
    });
  }

  if (!fs.existsSync(outfile) || fs.statSync(outfile).size < 1024) {
    throw new Error(`Bundled harnessd-main.js is missing or empty at ${outfile}`);
  }

  fs.writeFileSync(
    path.join(appDir, "package.json"),
    `${JSON.stringify({ name: "ef-harnessd", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );

  stageRuntimeLibraries(harnessdRoot);
  const nativeFiles = stageNativeAddons(harnessdRoot);
  stageDaemonBuildAssets(harnessdRoot);
  stageModuleData(appDir);
  await stageSpawnedPackages(esbuild, appDir);
  return { entryPath: outfile, sizeBytes: fs.statSync(outfile).size, nativeCount: nativeFiles.length };
}

/**
 * Stages `apps/renderer/dist/app` into `resources/ef-renderer/`.
 *
 * @param {string} resourcesRoot
 */
export function stageEfRenderer(resourcesRoot) {
  const root = repoRoot();
  const src = path.join(root, "apps", "renderer", "dist", "app");
  assertNonEmptyDir(src, "apps/renderer/dist/app");
  const dest = path.join(resourcesRoot, "ef-renderer");
  copyFiltered(src, dest);
  for (const required of ["index.html", "app.js", "app.css"]) {
    const file = path.join(dest, required);
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
      throw new Error(`Missing or empty renderer bundle artifact: ${file}`);
    }
  }
  const officeSrc = path.join(root, "apps", "renderer", "assets", "office");
  if (fs.existsSync(officeSrc)) {
    copyFiltered(officeSrc, path.join(dest, "assets", "office"));
  }
  return { rendererRoot: dest };
}

/**
 * Stages `apps/opencode-plugin/dist/*` and `package.json` into `resources/plugins/ef-harness/`.
 *
 * @param {string} resourcesRoot
 */
export function stageFusionPlugin(resourcesRoot) {
  const root = repoRoot();
  const pluginSrc = path.join(root, "apps", "opencode-plugin");
  const distSrc = path.join(pluginSrc, "dist");
  assertNonEmptyDir(distSrc, "apps/opencode-plugin/dist");

  const dest = path.join(resourcesRoot, "plugins", "ef-harness");
  const distDest = path.join(dest, "dist");
  copyFiltered(distSrc, distDest);

  if (!fs.existsSync(path.join(distDest, "server.js")) && fs.existsSync(path.join(distDest, "server", "index.js"))) {
    fs.writeFileSync(path.join(distDest, "server.js"), 'export * from "./server/index.js";\n', "utf8");
  }

  for (const required of ["gui-experimental.cjs", "tui.js", "ef-harness.plugin.js", "server.js", "rpc.js"]) {
    const file = path.join(distDest, required);
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
      throw new Error(`Missing or empty plugin bundle artifact: ${file}`);
    }
  }

  // The server part ships as the single bundled file. The unbundled build imports files of this repository, which an
  // install does not have, so the plugin would fail to load there.
  const bundle = fs.readFileSync(path.join(distDest, "ef-harness.plugin.js"), "utf8");
  const outside = bundle.match(/^(?:import|export)[^\n]*?from\s+["']\.\.?\/[^"']+["']/m);
  if (outside) throw new Error(`The bundled plugin imports a file that is not in it: ${outside[0]}`);

  const rawPkg = JSON.parse(fs.readFileSync(path.join(pluginSrc, "package.json"), "utf8"));
  const stagedPkg = {
    name: rawPkg.name,
    version: rawPkg.version,
    private: true,
    type: rawPkg.type ?? "module",
    description: rawPkg.description,
    exports: { ...rawPkg.exports, "./server": "./dist/ef-harness.plugin.js" },
  };
  fs.writeFileSync(path.join(dest, "package.json"), `${JSON.stringify(stagedPkg, null, 2)}\n`, "utf8");
  return { pluginRoot: dest };
}

/**
 * Copies the `ef` launcher (ef.cmd, ef, ef.mjs) from scripts/bin into `resources/bin/`.
 * The NSIS customInstall macro (nsis-fusion.mjs) puts `$INSTDIR\resources\bin` on the user PATH,
 * so these files make `ef` runnable from any terminal after install.
 *
 * @param {string} resourcesRoot
 */
export function stageLauncherShims(resourcesRoot) {
  const src = path.join(repoRoot(), "scripts", "bin");
  const binRoot = path.join(resourcesRoot, "bin");
  ensureDir(binRoot);
  const files = ["ef.cmd", "ef", "ef.mjs"];
  for (const name of files) {
    const from = path.join(src, name);
    if (!fs.existsSync(from)) {
      throw new Error(`Missing launcher shim source: ${from}`);
    }
    // ef.mjs imports from elsewhere in the repository, which an install does not have, so it ships as one file.
    if (name === "ef.mjs") {
      loadEsbuild().buildSync({
        entryPoints: [from],
        outfile: path.join(binRoot, name),
        bundle: true,
        format: "esm",
        platform: "node",
        target: "node24",
        logLevel: "warning",
      });
      continue;
    }
    fs.copyFileSync(from, path.join(binRoot, name));
  }
  return { binRoot, files };
}

/**
 * The app clone's licence notice. The named clone wins; without one, the copy of the app kept in this repository
 * (opencode/, what a release builds from), then a sibling clone.
 *
 * @param {string} [appDir]
 */
export function forkLicenseSourcePath(appDir) {
  const notice = (app) => path.resolve(app, "packages", "desktop", "resources", "THIRD_PARTY_LICENSES.md");
  if (appDir) return notice(appDir);
  const own = notice(path.join(repoRoot(), "opencode"));
  return fs.existsSync(own) ? own : notice(path.join(repoRoot(), "..", "ef-harness-app"));
}

/**
 * Copies the verified third-party license notice into the staged resources root.
 *
 * The notice is authored once, by the fork kit (F8), in the fork clone at packages/desktop/resources/. electron-builder
 * ships that same file through extraResources, so staging copies the identical bytes rather than generating its own
 * text. A missing or empty source fails the staging run.
 *
 * @param {string} resourcesRoot
 * @param {string} [sourcePath] override for tests; defaults to the fork clone's F8 notice
 * @returns {string} the staged license path
 */
export function stageThirdPartyLicenses(resourcesRoot, sourcePath = forkLicenseSourcePath()) {
  if (!fs.existsSync(sourcePath)) {
    throw new Error("missing third-party license notice " + sourcePath + " (authored by the fork kit, F8)");
  }
  if (fs.statSync(sourcePath).size === 0) {
    throw new Error("empty third-party license notice " + sourcePath);
  }
  const licensePath = path.join(resourcesRoot, "THIRD_PARTY_LICENSES.md");
  fs.copyFileSync(sourcePath, licensePath);
  return licensePath;
}

/**
 * Copies the discovery prompt assets to the paths `packages/discovery/src/prompts/ports.ts` reads through
 * `repositoryRoot()`: `opening-prompts.md` and `skills/infer-or-ask/SKILL.md` under the resources root.
 *
 * @param {string} resourcesRoot
 */
export function stageDiscoveryPromptAssets(resourcesRoot) {
  const root = repoRoot();
  const pairs = [
    [path.join(root, "opening-prompts.md"), path.join(resourcesRoot, "opening-prompts.md")],
    [
      path.join(root, "skills", "infer-or-ask", "SKILL.md"),
      path.join(resourcesRoot, "skills", "infer-or-ask", "SKILL.md"),
    ],
  ];
  for (const [src, dest] of pairs) {
    if (!fs.existsSync(src) || fs.statSync(src).size === 0) {
      throw new Error(`Missing discovery prompt asset: ${src}`);
    }
    ensureDir(path.dirname(dest));
    fs.copyFileSync(src, dest);
  }
  return pairs.map(([, dest]) => dest);
}

/**
 * Copies the web-tree-sitter runtime and grammar wasm to the paths the bundled daemon loads them from:
 * `harnessd/app/web-tree-sitter.wasm` (resolved from import.meta.url) and `harnessd/app/grammars/<name>.wasm`.
 *
 * @param {string} resourcesRoot
 * @param {string} harnessdRoot
 */
export function stageDaemonWasm(resourcesRoot, harnessdRoot) {
  const wasmRoot = path.join(resourcesRoot, "wasm");
  const appRoot = path.join(harnessdRoot, "app");
  const runtimeSrc = path.join(wasmRoot, "tree-sitter.wasm");
  if (!fs.existsSync(runtimeSrc)) {
    throw new Error(`Missing web-tree-sitter runtime: ${runtimeSrc}`);
  }
  ensureDir(appRoot);
  fs.copyFileSync(runtimeSrc, path.join(appRoot, "web-tree-sitter.wasm"));
  const grammarDir = path.join(appRoot, "grammars");
  ensureDir(grammarDir);
  for (const name of ["tree-sitter-javascript.wasm", "tree-sitter-typescript.wasm", "tree-sitter-tsx.wasm"]) {
    const src = path.join(wasmRoot, name);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing tree-sitter grammar: ${src}`);
    }
    fs.copyFileSync(src, path.join(grammarDir, name));
  }
  // The bundled z3-solver loads `z3-built.wasm` beside the daemon bundle, so the runtime file moves there.
  const z3Src = path.join(wasmRoot, "z3.wasm");
  if (!fs.existsSync(z3Src)) {
    throw new Error(`Missing z3 runtime: ${z3Src}`);
  }
  fs.copyFileSync(z3Src, path.join(appRoot, "z3-built.wasm"));
  fs.rmSync(z3Src);
}

/**
 * Stages the full Fusion bundle `resources/` tree ready for the OpenCode v2.4.5 fork.
 *
 * @param {string} resourcesRoot
 * @param {{ mode?: 'unsigned-dev' | 'release', nodeBin?: string, nsisIncludePath?: string, toolsDir?: string, appDir?: string }} [options]
 */
export async function stageFusionResources(resourcesRoot, options = {}) {
  const mode = options.mode ?? "unsigned-dev";
  fs.rmSync(resourcesRoot, { recursive: true, force: true });
  ensureDir(resourcesRoot);

  copyCorpus(resourcesRoot);
  copyOffice(resourcesRoot);
  copyWasm(resourcesRoot);
  copyPolicy(resourcesRoot);

  const harnessdRoot = path.join(resourcesRoot, "harnessd");
  const nodeInfo = stageNode24Binary(harnessdRoot, { nodeBin: options.nodeBin });
  const toolsDir = options.toolsDir ?? process.env.EF_TOOLS_DIR;
  if (!toolsDir && mode === "release") {
    throw new Error("A release must ship Git, npm and pnpm: pass --tools-dir or set EF_TOOLS_DIR (see lib/tools-staging.mjs)");
  }
  const toolVersions = toolsDir ? stageTools(harnessdRoot, path.resolve(toolsDir)) : null;
  if (!toolVersions) {
    console.warn("NOT SHIPPED: Git, npm and pnpm. This installer only builds on a PC that already has them (EF_TOOLS_DIR).");
  }
  const daemonInfo = await bundleHarnessDaemon(harnessdRoot);
  stageDaemonWasm(resourcesRoot, harnessdRoot);
  const { rendererRoot } = stageEfRenderer(resourcesRoot);
  const { pluginRoot } = stageFusionPlugin(resourcesRoot);
  // The verified F8 notice (same bytes electron-builder ships via extraResources) goes in before the manifest is written.
  const licensePath = stageThirdPartyLicenses(resourcesRoot, forkLicenseSourcePath(options.appDir));
  stageDiscoveryPromptAssets(resourcesRoot);
  const launcherInfo = stageLauncherShims(resourcesRoot);
  const manifest = writeIntegrityManifest(resourcesRoot, { mode });
  const nsisInfo = options.nsisIncludePath
    ? writeFusionNsisInclude(options.nsisIncludePath)
    : null;

  return {
    resourcesRoot,
    harnessdRoot,
    rendererRoot,
    pluginRoot,
    licensePath,
    launcherBinRoot: launcherInfo.binRoot,
    nodeInfo,
    toolVersions,
    daemonInfo,
    manifestPath: manifest.manifestPath,
    nsisIncludePath: nsisInfo?.nsisIncludePath ?? null,
  };
}

export { buildFusionNsisInclude, writeFusionNsisInclude };
