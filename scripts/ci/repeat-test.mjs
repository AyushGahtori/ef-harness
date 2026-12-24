#!/usr/bin/env node
// Runs one test file many times and prints the output of each run that failed.
//   node scripts/ci/repeat-test.mjs <test file> <rounds> <at once>
import { spawn } from "node:child_process";

const [file, rounds, atOnce] = process.argv.slice(2);
const once = () =>
  new Promise((resolve) => {
    let output = "";
    const child = spawn(process.execPath, ["node_modules/vitest/vitest.mjs", "run", file], { windowsHide: true });
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => resolve({ code, output }));
  });

let failed = 0;
for (let round = 1; round <= Number(rounds); round += 1) {
  const started = Date.now();
  const results = await Promise.all(Array.from({ length: Number(atOnce) }, once));
  const bad = results.filter((result) => result.code !== 0);
  failed += bad.length;
  console.log(`round ${round}: ${results.length - bad.length} passed, ${bad.length} failed, ${Math.round((Date.now() - started) / 1000)} s`);
  for (const result of bad) console.log(result.output.slice(-20_000));
}
console.log(`${failed} of ${Number(rounds) * Number(atOnce)} runs failed`);
process.exit(failed === 0 ? 0 : 1);
