#!/usr/bin/env node
/**
 * Zero-token replay report.
 *
 * Runs the offline replay test (no network, no model), writes replay-report.json, and compares it with
 * the committed baseline. Fails when:
 *   - total input + output tokens grow more than 10% over the baseline,
 *   - the task-author cache-hit ratio drops below the fixture floor in the report,
 *   - the rubric mean falls below 8, or a request had no recording (a cassette miss).
 *
 * Usage:
 *   node scripts/replay-report.mjs                    # run and compare
 *   node scripts/replay-report.mjs --update-baseline  # run and write the baseline (a human reviews the diff)
 *   node scripts/replay-report.mjs --record           # refused: recording needs a live model, only a human does it
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const BASELINE = path.join(ROOT, "apps", "daemon", "tests", "fixtures", "cassettes", "swipematch", "replay-baseline.json");
const argv = process.argv.slice(2);

if (argv.includes("--record")) {
  console.error("replay-report: --record needs a live model gateway and spends tokens. Only a human runs it; this script will not.");
  process.exit(2);
}

const out = process.env.EF_REPLAY_REPORT ?? path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ef-replay-")), "replay-report.json");
const run = spawnSync(
  "pnpm",
  // From the root: vitest.config.ts there knows the workspace packages.
  ["exec", "vitest", "run", "--no-file-parallelism", "apps/daemon/tests/replay"],
  { cwd: ROOT, stdio: "inherit", env: { ...process.env, EF_REPLAY_REPORT: out }, shell: process.platform === "win32" },
);
if (run.status !== 0) process.exit(run.status ?? 1);
if (!fs.existsSync(out)) {
  console.error(`replay-report: the replay did not write ${out}`);
  process.exit(1);
}
const report = JSON.parse(fs.readFileSync(out, "utf8"));
console.log(JSON.stringify(report, null, 2));

if (argv.includes("--update-baseline")) {
  fs.mkdirSync(path.dirname(BASELINE), { recursive: true });
  fs.writeFileSync(BASELINE, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(`replay-report: baseline written to ${path.relative(ROOT, BASELINE)}`);
  process.exit(0);
}

const failures = [];
if (!fs.existsSync(BASELINE)) failures.push(`no baseline at ${path.relative(ROOT, BASELINE)}; run with --update-baseline once`);
else {
  const baseline = JSON.parse(fs.readFileSync(BASELINE, "utf8"));
  if (report.totalTokens > baseline.totalTokens * 1.1) {
    failures.push(`total tokens ${report.totalTokens} grew more than 10% over the baseline ${baseline.totalTokens}`);
  }
}
const floor = report.targets?.fixtureFloor ?? 0.75;
if ((report.cacheHitRatio?.taskAuthor ?? 0) < floor) failures.push(`task-author cache-hit ratio ${report.cacheHitRatio?.taskAuthor} is below ${floor}`);
if ((report.rubric?.mean ?? 0) < 8) failures.push(`rubric mean ${report.rubric?.mean} is below 8`);
if ((report.missing ?? []).length > 0) failures.push(`${report.missing.length} request(s) had no recording`);
if (failures.length > 0) {
  for (const failure of failures) console.error(`replay-report: ${failure}`);
  process.exit(1);
}
console.log("replay-report: within the baseline and targets");
