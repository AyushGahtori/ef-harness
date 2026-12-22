// covers: launch blocker B6 — the project spending cap stops coding too and says so
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { GitWorkspace } from "@ef-harness/planner";
import { afterEach, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { insertUsageReceipts, readUsageReceiptRows } from "../../src/connections/usage-and-keys.js";
import { BuildCoordinator, type BuildTaskExecutor } from "../../src/execution/build-coordinator.js";
import { runNativeWorkerLoopAttempt } from "../../src/execution/native-worker-driver.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";
import { seedMultiFeatureProject } from "./execution-test-helpers.js";

const cleanup: string[] = [];
const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0).reverse()) close();
  for (const dir of cleanup.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows can hold a worktree open for a moment.
    }
  }
});

describe("the project spending cap while coding", () => {
  it("starts no coding once the recorded spend reaches the cap, and says so", async () => {
    const profileDir = tempProfile("ef-cap-prof-");
    const workspaceDir = tempProfile("ef-cap-ws-");
    cleanup.push(profileDir, workspaceDir);
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
    const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
    closers.push(() => {
      manager.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    });
    const runtime = await manager.createProject({ workspaceDir, title: "Cap" });
    new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
    const git = (...args: string[]) =>
      spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@local", ...args], { cwd: workspaceDir, windowsHide: true });
    if (!fs.existsSync(`${workspaceDir}/.git`)) git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "base");
    seedMultiFeatureProject(runtime.stateDb, [
      {
        featureId: "feat-alpha",
        taskId: "task-alpha",
        title: "Add alpha",
        writeScope: ["src/alpha.ts"],
        check: { checkId: "check-alpha", entryPoint: "src/alpha.ts", exportName: "alpha", input: "x", expected: "alpha:x" },
      },
    ]);
    runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
    insertUsageReceipts(runtime.telemetryDb, [
      {
        timestamp: Date.now(), project: runtime.projectId, feature: "planning", taskId: "planning", role: "planner",
        connection: "anthropic", model: "claude-sonnet-5-6", phase: "paperwork", currency: "micro_usd", inputTokens: 1,
        cachedTokens: 0, outputTokens: 1, reasoningTokens: 0, costMicroUsd: 10_000_000, windowDeltaPpm: 0,
        premiumRequests: 0, tokPerSec: 0, gpuMs: 0, pricingSource: "estimated", priceTableVersion: "test",
        provider: "anthropic", kModel: "claude-sonnet-5-6", windowKind: "5h", allowanceUsedPpm: 0, resetAt: 0,
      },
    ]);
    let coded = 0;
    const taskExecutor: BuildTaskExecutor = async () => {
      coded += 1;
    };
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const gateway = createModelGateway({ projectId: runtime.projectId });
    const coordinator = new BuildCoordinator({
      projectRuntime: manager,
      modelGateway: gateway,
      pipelineOrchestrator: new PipelineOrchestrator({ projectRuntime: manager, modelGateway: gateway }),
      profileDir,
      getBroker: () => opened.broker,
      openCodeBinaryPath: "no-such-opencode-binary",
      onEvents: (batch) => events.push(...batch),
    });

    expect(coordinator.checkProjectSpendCap(runtime)).toEqual({ allowed: false, spentMicroUsd: 10_000_000, capMicroUsd: 10_000_000 });
    const result = await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 0, taskExecutor });
    expect(result.status, JSON.stringify(events.slice(-8))).toBe("paused");
    expect(result.message).toContain("spending cap reached ($10.00 of $10.00 used)");
    expect(coded).toBe(0);
  });

  it("records a coding call at its model price and makes no call once the cap is reached", async () => {
    const profileDir = tempProfile("ef-cap-prof-");
    const workspaceDir = tempProfile("ef-cap-ws-");
    cleanup.push(profileDir, workspaceDir);
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
    const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
    closers.push(() => {
      manager.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    });
    const runtime = await manager.createProject({ workspaceDir, title: "Cap" });
    const git = (...args: string[]) =>
      spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@local", ...args], { cwd: workspaceDir, encoding: "utf8", windowsHide: true });
    if (!fs.existsSync(`${workspaceDir}/.git`)) git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "base");
    seedMultiFeatureProject(runtime.stateDb, [
      {
        featureId: "feat-alpha",
        taskId: "task-alpha",
        title: "Add alpha",
        writeScope: ["src/alpha.ts"],
        check: { checkId: "check-alpha", entryPoint: "src/alpha.ts", exportName: "alpha", input: "x", expected: "alpha:x" },
      },
    ]);
    const frames = [
      { type: "message_start", message: { usage: { input_tokens: 1000, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "read_file", input: {} } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ path: "src/alpha.ts" }) } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 100 } },
      { type: "message_stop" },
    ];
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response(frames.map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }) as typeof fetch;

    runtime.stateDb.writer
      .prepare(
        "INSERT INTO attempts(id, task, n, epoch, brief_version, runtime, model, connection, worktree_slot, base_commit, state, started_at) VALUES (?, ?, 1, 1, 1, ?, ?, ?, ?, ?, ?, 0)",
      )
      .run(["attempt-cap-1", "task-alpha", "native", "default", "vault", workspaceDir, "base", "running"]);

    const attempt = await runNativeWorkerLoopAttempt({
      stateDb: runtime.stateDb,
      telemetryDb: runtime.telemetryDb,
      git: new GitWorkspace({ repoDir: workspaceDir }),
      sandboxEngine: {} as never,
      worktreePath: workspaceDir,
      taskId: "task-alpha",
      featureId: "feat-alpha",
      attemptId: "attempt-cap-1",
      attemptNumber: 1,
      epoch: 1,
      baseCommitSha: git("rev-parse", "HEAD").stdout.trim(),
      title: "Add alpha",
      brief: "Add alpha",
      writeScope: ["src/alpha.ts"],
      requirements: [],
      level: "junior",
      provider: "anthropic",
      // A retired id saved earlier: the call goes to, and is priced as, its replacement.
      model: "claude-sonnet-4-20250514",
      baseUrl: "http://127.0.0.1:9",
      apiKey: "k",
      fetchImpl,
      spendAllowed: () => calls === 0,
    });

    expect(calls).toBe(1);
    expect(attempt.outcome).toBe("budget_exhausted");
    // 1000 input at $2 and 100 output at $10 per million.
    expect(readUsageReceiptRows(runtime.telemetryDb, { project: runtime.projectId })).toMatchObject([
      { model: "claude-sonnet-5-6", phase: "coding", costMicroUsd: 3_000 },
    ]);
  });
});
