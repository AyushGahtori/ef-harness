import asar from "./asar-runtime.mjs";
import fs from "node:fs";
import path from "node:path";
import { verifyFusionManifestCoverage } from "./integrity-manifest.mjs";

const FORBIDDEN_PATH_RE =
  /(^|\/)(\.env(\.|$)|.*\.env$)|(^|\/)tests\/|__styleguide|data-ef-source|(^|\/)fixtures\/secrets\//i;
const PRIVATE_KEY_RE = /BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/i;

/**
 * @param {string} asarPath
 * @returns {{ ok: boolean, issues: string[] }}
 */
export function auditAsarFile(asarPath) {
  const issues = [];
  if (!fs.existsSync(asarPath)) {
    return { ok: false, issues: [`missing asar: ${asarPath}`] };
  }
  const files = asar.listPackage(asarPath);
  for (const file of files) {
    const normalized = file.replaceAll("\\", "/");
    if (FORBIDDEN_PATH_RE.test(normalized)) {
      issues.push(`forbidden path in asar: ${normalized}`);
      continue;
    }
    let buf;
    try {
      buf = asar.extractFile(asarPath, file);
    } catch {
      continue;
    }
    if (buf && buf.length < 512 * 1024) {
      const text = buf.toString("utf8");
      if (PRIVATE_KEY_RE.test(text)) {
        issues.push(`private key material in asar: ${normalized}`);
      }
      if (text.includes("data-ef-source=")) {
        issues.push(`dev-only data-ef-source tag in asar: ${normalized}`);
      }
    }
  }
  return { ok: issues.length === 0, issues };
}

const STUB_MARKER = Buffer.from("MZEFHARNESS");
const STUB_MODULE = "module.exports = {}";
const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d]);

function readMagic(filePath) {
  const handle = fs.openSync(filePath, "r");
  try {
    const magic = Buffer.alloc(4);
    fs.readSync(handle, magic, 0, 4, 0);
    return magic;
  } finally {
    fs.closeSync(handle);
  }
}

/**
 * @param {string} asarPath
 */
export function assertCompiledApplicationAsar(asarPath) {
  const issues = [];
  const files = asar.listPackage(asarPath).map((file) => file.replaceAll("\\", "/"));
  const compiled = files.filter((file) => /(^|\/)dist\/.+\.js$/.test(file) || /(^|\/)renderer\/.+\.js$/.test(file));
  if (compiled.length === 0) {
    issues.push("app.asar has no compiled apps/desktop or apps/renderer javascript");
  }
  for (const file of files) {
    if (!/\.(cjs|js|mjs)$/.test(file)) continue;
    let buf;
    try {
      buf = asar.extractFile(asarPath, file);
    } catch {
      try {
        buf = asar.extractFile(asarPath, file.startsWith("/") ? file.slice(1) : `/${file}`);
      } catch {
        continue;
      }
    }
    if (!buf) continue;
    if (buf.includes(STUB_MARKER)) issues.push(`stub marker in asar: ${file}`);
    if (buf.length < 512 && buf.toString("utf8").includes(STUB_MODULE)) {
      issues.push(`empty module stub in asar: ${file}`);
    }
  }
  return { ok: issues.length === 0, issues, compiledCount: compiled.length };
}

function resourcesDirFor(target) {
  const stat = fs.existsSync(target) ? fs.statSync(target) : null;
  if (stat?.isDirectory()) return path.join(target, "resources");
  if (stat?.isFile() && target.endsWith(".asar")) return path.dirname(target);
  return null;
}

/**
 * @param {string} resourcesRoot
 */
export function auditBundledResources(resourcesRoot) {
  const issues = [];
  // The older NSIS build (lib/staging.mjs) ships the compiled daemon under bin/harnessd and z3 under wasm/. The
  // Fusion bundle ships both under harnessd/app. Each tree is held to its own layout.
  const older = fs.existsSync(path.join(resourcesRoot, "bin", "harnessd"));
  const z3 = older ? "wasm/z3.wasm" : "harnessd/app/z3-built.wasm";
  const required = [
    "corpus/skills/m2/infer-or-ask/SKILL.md",
    "office/cozy-office-atlas.png",
    "office/floorplan-v1.tmj",
    z3,
    "wasm/tree-sitter-typescript.wasm",
    "wasm/tree-sitter-javascript.wasm",
    "wasm/tree-sitter-tsx.wasm",
    "policy/provider-policy.json",
    ...(older
      ? ["bin/harnessd/bootstrap/harnessd-main.js"]
      : [
          "opening-prompts.md",
          "skills/infer-or-ask/SKILL.md",
          "harnessd/app/harnessd-main.js",
          "harnessd/app/web-tree-sitter.wasm",
          "harnessd/app/grammars/tree-sitter-typescript.wasm",
          "integrity-manifest.json",
        ]),
  ];
  for (const rel of required) {
    const full = path.join(resourcesRoot, rel);
    if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
      issues.push(`missing or empty bundled resource ${rel}`);
    }
  }
  for (const rel of [z3, "wasm/tree-sitter-typescript.wasm"]) {
    const full = path.join(resourcesRoot, rel);
    if (!fs.existsSync(full)) continue;
    if (!readMagic(full).equals(WASM_MAGIC)) issues.push(`${rel} is not a wasm module`);
  }
  const policyPath = path.join(resourcesRoot, "policy", "provider-policy.json");
  if (fs.existsSync(policyPath)) {
    const policy = JSON.parse(fs.readFileSync(policyPath, "utf8"));
    if (!policy.signature || policy.signature.alg !== "Ed25519") {
      issues.push("bundled provider policy is not Ed25519 signed");
    }
  }
  return { ok: issues.length === 0, issues };
}

/**
 * @param {string} target asar file or win-unpacked directory
 */
export function auditPackagedOutput(target) {
  const asarPath = resolveAsarPath(target);
  const asarAudit = auditAsarFile(asarPath);
  const compiled = assertCompiledApplicationAsar(asarPath);
  const resourcesRoot = resourcesDirFor(target.endsWith(".asar") ? asarPath : target);
  const resources = resourcesRoot ? auditBundledResources(resourcesRoot) : { ok: false, issues: ["missing resources directory"] };
  const issues = [...asarAudit.issues, ...compiled.issues, ...resources.issues];
  return { ok: issues.length === 0, issues, asarPath };
}

/**
 * @param {string} target asar file or win-unpacked directory
 */
export function resolveAsarPath(target) {
  const stat = fs.existsSync(target) ? fs.statSync(target) : null;
  if (stat?.isFile() && target.endsWith(".asar")) return target;
  if (stat?.isDirectory()) {
    const nested = path.join(target, "resources", "app.asar");
    if (fs.existsSync(nested)) return nested;
  }
  throw new Error(`could not resolve app.asar under ${target}`);
}

const MIN_NODE_BYTES = 10 * 1024 * 1024;
const MIN_CLI_BYTES = 1024 * 1024;

function hasStubMarker(filePath, maxScanBytes = 64 * 1024) {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  const len = Math.min(stat.size, maxScanBytes);
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(filePath, "r");
  try {
    fs.readSync(fd, buf, 0, len, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (buf.includes(STUB_MARKER)) return true;
  if (stat.size < 512 && buf.toString("utf8").includes(STUB_MODULE)) return true;
  return false;
}

function findNativeNodeAddons(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name.endsWith(".node")) out.push(full);
    }
  }
  return out;
}

function resolveFusionCliPath(resourcesRoot, explicitCliPath) {
  if (explicitCliPath) return explicitCliPath;
  const appRoot = path.dirname(resourcesRoot);
  const names = process.platform === "win32" ? ["ef-cli.exe", "ef-cli"] : ["ef-cli", "ef-cli.exe"];
  for (const name of names) {
    for (const candidate of [
      path.join(resourcesRoot, name),
      path.join(appRoot, name),
      path.join(appRoot, "bin", name),
      path.join(resourcesRoot, "bin", name),
    ]) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Audits a staged fusion `resources/` directory for `harnessd/`, `ef-renderer/`,
 * `plugins/ef-harness/`, optional `ef-cli(.exe)`, and signed integrity manifest.
 *
 * @param {string} resourcesRoot
 * @param {{ requireCli?: boolean, cliPath?: string, verifyIntegrity?: boolean }} [options]
 */
export function auditFusionResources(resourcesRoot, options = {}) {
  const issues = [];
  if (!fs.existsSync(resourcesRoot) || !fs.statSync(resourcesRoot).isDirectory()) {
    return { ok: false, issues: [`missing fusion resources directory: ${resourcesRoot}`] };
  }

  // 1. harnessd/
  const nodeName = fs.existsSync(path.join(resourcesRoot, "harnessd", "node.exe")) ? "node.exe" : "node";
  const nodeBin = path.join(resourcesRoot, "harnessd", nodeName);
  if (!fs.existsSync(nodeBin)) {
    issues.push("missing bundled Node 24 binary under harnessd/");
  } else {
    const stat = fs.statSync(nodeBin);
    if (stat.size < MIN_NODE_BYTES) issues.push(`bundled Node binary is too small (${stat.size} bytes)`);
    if (hasStubMarker(nodeBin)) issues.push("stub marker in bundled Node binary");
  }

  const nodeMetaPath = path.join(resourcesRoot, "harnessd", "node-source.json");
  if (!fs.existsSync(nodeMetaPath)) {
    issues.push("missing harnessd/node-source.json");
  } else {
    try {
      const meta = JSON.parse(fs.readFileSync(nodeMetaPath, "utf8"));
      if (typeof meta.version !== "string" || !/^v24\./.test(meta.version)) {
        issues.push(`harnessd/node-source.json must record Node v24.x (got ${meta.version})`);
      }
    } catch {
      issues.push("invalid JSON in harnessd/node-source.json");
    }
  }

  const daemonEntry = path.join(resourcesRoot, "harnessd", "app", "harnessd-main.js");
  if (!fs.existsSync(daemonEntry) || fs.statSync(daemonEntry).size < 1024) {
    issues.push("missing or empty harnessd/app/harnessd-main.js");
  } else {
    const text = fs.readFileSync(daemonEntry, "utf8");
    if (!text.includes("createHarnessDaemon")) {
      issues.push("harnessd/app/harnessd-main.js does not contain createHarnessDaemon");
    }
    if (hasStubMarker(daemonEntry)) {
      issues.push("stub marker in harnessd/app/harnessd-main.js");
    }
  }

  const watcherDir = path.join(resourcesRoot, "harnessd", "node_modules", "@parcel");
  if (findNativeNodeAddons(watcherDir).length === 0) {
    issues.push("missing native .node addon under harnessd/node_modules/@parcel");
  }

  // Shared WASM/corpus/policy assets
  for (const rel of [
    "corpus/skills/m2/infer-or-ask/SKILL.md",
    "skills/infer-or-ask/SKILL.md",
    "opening-prompts.md",
    "office/cozy-office-atlas.png",
    "harnessd/app/z3-built.wasm",
    "wasm/tree-sitter-typescript.wasm",
    "wasm/tree-sitter.wasm",
    "policy/provider-policy.json",
    "THIRD_PARTY_LICENSES.md",
    "harnessd/app/web-tree-sitter.wasm",
    "harnessd/app/grammars/tree-sitter-typescript.wasm",
  ]) {
    const full = path.join(resourcesRoot, rel);
    if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
      issues.push(`missing or empty fusion resource ${rel}`);
    }
  }
  for (const rel of ["harnessd/app/z3-built.wasm", "wasm/tree-sitter-typescript.wasm"]) {
    const full = path.join(resourcesRoot, rel);
    if (fs.existsSync(full) && !readMagic(full).equals(WASM_MAGIC)) {
      issues.push(`${rel} is not a wasm module`);
    }
  }

  // 2. ef-renderer/
  const rendererHtml = path.join(resourcesRoot, "ef-renderer", "index.html");
  const rendererJs = path.join(resourcesRoot, "ef-renderer", "app.js");
  const rendererCss = path.join(resourcesRoot, "ef-renderer", "app.css");
  if (!fs.existsSync(rendererHtml) || fs.statSync(rendererHtml).size === 0) {
    issues.push("missing or empty ef-renderer/index.html");
  } else {
    const html = fs.readFileSync(rendererHtml, "utf8");
    if (!html.includes("app.js") || !html.includes("app.css")) {
      issues.push("ef-renderer/index.html does not reference app.js and app.css");
    }
    if (html.includes("data-ef-source=")) {
      issues.push("dev-only data-ef-source tag in ef-renderer/index.html");
    }
  }
  if (!fs.existsSync(rendererJs) || fs.statSync(rendererJs).size < 1024) {
    issues.push("missing or empty ef-renderer/app.js");
  } else if (hasStubMarker(rendererJs)) {
    issues.push("stub marker in ef-renderer/app.js");
  }
  if (!fs.existsSync(rendererCss) || fs.statSync(rendererCss).size === 0) {
    issues.push("missing or empty ef-renderer/app.css");
  }

  // 3. plugins/ef-harness/
  const pluginPkgPath = path.join(resourcesRoot, "plugins", "ef-harness", "package.json");
  if (!fs.existsSync(pluginPkgPath)) {
    issues.push("missing plugins/ef-harness/package.json");
  } else {
    try {
      const pkg = JSON.parse(fs.readFileSync(pluginPkgPath, "utf8"));
      if (pkg.name !== "@ef-harness/opencode-plugin") {
        issues.push(`unexpected plugins/ef-harness/package.json name: ${pkg.name}`);
      }
      for (const exp of ["./gui-experimental", "./tui", "./server", "./rpc"]) {
        if (!pkg.exports?.[exp]) {
          issues.push(`plugins/ef-harness/package.json missing export ${exp}`);
        }
      }
    } catch {
      issues.push("invalid JSON in plugins/ef-harness/package.json");
    }
  }
  for (const rel of ["gui-experimental.cjs", "tui.js", "server.js", "rpc.js", "ef-harness.plugin.js"]) {
    const full = path.join(resourcesRoot, "plugins", "ef-harness", "dist", rel);
    if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
      issues.push(`missing or empty plugins/ef-harness/dist/${rel}`);
    } else if (hasStubMarker(full)) {
      issues.push(`stub marker in plugins/ef-harness/dist/${rel}`);
    }
  }

  // 4. ef-cli(.exe)
  const cliPath = resolveFusionCliPath(resourcesRoot, options.cliPath);
  if (options.requireCli !== false) {
    if (!cliPath) {
      issues.push("missing ef-cli(.exe) in fusion bundle");
    } else {
      const stat = fs.statSync(cliPath);
      if (stat.size < MIN_CLI_BYTES) {
        issues.push(`ef-cli binary is too small (${stat.size} bytes): ${cliPath}`);
      }
      if (hasStubMarker(cliPath)) {
        issues.push(`stub marker in ef-cli binary: ${cliPath}`);
      }
    }
  }

  // 5. Integrity manifest
  if (options.verifyIntegrity !== false) {
    try {
      verifyFusionManifestCoverage(resourcesRoot);
    } catch (error) {
      issues.push(error instanceof Error ? error.message : String(error));
    }
  }

  return { ok: issues.length === 0, issues, resourcesRoot, cliPath };
}

/**
 * Audits either a packaged fusion app directory (containing `resources/`) or a staged `resources/` directory.
 *
 * @param {string} target
 * @param {{ requireCli?: boolean, cliPath?: string, verifyIntegrity?: boolean }} [options]
 */
export function auditFusionBundle(target, options = {}) {
  const nestedResources = path.join(target, "resources");
  const resourcesRoot = fs.existsSync(nestedResources) && fs.statSync(nestedResources).isDirectory()
    ? nestedResources
    : target;
  return auditFusionResources(resourcesRoot, options);
}