// covers: AREA-BROWN — import, broken_test, and an isolated baseline
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { repoProfile, xray } from "@ef-harness/brownfield";
import type { CommandRunner } from "@ef-harness/planner";
import { afterAll, beforeAll, describe, inject, it } from "vitest";
import { inProcessDaemon, runGit, type GitShape, type TestDaemon } from "@ef-harness/test-kit";
import { RepoBaselineRunner } from "../../src/brownfield/repo-baseline-runner.js";

const spawnRunner: CommandRunner = {
  async run(request, cwd) {
    const started = Date.now();
    const [file, ...args] = request.argv;
    const result = spawnSync(file ?? "node", args, { cwd, encoding: "utf8", windowsHide: true });
    return {
      exitCode: result.status ?? 1,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      durationMs: Date.now() - started,
    };
  },
};

function profileFor(baselineCommit: string | null): repoProfile.RepoProfile {
  return {
    schema: repoProfile.REPO_PROFILE_SCHEMA,
    mode: "brownfield",
    baselineCommit,
    scannedAtMs: Date.now(),
    capabilities: { testRunner: true, database: false, migrations: false, envExample: false, baselineGreen: null },
    commands: { packageManager: "npm", typecheck: null, build: null, lint: null, test: "test" },
    observedSubsystems: [],
    observedNames: [],
  };
}

function copyGitTemplate(shape: GitShape, dest: string): void {
  const templates = inject("efhGitTemplates");
  if (!templates) throw new Error(`copyGitTemplate(${shape}) requires system git templates`);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(path.join(templates.root, shape), dest, { recursive: true });
}

function commitAll(repoRoot: string, message: string): string {
  runGit(repoRoot, ["add", "-A"]);
  runGit(repoRoot, ["commit", "-q", "-m", message]);
  return runGit(repoRoot, ["rev-parse", "HEAD"]);
}

function applyFastGitEnv(gitConfigFile: string): void {
  fs.writeFileSync(gitConfigFile, "");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_CONFIG_GLOBAL = gitConfigFile;
  process.env.GIT_CONFIG_COUNT = "4";
  process.env.GIT_CONFIG_KEY_0 = "gc.auto";
  process.env.GIT_CONFIG_VALUE_0 = "0";
  process.env.GIT_CONFIG_KEY_1 = "maintenance.auto";
  process.env.GIT_CONFIG_VALUE_1 = "false";
  process.env.GIT_CONFIG_KEY_2 = "core.fsync";
  process.env.GIT_CONFIG_VALUE_2 = "none";
  process.env.GIT_CONFIG_KEY_3 = "core.fscache";
  process.env.GIT_CONFIG_VALUE_3 = "true";
}

let profile = "";
let gitConfigDir = "";
let daemonReady: Promise<TestDaemon> | undefined;

let brokenRepoRoot = "";
let brokenHeadSha = "";
let copyParentBroken = "";
let importRepoRoot = "";

function prepareBrokenRepo(): void {
  copyGitTemplate("empty", brokenRepoRoot);
  // A one-line failing script avoids `node --test` booting the runner twice (current + baseline clone).
  fs.writeFileSync(
    path.join(brokenRepoRoot, "package.json"),
    `${JSON.stringify({ name: "broken-baseline-fixture", private: true, type: "module", scripts: { test: "node fail.mjs" } }, null, 2)}\n`,
  );
  fs.writeFileSync(path.join(brokenRepoRoot, "fail.mjs"), "process.exit(1);\n");
  fs.mkdirSync(path.join(brokenRepoRoot, "test"), { recursive: true });
  fs.writeFileSync(
    path.join(brokenRepoRoot, "test", "broken.test.js"),
    "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ignored', () => assert.equal(1, 2));\n",
  );
  brokenHeadSha = commitAll(brokenRepoRoot, "fast failing script");
}

beforeAll(async () => {
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-brownfield-system-"));
  gitConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-bf-gitconfig-"));
  applyFastGitEnv(path.join(gitConfigDir, "gitconfig"));

  brokenRepoRoot = path.join(profile, "ws", "broken");
  importRepoRoot = path.join(profile, "ws", "import");
  copyParentBroken = path.join(profile, "copy-parent", "broken");
  fs.mkdirSync(copyParentBroken, { recursive: true });

  daemonReady = inProcessDaemon({
    profileDir: profile,
    diffNote: "brownfield system core",
    probeOnStartup: false,
    simTask: false,
    simStepMs: 0,
    handshakeMs: 500,
  }).then(async (daemon) => {
    await daemon.hello();
    return daemon;
  });

  await Promise.all([
    Promise.resolve().then(() => prepareBrokenRepo()),
    Promise.resolve().then(() => copyGitTemplate("node-app", importRepoRoot)),
  ]);
}, 60_000);

afterAll(async () => {
  const kit = daemonReady ? await daemonReady.catch(() => undefined) : undefined;
  if (kit) {
    try {
      await kit.call("brownfield.cancel", {}, "bf-sys-teardown");
    } catch {
      // No active brownfield pass.
    }
    await kit.close();
  }
  if (profile) {
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    } catch {
      // Windows may still hold profile files briefly after closes.
    }
  }
  if (gitConfigDir) {
    try {
      fs.rmSync(gitConfigDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    } catch {
      // ignore
    }
  }
}, 60_000);

describe("brownfield system core", () => {
  it("baseline run records a pre-existing broken test as a broken_test finding", async ({ expect }) => {
    const runner = new RepoBaselineRunner({
      commands: spawnRunner,
      profile: profileFor(brokenHeadSha),
      copyParentDir: copyParentBroken,
    });
    const report = await runner.run(brokenRepoRoot);
    const testResult = report.results.find((item) => item.id === "test");
    expect(testResult).toMatchObject({ status: "fail", preExisting: true });
    const snapshot = xray.clusterAppAreas({
      commitSha: brokenHeadSha,
      files: [{ path: "test/broken.test.js", symbolCount: 1, pageRank: 0, isTest: true }],
      testHealth: {
        status: "broken",
        failingPaths: ["test/broken.test.js"],
        summary: "1 pre-existing failing test excluded from regression gate",
      },
    });
    expect(snapshot.areas.some((area) => area.anomalies.some((anomaly) => anomaly.kind === "broken_test"))).toBe(true);
  });

  it("imports an existing repo without reading it, and reads it when asked", async ({ expect }) => {
    const kit = await daemonReady!;
    const created = (await kit.call(
      "project.create",
      { workspaceDir: importRepoRoot, title: "Existing Node App" },
      "bf-sys-import-1",
    )) as { brownfield?: unknown; project?: { projectId?: string } };
    // Creating a project reads nothing of yours; the read is asked for (E6).
    expect(created.brownfield).toBeUndefined();
    expect(created.project?.projectId).toBeTruthy();
    const scanned = (await kit.call("workspace.scan", { path: importRepoRoot }, "bf-sys-scan-1")) as { scanned: boolean; fileCount?: number };
    expect(scanned.scanned).toBe(true);
    expect(scanned.fileCount).toBeGreaterThan(0);
  });
});