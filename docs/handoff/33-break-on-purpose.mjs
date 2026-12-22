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
  // Launch gaps (handoff 35, section 7). Run one task's cases with: node docs/handoff/33-break-on-purpose.mjs T1
  ["T1 #1 landing writes beside the repo", "packages/integrator/src/landing/zero-stash-executor.ts", /landingReceiptFile\(input\.repoPath, this\.deps\.dataDir\)/, "landingReceiptFile(input.repoPath)", "--project system packages/integrator/tests/landing/data-dir-isolation"],
  ["T1 #2 no halt on overlapping edits", "packages/integrator/src/landing/zero-stash-executor.ts", /if \(report\.path === "C"\) \{/, 'if (report.path === ("never" as string)) {', release("landing-rpc")],
  ["T1 #3 no safety point", "packages/integrator/src/landing/zero-stash-executor.ts", /await this\.safety\.writePreLandSafetyPoint\(/, 'await (async (_: unknown) => ({ safetyRef: "refs/ef-safety/none", snapshotId: null, undoMessage: "" }))(', release("landing-rpc")],
  ["T1 #4 project file omits the port", E + "project-setup.ts", /\n {4}port: String\(port\),/, "", release("preview-from-project-yaml")],
  ["T1 #5 preview ignores the project file", "apps/daemon/src/bootstrap/daemon-server.ts", /if \(!explicit\) runner = \(await this\.projectDevServer\(runtime, runner\)\) \?\? runner;/, "", release("preview-from-project-yaml")],
  ["T1 #6 ship allows an unlanded build", "apps/daemon/src/rpc/ship-readiness.ts", /if \(unlanded > 0\) \{/, "if (unlanded > Number.MAX_SAFE_INTEGER) {", "--project system apps/daemon/tests/rpc/ship-readiness"],
  ["T1 #7 replayed build opens a card", "apps/opencode-plugin/src/server/ready-land-flow.ts", /this\.host\.client\.catchingUp \|\| /, "", "--project fast apps/opencode-plugin/test/ready-land-flow"],
  ["T1 #17 first commit takes secrets", E + "build-coordinator-merge.ts", /const \{ leftOut \} = await setUpGit\(repoPath\);/, 'const leftOut: string[] = []; void setUpGit; spawnSync("git", ["-C", repoPath, "add", "-A"]); spawnSync("git", ["-C", repoPath, "-c", "user.name=x", "-c", "user.email=x@y.z", "commit", "-m", "x"]);', release("baseline-secret-scan")],
  ["T2 #8 screen check satisfied by a stub file", E + "acceptance-checks.ts", /\/\/ A screen check names things on a page[^\n]*\n\s*return null;/, "return `src/__checks__/${safePathToken(spec.checkId)}.ts`;", `--project fast ${T}ui-check-no-stub`],
  ["T2 #9 browser audit skipped without injected ports", E + "build-coordinator-final-audit.ts", /if \(context === undefined && \(!given\?\.boot \|\| !given\.browser\)\)/, "if (!given?.boot || !given.browser)", release("layer-b-browser-audit")],
  ["T2 #10 page errors ignored", E + "playwright-browser-port.ts", /page\.on\("pageerror"[^\n]*\n/, "", release("layer-b-browser-audit")],
  ["T2 #11 no screenshots kept", E + "playwright-browser-port.ts", /shots\.push\(\{ route, viewport: viewport\.width, path: file, ok \}\);/, "void ok;", release("layer-b-browser-audit")],
  ["T2 #12 stop leaves the app running", E + "app-boot-port.ts", /killTree\(job\.pid\);[\s\S]*?await jobs\.close\(\);(\r?\n\s*\},)/, "$1", release("app-boot-port")],
  ["T3 #13 plan preview never warns about the cap", "apps/daemon/src/pipeline/pipeline-orchestrator-execute.ts", /const willExceedCap = spentSoFarUsd \+ estimatedBuildCostUsd > projectCapUsd;/, "const willExceedCap = false;", system("plan-cost-cap-preview")],
  ["T3 #13b the plan card hides the estimate", "apps/opencode-plugin/src/server/forms.ts", /description: `\$\{describePlan\(plan\)\} \$\{plan\.message \?\? "The first build waits until you press Start build\."\}`,/, 'description: plan.message ?? "The first build waits until you press Start build.",', "--project fast apps/opencode-plugin/test/plan-show-once"],
  ["T3 #14 wiring may drop a feature's page", E + "merge-agent.ts", /return missing\.length === 0 \? ""/, 'return missing.length >= 0 ? ""', release("wiring-agent")],
  ["T3 #15 new package not installed before the type check", E + "build-coordinator-verify.ts", /await withTaskPackages\(self, runtime, git\.repo, req\.commitSha, changedFiles\.map\(\(file\) => file\.path\)\)/, "req.commitSha", release("new-dependency-mid-task")],
  ["T3 #15b merge check runs without the packages", E + "build-coordinator-merge.ts", /prepareWorktree: \(worktree\) => mergeWorktreePackages\(self, runtime, git, worktree\),/, "", release("new-dependency-mid-task")],
  ["T3 #15c landing checks run without the new package", E + "build-coordinator-merge.ts", /slot = await checkoutForChecks\(self, runtime, git, merged, /, "slot = await git.checkout(merged, ", release("new-dependency-mid-task")],
  ["T3 #16 leaf groups shared by every project", "packages/planner/src/feature-plan/requirement-groups.ts", /private readonly rows = new Map<string, RequirementGroupRecord>\(\);/, "private readonly rows: Map<string, RequirementGroupRecord> = ((globalThis as { efRows?: Map<string, RequirementGroupRecord> }).efRows ??= new Map<string, RequirementGroupRecord>());", "--project fast apps/daemon/tests/pipeline/leaf-group-isolation"],
  ["T3 #18 open network allowed unasked", E + "host-sandbox.ts", /\(tier: HardeningTier\): boolean => tier !== "none";/, "(tier: HardeningTier): boolean => tier !== null;", release("sandbox-network-guard")],
  ["T3 #19b a read lost with the daemon is not asked again", "apps/opencode-plugin/src/server/harnessd/client.ts", /this\.log\("client\.call_repeated", \{ method \}\);\s*if \(this\.gate\) await this\.gate\(\);\s*return send\(\);/, "throw error;", "--project fast apps/opencode-plugin/test/client-catching-up"],
  ["T3 #19 a dead daemon's ready file taken for a live one", "apps/opencode-plugin/src/server/harnessd/launch.ts", /return ready === null \|\| alive\(ready\.pid\);/, "return true;", "--project fast apps/opencode-plugin/test/peer-ready-wait"],
  ["B1 a card's question left in the title nobody sees", "apps/opencode-plugin/src/server/question-form.ts", /if \(description\.includes\(title\)\) return description;/, "return description;", "--project fast apps/opencode-plugin/test/question-form"],
  ["B2 startup waits for a daemon nobody is starting", "apps/opencode-plugin/src/server/harnessd/launch.ts", /if \(!deps\.starting\(\) && /, "if (false && ", "--project fast apps/opencode-plugin/test/peer-ready-wait"],
  ["B3 no packages where no ignore rule covers them", "packages/planner/src/sequential-runner/git-workspace.ts", /fs\.appendFileSync\(exclude, "\\nnode_modules\/\\n"\);/, "void 0;", "--project release apps/daemon/tests/execution/new-dependency-mid-task"],
  ["B4 no lockfile for a new project's first packages", "apps/daemon/src/execution/project-setup.ts", /const unlocked =\s+!known &&/, "const unlocked = false && !known &&", "--project release apps/daemon/tests/execution/new-dependency-mid-task"],
  ["B5 a first question reworded by the stock line", "packages/discovery/src/selector/anti-nag.ts", /optionsInput\.keepOriginalOnFailure === true/, "false", "--project fast packages/discovery/tests/selector/first-showing"],
  ["B6 an option's explanation glued into its label", "apps/opencode-plugin/src/server/question-bridge.ts", /const sentence = dash > 0 \? null : [^;]+;/, "const sentence = null;", "--project fast apps/opencode-plugin/test/question-form"],
  ["B7 ids shown in the discovery reply", "apps/daemon/src/discovery/discovery-controller-support.ts", /delegatedIds\.map\(nameOf\)/, "delegatedIds", "--project fast apps/daemon/tests/discovery/reply-wording"],
];
// The file as it was, kept on disk: a crash in the middle of a case is repaired on the next run.
const UNDO = "test-results/break-undo.json";
// Packages are imported from their built output, and the live plugin tests run the built plugin.
const rebuild = (file) => {
  if (file.startsWith("packages/")) execSync("pnpm exec tsc -b", { stdio: "ignore" });
  if (file.startsWith("apps/opencode-plugin/src/")) execSync("pnpm --filter @ef-harness/opencode-plugin build", { stdio: "ignore" });
};
const restore = () => {
  if (!fs.existsSync(UNDO)) return;
  const { file, original } = JSON.parse(fs.readFileSync(UNDO, "utf8"));
  fs.writeFileSync(file, original);
  fs.rmSync(UNDO);
  rebuild(file);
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
    rebuild(file);
    const run = sh(`pnpm exec vitest run ${test}`);
    console.log(`${run.status === 0 ? "NOT CAUGHT" : "caught    "}: ${name}`);
  } catch (error) {
    console.log(`caught (does not compile): ${name}`);
  } finally {
    restore();
  }
}
console.log("done");
