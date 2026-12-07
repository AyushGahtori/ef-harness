import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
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

  await esbuild.build({
    absWorkingDir: root,
    entryPoints: [entryPoint],
    outfile,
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
    ],
    banner: {
      js: 'import { createRequire as __efCreateRequire } from "node:module"; const require = __efCreateRequire(import.meta.url);',
    },
    sourcemap: false,
    logLevel: "warning",
  });

  if (!fs.existsSync(outfile) || fs.statSync(outfile).size < 1024) {
    throw new Error(`Bundled harnessd-main.js is missing or empty at ${outfile}`);
  }

  fs.writeFileSync(
    path.join(appDir, "package.json"),
    `${JSON.stringify({ name: "ef-harnessd", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );

  const nativeFiles = stageNativeAddons(harnessdRoot);
  stageDaemonBuildAssets(harnessdRoot);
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

  const rawPkg = JSON.parse(fs.readFileSync(path.join(pluginSrc, "package.json"), "utf8"));
  const stagedPkg = {
    name: rawPkg.name,
    version: rawPkg.version,
    private: true,
    type: rawPkg.type ?? "module",
    description: rawPkg.description,
    exports: rawPkg.exports,
  };
  fs.writeFileSync(path.join(dest, "package.json"), `${JSON.stringify(stagedPkg, null, 2)}\n`, "utf8");
  return { pluginRoot: dest };
}

/**
 * Writes explicit MIT attribution for the OpenCode v2.4.5 fork and bundled components.
 *
 * @param {string} resourcesRoot
 */
export function writeThirdPartyLicenses(resourcesRoot) {
  const text = [
    "# Third-Party Licenses",
    "",
    "EF Harness Desktop includes components built on OpenCode v2.4.5.",
    "",
    "## OpenCode (MIT License)",
    "",
    "Copyright (c) Anomaly Innovations / OpenCode Contributors",
    "",
    "Permission is hereby granted, free of charge, to any person obtaining a copy",
    'of this software and associated documentation files (the "Software"), to deal',
    "in the Software without restriction, including without limitation the rights",
    "to use, copy, modify, merge, publish, distribute, sublicense, and/or sell",
    "copies of the Software, and to permit persons to whom the Software is",
    "furnished to do so, subject to the following conditions:",
    "",
    "The above copyright notice and this permission notice shall be included in all",
    "copies or substantial portions of the Software.",
    "",
    'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
    "IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,",
    "FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE",
    "AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER",
    "LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,",
    "OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE",
    "SOFTWARE.",
    "",
  ].join("\n");
  const licensePath = path.join(resourcesRoot, "THIRD_PARTY_LICENSES.md");
  fs.writeFileSync(licensePath, text, "utf8");
  return licensePath;
}

/**
 * Stages the full Fusion bundle `resources/` tree ready for the OpenCode v2.4.5 fork.
 *
 * @param {string} resourcesRoot
 * @param {{ mode?: 'unsigned-dev' | 'release', nodeBin?: string, nsisIncludePath?: string }} [options]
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
  const daemonInfo = await bundleHarnessDaemon(harnessdRoot);
  const { rendererRoot } = stageEfRenderer(resourcesRoot);
  const { pluginRoot } = stageFusionPlugin(resourcesRoot);
  const licensePath = writeThirdPartyLicenses(resourcesRoot);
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
    nodeInfo,
    daemonInfo,
    manifestPath: manifest.manifestPath,
    nsisIncludePath: nsisInfo?.nsisIncludePath ?? null,
  };
}

export { buildFusionNsisInclude, writeFusionNsisInclude };
