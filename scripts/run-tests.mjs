// The test runner (TEST-SPEED-PLAN 3.4). One vitest process per run, one root config (vitest.config.ts).
//
//   node scripts/run-tests.mjs                 all: lint, fast tier, then 4 balanced system shards, then harmony
//   node scripts/run-tests.mjs fast  [filters]  fast tier only
//   node scripts/run-tests.mjs system [filters] system tier only (shards balanced by test-results/timings.json)
//   node scripts/run-tests.mjs changed          tests related to the git-changed and untracked files
//   node scripts/run-tests.mjs failed           the files that failed last time (test-results/last-run.json)
//   node scripts/run-tests.mjs file <file...>   the given files, tier picked by name
//   node scripts/run-tests.mjs coverage         fast tier with v8 coverage (needs @vitest/coverage-v8)
//   node scripts/run-tests.mjs release          release tier (owner or release only)
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Budget reporter fails on overruns when EF_TEST_BUDGET=strict. Default strict for pnpm test; opt out locally
// with any other value (e.g. EF_TEST_BUDGET=warn).
if (process.env.EF_TEST_BUDGET === undefined) {
  process.env.EF_TEST_BUDGET = "strict";
}
const RESULTS = path.join(ROOT, "test-results");
const LAST_RUN = path.join(RESULTS, "last-run.json");
const TIMINGS = path.join(RESULTS, "timings.json");
const BUDGET = path.join(ROOT, "tests", "system", "budget.json");
const LINT = path.join(ROOT, "scripts", "test-kit", "lint-tests.mjs");
const HARMONY = path.join(ROOT, "scripts", "harmony.test.mjs");
const TOOLING_TESTS = path.join(ROOT, "scripts", "test-kit");

const require = createRequire(path.join(ROOT, "package.json"));
const VITEST_BIN = path.join(path.dirname(require.resolve("vitest/package.json")), "vitest.mjs");

/** Weight for a file with no recorded time yet (ms). Chosen near the fast-tier average so new files still spread out. */
const UNKNOWN_FILE_MS = 5_000;
const SKIP_DIRS = new Set(["node_modules", "dist", ".git", "test-results"]);
const TEST_FILE = {
  fast: /\.test\.(ts|tsx|mjs)$/,
  system: /\.system\.test\.(ts|tsx|mjs)$/,
  release: /\.release\.test\.(ts|tsx|mjs)$/,
};
const SOURCE_FILE = /\.(ts|tsx|mts|cts|js|mjs|cjs|jsx)$/;

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function toPosix(file) {
  return file.split(path.sep).join("/");
}

/** Every file under the repo whose name matches `pattern`. Skips dependency, build and result folders. */
function walk(dir, pattern, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), pattern, out);
    } else if (entry.isFile() && pattern.test(entry.name)) {
      out.push(toPosix(path.relative(ROOT, path.join(dir, entry.name))));
    }
  }
  return out;
}

/**
 * Splits system files into `shards` groups of similar total time. Heaviest first, each goes to the lightest group.
 * Times come from test-results/timings.json; a file with no time yet counts as UNKNOWN_FILE_MS.
 */
export function balanceShards(files, timings, shards) {
  const weight = (file) => timings?.files?.[file]?.ms ?? UNKNOWN_FILE_MS;
  const bins = Array.from({ length: Math.max(1, shards) }, () => ({ files: [], total: 0 }));
  const ordered = [...files].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b));
  for (const file of ordered) {
    const lightest = bins.reduce((best, bin) => (bin.total < best.total ? bin : best), bins[0]);
    lightest.files.push(file);
    lightest.total += weight(file);
  }
  return bins.filter((bin) => bin.files.length > 0);
}

function runVitest(args, { capture = false } = {}) {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [VITEST_BIN, "run", ...args], {
      cwd: ROOT,
      env: process.env,
      stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
      windowsHide: true,
    });
    let output = "";
    if (capture) {
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
    }
    child.on("close", (code) => resolve({ code: code ?? 1, ms: Date.now() - started, output }));
    child.on("error", (error) => resolve({ code: 1, ms: Date.now() - started, output: String(error) }));
  });
}

/** The node:test self-tests of the test tooling (scripts/test-kit, Lane 1b). Run by `test` and `test:fast`. */
function runToolingTests() {
  const files = fs.readdirSync(TOOLING_TESTS).filter((name) => name.endsWith(".test.mjs")).map((name) => path.join("scripts", "test-kit", name));
  return runNode(["--test", ...files]);
}

/** Lint of test files, report-only: prints violations and never fails the run. */
function runLintReportOnly() {
  if (!fs.existsSync(LINT)) return { code: 0, ms: 0 };
  const lint = runNode([LINT, "--changed-only"]);
  return { code: 0, ms: lint.ms };
}

function runNode(args) {
  const started = Date.now();
  const result = spawnSync(process.execPath, args, { cwd: ROOT, stdio: "inherit", windowsHide: true });
  return { code: result.status ?? 1, ms: Date.now() - started };
}

function seconds(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

function printSummary(rows) {
  console.log("\nSummary");
  for (const row of rows) {
    console.log(`  ${row.label.padEnd(28)} ${row.code === 0 ? "PASS" : "FAIL"}  ${seconds(row.ms).padStart(8)}`);
  }
}

async function runFast(filters) {
  return runVitest(["--project", "fast", ...filters]);
}

/** The fast tier, preceded by the tooling self-tests (node --test). Both must pass. */
async function runFastWithTooling(filters) {
  const tooling = runToolingTests();
  const fast = await runFast(filters);
  return { code: tooling.code !== 0 || fast.code !== 0 ? 1 : 0, ms: tooling.ms + fast.ms };
}

async function runSystem(filters) {
  const budget = readJson(BUDGET, {});
  const shardCount = typeof budget.shards === "number" ? budget.shards : 4;
  const files = walk(ROOT, TEST_FILE.system).filter((file) => filters.length === 0 || filters.some((f) => file.includes(f)));
  if (files.length === 0) {
    console.log("No system test files.");
    return { code: 0, ms: 0, label: "system" };
  }
  const shards = balanceShards(files, readJson(TIMINGS, null), shardCount);
  console.log(`System tier: ${files.length} files in ${shards.length} shard(s).`);
  const started = Date.now();
  const results = await Promise.all(shards.map((shard) => runVitest(["--project", "system", ...shard.files], { capture: true })));
  let code = 0;
  results.forEach((result, index) => {
    const names = shards[index].files.length;
    console.log(`  shard ${index + 1}/${shards.length}: ${names} file(s), ${result.code === 0 ? "PASS" : "FAIL"}, ${seconds(result.ms)}`);
    if (result.code !== 0) {
      code = 1;
      console.log(result.output);
    }
  });
  return { code, ms: Date.now() - started, label: "system" };
}

function changedFiles() {
  const diff = spawnSync("git", ["diff", "--name-only", "HEAD"], { cwd: ROOT, encoding: "utf8", windowsHide: true });
  const untracked = spawnSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd: ROOT, encoding: "utf8", windowsHide: true });
  const names = `${diff.stdout ?? ""}\n${untracked.stdout ?? ""}`
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return [...new Set(names)].filter((file) => SOURCE_FILE.test(file) && fs.existsSync(path.join(ROOT, file)));
}

async function runChanged() {
  const files = changedFiles();
  if (files.length === 0) {
    console.log("No changed source files: nothing to run.");
    return 0;
  }
  console.log(`Changed: ${files.length} file(s). Running the tests that import them.`);
  const fast = await runVitest(["related", "--run", "--project", "fast", ...files]);
  const system = await runVitest(["related", "--run", "--project", "system", ...files]);
  return fast.code !== 0 || system.code !== 0 ? 1 : 0;
}

async function runFailed() {
  const last = readJson(LAST_RUN, null);
  const failed = last?.failedFiles ?? [];
  if (failed.length === 0) {
    console.log("No failing files recorded in test-results/last-run.json.");
    return 0;
  }
  console.log(`Re-running ${failed.length} failing file(s).`);
  return (await runVitest(failed)).code;
}

async function runCoverage(filters) {
  try {
    require.resolve("@vitest/coverage-v8/package.json");
  } catch {
    console.error("Coverage needs @vitest/coverage-v8, which is not installed. Installing it needs owner approval.");
    return 2;
  }
  return (await runVitest(["--project", "fast", "--coverage", ...filters])).code;
}

/**
 * packages/test-kit's esbuild copy does not see pnpm's optional @esbuild/win32-x64 link.
 * Point at the binary already installed in the store. No download.
 */
function ensureEsbuildBinary() {
  if (process.env.ESBUILD_BINARY_PATH && fs.existsSync(process.env.ESBUILD_BINARY_PATH)) return;
  const store = path.join(ROOT, "node_modules", ".pnpm");
  if (!fs.existsSync(store)) return;
  for (const name of fs.readdirSync(store)) {
    if (!name.startsWith("@esbuild+win32-x64@")) continue;
    const exe = path.join(store, name, "node_modules", "@esbuild", "win32-x64", "esbuild.exe");
    if (fs.existsSync(exe)) {
      process.env.ESBUILD_BINARY_PATH = exe;
      return;
    }
  }
}

async function main() {
  ensureEsbuildBinary();
  const [mode = "all", ...rest] = process.argv.slice(2);
  fs.mkdirSync(RESULTS, { recursive: true });

  if (mode === "fast") return (await runFastWithTooling(rest)).code;
  if (mode === "system") return (await runSystem(rest)).code;
  if (mode === "changed") return runChanged();
  if (mode === "failed") return runFailed();
  if (mode === "coverage") return runCoverage(rest);
  if (mode === "release") return (await runVitest(["--project", "release", ...rest])).code;
  if (mode === "file") {
    if (rest.length === 0) {
      console.error("usage: pnpm test:file <test file> [more files]");
      return 2;
    }
    return (await runVitest(rest)).code;
  }
  if (mode !== "all") {
    console.error(`unknown mode: ${mode}`);
    return 2;
  }

  const rows = [];
  const lint = runLintReportOnly();
  rows.push({ label: "lint tests (report-only)", ...lint });
  const tooling = runToolingTests();
  rows.push({ label: "tooling self-tests (node --test)", ...tooling });
  if (tooling.code !== 0) return finish(rows, 1);
  const fast = await runFast([]);
  rows.push({ label: "fast tier", ms: fast.ms, code: fast.code });
  if (fast.code !== 0) return finish(rows, 1);
  const system = await runSystem([]);
  rows.push({ label: "system tier (shards)", ms: system.ms, code: system.code });
  if (system.code !== 0) return finish(rows, 1);
  if (fs.existsSync(HARMONY)) {
    const harmony = runNode(["--test", HARMONY]);
    rows.push({ label: "harmony (node --test)", ...harmony });
    if (harmony.code !== 0) return finish(rows, 1);
  }
  return finish(rows, 0);
}

function finish(rows, code) {
  printSummary(rows);
  return code;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(error);
    process.exitCode = 1;
  },
);
