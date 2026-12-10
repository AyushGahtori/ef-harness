#!/usr/bin/env node
// Codemod (plan section 7.3): startDaemon({...}) from apps/daemon/tests/bootstrap/support -> inProcessDaemon({...}).
//   node scripts/test-kit/codemods/replace-startDaemon.mjs [--paths <glob>] [--diff] [--apply]
// Dry run by default. A file is rewritten only when EVERY startDaemon call in it maps cleanly; otherwise the
// file is listed as FLAGGED and left untouched for a manual pass.
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  lineFinder,
  maskSource,
  matchClose,
  runCodemod,
  skipWs,
  splitTopLevel,
} from "../lib.mjs";

// Options that exist on both startDaemon and inProcessDaemon with the same meaning (plan section 3.3).
export const OPTION_MAP = new Set(["simTask", "simStepMs", "idleMs", "handshakeMs", "largeDiffBytes", "diffNote", "version"]);
// The kit makes its own unique profile and pipe, so these keys are dropped.
export const KIT_SUPPLIED = new Set(["pipe", "profile"]);
const KIT_IMPORT = `import { inProcessDaemon } from "@ef-harness/test-kit";`;

function indentOf(src, idx) {
  const lineStart = src.lastIndexOf("\n", idx - 1) + 1;
  return /^[ \t]*/.exec(src.slice(lineStart, idx))[0];
}

// Pure transform. Returns { text, changes, flags }.
export function transformStartDaemon(src) {
  const flags = [];
  const codeKeep = maskSource(src, { strings: "keep" });
  const masked = maskSource(src, { strings: "blank" });
  const lineAt = lineFinder(src);
  if (!/(?<![\w$.])startDaemon\b/.test(masked)) return { text: src, changes: 0, flags };

  const edits = [];
  const boundNames = new Set();

  // 1. import of startDaemon from the bootstrap support module
  for (const m of codeKeep.matchAll(/import\s*\{([^}]*)\}\s*from\s*(['"][^'"\n]+['"]);?/g)) {
    const names = m[1].split(",").map((s) => s.trim()).filter(Boolean);
    if (!names.includes("startDaemon")) continue;
    const spec = m[2].slice(1, -1);
    if (!/support(\.js|\.ts)?$/.test(spec)) {
      flags.push(`line ${lineAt(m.index)}: startDaemon imported from ${spec} (not the bootstrap support module)`);
      continue;
    }
    const rest = names.filter((n) => n !== "startDaemon");
    const replacement =
      (rest.length ? `import { ${rest.join(", ")} } from ${m[2]};` : "") + `\n${KIT_IMPORT}`;
    edits.push({ start: m.index, end: m.index + m[0].length, text: replacement.replace(/^\n/, "") });
  }

  // 2. calls
  let calls = 0;
  for (const m of masked.matchAll(/(?<![\w$.])startDaemon\s*\(/g)) {
    const before = masked.slice(Math.max(0, m.index - 20), m.index);
    if (/(function|const|let|var)\s+$/.test(before)) {
      flags.push(`line ${lineAt(m.index)}: local definition of startDaemon (not the support helper)`);
      continue;
    }
    if (/import\s*\{[^}]*$/.test(before)) continue; // the import is handled above
    const open = m.index + m[0].length - 1;
    const braceOpen = skipWs(masked, open + 1);
    if (masked[braceOpen] !== "{") {
      flags.push(`line ${lineAt(m.index)}: startDaemon called with a non-object argument (local helper?)`);
      continue;
    }
    const braceClose = matchClose(masked, braceOpen, "{", "}");
    if (braceClose < 0) {
      flags.push(`line ${lineAt(m.index)}: unbalanced startDaemon options`);
      continue;
    }
    const multiline = src.slice(braceOpen, braceClose).includes("\n");
    const kept = [];
    let callBad = false;
    for (const seg of splitTopLevel(masked, braceOpen + 1, braceClose)) {
      const keyText = masked.slice(seg.start, seg.end);
      const km = /^\s*(\.\.\.)?\s*([A-Za-z_$][\w$]*)\s*(?::|$)/.exec(keyText);
      if (!km || km[1]) {
        flags.push(`line ${lineAt(m.index)}: startDaemon options use a spread or a computed key`);
        callBad = true;
        break;
      }
      const key = km[2];
      if (KIT_SUPPLIED.has(key)) continue;
      if (!OPTION_MAP.has(key)) {
        flags.push(`line ${lineAt(m.index)}: startDaemon option "${key}" has no inProcessDaemon mapping`);
        callBad = true;
        break;
      }
      kept.push(src.slice(seg.start, seg.end).trim());
    }
    if (callBad) continue;
    const base = indentOf(src, m.index);
    let obj;
    if (kept.length === 0) obj = "{}";
    else if (multiline) obj = `{\n${kept.map((k) => `${base}  ${k}`).join(",\n")},\n${base}}`;
    else obj = `{ ${kept.join(", ")} }`;
    edits.push({ start: m.index, end: braceClose + 1, text: `inProcessDaemon(${obj}` });
    calls++;
    // remember the variable the call is bound to, for .stop() -> .close()
    const bind = /(?:const|let|var)\s+(\w+)\s*=\s*await\s+$/.exec(masked.slice(Math.max(0, m.index - 60), m.index));
    if (bind) boundNames.add(bind[1]);
    const destructured = /(?:const|let|var)\s*\{[^}]*\}\s*=\s*await\s+$/.test(masked.slice(Math.max(0, m.index - 80), m.index));
    if (destructured) flags.push(`line ${lineAt(m.index)}: destructured startDaemon result (client shape differs)`);
  }

  // 3. whole-file checks that make a rewrite unsafe
  if (/\bPipeClient\b/.test(codeKeep)) flags.push("uses PipeClient (manual: the kit client is call(), not request())");
  for (const name of boundNames) {
    const bad = new RegExp(`\\b${name}\\.(token|child|pid|pipe|profile)\\b`).exec(masked);
    if (bad) flags.push(`line ${lineAt(bad.index)}: ${name}.${bad[1]} has no TestDaemon equivalent`);
    for (const s of masked.matchAll(new RegExp(`\\b${name}\\.stop\\(\\)`, "g"))) {
      edits.push({ start: s.index, end: s.index + s[0].length, text: `${name}.close()` });
    }
  }
  if (flags.length) return { text: src, changes: calls, flags };
  if (calls === 0 && edits.length === 0) return { text: src, changes: 0, flags };

  // apply edits right to left
  let text = src;
  for (const e of edits.sort((a, b) => b.start - a.start)) text = text.slice(0, e.start) + e.text + text.slice(e.end);
  // the kit import is needed only when a call was rewritten
  if (calls > 0 && !text.includes(KIT_IMPORT)) {
    text = text.replace(/^/, `${KIT_IMPORT}\n`);
  }
  return { text, changes: calls, flags };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  runCodemod({
    name: "replace-startDaemon",
    transform: transformStartDaemon,
    argv: process.argv.slice(2),
  });
}
