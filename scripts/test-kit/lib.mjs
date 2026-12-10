// Shared static-analysis helpers for the test-speed migration tooling.
// Nothing here runs a test. It reads source text, masks comments and strings, and parses
// it/test/describe call sites. Used by inventory, ledger, codemods, coverage-map and lint-tests.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const MIGRATION_DIR = path.join(ROOT, "docs", "test-migration");

// Areas from docs/plans/TEST-SPEED-PLAN.md section 5, in table order, plus the catch-all.
export const AREA_IDS = [
  "AREA-BOOT", "AREA-RPC", "AREA-CONN", "AREA-INTAKE", "AREA-SPEC", "AREA-PLAN", "AREA-WORKTREE",
  "AREA-SANDBOX", "AREA-RUNTIME", "AREA-PERM", "AREA-EXEC", "AREA-VERIFY", "AREA-BROWN", "AREA-STEER",
  "AREA-SHIP", "AREA-DB", "AREA-IPC", "AREA-CONTRACTS", "AREA-SWARM", "AREA-PLUGIN", "AREA-DESKTOP",
  "AREA-FORK", "AREA-APP", "AREA-RELEASE",
  // added by the coordinator to plan section 5 (lane 1b follow-up)
  "AREA-UI", "AREA-DAEMON-FEAT", "AREA-TESTENV", "AREA-METALAB", "AREA-DICTATION", "AREA-MCP", "AREA-TOOLING",
];
export const UNMAPPED = "AREA-UNMAPPED";

export function toPosix(p) {
  return p.split(path.sep).join("/");
}

// Every path git knows about (tracked + untracked, not ignored), existing on disk, minus node_modules/dist.
export function listRepoFiles(root = ROOT) {
  const out = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 256 * 1024 * 1024,
  });
  return out
    .split(/\r?\n/)
    .filter(Boolean)
    .map(toPosix)
    .filter((f) => !/(^|\/)(node_modules|dist)\//.test(f))
    .filter((f) => fs.existsSync(path.join(root, f)));
}

// Files git reports as changed against HEAD, plus untracked ones (used by --changed-only).
export function listChangedFiles(root = ROOT) {
  const diff = execFileSync("git", ["diff", "--name-only", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return [...new Set([...diff.split(/\r?\n/), ...untracked.split(/\r?\n/)].filter(Boolean).map(toPosix))].filter((f) =>
    fs.existsSync(path.join(root, f)),
  );
}

const RUNNABLE_EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

// `*.test.*` or `*.spec.*` with a runnable extension. Text fixtures such as `x.test.ts.txt` are excluded.
export function isTestFile(p) {
  const base = p.split("/").pop();
  return /\.(test|spec)\.[^/]*$/.test(base) && RUNNABLE_EXT.test(base);
}

// Tier is chosen only by file name (plan section 3.1).
export function tierOf(p) {
  if (/\.system\.test\.[^/]*$/.test(p)) return "system";
  if (/\.release\.test\.[^/]*$/.test(p)) return "release";
  return "fast";
}

// Keywords after which a `/` starts a regular expression instead of dividing.
const REGEX_AFTER_KEYWORD = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);

// True when the `/` at src[i] starts a regex literal: the previous significant character cannot end an operand.
function slashStartsRegex(src, i) {
  let j = i - 1;
  while (j >= 0 && /\s/.test(src[j])) j--;
  if (j < 0) return true;
  const ch = src[j];
  if (/[(,=:[!&|?{};+\-*%<>~^]/.test(ch)) return true;
  if (/[\w$]/.test(ch)) {
    let k = j;
    while (k > 0 && /[\w$]/.test(src[k - 1])) k--;
    return REGEX_AFTER_KEYWORD.has(src.slice(k, j + 1));
  }
  // `)`, `]`, a quote or a number: the slash divides
  return false;
}

// Exclusive end of the regex literal that starts at src[i] (flags included), or -1 when it does not close on this line.
// A `/` inside a character class (`[/]`) and an escaped `\/` do not end the literal.
function regexLiteralEnd(src, i) {
  let inClass = false;
  for (let k = i + 1; k < src.length; k++) {
    const c = src[k];
    if (c === "\n") return -1;
    if (c === "\\") {
      k++;
      continue;
    }
    if (inClass) {
      if (c === "]") inClass = false;
      continue;
    }
    if (c === "[") {
      inClass = true;
      continue;
    }
    if (c === "/") {
      let end = k + 1;
      while (end < src.length && /[a-z]/i.test(src[end])) end++;
      return end;
    }
  }
  return -1;
}

// Index of the quote that closes the ' or " literal opened at src[i]. Stops at a newline or the end of src.
function quotedEnd(src, i) {
  const q = src[i];
  let k = i + 1;
  while (k < src.length && src[k] !== q) {
    if (src[k] === "\\") {
      k += 2;
      continue;
    }
    if (src[k] === "\n") break;
    k++;
  }
  return Math.min(k, src.length);
}

// Index of the "}" that closes a "${" substitution whose body starts at src[i]. Nested strings, templates, comments
// and braces are skipped as code, so a backtick inside `${opts.scope ?? "`x`"}` does not end the outer template.
// Returns src.length when the substitution does not close.
function expressionEnd(src, i) {
  let depth = 0;
  let k = i;
  while (k < src.length) {
    const c = src[k];
    if (c === "'" || c === '"') {
      k = quotedEnd(src, k) + 1;
      continue;
    }
    if (c === "`") {
      k = templateEnd(src, k) + 1;
      continue;
    }
    if (c === "/" && src[k + 1] === "/") {
      const e = src.indexOf("\n", k);
      k = e < 0 ? src.length : e;
      continue;
    }
    if (c === "/" && src[k + 1] === "*") {
      const e = src.indexOf("*/", k + 2);
      k = e < 0 ? src.length : e + 2;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      if (depth === 0) return k;
      depth--;
    }
    k++;
  }
  return src.length;
}

// Index of the backtick that closes the template literal opened at src[i]. Returns src.length when it does not close.
// "${...}" substitutions are skipped by expressionEnd.
function templateEnd(src, i) {
  let k = i + 1;
  while (k < src.length) {
    const c = src[k];
    if (c === "\\") {
      k += 2;
      continue;
    }
    if (c === "`") return k;
    if (c === "$" && src[k + 1] === "{") {
      k = expressionEnd(src, k + 2) + 1;
      continue;
    }
    k++;
  }
  return src.length;
}

// Masks comments (always) and, depending on `strings`, string contents. Output has the SAME length as the
// input and the same newlines, so an index found in the masked text points at the same place in the source.
//   strings: "blank" -> string contents replaced by spaces (use for finding call sites)
//   strings: "keep"  -> string contents kept (use for import specifiers and literal values)
// Regex literals are recognised, so a backtick or a quote inside `/[`]/` does not open a string. They are masked like
// strings (blank) or kept (keep).
export function maskSource(src, { strings = "blank" } = {}) {
  const n = src.length;
  const parts = [];
  const special = /["'`]|\/\/|\/\*|\//g;
  const blankKeepNl = (s) => s.replace(/[^\n]/g, " ");
  let pos = 0;
  for (;;) {
    special.lastIndex = pos;
    const m = special.exec(src);
    if (!m) {
      parts.push(src.slice(pos));
      break;
    }
    const i = m.index;
    parts.push(src.slice(pos, i));
    const tok = m[0];
    if (tok === "//") {
      let e = src.indexOf("\n", i);
      if (e < 0) e = n;
      parts.push(blankKeepNl(src.slice(i, e)));
      pos = e;
      continue;
    }
    if (tok === "/*") {
      let e = src.indexOf("*/", i + 2);
      e = e < 0 ? n : e + 2;
      parts.push(blankKeepNl(src.slice(i, e)));
      pos = e;
      continue;
    }
    if (tok === "/") {
      const end = slashStartsRegex(src, i) ? regexLiteralEnd(src, i) : -1;
      if (end < 0) {
        parts.push("/");
        pos = i + 1;
        continue;
      }
      const literal = src.slice(i, end);
      parts.push(strings === "keep" ? literal : blankKeepNl(literal));
      pos = end;
      continue;
    }
    // string literal: find the closing quote, honouring backslash escapes; ' and " end at a newline
    const q = tok;
    let k = q === "`" ? templateEnd(src, i) : i + 1;
    while (q !== "`" && k < n && src[k] !== q) {
      if (src[k] === "\\") {
        k += 2;
        continue;
      }
      if (src[k] === "\n" && q !== "`") break;
      k++;
    }
    if (k > n) k = n;
    const closed = k < n && src[k] === q;
    const inner = src.slice(i + 1, k);
    parts.push(q, strings === "keep" ? inner : blankKeepNl(inner));
    if (closed) parts.push(q);
    pos = closed ? k + 1 : k;
  }
  return parts.join("");
}

export function skipWs(s, i) {
  while (i < s.length && /\s/.test(s[i])) i++;
  return i;
}

// Index of the bracket that closes the one at `open`, or -1.
export function matchClose(s, open, o = "(", c = ")") {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === o) depth++;
    else if (s[i] === c) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// Splits s[from, to) on commas that are not nested in ([{ }]). Empty segments are dropped.
export function splitTopLevel(s, from, to) {
  const parts = [];
  let depth = 0;
  let start = from;
  for (let i = from; i < to; i++) {
    const ch = s[i];
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (ch === "," && depth === 0) {
      parts.push({ start, end: i });
      start = i + 1;
    }
  }
  parts.push({ start, end: to });
  return parts.filter((p) => s.slice(p.start, p.end).trim() !== "");
}

// Returns a function idx -> 1-based line number, built with one pass over the source.
export function lineFinder(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) starts.push(i + 1);
  return (idx) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= idx) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

export function normalizeTitle(t) {
  return t.replace(/\s+/g, " ").trim();
}

// Reads a quoted literal starting at src[idx]. Returns { value, end } or null.
export function readStringLiteralAt(src, idx) {
  const q = src[idx];
  if (q !== '"' && q !== "'" && q !== "`") return null;
  if (q === "`") {
    const end = templateEnd(src, idx);
    return { value: src.slice(idx + 1, end), end: end + 1 };
  }
  let i = idx + 1;
  let value = "";
  while (i < src.length && src[i] !== q) {
    if (src[i] === "\\") {
      value += src[i + 1] ?? "";
      i += 2;
      continue;
    }
    value += src[i];
    i++;
  }
  return { value, end: i + 1 };
}

const TEST_CALL_RE = /(?<![\w$.])(?:it|test)(?:\.(?:skip|only|todo|concurrent|sequential|fails))?\s*\(/g;
// Two-step forms: it.each(table)("title", fn), it.skipIf(cond)("title", fn), it.runIf(cond)("title", fn).
const EACH_CALL_RE = /(?<![\w$.])(?:it|test)\.(?:each|skipIf|runIf)\s*\(/g;

function readTestCall(src, masked, open, index, lineAt) {
  const close = matchClose(masked, open);
  const end = close < 0 ? masked.length : close;
  const args = splitTopLevel(masked, open + 1, end);
  let title = "<dynamic: none>";
  if (args.length > 0) {
    const first = skipWs(masked, args[0].start);
    if (first < args[0].end) {
      const ch = src[first];
      if (ch === '"' || ch === "'" || ch === "`") {
        const lit = readStringLiteralAt(src, first);
        title = normalizeTitle(lit ? lit.value : "");
      } else {
        title = `<dynamic: ${normalizeTitle(src.slice(first, args[0].end)).slice(0, 60)}>`;
      }
    }
  }
  let timeout = null;
  if (args.length >= 3) {
    const t = src.slice(args[args.length - 1].start, args[args.length - 1].end).trim();
    if (/^\d[\d_]*$/.test(t)) timeout = Number(t.replace(/_/g, ""));
  }
  return { title, line: lineAt(index), index, timeout };
}

// Every it/test/each call in a file, in source order. `title` is the literal first argument
// (a `<dynamic: …>` marker when it is not a literal). `timeout` is a trailing numeric argument, if any.
export function extractTests(src) {
  const masked = maskSource(src, { strings: "blank" });
  const lineAt = lineFinder(src);
  const found = [];
  for (const m of masked.matchAll(TEST_CALL_RE)) {
    found.push(readTestCall(src, masked, m.index + m[0].length - 1, m.index, lineAt));
  }
  for (const m of masked.matchAll(EACH_CALL_RE)) {
    const close = matchClose(masked, m.index + m[0].length - 1);
    if (close < 0) continue;
    const j = skipWs(masked, close + 1);
    if (masked[j] === "(") found.push(readTestCall(src, masked, j, m.index, lineAt));
  }
  found.sort((a, b) => a.index - b.index);
  return found;
}

// Numeric timeout options written as `timeout: N`, `testTimeout: N` or `hookTimeout: N`.
export function timeoutOptions(masked) {
  const out = [];
  for (const m of masked.matchAll(/(?<![\w$])(?:testTimeout|hookTimeout|timeout)\s*:\s*(\d[\d_]*)/g)) {
    out.push({ value: Number(m[1].replace(/_/g, "")), index: m.index });
  }
  return out;
}

// `setTimeout(fn, ms)` and `sleep(ms)` calls. `ms` is null when the delay is not a numeric literal.
export function sleepCalls(masked) {
  const out = [];
  const numeric = (t) => (/^\d[\d_]*$/.test(t) ? Number(t.replace(/_/g, "")) : null);
  for (const m of masked.matchAll(/(?<![\w$])setTimeout\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = matchClose(masked, open);
    const args = splitTopLevel(masked, open + 1, close < 0 ? masked.length : close);
    const delay = args[1] ? masked.slice(args[1].start, args[1].end).trim() : "";
    out.push({ kind: "setTimeout", index: m.index, ms: numeric(delay), delay, end: close });
  }
  for (const m of masked.matchAll(/(?<![\w$.])sleep\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = matchClose(masked, open);
    const args = splitTopLevel(masked, open + 1, close < 0 ? masked.length : close);
    const delay = args[0] ? masked.slice(args[0].start, args[0].end).trim() : "";
    out.push({ kind: "sleep", index: m.index, ms: numeric(delay), delay, end: close });
  }
  return out;
}

// Module specifiers from import/export/require. Pass source with strings kept.
export function importSpecs(codeWithStrings) {
  const specs = new Set();
  for (const m of codeWithStrings.matchAll(/\b(?:from|import|require)\s*\(?\s*['"]([^'"\n]+)['"]/g)) specs.add(m[1]);
  return [...specs];
}

// ---- CSV -------------------------------------------------------------------------------------

export function csvEscape(v) {
  const s = v == null ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(columns, rows) {
  const lines = [columns.join(",")];
  for (const r of rows) lines.push(columns.map((c) => csvEscape(r[c])).join(","));
  return lines.join("\n") + "\n";
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') inQuotes = false;
      else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...body] = rows;
  return body.filter((r) => r.length > 1 || r[0] !== "").map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

export function readInventory(file = path.join(MIGRATION_DIR, "inventory.csv")) {
  return parseCsv(fs.readFileSync(file, "utf8"));
}

// ---- globs and CLI ----------------------------------------------------------------------------

// Converts a glob (`*`, `**`, `?`) to a RegExp over posix repo paths. A glob without wildcards matches
// the path itself and everything under it.
export function globToRegExp(glob) {
  const g = toPosix(glob).replace(/^\.\//, "");
  if (!/[*?]/.test(g)) return new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, "\\$&")}(?:/.*)?$`);
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*") {
      if (g[i + 1] === "*") {
        if (g[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

// Parses `--flag` booleans and `--name value` pairs. `valueFlags` lists names that take a value;
// a repeated or comma-separated value accumulates into an array.
export function parseFlags(argv, valueFlags = []) {
  const flags = new Set();
  const values = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const name = a.slice(2);
    if (valueFlags.includes(name)) {
      const v = argv[++i] ?? "";
      values[name] = [...(values[name] ?? []), ...v.split(",").filter(Boolean)];
    } else flags.add(name);
  }
  return { has: (f) => flags.has(f), values };
}

export function matchesAnyGlob(file, globs) {
  if (!globs || globs.length === 0) return true;
  return globs.some((g) => globToRegExp(g).test(file));
}

export function readText(root, file) {
  return fs.readFileSync(path.join(root, file), "utf8");
}

// Line diff for codemod dry runs. Returns [{ type: "-"|"+"|" ", text }] using an LCS table (small files only).
export function lineDiff(before, after) {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length * b.length > 4_000_000) return [{ type: "~", text: `(diff skipped: ${a.length} x ${b.length} lines)` }];
  const dp = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: "-", text: a[i++] });
    } else {
      out.push({ type: "+", text: b[j++] });
    }
  }
  while (i < a.length) out.push({ type: "-", text: a[i++] });
  while (j < b.length) out.push({ type: "+", text: b[j++] });
  return out;
}

// Shared runner for the codemods. Dry run by default. `transform(src, file)` returns
// { text, changes, flags }. A file with any flag is never written: it goes on the manual list.
export function runCodemod({ name, transform, argv, root = ROOT, files = null, extraNote = "" }) {
  const flags = parseFlags(argv, ["paths"]);
  const apply = flags.has("apply");
  const showDiff = flags.has("diff");
  const globs = flags.values.paths ?? [];
  const universe = files ?? listRepoFiles(root).filter(isTestFile);
  const targets = universe.filter((f) => matchesAnyGlob(f, globs));
  const report = { scanned: 0, touched: 0, changes: 0, written: 0, flagged: [], changed: [] };
  for (const file of targets) {
    const src = fs.readFileSync(path.join(root, file), "utf8");
    const r = transform(src, file);
    if (r.changes === 0 && r.flags.length === 0) continue;
    report.scanned++;
    if (r.flags.length) {
      report.flagged.push({ file, flags: r.flags, blockedChanges: r.changes });
      console.log(`FLAG    ${file}: ${r.flags.join("; ")}`);
      continue;
    }
    report.touched++;
    report.changes += r.changes;
    report.changed.push(file);
    console.log(`${apply ? "WRITE  " : "CHANGE "} ${file}: ${r.changes} change(s)`);
    if (showDiff) {
      const d = lineDiff(src, r.text).filter((l) => l.type !== " ");
      for (const l of d.slice(0, 60)) console.log(`          ${l.type} ${l.text}`);
      if (d.length > 60) console.log(`          ... ${d.length - 60} more diff lines`);
    }
    if (apply) {
      fs.writeFileSync(path.join(root, file), r.text);
      report.written++;
    }
  }
  console.log(
    `\n${name}: mode=${apply ? "APPLY" : "dry-run"}; files with matches=${report.touched + report.flagged.length}; ` +
      `would change=${report.touched} (${report.changes} edits); written=${report.written}; flagged for manual pass=${report.flagged.length}`,
  );
  if (extraNote) console.log(extraNote);
  return report;
}
