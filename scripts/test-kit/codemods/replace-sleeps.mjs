#!/usr/bin/env node
// Codemod (plan section 7.3): real waits -> fake clock.
//   await sleep(n)                               -> await clock.advance(n)
//   await new Promise(r => setTimeout(r, n))     -> await clock.advance(n)
// Adds `const clock = useTestClock();` at the top of each it/test body that waits, and the import.
//   node scripts/test-kit/codemods/replace-sleeps.mjs [--paths <glob>] [--diff] [--apply]
// Dry run by default. A file with anything it cannot rewrite safely (a poll loop, a wait outside a test body,
// a local sleep helper, a bare setTimeout) is FLAGGED and left untouched.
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

const KIT_IMPORT = `import { useTestClock } from "@ef-harness/test-kit";`;

// Start and end (exclusive) of the body block of an it/test call whose `(` is at `open`. Null for expression bodies.
export function testBodyRange(masked, open) {
  const close = matchClose(masked, open);
  if (close < 0) return null;
  const args = splitTopLevel(masked, open + 1, close);
  const last = args[args.length - 1];
  if (!last) return null;
  const arrow = masked.indexOf("=>", last.start);
  let brace;
  if (arrow >= 0 && arrow < last.end) {
    const j = skipWs(masked, arrow + 2);
    if (masked[j] !== "{") return null;
    brace = j;
  } else {
    const fn = masked.indexOf("function", last.start);
    if (fn < 0 || fn >= last.end) return null;
    brace = masked.indexOf("{", fn);
    if (brace < 0 || brace >= last.end) return null;
  }
  const end = matchClose(masked, brace, "{", "}");
  return end < 0 ? null : { open: brace, close: end };
}

// Indentation of the line that contains idx.
function lineIndent(src, idx) {
  const lineStart = src.lastIndexOf("\n", idx - 1) + 1;
  return /^[ \t]*/.exec(src.slice(lineStart))[0];
}

// Pure transform. Returns { text, changes, flags }.
export function transformSleeps(src) {
  const flags = [];
  const masked = maskSource(src, { strings: "blank" });
  const lineAt = lineFinder(src);
  if (!/(?<![\w$])(?:setTimeout|sleep)\s*\(/.test(masked)) return { text: src, changes: 0, flags };

  if (/(?:function|const|let|var)\s+sleep\b/.test(masked)) {
    flags.push("defines a local sleep helper (remove it by hand after the calls are converted)");
  }

  // 1. sites to replace: [start, end, delayText, index]
  const sites = [];
  for (const m of masked.matchAll(/await\s+new\s+Promise\s*(?:<[^>]*>)?\s*\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*setTimeout\s*\(\s*\1\s*,/g)) {
    const stAt = m.index + m[0].length - 1; // position of the ',' after resolve
    const timeoutOpen = masked.indexOf("setTimeout", m.index + 5);
    const openParen = masked.indexOf("(", timeoutOpen);
    const timeoutClose = matchClose(masked, openParen);
    const promiseOpen = masked.indexOf("(", m.index + "await new Promise".length);
    const promiseClose = matchClose(masked, promiseOpen);
    if (timeoutClose < 0 || promiseClose < timeoutClose) {
      flags.push(`line ${lineAt(m.index)}: unparsed Promise/setTimeout wait`);
      continue;
    }
    sites.push({ start: m.index, end: promiseClose + 1, delay: src.slice(stAt + 1, timeoutClose).trim(), index: m.index });
  }
  for (const m of masked.matchAll(/await\s+sleep\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = matchClose(masked, open);
    if (close < 0) {
      flags.push(`line ${lineAt(m.index)}: unbalanced sleep call`);
      continue;
    }
    sites.push({ start: m.index, end: close + 1, delay: src.slice(open + 1, close).trim(), index: m.index });
  }
  // any setTimeout not covered by a site is not safe to rewrite
  for (const m of masked.matchAll(/(?<![\w$])setTimeout\s*\(/g)) {
    if (!sites.some((s) => m.index >= s.start && m.index < s.end)) {
      flags.push(`line ${lineAt(m.index)}: setTimeout outside a rewritable wait (function form or callback)`);
    }
  }
  // bare sleep( calls that are not awaited
  for (const m of masked.matchAll(/(?<![\w$.])sleep\s*\(/g)) {
    if (!sites.some((s) => m.index >= s.start && m.index < s.end)) {
      flags.push(`line ${lineAt(m.index)}: sleep( not awaited or not a plain wait`);
    }
  }
  if (sites.length === 0 && flags.length === 0) return { text: src, changes: 0, flags };

  // 2. the sites must sit inside it/test bodies, and loops must not wait (a poll cannot be a single advance)
  const bodies = new Map(); // body open index -> { open, close, indent }
  const callOpens = [
    ...masked.matchAll(/(?<![\w$.])(?:it|test)(?:\.(?:skip|only|todo|concurrent|sequential|fails))?\s*\(/g),
  ].map((m) => m.index + m[0].length - 1);
  for (const open of callOpens) {
    const body = testBodyRange(masked, open);
    if (body) bodies.set(body.open, { ...body, indent: lineIndent(src, open) });
  }
  const loopRanges = [];
  for (const m of masked.matchAll(/(?<![\w$])(?:for|while)\s*\(/g)) {
    const close = matchClose(masked, m.index + m[0].length - 1);
    const brace = close < 0 ? -1 : skipWs(masked, close + 1);
    if (brace >= 0 && masked[brace] === "{") {
      const end = matchClose(masked, brace, "{", "}");
      if (end > 0) loopRanges.push([brace, end]);
    }
  }
  const edits = [];
  const bodyUse = new Map();
  for (const s of sites) {
    const body = [...bodies.values()].find((b) => s.index > b.open && s.index < b.close);
    if (!body) {
      flags.push(`line ${lineAt(s.index)}: wait outside an it/test body`);
      continue;
    }
    if (loopRanges.some(([a, b]) => s.index > a && s.index < b)) {
      flags.push(`line ${lineAt(s.index)}: wait inside a loop (a poll needs a manual clock design)`);
      continue;
    }
    bodyUse.set(body.open, body);
    edits.push({ start: s.start, end: s.end, text: `await clock.advance(${s.delay})` });
  }
  for (const body of bodyUse.values()) {
    const bodyText = masked.slice(body.open, body.close);
    if (/\b(const|let|var)\s+clock\b/.test(bodyText)) flags.push(`line ${lineAt(body.open)}: a 'clock' variable already exists in this test`);
  }
  if (flags.length) return { text: src, changes: sites.length, flags };

  for (const body of bodyUse.values()) {
    edits.push({ start: body.open + 1, end: body.open + 1, text: `\n${body.indent}  const clock = useTestClock();` });
  }
  let text = src;
  for (const e of edits.sort((a, b) => b.start - a.start || (b.end - b.start) - (a.end - a.start))) {
    text = text.slice(0, e.start) + e.text + text.slice(e.end);
  }
  if (!/\buseTestClock\b[^;]*from\s*["']@ef-harness\/test-kit["']/.test(text)) {
    const lastImport = [...text.matchAll(/^import\s[^;]*;[ \t]*$/gm)].pop();
    const at = lastImport ? lastImport.index + lastImport[0].length : 0;
    text = text.slice(0, at) + (at ? "\n" : "") + KIT_IMPORT + (at ? "" : "\n") + text.slice(at);
  }
  return { text, changes: sites.length, flags };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  runCodemod({
    name: "replace-sleeps",
    transform: transformSleeps,
    argv: process.argv.slice(2),
    extraNote: "Manual check after --apply: a clock advance does not wait for real I/O, so await I/O before advancing.",
  });
}
