#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

// Files whose string literals are classified as code text (JSON values included).
const SCRIPT_LIKE_RE = /.(js|mjs|cjs|ts|tsx|json)$/i;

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

// Runtime ids and env/package names are internal: a string literal that is exactly one of these is allowed.
const RUNTIME_ID_LITERALS = new Set(["opencode", "opencode-acp"]);
// Exact third-party/internal texts kept on purpose. Each is matched on its literal text and, where noted, its line.
// Third-party runtime display names and the plugin description are kept by name.
const KEPT_OPENCODE_LITERAL = "Agent file edits are limited to the worktree by OpenCode permission rules and the harness write-scope check.";
const JS_IDENT_RE = /[A-Za-z0-9_$]/;
// OpenCode as the separate coding tool EF can run (brand plan section 6): its name and how to install it.
const CODING_TOOL_LINE_RE = /displayName: "OpenCode CLI"|brew install opencode|Builds need OpenCode \$\{/;
// A label that itself says it is the separate tool.
const CODING_TOOL_LABEL_RE = /OpenCode \(coding tool\)/;

/** Returns the string literal enclosing `index` on this line, or null when the index is in code. */
function enclosingStringLiteral(line, index) {
  let quote = null;
  let start = -1;
  for (let i = 0; i < index; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      start = i;
    }
  }
  if (!quote) return null;
  let end = line.length;
  for (let j = index; j < line.length; j += 1) {
    const ch = line[j];
    if (ch === "\\") {
      j += 1;
    } else if (ch === quote) {
      end = j;
      break;
    }
  }
  return { content: line.slice(start + 1, end), line };
}

/**
 * JavaScript and TypeScript classification. Code identifiers, property keys and member names that contain OpenCode are
 * internal (camelCase names such as parseOpenCodeHostModel or opencodeSessionId). Inside a string literal, only an
 * exact runtime id, an OPENCODE_* environment name, a lowercase package/file/command token, or the kept texts pass.
 * Anything else (human-readable text such as "No OpenCode host bridge configured") is user-visible and is flagged.
 */
function isAllowedScriptOccurrence(line, match, index, filePath) {
  if (ATTRIBUTION_FILE_RE.test(filePath)) return true;
  if (ATTRIBUTION_LINE_RE.test(line)) return true;
  if (filePath.endsWith("cli-command-catalog.ts") && CODING_TOOL_LINE_RE.test(line)) return true;
  if (CODING_TOOL_LABEL_RE.test(line)) return true;
  const token = surroundingToken(line, index, index + match.length);
  if (token.toLowerCase().startsWith("opencode://")) return false;
  const literal = enclosingStringLiteral(line, index);
  if (!literal) {
    let left = index;
    while (left > 0 && JS_IDENT_RE.test(line[left - 1])) left -= 1;
    let right = index + match.length;
    while (right < line.length && JS_IDENT_RE.test(line[right])) right += 1;
    return /opencode/i.test(line.slice(left, right));
  }
  const text = literal.content;
  if (RUNTIME_ID_LITERALS.has(text)) return true;
  if (/^OPENCODE_[A-Z0-9_]+$/.test(text)) return true;
  if (/^[\w@./\-]*opencode[\w@./\-]*$/.test(text)) return true;
  if (text === "OpenCode" && line.includes("displayName:")) return true;
  if (text === "OpenCode" && /^"OpenCode",?$/.test(line.trim())) return true;
  // Model-id namespace prefix (opencode:<provider>/<model>) used as a selection value, not prose.
  if (/^opencode:(\$\{[^}]*\}|[\w.-]*)/.test(text)) return true;
  // A single identifier-like token (camelCase, snake_case, dotted or dashed), such as opencodeSessionId,
  // opencode_project_id, opencode.startSession or ef-opencode-<panel>. A bare OpenCode or opencode word is prose.
  const word = surroundingToken(line, index, index + match.length);
  if (/^[A-Za-z_$][\w$.-]*$/.test(word) && !/^opencode$/i.test(word) && /opencode/i.test(word)) return true;
  // A path (a fixture or config directory) with an opencode segment or an opencode-* folder name is internal.
  if (word.includes("/") && /(^|[/.-])opencode([/.-]|$)|opencode-/i.test(word)) return true;
  if (text === KEPT_OPENCODE_LITERAL) return true;
  return false;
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
      const allowed = SCRIPT_LIKE_RE.test(filePath)
        ? isAllowedScriptOccurrence(line, m[0], m.index, filePath)
        : isAllowedOccurrence(line, m[0], m.index, filePath);
      if (allowed) continue;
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
  // Shipped text: the user-visible renderer, daemon and plugin sources, plus the packaged resources when a build exists.
  const defaultRoots = [
    path.join(repoRoot(), "apps", "renderer", "src"),
    path.join(repoRoot(), "apps", "daemon", "src"),
    path.join(repoRoot(), "apps", "opencode-plugin", "src"),
    path.join(repoRoot(), "dist", "win-installer", "build", "win-unpacked", "resources"),
  ];
  const roots = (options.roots ?? defaultRoots).filter((dir) => fs.existsSync(dir));
  // A scan that found no roots must not pass: it would check nothing.
  if (roots.length === 0) return { ok: false, scannedFiles: 0, roots, violations: [], error: "no branding scan roots exist" };
  const violations = [];
  let scannedFiles = 0;
  for (const dir of roots) {
    const res = scanDirectoryForBranding(dir, {
      // Tests are never shipped.
      skipDirs: new Set([".git", "node_modules", ".pnpm", ".cache", "coverage", "__tests__"]),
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

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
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
