// Removes one fix at a time and checks that a test fails. Run from the repository root, with work committed.
// Words after the file name run only the cases whose name contains one of them.
import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";

const E = "apps/daemon/src/execution/";
const T = "apps/daemon/tests/execution/";
const flow = `--project release ${T}build-engine-flow`;
const m4 = `--project release ${T}m4-worker-loop`;
const tools = `--project fast ${T}worker-tools`;
const release = (name) => `--project release ${T}${name}`;
const system = (name) => `--project system ${T}${name}`;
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
  ["app model name rejected", E + "build-crew.ts", /colon < 0 \|\| appModel/, "colon < 0", system("build-settings")],
  ["app subscription not used for builds", E + "build-coordinator-runtime.ts", /subscriptionWorkerModel\(self\.crew, workerRoleModel\(self\)\)/, "null", release("subscription-build")],
  ["merge keeps only one side", E + "merge-agent.ts", /\(required\.get\(file\) \?\? \[\]\)\.filter/, "[].filter", release("merge-agent")],
  ["merge edits other files", E + "merge-agent.ts", /if \(touched\.length > 0\) return/, "if (false) return", release("merge-agent")],
  ["type errors accepted", E + "build-coordinator-verify.ts", /pass \|\| executed\.status !== "pass" \? executed\.observed : \{ ok: false \}/, "executed.observed", release("project-setup")],
  ["answer not given to agents", E + "build-coordinator-task.ts", /decisionSection\(runtime\.stateDb, task\.featureId\)/, '""', system("owner-answers")],
  ["brief has no limit", E + "build-coordinator-support.ts", /if \(text\.length <= max\) return text;/, "return text;", `--project fast ${T}brief-limit`],
  ["packages downloaded unasked", E + "project-setup.ts", /stale && runtime\.stateDb\.getMeta\(META_PACKAGE_INSTALL\) !== "allowed"/, "false", release("project-setup")],
  ["agents wait for the slowest", E + "build-coordinator-loop.ts", /const outcome = await Promise\.race\(/, "await Promise.all([...running.values()].map((entry) => entry.done));\n      const outcome = await Promise.race(", release("continuous-scheduling")],
  ["app model not told how to call tools", "apps/daemon/src/models/provider-relay.ts", /toolInstructions\(/, "((..._: unknown[]) => \"\")(", `--project fast apps/daemon/tests/models/`],
];
// The file as it was, kept on disk: a crash in the middle of a case is repaired on the next run.
const UNDO = "test-results/break-undo.json";
const restore = () => {
  if (!fs.existsSync(UNDO)) return;
  const { file, original } = JSON.parse(fs.readFileSync(UNDO, "utf8"));
  fs.writeFileSync(file, original);
  fs.rmSync(UNDO);
  if (file.startsWith("packages/")) execSync("pnpm exec tsc -b", { stdio: "ignore" });
};
restore();
const only = process.argv.slice(2);
const sh = (cmd) => spawnSync(cmd, { shell: true, encoding: "utf8", timeout: 400_000 });
for (const [name, file, find, replace, test] of cases) {
  if (only.length > 0 && !only.some((word) => name.includes(word))) continue;
  const original = fs.readFileSync(file, "utf8");
  if (!find.test(original)) {
    console.log(`SKIPPED (pattern not found): ${name}`);
    continue;
  }
  try {
    fs.mkdirSync("test-results", { recursive: true });
    fs.writeFileSync(UNDO, JSON.stringify({ file, original }));
    fs.writeFileSync(file, original.replace(find, replace));
    // Packages are imported from their built output.
    if (file.startsWith("packages/")) execSync("pnpm exec tsc -b", { stdio: "ignore" });
    const run = sh(`pnpm exec vitest run ${test}`);
    console.log(`${run.status === 0 ? "NOT CAUGHT" : "caught    "}: ${name}`);
  } catch (error) {
    console.log(`caught (does not compile): ${name}`);
  } finally {
    restore();
  }
}
console.log("done");
