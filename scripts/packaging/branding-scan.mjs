#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { repoRoot } from "./lib/paths.mjs";

const DEFAULT_EXTENSIONS = new Set([
  ".html",
  ".htm",
  ".js",
  ".cjs",
  ".mjs",
  ".ts",
  ".tsx",
  ".json",
  ".yml",
  ".yaml",
  ".nsh",
  ".md",
  ".txt",
  ".css",
]);

const DEFAULT_SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".pnpm",
  ".cache",
  "dist",
  "coverage",
]);

const ATTRIBUTION_FILE_RE = /(^|[\\/])(THIRD_PARTY_LICENSES\.md|LICENSE(\..+)?|NOTICE(\..+)?|\.ef-fork-patches\.json)$/i;

const ATTRIBUTION_LINE_RE =
  /\b(mit\s+license|built\s+on\s+opencode|based\s+on\s+opencode|upstream\s+opencode|anomaly\s+innovations|opencode\s+contributors|third[- ]party\s+licenses|attribution)\b/i;

const ALLOWED_TOKEN_RE =
  /^(@opencode\/|@ef-harness\/opencode-plugin|\.opencode([\\/]|$)|opencode\.json$|[a-z0-9-]*opencode-[a-z0-9-${}._-]*|OPENCODE_[A-Z0-9_]+|https?:\/\/(github\.com\/(anomalyco|sst)\/opencode|opencode\.ai))/i;

const CODE_IDENTIFIER_RE =
  /^(?:[a-z_][A-Za-z0-9_]*opencode[A-Za-z0-9_]*|opencode[A-Z_][A-Za-z0-9_]*|OpenCode[A-Z][A-Za-z0-9_]*)$/;

const RUNTIME_ID_COMPARISON_RE = /(?:===|!==|==|!=|case)\s*["']opencode["']/;
const JS_EXT_RE = /\.(js|mjs|cjs|ts|tsx)$/i;

function stripJsCommentsPreserveLines(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\r\n]/g, " "))
    .replace(/(^|[^:])\/\/[^\r\n]*/g, (match, prefix) => `${prefix}${" ".repeat(match.length - prefix.length)}`);
}

const OPENCODE_NEEDLE_RE = /open\s?code/gi;

function surroundingToken(line, startIndex, endIndex) {
  let left = startIndex;
  while (left > 0 && /[A-Za-z0-9_@./:-]/.test(line[left - 1])) {
    left -= 1;
  }
  let right = endIndex;
  while (right < line.length && /[A-Za-z0-9_@./:-]/.test(line[right])) {
    right += 1;
  }
  return line.slice(left, right);
}

function isAllowedOccurrence(line, match, index, filePath) {
  if (ATTRIBUTION_FILE_RE.test(filePath)) return true;
  if (ATTRIBUTION_LINE_RE.test(line)) return true;

  const token = surroundingToken(line, index, index + match.length);
  if (token.toLowerCase().startsWith("opencode://")) {
    return false;
  }
  if (/^opencode:(?!\/\/)\S/.test(line.slice(index))) {
    return true;
  }
  if (RUNTIME_ID_COMPARISON_RE.test(line)) {
    return true;
  }
  if (ALLOWED_TOKEN_RE.test(token)) {
    return true;
  }
  if (CODE_IDENTIFIER_RE.test(token)) {
    return true;
  }
  if (token.includes("/") && (token.includes(".opencode") || token.includes("opencode-") || token.includes("/opencode/") || token.startsWith("packages/opencode/"))) {
    return true;
  }
  return false;
}

/**
 * Scans a single text buffer for leftover user-visible "OpenCode" branding.
 *
 * @param {string} text
 * @param {string} filePath
 * @returns {Array<{ file: string, line: number, column: number, match: string, snippet: string, reason: string }>}
 */
export function scanTextForLeftoverBranding(text, filePath) {
  if (ATTRIBUTION_FILE_RE.test(filePath)) return [];
  const source = JS_EXT_RE.test(filePath) ? stripJsCommentsPreserveLines(text) : text;
  const violations = [];
  const lines = source.split(/\r?\n/);
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx];
    OPENCODE_NEEDLE_RE.lastIndex = 0;
    let m;
    while ((m = OPENCODE_NEEDLE_RE.exec(line)) !== null) {
      if (isAllowedOccurrence(line, m[0], m.index, filePath)) continue;
      const token = surroundingToken(line, m.index, m.index + m[0].length);
      violations.push({
        file: filePath,
        line: lineIdx + 1,
        column: m.index + 1,
        match: m[0],
        snippet: line.trim().slice(0, 140),
        reason: token.toLowerCase().startsWith("opencode://")
          ? "legacy opencode:// deep-link scheme must be ef-harness://"
          : "leftover OpenCode branding outside MIT attribution or internal adapter identifier",
      });
    }
  }
  return violations;
}

function collectFiles(rootDir, options = {}) {
  const extensions = options.extensions ?? DEFAULT_EXTENSIONS;
  const skipDirs = options.skipDirs ?? DEFAULT_SKIP_DIRS;
  const out = [];
  if (!fs.existsSync(rootDir)) return out;
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (!dir) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue;
        stack.push(full);
      } else if (entry.isFile() && extensions.has(path.extname(entry.name).toLowerCase())) {
        out.push(full);
      }
    }
  }
  out.sort();
  return out;
}

/**
 * Scans a directory tree for leftover user-visible "OpenCode" branding.
 *
 * @param {string} rootDir
 * @param {{ extensions?: Set<string>, skipDirs?: Set<string> }} [options]
 */
export function scanDirectoryForBranding(rootDir, options = {}) {
  const files = collectFiles(rootDir, options);
  const violations = [];
  for (const full of files) {
    const rel = path.relative(rootDir, full).replaceAll("\\", "/");
    const text = fs.readFileSync(full, "utf8");
    violations.push(...scanTextForLeftoverBranding(text, rel));
  }
  return {
    ok: violations.length === 0,
    rootDir,
    scannedFiles: files.length,
    violations,
  };
}

/**
 * Default CI branding scan over staged fusion resources or specified roots.
 *
 * @param {{ roots?: string[] }} [options]
 */
export function runBrandingScan(options = {}) {
  const defaultRoots = [
    path.join(repoRoot(), "apps", "desktop", "build"),
    path.join(repoRoot(), "apps", "opencode-plugin", "src", "gui"),
  ];
  const roots = (options.roots ?? defaultRoots).filter((dir) => fs.existsSync(dir));
  const violations = [];
  let scannedFiles = 0;
  for (const dir of roots) {
    const res = scanDirectoryForBranding(dir, {
      skipDirs: new Set([".git", "node_modules", ".pnpm", ".cache", "coverage"]),
    });
    scannedFiles += res.scannedFiles;
    for (const v of res.violations) {
      violations.push({ ...v, file: path.relative(repoRoot(), path.join(dir, v.file)).replaceAll("\\", "/") });
    }
  }
  return { ok: violations.length === 0, scannedFiles, roots, violations };
}

function parseArgs(argv) {
  const roots = [];
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root" && argv[i + 1]) {
      roots.push(path.resolve(argv[i + 1]));
      i += 1;
    } else if (arg === "--json") {
      json = true;
    } else if (!arg.startsWith("-")) {
      roots.push(path.resolve(arg));
    }
  }
  return { roots: roots.length > 0 ? roots : undefined, json };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))) {
  const { roots, json } = parseArgs(process.argv.slice(2));
  const result = runBrandingScan({ roots });
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (!result.ok) {
    for (const v of result.violations) {
      console.error(`branding-scan: ${v.file}:${v.line}:${v.column} ${v.reason} (${v.snippet})`);
    }
  } else {
    console.log(`branding-scan ok (${result.scannedFiles} files scanned)`);
  }
  if (!result.ok) process.exit(1);
}
