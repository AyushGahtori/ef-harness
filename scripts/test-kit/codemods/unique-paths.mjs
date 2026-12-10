#!/usr/bin/env node
// Codemod (plan section 7.3): hard-coded pipe names and temp folders -> the kit's unique ones.
//   "\\\\.\\pipe\\efharness-x"                       -> uniquePipe("x")
//   path.join(os.tmpdir(), "x")  /  join(tmpdir(), "x") -> tempDir("x")
//   node scripts/test-kit/codemods/unique-paths.mjs [--paths <glob>] [--diff] [--apply]
// Dry run by default. A file with a hard-coded absolute path (C:\...), or a temp use the codemod does not
// recognise, is FLAGGED and left untouched.
import path from "node:path";
import { pathToFileURL } from "node:url";
import { lineFinder, maskSource, runCodemod } from "../lib.mjs";

const KIT = "@ef-harness/test-kit";

function labelOf(raw) {
  const last = raw.split(/\\+|\/+/).filter(Boolean).pop() ?? "x";
  return last.replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "x";
}

// Pure transform. Returns { text, changes, flags }.
export function transformUniquePaths(src) {
  const flags = [];
  const codeKeep = maskSource(src, { strings: "keep" });
  const lineAt = lineFinder(src);
  const edits = [];
  const need = new Set();

  // 1. temp folders: fs.mkdtempSync(path.join(os.tmpdir(), "label-")) and path.join(os.tmpdir(), "label")
  const LIT = `(?:"([^"\\n]*)"|'([^'\\n]*)')`;
  const tempLabel = (m) => (m[1] ?? m[2]).replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "").replace(/-+$/, "") || "tmp";
  // fs.mkdtempSync(path.join(os.tmpdir(), "x-")) -> tempDir("x"); the kit already makes a unique folder
  const mkdtempCall = new RegExp(
    `(?<![\\w$.])(?:fs\\.)?mkdtemp(?:Sync)?\\(\\s*(?:path\\.)?join\\(\\s*(?:os\\.)?tmpdir\\(\\)\\s*,\\s*${LIT}\\s*\\)\\s*\\)`,
    "g",
  );
  // path.join(os.tmpdir(), "x") -> tempDir("x")
  const joinCall = new RegExp(`(?<![\\w$.])(?:path\\.)?join\\s*\\(\\s*(?:os\\.)?tmpdir\\(\\)\\s*,\\s*${LIT}\\s*\\)`, "g");
  for (const re of [mkdtempCall, joinCall]) {
    for (const m of codeKeep.matchAll(re)) {
      if (edits.some((e) => m.index >= e.start && m.index < e.end)) continue;
      edits.push({ start: m.index, end: m.index + m[0].length, text: `tempDir("${tempLabel(m)}")` });
      need.add("tempDir");
    }
  }
  // 2. pipe names written as string literals: a raw literal containing .\pipe\
  for (const m of codeKeep.matchAll(/"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'/g)) {
    const raw = m[1] ?? m[2];
    if (!/\.\\+pipe\\+/i.test(raw)) continue;
    if (/\$\{/.test(raw)) {
      flags.push(`line ${lineAt(m.index)}: pipe name built from an expression (manual)`);
      continue;
    }
    // a prefix (ends in a slash or a dash) or an argument of startsWith/includes/toContain is not a full name
    const before = codeKeep.slice(Math.max(0, m.index - 30), m.index);
    if (/\\+$|[-_]$/.test(raw) ||/(startsWith|includes|toContain|match|indexOf)\(\s*$/.test(before)) {
      flags.push(`line ${lineAt(m.index)}: pipe prefix, not a full pipe name (manual)`);
      continue;
    }
    edits.push({ start: m.index, end: m.index + m[0].length, text: `uniquePipe("${labelOf(raw)}")` });
    need.add("uniquePipe");
  }
  // 3. anything the codemod does not recognise
  for (const m of codeKeep.matchAll(/(["'`])[A-Za-z]:[\\/][^"'`\n]*\1/g)) {
    flags.push(`line ${lineAt(m.index)}: hard-coded absolute path ${m[0].slice(0, 40)}`);
  }
  for (const m of codeKeep.matchAll(/(?<![\w$.])(?:os\.)?tmpdir\(\)/g)) {
    if (!edits.some((e) => m.index >= e.start && m.index < e.end)) {
      flags.push(`line ${lineAt(m.index)}: tmpdir() use the codemod does not recognise`);
    }
  }
  for (const m of codeKeep.matchAll(/(?<![\w$.])(?:fs\.)?mkdtemp(?:Sync)?\s*\(/g)) {
    if (!edits.some((e) => m.index >= e.start && m.index < e.end)) {
      flags.push(`line ${lineAt(m.index)}: mkdtemp with a folder the codemod does not recognise`);
    }
  }

  if (edits.length === 0) return { text: src, changes: 0, flags };
  if (flags.length) return { text: src, changes: edits.length, flags };

  // imports from the kit: add only the names that are not imported yet
  const imported = new Set();
  for (const m of codeKeep.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']@ef-harness\/test-kit["']/g)) {
    for (const n of m[1].split(",").map((s) => s.trim()).filter(Boolean)) imported.add(n);
  }
  const missing = [...need].filter((n) => !imported.has(n));

  let text = src;
  for (const e of edits.sort((a, b) => b.start - a.start)) text = text.slice(0, e.start) + e.text + text.slice(e.end);
  if (missing.length) {
    const line = `import { ${missing.sort().join(", ")} } from "${KIT}";`;
    const lastImport = [...text.matchAll(/^import\s[^;]*;[ \t]*$/gm)].pop();
    const at = lastImport ? lastImport.index + lastImport[0].length : 0;
    text = text.slice(0, at) + (at ? "\n" : "") + line + (at ? "" : "\n") + text.slice(at);
  }
  return { text, changes: edits.length, flags };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  runCodemod({
    name: "unique-paths",
    transform: transformUniquePaths,
    argv: process.argv.slice(2),
  });
}
