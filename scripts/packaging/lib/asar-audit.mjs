import asar from "./asar-runtime.mjs";
import fs from "node:fs";
import path from "node:path";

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
  const required = [
    "corpus/skills/m2/infer-or-ask/SKILL.md",
    "office/cozy-office-atlas.png",
    "office/floorplan-v1.tmj",
    "wasm/z3.wasm",
    "wasm/tree-sitter-typescript.wasm",
    "wasm/tree-sitter-javascript.wasm",
    "wasm/tree-sitter-tsx.wasm",
    "policy/provider-policy.json",
    "bin/harnessd/bootstrap/harnessd-main.js",
  ];
  for (const rel of required) {
    const full = path.join(resourcesRoot, rel);
    if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
      issues.push(`missing or empty bundled resource ${rel}`);
    }
  }
  for (const rel of ["wasm/z3.wasm", "wasm/tree-sitter-typescript.wasm"]) {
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