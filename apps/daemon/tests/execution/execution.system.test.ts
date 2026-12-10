// covers: AREA-EXEC — one shared profile/repo: sandbox red→green build and steering stop (final audit → release)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { gitRepo } from "@ef-harness/test-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { createCheckSandbox, proveRedBeforeGreen, type AcceptanceCheckSpec } from "../../src/execution/acceptance-checks.js";
import { openEnforcingSelector } from "../../src/execution/host-sandbox.js";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { SteeringHandler } from "../../src/steering/steering-handler.js";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import { FAKE_OPENCODE_ACP, applyCheapGitEnv, seedProjectWithWaveTasks } from "./execution-test-helpers.js";

let profileDir: string;
let workspaceDir: string;
let gitConfigPath: string;
const cleanupDirs: string[] = [];

function trackTemp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

beforeAll(async () => {
  const gitRoot = trackTemp("ef-exec-system-git-");
  gitConfigPath = path.join(gitRoot, "gitconfig");
  fs.writeFileSync(gitConfigPath, "");
  applyCheapGitEnv(gitConfigPath);

  profileDir = trackTemp("ef-m1-exec-system-");
  workspaceDir = path.join(profileDir, "steering-ws");
  const template = gitRepo("one-commit");
  fs.cpSync(template.dir, workspaceDir, { recursive: true });
  const wsGit = spawnSync("git", ["branch", "harness/integration"], { cwd: workspaceDir, windowsHide: true });
  if (wsGit.status !== 0) {
    spawnSync("git", ["checkout", "-b", "harness/integration"], { cwd: workspaceDir, windowsHide: true });
  }

  const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "0.1.0-test");
  try {
    const runtimeMgr = new ProjectRuntimeManager({
      profileDir,
      appVersion: "0.1.0-test",
      broker: opened.broker,
    });
    const created = await runtimeMgr.createProject({ workspaceDir, title: "Execution system steering" });
    seedProjectWithWaveTasks(created.stateDb, [
      { taskId: "task-auth", featureId: "feat-auth", title: "Auth flow", state: "CODING" },
    ]);
    runtimeMgr.setPhase("building");
    new ApprovalGateStore(created.stateDb).approveStart({ explicitStartBuildClick: true });
    runtimeMgr.close();
  } finally {
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
  }
}, 30_000);

afterAll(() => {
  delete process.env.GIT_CONFIG_COUNT;
  for (let i = 0; i < 4; i += 1) {
    delete process.env[`GIT_CONFIG_KEY_${i}` as keyof NodeJS.ProcessEnv];
    delete process.env[`GIT_CONFIG_VALUE_${i}` as keyof NodeJS.ProcessEnv];
  }
  for (const dir of cleanupDirs.splice(0).reverse()) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    } catch {
      // Windows may still hold profile files briefly after closes.
    }
  }
});

describe.concurrent("execution core journeys", () => {
  it("proves red before green through the host sandbox in the shared worktree", async () => {
    const choice = await openEnforcingSelector();
    expect(choice.verdict).not.toHaveProperty("held");
    expect(choice.verdict.isolation).toBe("worktree");
    expect(choice.verdict.note).toContain("Not protected:");

    const wtRoot = trackTemp("ef-exec-build-wt-");
    const worktree = path.join(wtRoot, "agent worktree");
    const attemptTemp = path.join(wtRoot, "temp");
    fs.mkdirSync(worktree, { recursive: true });
    fs.mkdirSync(attemptTemp, { recursive: true });
    fs.mkdirSync(path.join(worktree, "src"), { recursive: true });
    const spec: AcceptanceCheckSpec = {
      checkId: "chk-add",
      checkVersion: 1,
      requirementId: "REQ-ADD",
      visibility: "visible",
      kind: "unit",
      surface: "api",
      entryPoint: "src/math.ts",
      exportName: "add",
      input: "[2,3]",
      expected: 5,
      assertion: "add(2,3) is 5",
    };

    const sandbox = createCheckSandbox({
      dataDir: worktree,
      projectId: "exec-system",
      isolation: choice.selector,
      tierProvider: choice.provider,
    });
    try {
      const red = await proveRedBeforeGreen({
        checks: [spec],
        runner: sandbox.runner,
        baseCheckoutPath: worktree,
        attemptId: "att-exec-sys",
      });
      expect(red.ok).toBe(true);
      expect(red.ok && red.stubs).toContain("src/math.ts");

      fs.writeFileSync(
        path.join(worktree, "src", "math.ts"),
        "export function add(a: number, b: number): number { return a + b; }\n",
        "utf8",
      );
      const green = await sandbox.runner.run({
        attemptId: "att-exec-sys-green",
        checkoutPath: worktree,
        spec,
      });
      expect(green.status).toBe("pass");
      expect(green.observed).toBe(5);
    } finally {
      sandbox.engine.close();
    }
  });

  it("stops the active build when steering receives stop", async () => {
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "0.1.0-test");
    try {
      const runtimeMgr = new ProjectRuntimeManager({
        profileDir,
        appVersion: "0.1.0-test",
        broker: opened.broker,
      });
      const rt = await runtimeMgr.openProject({ workspaceDir });
      const gateway = createModelGateway({ broker: opened.broker, telemetry: opened.telemetry });
      const orch = new PipelineOrchestrator({
        projectRuntime: runtimeMgr,
        modelGateway: gateway,
        canvasSessionFor: (r) => openCanvasDaemonSession({ state: r.stateDb, profileDir }),
      });
      const coord = new BuildCoordinator({
        projectRuntime: runtimeMgr,
        modelGateway: gateway,
        pipelineOrchestrator: orch,
        profileDir,
        getBroker: () => opened.broker,
        openCodeBinaryPath: FAKE_OPENCODE_ACP,
      });
      const steering = new SteeringHandler({
        projectRuntime: runtimeMgr,
        modelGateway: gateway,
        buildCoordinator: coord,
      });
      await steering.handleChatMessage(rt, "stop");
      expect(coord.isStopped).toBe(true);
      steering.close();
      runtimeMgr.close();
    } finally {
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  });
});