#!/usr/bin/env node
// Step A of the migration (plan section 7.1). Static only: no test is executed.
//   node scripts/test-kit/inventory.mjs [--logs <dir>] [--out <csv>]
// Writes docs/test-migration/inventory.csv: one row per existing *.test.* / *.spec.* file.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  AREA_IDS,
  MIGRATION_DIR,
  ROOT,
  UNMAPPED,
  extractTests,
  importSpecs,
  listRepoFiles,
  maskSource,
  parseFlags,
  sleepCalls,
  timeoutOptions,
  toCsv,
  toPosix,
  isTestFile,
  normalizeTitle,
} from "./lib.mjs";

export const COLUMNS = [
  "path",
  "area_id",
  "tests_count",
  "it_titles",
  "uses_spawn",
  "uses_daemon",
  "uses_git",
  "uses_powershell",
  "uses_chromium",
  "uses_electron_old_window",
  "sleeps_ms_total",
  "custom_timeouts",
  "imports",
  "last_known_seconds",
  "proposed_label",
];

export const DEFAULT_LOG_DIR = "C:\\Users\\Ayush\\AppData\\Local\\Temp\\claude\\s\\689429324250\\scratchpad";

// ---- path -> area (plan section 5). First match wins. Anything left is AREA-UNMAPPED. ----------------
export const AREA_RULES = [
  // apps/daemon
  [/^apps\/daemon\/tests\/.*permission/i, "AREA-PERM"],
  [/^apps\/daemon\/tests\/(bootstrap|host|lifecycle)\//, "AREA-BOOT"],
  [/^apps\/daemon\/tests\/(config-runtime-limits|smoke)\.test\./, "AREA-BOOT"],
  [/^apps\/daemon\/tests\/(rpc|project)\//, "AREA-RPC"],
  [/^apps\/daemon\/tests\/(models|connections)\//, "AREA-CONN"],
  [/^apps\/daemon\/tests\/execution\//, "AREA-EXEC"],
  [/^apps\/daemon\/tests\/brownfield\//, "AREA-BROWN"],
  [/^apps\/daemon\/tests\/(durable|resume)\//, "AREA-DB"],
  [/^apps\/daemon\/tests\/discovery\//, "AREA-INTAKE"],
  [/^apps\/daemon\/tests\/pipeline\//, "AREA-PLAN"],
  [/^apps\/daemon\/tests\/steering\//, "AREA-STEER"],
  [/^apps\/daemon\/tests\/(ship|portability)\//, "AREA-SHIP"],
  [/^apps\/daemon\/tests\/(swarm|replay)\//, "AREA-SWARM"],
  [/^apps\/daemon\/tests\/(chat|canvas|cockpit|components|diagnostics|preview|prompts)\//, "AREA-DAEMON-FEAT"],
  [/^apps\/daemon\/tests\//, UNMAPPED],
  // apps/desktop (old window; only ready-pid and updater logic survive, decided by the label rules)
  [/^apps\/desktop\/tests\//, "AREA-DESKTOP"],
  // apps/opencode-plugin and apps/renderer
  [/^apps\/opencode-plugin\/test\/.*permission/i, "AREA-PERM"],
  [/^apps\/opencode-plugin\/test\//, "AREA-PLUGIN"],
  [/^apps\/renderer\/tests\/app\/(embed-mode|live-port-roundtrip)\.test\./, "AREA-APP"],
  [/^apps\/renderer\/tests\/(swarm|office-[^/]+)\//, "AREA-SWARM"],
  [/^apps\/renderer\/tests\/connections\//, "AREA-CONN"],
  [/^apps\/renderer\/tests\/welcome-back\//, "AREA-PLUGIN"],
  [/^apps\/renderer\/tests\//, "AREA-UI"], // app, canvas-*, cockpit-*, composer, presets, shell, stop-card, preview-host, diagnostics
  // packages
  [/^packages\/brownfield\//, "AREA-BROWN"],
  [/^packages\/completeness-gate\//, "AREA-SPEC"],
  [/^packages\/db\//, "AREA-DB"],
  [/^packages\/(discovery|intake)\//, "AREA-INTAKE"],
  [/^packages\/git-engine\//, "AREA-WORKTREE"],
  [/^packages\/governor\//, "AREA-EXEC"],
  [/^packages\/integrator\//, "AREA-VERIFY"],
  [/^packages\/investigations\//, "AREA-STEER"],
  [/^packages\/ipc\//, "AREA-IPC"],
  [/^packages\/planner\/tests\/sequential-runner\//, "AREA-WORKTREE"],
  [/^packages\/planner\//, "AREA-PLAN"],
  [/^packages\/portability\//, "AREA-SHIP"],
  [/^packages\/providers\//, "AREA-CONN"],
  [/^packages\/(research-engine|spec-expansion)\//, "AREA-SPEC"],
  [/^packages\/runtime-adapters\//, "AREA-RUNTIME"],
  [/^packages\/sandbox\//, "AREA-SANDBOX"],
  [/^packages\/shared-contracts\//, "AREA-CONTRACTS"],
  [/^packages\/ship-deploy\//, "AREA-SHIP"],
  [/^packages\/steering\//, "AREA-STEER"],
  [/^packages\/verifier\//, "AREA-VERIFY"],
  [/^packages\/worker-loop\//, "AREA-EXEC"],
  [/^packages\/dictation\//, "AREA-DICTATION"],
  [/^packages\/meta-lab\//, "AREA-METALAB"],
  [/^packages\/mcp-server\//, "AREA-MCP"],
  [/^packages\/test-env\//, "AREA-TESTENV"],
  [/^packages\/(sim|shared-observability)\//, "AREA-TOOLING"],
  // scripts, tests/e2e, spikes, benchmarks, corpus
  [/^scripts\/opencode-fork\//, "AREA-FORK"],
  [/^scripts\/packaging\//, "AREA-RELEASE"],
  [/^scripts\//, "AREA-TOOLING"], // scripts/bin/ef.test.mjs, scripts/harmony.test.mjs
  [/^tests\/e2e\/(review-trials|perf-scale|security-audit|m6-exit-gate|docs-parity|packaging)\//, "AREA-RELEASE"],
  [/^tests\/e2e\/tests\/m\d-exit-gate/, "AREA-RELEASE"],
  [/^tests\/e2e\/full-lifecycle\/completeness\.test\./, "AREA-SPEC"],
  [/^tests\/e2e\//, "AREA-APP"], // full-lifecycle journeys, tests/full-lifecycle
  [/^spikes\//, "AREA-TOOLING"], // label DELETE
  [/^(benchmarks|corpus)\//, "AREA-TOOLING"], // label MOVE-RELEASE
];

export function areaFor(file) {
  for (const [re, area] of AREA_RULES) if (re.test(file)) return area;
  return UNMAPPED;
}

// ---- detectors (run on source with comments removed and strings kept) ------------------------------
const DETECT = {
  spawn: /child_process|(?<![\w$.])(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\s*\(/,
  daemon: /startDaemon|createHarnessDaemon|inProcessDaemon|PipeClient|harnessd/,
  git: /['"`]git['"`]|\bgit\s+(?:init|commit|worktree|add|clone|checkout)\b|simple-git|gitRepo\s*\(/,
  powershell: /powershell|\bpwsh\b|icacls|Get-Acl|Set-Acl|\.ps1\b/i,
  chromium: /chromium|_electron\b|\bplaywright\b|launchPersistentContext/,
  // any reference to the old window tree (plan section 1 lists harnessd.test.ts, which reads apps/desktop/src)
  oldWindow: /apps\/desktop\/|electron-entry/,
};

// Real OS behaviour is the point: a system-tier candidate. Heuristic, the agent may override with a reason.
const OS_HINT = /tier[-_ ]?c|icacls|\bacl\b|job[-_ ]?object|\bpool\b|worktree|merge|conflict|\bpipe\b|restart|resume|durable|chromium|browser|canvas/i;

const RELEASE_PATH = /^tests\/e2e\/(review-trials|perf-scale|security-audit|m6-exit-gate|docs-parity|packaging)\/|^tests\/e2e\/tests\/m\d-exit-gate|\/conformance\/|playwright-external-installer|^(benchmarks|corpus)\//;
// A *.live.test.* file that needs a real API key or real internet is a release check. Otherwise it is a system test.
const LIVE_TEST = /\.live\.test\.[^/]*$/;
const REAL_KEY = /process\.env\.[A-Z0-9_]*(?:KEY|TOKEN|SECRET)\b|\bEF_LIVE\w*|\bLIVE_KEY\b|\bsk-[A-Za-z0-9]{8,}|\bAIza[0-9A-Za-z_-]{8,}/;
const REAL_NET = /https?:\/\/(?!localhost\b|127\.0\.0\.1\b|\[::1\])[^\s"'`)]+|\b(?:api\.(?:openai|anthropic|openrouter)\.com|github\.com|registry\.npmjs\.org)\b/;
export function needsRealKeyOrInternet(codeKeep) {
  return REAL_KEY.test(codeKeep) || REAL_NET.test(codeKeep);
}
// Files whose label is fixed by a named decision (coordinator, lane 1b follow-up).
const FIXED_LABEL = new Map([["apps/desktop/tests/bootstrap/ensure-harnessd.test.ts", "REWRITE-FAST"]]);
const KEEP_DESKTOP = /^apps\/desktop\/tests\/(harnessd-ready\.test\.ts|updater\/)/;
const MERGE_FOLDER_HINT = /schema|vocab|canonical|table|packet|telemetry|prompt/i;

// Decides the proposed label (plan section 7.1 table). Order: DELETE, REPLACE, MOVE, REWRITE-SYSTEM,
// MERGE, REWRITE-FAST, KEEP. The table has no precedence, so this order is a documented choice.
export function proposeLabel(f) {
  if (f.path.startsWith("spikes/")) return "DELETE";
  if (FIXED_LABEL.has(f.path)) return FIXED_LABEL.get(f.path);
  if (f.oldWindow && !KEEP_DESKTOP.test(f.path)) return "REPLACE-BY-SMOKE";
  if (RELEASE_PATH.test(f.path)) return "MOVE-RELEASE";
  if (LIVE_TEST.test(f.path)) return f.externalDeps ? "MOVE-RELEASE" : "REWRITE-SYSTEM";
  const hasSignal = f.spawn || f.daemon || f.git || f.powershell || f.chromium || f.sleepCalls > 0;
  const osReal =
    (f.git || f.powershell || f.chromium || (f.spawn && /tier|sandbox|job|acl/i.test(f.path))) &&
    OS_HINT.test(`${f.path} ${f.titles}`);
  if (osReal) return "REWRITE-SYSTEM";
  if (f.mergeFolder) return "MERGE";
  if (hasSignal) return "REWRITE-FAST";
  return "KEEP";
}

// ---- last-known timings from old vitest logs -------------------------------------------------------
// A log counts only when it names exactly one test file and reports exactly one test file run.
export function readLogTimings(logDir, testPaths) {
  const result = new Map();
  if (!logDir || !fs.existsSync(logDir)) return result;
  const logs = fs
    .readdirSync(logDir)
    .filter((f) => f.endsWith(".log"))
    .map((f) => ({ f: path.join(logDir, f), mtime: fs.statSync(path.join(logDir, f)).mtimeMs }))
    .sort((a, b) => a.mtime - b.mtime); // oldest first, so newer logs overwrite older ones
  const nameRe = /(?:^|\s)(?:❯|✓|×|✗|√|FAIL|PASS)\s+([^\s>]+?\.(?:test|spec)\.[cm]?[jt]sx?)(?::\d+(?::\d+)?)?(?=\s|$|>)/gm;
  for (const { f } of logs) {
    let text;
    try {
      text = fs.readFileSync(f, "utf8");
    } catch {
      continue;
    }
    const names = new Set([...text.matchAll(nameRe)].map((m) => m[1]));
    if (names.size !== 1) continue;
    // vitest prints "Test Files  1 passed (1)": the total in parentheses must be 1.
    if (!/Test Files[^\n]*\(1\)\s*$/m.test(text)) continue;
    const durations = [...text.matchAll(/Duration\s+([\d.]+)(ms|s)\b/g)];
    if (durations.length === 0) continue;
    const last = durations[durations.length - 1];
    const seconds = last[2] === "ms" ? Number(last[1]) / 1000 : Number(last[1]);
    const name = [...names][0];
    const candidates = testPaths.filter((p) => p === name || p.endsWith(`/${name}`));
    if (candidates.length === 1) result.set(candidates[0], seconds.toFixed(2));
  }
  return result;
}

export function buildRow(root, file, ctx) {
  const src = fs.readFileSync(path.join(root, file), "utf8");
  const codeKeep = maskSource(src, { strings: "keep" }); // comments gone, strings kept
  const masked = maskSource(src, { strings: "blank" }); // comments and strings gone
  const tests = extractTests(src);
  const titles = tests.map((t) => t.title);
  const sleeps = sleepCalls(masked);
  const sleepMs = sleeps.reduce((sum, s) => sum + (s.ms ?? 0), 0);
  const timeouts = [
    ...timeoutOptions(masked).map((t) => t.value),
    ...tests.filter((t) => t.timeout != null).map((t) => t.timeout),
  ];
  const specs = importSpecs(codeKeep)
    .filter((s) => s.startsWith("@ef-harness/") || s.startsWith("."))
    .map((s) => (s.startsWith(".") ? toPosix(path.posix.normalize(path.posix.join(path.posix.dirname(file), s))) : s));
  const f = {
    path: file,
    spawn: DETECT.spawn.test(codeKeep),
    daemon: DETECT.daemon.test(codeKeep),
    git: DETECT.git.test(codeKeep),
    powershell: DETECT.powershell.test(codeKeep),
    chromium: DETECT.chromium.test(codeKeep),
    oldWindow: DETECT.oldWindow.test(codeKeep) || file.startsWith("apps/desktop/tests/"),
    sleepCalls: sleeps.length,
    externalDeps: needsRealKeyOrInternet(codeKeep),
    titles: titles.join(" "),
    mergeFolder: (ctx.folderCount.get(path.posix.dirname(file)) ?? 0) >= 5 &&
      (ctx.areaOf(file) === "AREA-CONTRACTS" || MERGE_FOLDER_HINT.test(path.posix.dirname(file))),
  };
  return {
    path: file,
    area_id: ctx.areaOf(file),
    tests_count: String(tests.length),
    it_titles: titles.map((t) => t.replace(/;/g, ",")).join("; "),
    uses_spawn: String(f.spawn),
    uses_daemon: String(f.daemon),
    uses_git: String(f.git),
    uses_powershell: String(f.powershell),
    uses_chromium: String(f.chromium),
    uses_electron_old_window: String(f.oldWindow),
    sleeps_ms_total: String(sleepMs),
    custom_timeouts: [...new Set(timeouts)].join(";"),
    imports: [...new Set(specs)].join(";"),
    last_known_seconds: ctx.timings.get(file) ?? "",
    proposed_label: proposeLabel(f),
  };
}

export function inventoryFiles(root = ROOT) {
  const all = listRepoFiles(root).filter(isTestFile);
  const excluded = { templates: 0, kitTooling: 0 };
  const files = [];
  for (const f of all) {
    if (/^(packages\/test-kit|scripts\/test-kit)\//.test(f)) {
      excluded.kitTooling++;
      continue;
    }
    files.push(f);
  }
  const txtTemplates = listRepoFiles(root).filter((f) => /\.(test|spec)\.[^/]*\.txt$/.test(f));
  excluded.templates = txtTemplates.length;
  return { files: files.sort(), excluded, txtTemplates };
}

function main() {
  const flags = parseFlags(process.argv.slice(2), ["logs", "out"]);
  const logDir = flags.values.logs?.[0] ?? DEFAULT_LOG_DIR;
  const outFile = flags.values.out?.[0] ?? path.join(MIGRATION_DIR, "inventory.csv");
  const t0 = Date.now();
  const { files, excluded, txtTemplates } = inventoryFiles(ROOT);
  const folderCount = new Map();
  for (const f of files) {
    const d = path.posix.dirname(f);
    folderCount.set(d, (folderCount.get(d) ?? 0) + 1);
  }
  const timings = readLogTimings(logDir, files);
  const ctx = { folderCount, timings, areaOf: areaFor };
  const rows = files.map((f) => buildRow(ROOT, f, ctx));
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, toCsv(COLUMNS, rows));

  const byLabel = new Map();
  const byArea = new Map();
  for (const r of rows) {
    byLabel.set(r.proposed_label, (byLabel.get(r.proposed_label) ?? 0) + 1);
    byArea.set(r.area_id, (byArea.get(r.area_id) ?? 0) + 1);
  }
  const unmapped = rows.filter((r) => r.area_id === UNMAPPED).map((r) => r.path);
  const titleCount = rows.reduce((s, r) => s + Number(r.tests_count), 0);
  console.log(`inventory: ${rows.length} rows -> ${path.relative(ROOT, outFile)}`);
  console.log(`excluded: ${txtTemplates.length} *.test.*.txt template fixtures, ${excluded.kitTooling} test-kit self files`);
  console.log(`it/test titles parsed: ${titleCount}; last_known_seconds filled: ${rows.filter((r) => r.last_known_seconds).length}`);
  console.log(`elapsed: ${((Date.now() - t0) / 1000).toFixed(2)} s`);
  console.log("\nproposed_label counts:");
  for (const [k, v] of [...byLabel].sort((a, b) => b[1] - a[1])) console.log(`  ${k.padEnd(18)} ${v}`);
  console.log("\narea_id counts:");
  for (const a of [...AREA_IDS, UNMAPPED]) console.log(`  ${a.padEnd(18)} ${byArea.get(a) ?? 0}`);
  if (unmapped.length) {
    console.log(`\nAREA-UNMAPPED (${unmapped.length}), not in plan section 5:`);
    for (const u of unmapped) console.log(`  ${u}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
