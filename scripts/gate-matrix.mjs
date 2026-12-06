#!/usr/bin/env node
/**
 * Parallel gate matrix.
 *
 * Each lane gets its own `TEMP`/`TMP` plus `EF_HARNESS_*` roots, because `HarnessRunEngine` and the
 * job host cache at fixed temp paths; sharing them across concurrent suites makes unrelated tests
 * fail with SQLite lock and artifact conflicts. Lanes run in waves: the suites spawn compilers and
 * child processes, so more than one worker per lane (or too many lanes at once) starves timing-
 * sensitive tests and produces false failures.
 *
 * Usage:
 *   node scripts/gate-matrix.mjs                 # typecheck, then every wave
 *   node scripts/gate-matrix.mjs --only=daemon   # selected lanes (their waves still apply)
 *   node scripts/gate-matrix.mjs --skip-build    # reuse the current dist
 *   node scripts/gate-matrix.mjs --with-probe    # adds the live DeepSeek probe (one API run)
 *   node scripts/gate-matrix.mjs --list          # show lanes and waves
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const STAMP = new Date().toISOString().replace(/[:.]/g, "-");
const LOG_ROOT = process.env.EF_GATE_LOG_DIR ?? path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), "ef-gates", STAMP);
const LANE_TIMEOUT_MS = Number(process.env.EF_GATE_LANE_TIMEOUT_MS ?? 30 * 60 * 1000);

const argv = process.argv.slice(2);
const flags = new Set(argv);
const only = argv
  .filter((arg) => arg.startsWith("--only="))
  .flatMap((arg) => arg.slice("--only=".length).split(","))
  .filter((name) => name.length > 0)
  .flatMap((name) => (name.includes("+") ? [name, ...name.split("+")] : [name]));
const skipBuild = flags.has("--skip-build");
const withProbe = flags.has("--with-probe");

const lanes = [
  {
    name: "daemon",
    wave: 1,
    description: "daemon suite (serial files)",
    steps: [["pnpm", "--filter", "@ef-harness/daemon", "exec", "vitest", "run", "--no-file-parallelism"]],
  },
  {
    name: "e2e",
    wave: 2,
    description: "full-lifecycle certification journey (4 files)",
    steps: [
      [
        "node",
        "./run-vitest.mjs",
        "--no-file-parallelism",
        "--maxWorkers=1",
        "full-lifecycle/completeness.test.ts",
        "full-lifecycle/journey-cli-and-api.test.ts",
        "full-lifecycle/journey-greenfield-full.test.ts",
        "full-lifecycle/journey-multi-project-broker.test.ts",
      ],
    ],
    cwd: path.join(ROOT, "tests", "e2e"),
  },
  {
    name: "integrator",
    wave: 2,
    description: "integrator suite (serial files)",
    steps: [["pnpm", "--filter", "@ef-harness/integrator", "exec", "vitest", "run", "--no-file-parallelism"]],
  },
  {
    name: "verifier",
    wave: 4,
    description: "verifier suite",
    steps: [["pnpm", "--filter", "@ef-harness/verifier", "exec", "vitest", "run", "--maxWorkers=1"]],
  },
  {
    name: "steering",
    wave: 4,
    description: "steering suite",
    steps: [["pnpm", "--filter", "@ef-harness/steering", "exec", "vitest", "run", "--maxWorkers=1"]],
  },
  {
    name: "adapters",
    wave: 3,
    description: "runtime-adapters suite",
    steps: [["pnpm", "--filter", "@ef-harness/runtime-adapters", "exec", "vitest", "run", "--maxWorkers=1"]],
  },
  {
    name: "renderer",
    wave: 5,
    description: "renderer suite",
    steps: [["pnpm", "--filter", "@ef-harness/renderer", "exec", "vitest", "run", "--maxWorkers=2"]],
  },
  {
    name: "replay",
    wave: 3,
    description: "zero-token replay: cassette gateway, simulated prefix cache, token and quality report",
    steps: [["node", "scripts/replay-report.mjs"]],
  },
  {
    name: "static",
    wave: 5,
    description: "eslint + harmony",
    steps: [
      ["pnpm", "exec", "eslint", "."],
      ["pnpm", "verify:harmony"],
    ],
  },
];

if (withProbe) {
  lanes.push({
    name: "probe",
    wave: 4,
    description: "live DeepSeek build through the real loop",
    steps: [["node", "--import", "tsx", "apps/daemon/probe-live-opencode.mts"]],
    env: { PROBE_STAGE: "build", PROBE_TIMEOUT_MS: "240000" },
  });
}

if (flags.has("--list")) {
  for (const lane of lanes) console.log(`wave ${lane.wave}  ${lane.name.padEnd(12)} ${lane.description}`);
  process.exit(0);
}

const wanted = only.filter((name) => lanes.some((lane) => lane.name === name));
const selected = only.length === 0 ? lanes : lanes.filter((lane) => wanted.includes(lane.name));
if (selected.length === 0) {
  console.error(`no lane matched --only=${only.join(",")}; lanes: ${lanes.map((lane) => lane.name).join(", ")}`);
  process.exit(2);
}

fs.mkdirSync(LOG_ROOT, { recursive: true });

function laneEnv(name, extra = {}) {
  const laneRoot = path.join(LOG_ROOT, "lanes", name.replace(/[^A-Za-z0-9._-]+/g, "-"));
  const temp = path.join(laneRoot, "tmp");
  fs.mkdirSync(temp, { recursive: true });
  return {
    ...process.env,
    TEMP: temp,
    TMP: temp,
    EF_HARNESS_ARTIFACT_ROOT: path.join(laneRoot, "artifacts"),
    EF_HARNESS_TELEMETRY_DB: path.join(laneRoot, "telemetry", "telemetry.db"),
    EF_HARNESS_JOB_HOST_DIR: path.join(laneRoot, "job-host"),
    EF_GATE_LANE: name,
    ...extra,
  };
}

function runCommand(command, stepArgs, env, logPath, cwd = ROOT) {
  return new Promise((resolve) => {
    const started = Date.now();
    const out = fs.createWriteStream(logPath, { flags: "a" });
    out.write(`$ ${command} ${stepArgs.join(" ")}\n`);
    const child = spawn(command, stepArgs, {
      cwd,
      env,
      shell: process.platform === "win32",
      windowsHide: true,
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, LANE_TIMEOUT_MS);
    child.stdout?.pipe(out);
    child.stderr?.pipe(out);
    child.on("close", (code) => {
      clearTimeout(timer);
      out.end();
      resolve({ code: timedOut ? 124 : (code ?? 1), timedOut, durationMs: Date.now() - started });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      fs.appendFileSync(logPath, `spawn error: ${error.message}\n`);
      out.end();
      resolve({ code: 1, timedOut: false, durationMs: Date.now() - started });
    });
  });
}

async function runLane(lane) {
  const logPath = path.join(LOG_ROOT, `${lane.name}.log`);
  fs.writeFileSync(logPath, "");
  const env = laneEnv(lane.name, lane.env ?? {});
  const results = [];
  for (const [command, ...stepArgs] of lane.steps) {
    const result = await runCommand(command, stepArgs, env, logPath, lane.cwd ?? ROOT);
    results.push({ command: `${command} ${stepArgs.join(" ")}`, ...result });
    if (result.code !== 0) break;
  }
  return { ...lane, logPath, results, ok: results.every((result) => result.code === 0) };
}

function summarize(lane) {
  const text = fs.readFileSync(lane.logPath, "utf8");
  const tail = text
    .split(/\r?\n/)
    .filter((line) => /Test Files|Tests\s{2}|error TS|✖|harmony ok|FAIL /i.test(line))
    .slice(-2)
    .join(" | ");
  const seconds = Math.round(lane.results.reduce((sum, result) => sum + result.durationMs, 0) / 1000);
  return `${lane.ok ? "PASS" : "FAIL"}  ${lane.name.padEnd(10)} ${String(seconds).padStart(5)}s  ${tail.slice(0, 140)}`;
}

const startedAll = Date.now();
if (!skipBuild) {
  console.log("> typecheck (tsc -b)");
  const build = await runCommand(
    "pnpm",
    ["exec", "tsc", "-b", "--pretty", "false"],
    laneEnv("typecheck"),
    path.join(LOG_ROOT, "typecheck.log"),
  );
  if (build.code !== 0) {
    console.error(`typecheck failed (exit ${build.code}); see ${path.join(LOG_ROOT, "typecheck.log")}`);
    process.exit(build.code);
  }
  console.log("> copy build assets");
  const assets = await runCommand(
    "node",
    ["scripts/copy-build-assets.mjs"],
    laneEnv("assets"),
    path.join(LOG_ROOT, "copy-build-assets.log"),
  );
  if (assets.code !== 0) {
    console.error(
      `copy-build-assets failed (exit ${assets.code}); see ${path.join(LOG_ROOT, "copy-build-assets.log")}`,
    );
    process.exit(assets.code);
  }
}

console.log(`> ${selected.length} lane(s) in ${Math.max(...selected.map((lane) => lane.wave))} wave(s); logs in ${LOG_ROOT}`);
const outcomes = [];
for (const wave of [...new Set(selected.map((lane) => lane.wave))].sort((a, b) => a - b)) {
  const inWave = selected.filter((lane) => lane.wave === wave);
  console.log(`> wave ${wave}: ${inWave.map((lane) => lane.name).join(", ")}`);
  const results = await Promise.all(inWave.map((lane) => runLane(lane)));
  outcomes.push(...results);
  for (const lane of results) console.log(`  ${summarize(lane)}`);
  if (results.some((lane) => !lane.ok) && wave < 3) {
    console.log("  (continuing: later waves are independent)");
  }
}

console.log("\n=== gate matrix ===");
for (const lane of outcomes) console.log(summarize(lane));
const failed = outcomes.filter((lane) => !lane.ok);
console.log(`\n${outcomes.length - failed.length}/${outcomes.length} lanes green in ${Math.round((Date.now() - startedAll) / 1000)}s`);
for (const lane of failed) {
  console.log(`\n--- ${lane.name} tail (${lane.logPath}) ---`);
  const lines = fs.readFileSync(lane.logPath, "utf8").split(/\r?\n/);
  console.log(lines.slice(-25).join("\n"));
}
process.exit(failed.length === 0 ? 0 : 1);
