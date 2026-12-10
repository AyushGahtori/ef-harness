#!/usr/bin/env node
// Test linter (plan section 3.5, item 3). Static only, runs in well under a second on the whole repo.
//   node scripts/test-kit/lint-tests.mjs [--changed-only] [--strict]
// Default is report-only (exit 0). --strict exits 1 when there are violations (used by `pnpm test` later).
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  ROOT,
  extractTests,
  isTestFile,
  listChangedFiles,
  listRepoFiles,
  matchClose,
  lineFinder,
  maskSource,
  parseFlags,
  skipWs,
  sleepCalls,
  splitTopLevel,
  tierOf,
} from "./lib.mjs";

export const LIMITS = { fast: 5_000, system: 30_000 }; // per-test timeout, ms (plan section 3.1)
export const RULES = {
  R1: "per-test timeout above the tier limit",
  R2: "vi.setConfig({ testTimeout }) changes the timeout",
  R3: "retry in the fast tier (or more than one retry in system)",
  R4: "setTimeout(…) of 50 ms or more in a fast test",
  R5: "fast test imports child_process",
  R6: "test needs a daemon, git, a clock or a browser but does not import @ef-harness/test-kit",
  R7: "committed .only or .skip",
};

const KIT_IMPORT_RE = /from\s*["']@ef-harness\/test-kit["']/;
// A process started with the literal "git" as its command: spawnSync("git", …), execFile(\n  "git", …). A "git"
// string used as data (byKind.get("git"), tool: "git") does not match.
const GIT_PROCESS_RE = /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync)\s*\(\s*["'`]git["'`]/;
// A browser launch: chromium.launch(), _electron.launch(), launchPersistentContext(). An object key `chromium: false` is not.
const BROWSER_RE = /\bchromium\s*\.\s*(?:launch|connect)\b|\b_electron\s*\.\s*launch\b|\blaunchPersistentContext\b/;

// True when the parenthesis at `open` closes a parameter list that a body follows: a method (`sleep(ms) {`), a typed
// method (`sleep(ms: number): Promise<void> {`) or a function declaration. Such text declares a function. It is not a call.
// Every vitest retry in masked source, as { index, value }. Two forms count: `it.retry(n)` (also test/describe), and
// `retry: n` in the options object that is a top-level argument of an it/test/describe call.
function vitestRetries(masked) {
  const all = [];
  for (const m of masked.matchAll(/(?<![\w$])(?:it|test|describe)\.retry\s*\(\s*(\d+)/g)) {
    all.push({ index: m.index, value: Number(m[1]) });
  }
  for (const m of masked.matchAll(/(?<![\w$.])(?:it|test|describe)(?:\.\w+)*\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = matchClose(masked, open);
    if (close < 0) continue;
    for (const arg of splitTopLevel(masked, open + 1, close)) {
      const first = skipWs(masked, arg.start);
      if (masked[first] !== "{") continue;
      for (const r of masked.slice(first, arg.end).matchAll(/\bretry\s*:\s*(\d+)/g)) {
        all.push({ index: first + r.index, value: Number(r[1]) });
      }
    }
  }
  return { all };
}

function isDefinitionAt(masked, open) {
  const close = matchClose(masked, open);
  if (close < 0) return false;
  const tail = masked.slice(close + 1, close + 300);
  return /^\s*\{/.test(tail) || /^\s*:[^;=()\n]*\{/.test(tail);
}

// The first real clock use in a file: vi.useFakeTimers / advanceTimersByTime, or a setTimeout(…) or sleep(…) CALL.
// Definitions of sleep() on an injected fake are skipped, so a fake that records the delay does not need the kit.
function clockUse(masked) {
  const fake = /\b(?:useFakeTimers|advanceTimersByTime)\b/.exec(masked);
  if (fake) return fake;
  for (const m of masked.matchAll(/(?<![\w$])setTimeout\s*\(|(?<![\w$.])sleep\s*\(/g)) {
    if (!isDefinitionAt(masked, m.index + m[0].length - 1)) return m;
  }
  return null;
}

// Returns [{ rule, line, message }] for one file. `text` is the file content.
export function lintText(file, text) {
  const tier = tierOf(file);
  if (tier === "release") return [];
  const out = [];
  const codeKeep = maskSource(text, { strings: "keep" });
  const masked = maskSource(text, { strings: "blank" });
  const lineAt = lineFinder(text);
  const add = (rule, idx, message) => out.push({ rule, line: lineAt(idx), message });

  // R1 timeouts: testTimeout/hookTimeout anywhere, and `timeout:` only inside describe/it/test calls
  // (a `timeout:` option on a child process or a fetch is not a test timeout)
  const limit = LIMITS[tier];
  const spans = [];
  for (const m of masked.matchAll(/(?<![\w$.])(?:it|test|describe)(?:\.\w+)*\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = matchClose(masked, open);
    if (close > 0) spans.push([open, close]);
  }
  for (const m of masked.matchAll(/(?<![\w$])(testTimeout|hookTimeout|timeout)\s*:\s*(\d[\d_]*)/g)) {
    const inTest = spans.some(([a, b]) => m.index > a && m.index < b);
    if (m[1] !== "timeout" || inTest) {
      const value = Number(m[2].replace(/_/g, ""));
      if (value > limit) add("R1", m.index, `${m[1]} ${value} ms is above the ${tier} limit of ${limit} ms`);
    }
  }
  for (const t of extractTests(text)) {
    if (t.timeout != null && t.timeout > limit) add("R1", t.index, `test "${t.title.slice(0, 60)}" timeout ${t.timeout} ms is above the ${tier} limit`);
  }

  // R2 setConfig
  for (const m of masked.matchAll(/vi\.setConfig\s*\(\s*\{[^}]*\btestTimeout\b/g)) add("R2", m.index, "vi.setConfig sets testTimeout");

  // R3 retries. A retry is vitest's option: `it.retry(n)` / `test.retry(n)` / `describe.retry(n)`, or `retry: n` in the
  // options object that is a top-level argument of an it/test/describe call. A `retry:` field in a fixture or any other
  // object is data and is not flagged.
  const retries = vitestRetries(masked);
  if (tier === "fast") {
    for (const r of retries.all) add("R3", r.index, "retry in the fast tier");
  } else {
    for (const r of retries.all) {
      if (r.value >= 2) add("R3", r.index, "more than one retry in system");
    }
  }

  // R4 real waits in fast tests
  if (tier === "fast") {
    for (const s of sleepCalls(masked)) {
      if (s.ms != null && s.ms >= 50) {
        add("R4", s.index, `${s.kind === "setTimeout" ? "setTimeout" : "sleep"}(${s.ms} ms) in a fast test; use useTestClock()`);
      }
    }
  }

  // R5 child_process in fast tests
  // only real import lines count (a string that mentions child_process is not an import)
  const childProcess = /^\s*import\b[^\n]*from\s*["'](?:node:)?child_process["']|^\s*(?:const|let|var)\b[^\n]*require\(\s*["'](?:node:)?child_process["']/m.exec(
    codeKeep,
  );
  if (tier === "fast" && childProcess) {
    add("R5", childProcess.index, "fast test imports child_process; use a test-kit fake or rename to *.system.test.ts");
  }

  // R6 kit needed but not imported. A need is a call that starts a daemon, a git process, a browser or a timer.
  // Not a need: a "git" string used as data (span kind, tool name), a sleep() method declared on a fake, an object key
  // named chromium, and the kit's own files (they are the primitives the kit wraps).
  const needs = {
    // identifiers are checked on masked code, so a fixture string that mentions them does not count
    daemon: /\b(?:startDaemon|createHarnessDaemon|PipeClient|harnessd)\b/.exec(masked),
    git: /\bgit\s+init\b/.exec(masked) ?? GIT_PROCESS_RE.exec(codeKeep),
    browser: BROWSER_RE.exec(masked),
    clock: /^packages\/test-kit\//.test(file) ? null : clockUse(masked),
  };
  const kinds = Object.entries(needs).filter(([, m]) => m).map(([k]) => k);
  if (kinds.length && !KIT_IMPORT_RE.test(codeKeep)) {
    add("R6", needs[kinds[0]].index, `needs ${kinds.join(", ")} but does not import @ef-harness/test-kit`);
  }

  // R7 committed .only / .skip
  for (const m of masked.matchAll(/(?<![\w$.])(?:describe|it|test|suite)\.(?:only|skip)\b|(?<![\w$])(?:xit|xdescribe|xtest)\s*\(/g)) {
    add("R7", m.index, `committed ${m[0].replace(/\s*\($/, "")}`);
  }
  return out;
}

export function lintFiles(root, files) {
  const violations = [];
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    for (const v of lintText(file, text)) violations.push({ file, ...v });
  }
  return violations;
}

function main() {
  const flags = parseFlags(process.argv.slice(2));
  const t0 = process.hrtime.bigint();
  const all = flags.has("changed-only") ? listChangedFiles(ROOT) : listRepoFiles(ROOT);
  const files = all.filter(isTestFile);
  const violations = lintFiles(ROOT, files);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  for (const v of violations) console.log(`${v.file}:${v.line}  [${v.rule}] ${v.message}`);
  console.log(`\nlint-tests: ${files.length} file(s) checked${flags.has("changed-only") ? " (changed only)" : ""} in ${ms.toFixed(0)} ms`);
  const byRule = new Map();
  for (const v of violations) byRule.set(v.rule, (byRule.get(v.rule) ?? 0) + 1);
  for (const [rule, desc] of Object.entries(RULES)) {
    console.log(`  ${rule} ${String(byRule.get(rule) ?? 0).padStart(5)}  ${desc}`);
  }
  const filesWith = new Set(violations.map((v) => v.file)).size;
  console.log(`violations: ${violations.length} in ${filesWith} file(s); mode: ${flags.has("strict") ? "strict" : "report-only"}`);
  return flags.has("strict") && violations.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
