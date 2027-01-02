#!/usr/bin/env node
// Runs one shard of the Windows proof (.github/workflows/windows-proof.yml) and counts what really ran.
//
//   node scripts/ci/run-shard.mjs <shard> [i/n]
//   node scripts/ci/run-shard.mjs check          only: is every test file that needs Windows in a shard? (any system)
//
// Fails when a test fails, when nothing passed, when a listed file is missing or gave no result, or when a test file
// that behaves differently on Windows is in no shard. Results are written to test-results/windows/.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const SHARDS = {
  "sandbox-guard": [
    "packages/sandbox/tests/worktree-isolation/guard-by-default.system.test.ts",
    "packages/sandbox/tests/harness-run/build-chain.system.test.ts",
    "packages/sandbox/tests/worktree-isolation/guard-package-scripts.system.test.ts",
    "packages/sandbox/tests/worktree-isolation/guard-live.system.test.ts",
    "packages/sandbox/tests/tier-c-d-selector/tier-c-live.release.test.ts",
    "packages/sandbox/tests/tier-c-d-selector/command-runner.test.ts",
    "packages/sandbox/tests/tier-b-users/policy.test.ts",
    "packages/sandbox/tests/tier-b-users/provider.system.test.ts",
    "packages/sandbox/tests/tier-a-mxc/probe.system.test.ts",
    "packages/sandbox/tests/job-objects/assign-retry.system.test.ts",
    "packages/sandbox/tests/job-objects/windows-job-manager.system.test.ts",
    "packages/sandbox/tests/harness-run/engine.system.test.ts",
    "packages/sandbox/tests/harness-run/low-guard.system.test.ts",
    "packages/sandbox/tests/attempt-folder/checkout.system.test.ts",
    "packages/planner/tests/sequential-runner/dependency-live.system.test.ts",
    "packages/planner/tests/sequential-runner/install-env.system.test.ts",
    "apps/daemon/tests/quick/quick-change.system.test.ts",
    "apps/daemon/tests/project/isolation-contract.system.test.ts",
  ],
  "key-storage": [
    "packages/governor/tests/vault/dpapi-bridge-restart.test.ts",
    "packages/governor/tests/vault/dpapi-file-fallback.system.test.ts",
    "packages/governor/tests/vault/dpapi-file-fallback.release.test.ts",
    "packages/governor/tests/vault/vault.system.test.ts",
    "packages/governor/tests/vault/env-writer.system.test.ts",
    "packages/providers/tests/policy/api-keys-siwc-broker.system.test.ts",
    "apps/daemon/tests/connections/usage-and-keys.release.test.ts",
    "apps/daemon/tests/chat/no-key-error.test.ts",
    "apps/daemon/tests/portability/portability-rpc.system.test.ts",
    "packages/ipc/tests/transport/session-token-acl.system.test.ts",
    "packages/ipc/tests/transport/powershell-env.system.test.ts",
    "packages/ipc/tests/transport/pipe-stdin.system.test.ts",
    "packages/ipc/tests/transport/session-token-store.test.ts",
    "packages/ipc/tests/transport/named-pipe-acl.system.test.ts",
  ],
  launchers: [
    "packages/governor/tests/human-steps/batch-command.system.test.ts",
    "packages/planner/tests/phase0/start-script.system.test.ts",
    "apps/daemon/tests/execution/batch-paths.system.test.ts",
    "apps/daemon/tests/execution/required-tools.test.ts",
    "apps/daemon/tests/bootstrap/pipe-path-normalise.test.ts",
    "apps/daemon/tests/bootstrap/harnessd.release.test.ts",
    "apps/daemon/tests/bootstrap/hello-profile.system.test.ts",
    "apps/daemon/tests/bootstrap/single-writer.system.test.ts",
    "apps/daemon/tests/bootstrap/quick-stop.system.test.ts",
    "apps/opencode-plugin/test/profile-mismatch.system.test.ts",
    "apps/daemon/src/connections/__tests__/cli-connections-hub.test.ts",
    "apps/daemon/tests/connections/cli-on-path.test.ts",
    "apps/daemon/src/connections/__tests__/cli-turn-stand-in.system.test.ts",
    "apps/daemon/src/connections/__tests__/cli-coding-stand-in.system.test.ts",
    "apps/daemon/tests/execution/worker-resume.system.test.ts",
    "apps/daemon/tests/execution/antigravity-build.system.test.ts",
    "apps/daemon/tests/execution/copilot-probe.system.test.ts",
    "packages/runtime-adapters/tests/opencode/bundled-binary.test.ts",
    "packages/runtime-adapters/tests/opencode/runtime-adapter.system.test.ts",
    "packages/runtime-adapters/tests/core/os-supervision.system.test.ts",
    "packages/runtime-adapters/tests/core/os-job-listeners.system.test.ts",
    "packages/test-env/tests/services/binary-launcher.system.test.ts",
    "apps/opencode-plugin/test/progress-and-brain.test.ts",
    "apps/opencode-plugin/test/gui.system.test.ts",
    "scripts/bin/ef.test.mjs",
    "scripts/bin/ef-pipe-parity.test.mjs",
    "scripts/bin/ef-daemon-stale.system.test.mjs",
    "scripts/bin/ef-dev-runtime.system.test.mjs",
    "scripts/bin/ef-one-window.system.test.mjs",
  ],
  installer: [
    "scripts/packaging/installer-script.test.mjs",
    "scripts/packaging/release-tooling.test.mjs",
    "scripts/packaging/tools-staging.test.mjs",
    "scripts/packaging/fusion-bundle.test.mjs",
    "scripts/packaging/fusion-staging.release.test.mjs",
    "scripts/packaging/fusion-bundle-fork-tree.release.test.mjs",
    "scripts/packaging/phase7-release.test.mjs",
    "scripts/packaging/phase7-fork-tree.release.test.mjs",
  ],
  "windows-other": [
    "packages/db/tests/auxiliary-dbs/layout.test.ts",
    "packages/db/tests/auxiliary-dbs/global-broker.test.ts",
    "packages/db/tests/auxiliary-dbs/kill-integrity.system.test.ts",
    "packages/db/tests/state-db/project-state-db.system.test.ts",
    "packages/db/tests/cas/cas-blob-store.system.test.ts",
    "packages/git-engine/tests/runner/long-folder.system.test.ts",
    "packages/integrator/tests/coexistence-watcher/coexistence-watcher.system.test.ts",
    "packages/planner/tests/sequential-runner/dependency-population.test.ts",
    "packages/planner/tests/sequential-runner/dependency-pool.system.test.ts",
    "packages/planner/tests/phase0/nextjs-foundation.test.ts",
    "packages/governor/tests/telemetry/telemetry.test.ts",
    "packages/governor/tests/telemetry/live-win32.system.test.ts",
    "apps/daemon/tests/project/workspace-choice.system.test.ts",
    "apps/daemon/tests/ship/ship-rpc.system.test.ts",
    "apps/daemon/tests/execution/execution.release.test.ts",
    "apps/daemon/tests/execution/final-audit.release.test.ts",
    "apps/daemon/tests/execution/m4-worker-loop-adapters-pacing.release.test.ts",
    "apps/daemon/tests/execution/build-start.system.test.ts",
    "apps/daemon/tests/project/registered-folder-open.system.test.ts",
    "packages/intake/tests/seam/document-contract.system.test.ts",
    "packages/investigations/tests/sweeps/sweep-wire.system.test.ts",
    "packages/planner/tests/sequential-runner/git-workspace-cleanup.system.test.ts",
    "apps/daemon/tests/project/crash-integrity.system.test.ts",
    "apps/daemon/tests/durable/killed-at-random.system.test.ts",
    "packages/planner/tests/sequential-runner/journey.system.test.ts",
  ],
  "whole-path": ["apps/daemon/tests/bug-gate/whole-path.release.test.ts"],
  "whole-path-web": ["apps/daemon/tests/bug-gate/whole-path-web.release.test.ts"],
  "bad-model": ["apps/daemon/tests/bug-gate/bad-model.release.test.ts"],
  // Needs the desktop app and its CLI built first; its own job does that, so the system shards leave it out.
  "desktop-smoke": ["tests/system/fused-app.smoke.system.test.ts"],
  // Release files that failed on the owner's old PC and pass on Linux (docs/handoff/release-proof-report.md).
  "release-proof": [
    "tests/e2e/tests/m1-exit-gate.release.test.ts",
    "tests/e2e/tests/m2-exit-gate.release.test.ts",
    "tests/e2e/tests/m3-exit-gate.release.test.ts",
    "tests/e2e/tests/m5-exit-gate.release.test.ts",
    "packages/sim/tests/m0/m0.release.test.ts",
    "packages/integrator/tests/merge-queue/merge-queue.release.test.ts",
    "packages/integrator/tests/undo/undo-engine.release.test.ts",
    "tests/e2e/perf-scale/slo-16gb-laptop-ui.release.test.ts",
    "tests/e2e/perf-scale/slo-200mb-db-migration.release.test.ts",
    "tests/e2e/perf-scale/slo-50-workers-db.release.test.ts",
    "tests/e2e/perf-scale/slo-board-500-tasks.release.test.ts",
    "tests/e2e/packaging/packaging.release.test.mjs",
    // Their Windows-sandbox tests are marked it.runIf(win32), so only this machine runs them.
    "packages/planner/tests/phase0/controller.release.test.ts",
    "packages/planner/tests/phase0/gate0-verifier.release.test.ts",
    "packages/planner/tests/sequential-runner/barrel-rollback.release.test.ts",
  ],
  // Time budgets this runner misses (cold start, incremental export). They stay as they are and this group stays red while
  // missed, so that a red release-proof always means a fault.
  speed: [
    "tests/e2e/perf-scale/perf-scale-certification.release.test.ts",
    "tests/e2e/perf-scale/slo-300-entity-export.release.test.ts",
    "tests/e2e/perf-scale/slo-startup-ipc.release.test.ts",
    "apps/daemon/tests/bootstrap/slo-shipped-backend-start.release.test.ts",
  ],
  // These hold a time limit that they miss only while other test processes share the four cores, so here they run one
  // at a time, with the same limits. The two whole tiers leave them out (vitest.config.ts reads EF_LEFT_OUT).
  "one-at-a-time": [
    "apps/daemon/tests/canvas/architecture-snapshot-enrichment.test.ts",
    "packages/db/tests/migrations/durable-turns.test.ts",
    "packages/db/tests/migrations/v3.test.ts",
    "packages/db/tests/recovery/replay.test.ts",
    "packages/db/tests/secret-purge/swarm-events-purge.test.ts",
    "packages/db/tests/secret-purge/secret-purge.system.test.ts",
    "packages/db/tests/write-queue/stress.test.ts",
    "packages/intake/tests/converters/pdf.test.ts",
    "packages/integrator/tests/merge-queue/merge-queue.system.test.ts",
    "packages/ipc/tests/streams/pipe.test.ts",
    "packages/planner/tests/views-export/state-machine-and-topics.test.ts",
    "packages/ship-deploy/tests/wire/c71-wire.test.ts",
    "packages/spec-expansion/tests/contradictions/catalog-layer.test.ts",
    "packages/steering/tests/m3/durable-chain.test.ts",
    "packages/steering/tests/router/message-router.test.ts",
    "packages/test-env/tests/orchestrator/lifecycle.system.test.ts",
    "packages/test-kit/tests/daemon-boot.test.ts",
    "packages/planner/tests/system-arch/mermaid-quoting.test.ts",
    "apps/daemon/tests/execution/install-after-build.system.test.ts",
    "apps/renderer/tests/cockpit-board/grouping-and-filters.test.ts",
  ],
  // The whole tiers, not file lists.
  fast: null,
  system: null,
  release: null,
};

const TEST_NAME = /\.test\.(ts|tsx|mjs)$/;
const WINDOWS_BRANCH = /process\.platform\s*[!=]==?\s*["']win32["']/;
const SKIP_DIRS = new Set(["opencode", "node_modules", "dist", ".git", "test-results"]);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), out);
    } else if (TEST_NAME.test(entry.name)) out.push(path.relative(ROOT, path.join(dir, entry.name)).split(path.sep).join("/"));
  }
  return out;
}

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

const listed = new Set(Object.values(SHARDS).flatMap((files) => files ?? []));

/** What is wrong with the lists, on any system: a test file that needs Windows and is in no shard, or a listed file that is gone. */
export function shardProblems() {
  // scripts/test-kit holds node:test self-tests that vitest does not run (scripts/run-tests.mjs runs them).
  const unlisted = walk(ROOT).filter((file) => !listed.has(file) && !file.startsWith("scripts/test-kit/") && WINDOWS_BRANCH.test(fs.readFileSync(path.join(ROOT, file), "utf8")));
  const missing = [...listed].filter((file) => !fs.existsSync(path.join(ROOT, file)));
  return [
    ...(unlisted.length > 0 ? [`test files with Windows-only behaviour that are in no shard: ${unlisted.join(", ")}`] : []),
    ...(missing.length > 0 ? [`listed test files do not exist: ${missing.join(", ")}`] : []),
  ];
}

function main([name, part]) {
  if (name !== "check" && !(name in SHARDS)) fail(`unknown shard: ${name}`);
  const problems = shardProblems();
  if (problems.length > 0) fail(problems.join("; "));
  if (name === "check") {
    console.log(`every test file with Windows-only behaviour is in a shard (${listed.size} files listed)`);
    process.exit(0);
  }
  const files = SHARDS[name] ?? [];

  const label = part ? `${name}-${part.replace("/", "of")}` : name;
  const out = path.join(ROOT, "test-results", "windows");
  fs.mkdirSync(out, { recursive: true });
  const json = path.join(out, `${label}.json`);
  const require = createRequire(path.join(ROOT, "package.json"));
  const vitest = path.join(path.dirname(require.resolve("vitest/package.json")), "vitest.mjs");
  const args = [vitest, "run", "--reporter=default", "--reporter=json", "--reporter=junit", `--outputFile.json=${json}`, `--outputFile.junit=${path.join(out, `${label}.junit.xml`)}`];
  if (SHARDS[name] === null) args.push("--project", name);
  if (part) args.push(`--shard=${part}`);
  // The whole tiers leave out what has its own job: the desktop smoke test, the one-at-a-time files, and every release
  // test another group has (they are long).
  const leftOut = [...new Set([...SHARDS["desktop-smoke"], ...SHARDS["one-at-a-time"], ...[...listed].filter((file) => file.includes(".release.test."))])].join(",");
  const env = SHARDS[name] === null ? { ...process.env, EF_LEFT_OUT: leftOut } : name === "one-at-a-time" ? { ...process.env, EF_ONE_AT_A_TIME: "1" } : process.env;
  const run = spawnSync(process.execPath, [...args, ...files], { cwd: ROOT, env, stdio: "inherit" });
  if (!fs.existsSync(json)) fail(`vitest wrote no result (exit ${run.status ?? run.signal})`);

  const report = JSON.parse(fs.readFileSync(json, "utf8"));
  const relative = (file) => path.relative(ROOT, path.resolve(file)).split(path.sep).join("/");
  const total = { passed: 0, failed: 0, skipped: 0 };
  const skipped = [];
  const failed = [];
  const perFile = [];
  for (const result of report.testResults) {
    const file = relative(result.name);
    const counts = { passed: 0, failed: 0, skipped: 0 };
    for (const test of result.assertionResults) {
      const kind = test.status === "passed" ? "passed" : test.status === "failed" ? "failed" : "skipped";
      counts[kind] += 1;
      total[kind] += 1;
      if (kind === "skipped") skipped.push(`${file} > ${test.fullName}`);
      if (kind === "failed") failed.push(`${file} > ${test.fullName}`);
    }
    // A file that failed to load or whose hook failed has no failed test of its own.
    if (result.status === "failed" && counts.failed === 0) failed.push(`${file} > (the file itself) ${String(result.message).split("\n")[0]}`);
    perFile.push(`${file}: ${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped`);
  }
  const reported = new Set(report.testResults.map((result) => relative(result.name)));
  const silent = files.filter((file) => !reported.has(file));

  const head = `WINDOWS SHARD ${label}: ${total.passed} passed, ${total.failed} failed, ${total.skipped} skipped, ${report.testResults.length} files`;
  const text = [head, ...(files.length > 0 ? perFile : []), ...failed.map((t) => `FAILED ${t}`), ...skipped.map((t) => `SKIPPED ${t}`), ...silent.map((f) => `NO RESULT ${f}`)].join("\n");
  console.log(`\n${text}`);
  fs.writeFileSync(path.join(out, `${label}.summary.txt`), `${text}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${text}\n\`\`\`\n`);
  console.log(`::notice title=${label}::${head}`);

  if (silent.length > 0) fail(`listed files that gave no result: ${silent.join(", ")}`);
  if (total.passed === 0) fail(`${label}: nothing passed (${total.skipped} skipped)`);
  process.exit(run.status === 0 && failed.length === 0 ? 0 : 1);
}

// Imported by the fast test that runs the same check; only a command line runs a shard.
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
