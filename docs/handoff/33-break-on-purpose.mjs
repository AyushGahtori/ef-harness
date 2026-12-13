// Removes one fix at a time and checks that a test fails. Run from the repository root, with work committed.
import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";

const E = "apps/daemon/src/execution/";
const T = "apps/daemon/tests/execution/";
const flow = `--project release ${T}build-engine-flow`;
const m4 = `--project release ${T}m4-worker-loop`;
const tools = `--project fast ${T}worker-tools`;
// [what is broken, file, find, replace, test that must go red]
const cases = [
  ["dependency code not merged in", E + "attempt-base.ts", /\[\.\.\.new Set\(input\.dependencyFeatureIds\)\]/, "[]", flow],
  ["retry reason not given", E + "build-coordinator-task.ts", /## Why your last attempt was rejected/, "## Retry", flow],
  ["second feature compared bare", E + "build-coordinator-merge.ts", /composed\.ok \? composed\.sha : tip/, "tip", flow],
  ["unused-export rule rejects again", E + "audit-blocking.ts", /new Set\(\[[^\]]*\]\)/, "new Set<string>()", flow],
  ["tool output dropped", "packages/worker-loop/src/executor/native-worker-loop.ts", /withOutput\(body\.summary, body\.output\)/, "body.summary", m4],
  ["chosen model ignored", E + "build-coordinator-task.ts", /chosen\?\.model \?\? /, "", m4],
  ["sealed checks readable", E + "worker-tools.ts", /if \(!visible\) return null;/, "void visible;", tools],
  ["search needs exact words", E + "worker-tools.ts", /if \(all\.length > 0\) return all;/, "return all;", tools],
  ["questions not deduped", E + "worker-tools.ts", /known\.same > 0 \|\| /, "", tools],
  ["agent settings accept anything", E + "build-crew.ts", /count < 1 \|\| count > MAX_BUILD_AGENTS/, "false", `--project fast ${T}build-crew`],
];
const sh = (cmd) => spawnSync(cmd, { shell: true, encoding: "utf8", timeout: 400_000 });
for (const [name, file, find, replace, test] of cases) {
  const original = fs.readFileSync(file, "utf8");
  if (!find.test(original)) {
    console.log(`SKIPPED (pattern not found): ${name}`);
    continue;
  }
  try {
    fs.writeFileSync(file, original.replace(find, replace));
    // Packages are imported from their built output.
    if (file.startsWith("packages/")) execSync("pnpm exec tsc -b", { stdio: "ignore" });
    const run = sh(`pnpm exec vitest run ${test}`);
    console.log(`${run.status === 0 ? "NOT CAUGHT" : "caught    "}: ${name}`);
  } catch (error) {
    console.log(`caught (does not compile): ${name}`);
  } finally {
    fs.writeFileSync(file, original);
    if (file.startsWith("packages/")) execSync("pnpm exec tsc -b", { stdio: "ignore" });
  }
}
console.log("done");
