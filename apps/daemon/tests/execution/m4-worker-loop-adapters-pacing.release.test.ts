// covers: AREA-EXEC — release: native worker loop build through harness/integration
import crypto from "node:crypto";
import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { ThreePoolCapacityScheduler } from "@ef-harness/governor";
import type { ArchitectModelPort } from "@ef-harness/planner";
import { afterEach, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { saveConnectionKey } from "../../src/connections/usage-and-keys.js";
import { DaemonAllowancePacingBridge } from "../../src/execution/allowance-pacing-bridge.js";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import {
  FOREIGN_RUNTIME_KEYS,
  probeAllForeignRuntimes,
} from "../../src/execution/foreign-runtime-registry.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";
import { hostCommandSandboxChoice, TIER_D_DOUBLE_PROVIDER_TITLE } from "./tier-d-host-double.js";

const cleanupDirs: string[] = [];
const activeServers: http.Server[] = [];

function trackTempDir(prefix: string): string {
  const dir = tempProfile(prefix);
  cleanupDirs.push(dir);
  return dir;
}

function hashOf(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function assertWindowsVaultSvcRunning(): void {
  if (process.platform !== "win32") return;
  const status = execSync(
    "powershell -NoProfile -Command \"(Get-Service VaultSvc).Status\"",
    { encoding: "utf8" },
  ).trim();
  if (status !== "Running") {
    throw new Error("VaultSvc is stopped: owner runs `Start-Service VaultSvc` as admin");
  }
}

function runGit(cwd: string, args: readonly string[]): string {
  const res = spawnSync("git", [...args], { cwd, encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  }
  return res.stdout.trim();
}

function sseToolCallChunk(callId: string, name: string, args: Record<string, unknown>): string {
  const payload1 = {
    id: `chatcmpl-${callId}`,
    object: "chat.completion.chunk",
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: callId,
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  };
  const payload2 = {
    id: `chatcmpl-${callId}`,
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 120, completion_tokens: 45 },
  };
  return `data: ${JSON.stringify(payload1)}\n\ndata: ${JSON.stringify(payload2)}\n\ndata: [DONE]\n\n`;
}

async function startLoopbackOpenAiServer(options: {
  readonly expectedBearer: string;
  readonly onRequest?: (turn: number, authHeader: string | undefined) => void;
}): Promise<{ readonly baseUrl: string; readonly requests: string[] }> {
  const requests: string[] = [];
  let turn = 0;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      turn += 1;
      const body = Buffer.concat(chunks).toString("utf8");
      requests.push(body);
      options.onRequest?.(turn, req.headers.authorization);

      if (req.headers.authorization !== `Bearer ${options.expectedBearer}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "bad key" } }));
        return;
      }

      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        "x-ratelimit-limit-requests": "100",
        "x-ratelimit-remaining-requests": "95",
      });

      // The agent first looks something up and asks a question, in its own wording, then does the work.
      if (turn === 1) {
        res.end(sseToolCallChunk("call_search", "kb.search", { query: "how should the calculator add two numbers" }));
        return;
      }
      if (turn === 2) {
        res.end(sseToolCallChunk("call_ask", "harness.ask_owner", { question: "Should add accept strings?" }));
        return;
      }
      if (turn === 3) {
        res.end(
          sseToolCallChunk("call_write_1", "write_new_file", {
            path: "src/index.ts",
            content: "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
          }),
        );
        return;
      }

      res.end(sseToolCallChunk("call_submit_2", "harness.submit_candidate", {}));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  activeServers.push(server);
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("failed to bind loopback OpenAI server");
  }
  return { baseUrl: `http://127.0.0.1:${String(addr.port)}/v1`, requests };
}

function seedWaveTaskWithCheck(
  db: ReturnType<ProjectRuntimeManager["createProject"]> extends Promise<infer R> ? R["stateDb"] : never,
  input: {
    readonly taskId: string;
    readonly featureId: string;
    readonly title: string;
    readonly writeScope: readonly string[];
    readonly checkId: string;
    readonly entryPoint: string;
    readonly exportName: string;
    readonly checkInput: string;
    readonly checkExpected: string;
  },
): void {
  const csId = "cs-m4-seed";
  const revRow = db.writer.prepare("SELECT COALESCE(MAX(rev), 0) AS n FROM change_sets").get([]) as
    | { n?: unknown }
    | undefined;
  const rev = Number(revRow?.n ?? 0) + 1;
  db.writer
    .prepare(
      "INSERT OR IGNORE INTO change_sets(id, rev, origin, author, created_at, summary) VALUES (?, ?, 'planner', 'planner', 1000, 'seed m4')",
    )
    .run([csId, rev]);

  const featFields = JSON.stringify({ feature: input.featureId, surface: "api" });
  db.writer
    .prepare(
      `INSERT OR IGNORE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES (?, 'feature', 1, ?, ?, '', ?, 'active', ?, ?, ?)`,
    )
    .run([input.featureId, hashOf(featFields), `Feature ${input.featureId}`, featFields, csId, rev, rev]);

  const reqId = `req-${input.taskId}`;
  const reqFields = JSON.stringify({ feature: input.featureId, text: input.title });
  db.writer
    .prepare(
      `INSERT OR IGNORE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES (?, 'spec_item', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    )
    .run([reqId, hashOf(reqFields), input.title, input.title, reqFields, csId, rev, rev]);

  const taskFields = JSON.stringify({
    feature: input.featureId,
    write_scope: [...input.writeScope],
    level: "L1",
    band: "wave1",
  });
  db.writer
    .prepare(
      `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES (?, 'task', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    )
    .run([input.taskId, hashOf(taskFields), input.title, input.title, taskFields, csId, rev, rev]);

  db.writer
    .prepare(
      `INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev)
       VALUES (?, 'implements', ?, ?, ?)`,
    )
    .run([input.taskId, reqId, csId, rev]);

  db.writer
    .prepare(
      `INSERT OR REPLACE INTO task_runtime(task, feature, state, level, holder_attempt, epoch, submission_pending, updated_rev)
       VALUES (?, ?, 'READY', 'L1', NULL, 1, 0, ?)`,
    )
    .run([input.taskId, input.featureId, rev]);

  const chkFields = JSON.stringify({
    visibility: "visible",
    kind: "unit",
    entry_point: input.entryPoint,
    export: input.exportName,
    input: input.checkInput,
    expected: input.checkExpected,
    assertion: `${input.checkId} observes ${input.checkExpected}`,
    feature: input.featureId,
    verifies: [reqId],
    belongs_to: [input.featureId],
  });
  db.writer
    .prepare(
      `INSERT OR IGNORE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES (?, 'check', 1, ?, ?, '', ?, 'active', ?, ?, ?)`,
    )
    .run([input.checkId, hashOf(chkFields), `Check ${input.checkId}`, chkFields, csId, rev, rev]);

  db.writer
    .prepare(
      `INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev)
       VALUES (?, 'verifies', ?, ?, ?)`,
    )
    .run([input.checkId, reqId, csId, rev]);
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const server = activeServers.pop();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // Ignore transient Windows file lock.
      }
    }
  }
});

describe("M4: NativeWorkerLoop, foreign runtime registry, and AllowancePacingController", () => {
  it("runs NativeWorkerLoop in worker-loop mode, edits worktree, passes red-before-green + verifier, and lands on harness/integration", async () => {
    assertWindowsVaultSvcRunning();
    const profileDir = trackTempDir("ef-m4-worker-loop-");
    const workspaceDir = trackTempDir("ef-m4-ws-");
    fs.writeFileSync(path.join(workspaceDir, "README.md"), "# M4 Test Repo\n", "utf8");
    runGit(workspaceDir, ["init", "-b", "main"]);
    runGit(workspaceDir, ["config", "user.email", "m4@example.test"]);
    runGit(workspaceDir, ["config", "user.name", "M4 Tester"]);
    runGit(workspaceDir, ["config", "core.autocrlf", "false"]);
    runGit(workspaceDir, ["add", "README.md"]);
    runGit(workspaceDir, ["commit", "-m", "initial"]);

    const vaultKey = "sk-m4-test-real-vault-key-1234567890";
    let observedAuth: string | undefined;
    const llmServer = await startLoopbackOpenAiServer({
      expectedBearer: vaultKey,
      onRequest: (_turn, auth) => {
        observedAuth = auth;
      },
    });

    const opened = openHarnessDatabases(
      globalDatabasePath(profileDir),
      stateDatabasePath(profileDir),
      "0.1.0-test",
    );
    try {
      const runtimeMgr = new ProjectRuntimeManager({
        profileDir,
        appVersion: "0.1.0-test",
        broker: opened.broker,
      });
      const created = await runtimeMgr.createProject({ workspaceDir, title: "M4 Native Worker" });

      const savedKey = await saveConnectionKey(
        { broker: opened.broker, project: created.stateDb, profileDir },
        { projectId: created.projectId, label: "m4-openai", rawKey: vaultKey, provider: "openai" },
      );
      expect(savedKey).toMatchObject({ outcome: "saved", provider: "openai" });

      seedWaveTaskWithCheck(created.stateDb, {
        taskId: "task-calc",
        featureId: "feat-calc",
        title: "Implement add(a, b) in src/index.ts",
        writeScope: ["src/index.ts"],
        checkId: "chk-calc-add",
        entryPoint: "src/index.ts",
        exportName: "add",
        checkInput: "[2, 3]",
        checkExpected: "5",
      });
      new ApprovalGateStore(created.stateDb).approveStart({ explicitStartBuildClick: true });


      const gateway = createModelGateway({
        getBroker: () => opened.broker,
        getProject: () => created.stateDb,
        getTelemetry: () => opened.telemetry,
        profileDir,
      });
      const noopArchitect: ArchitectModelPort = {
        async complete() {
          return { text: "{}" };
        },
      };
      const orchestrator = new PipelineOrchestrator({
        modelGateway: gateway,
        architectModel: noopArchitect,
        profileDir,
      });
      const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
      const coordinator = new BuildCoordinator({
        projectRuntime: runtimeMgr,
        modelGateway: gateway,
        pipelineOrchestrator: orchestrator,
        profileDir,
        getBroker: () => opened.broker,
        openCodeBinaryPath: "nonexistent-opencode-binary-m4",
        relayUpstreamBaseUrl: llmServer.baseUrl,
        onEvents: (evts) => events.push(...evts),
      });

      // What `/build L1=gpt-4o-mini:low` saves: this task is level L1.
      opened.broker.setSetting("build_crew", JSON.stringify({ levels: { L1: { model: "gpt-4o-mini", effort: "low" } } }));
      coordinator.sandboxChoice = hostCommandSandboxChoice();
      const result = await coordinator.startBuild(created);
      expect(result.runtimeMode).toBe("worker-loop");
      expect(result.fallbackActive).toBe(true);
      expect(result, JSON.stringify({ result, events: events.slice(-12) })).toMatchObject({ status: "completed" });
      expect(result.acceptedTaskIds).toContain("task-calc");
      const red = events.find((event) => event.type === "build.task_red_before_green");
      expect(red?.payload.checks).toEqual(
        expect.arrayContaining([expect.objectContaining({ checkId: "chk-calc-add", failure: "stub_marker" })]),
      );
      const verified = events.find((event) => event.type === "build.task_verified");
      expect(verified?.payload).toMatchObject({ taskId: "task-calc", accepted: true });
      const executed = events.filter(
        (event) => event.type === "build.check_executed" && event.payload.checkId === "chk-calc-add" && event.payload.status === "pass",
      );
      expect(executed.length).toBeGreaterThan(0);
      const receipt = executed[0]?.payload;
      expect(receipt).toMatchObject({
        tier: "D",
        unsandboxedOptIn: false,
        provider: TIER_D_DOUBLE_PROVIDER_TITLE,
      });
      expect(observedAuth).toBe(`Bearer ${vaultKey}`);
      expect(llmServer.requests.length).toBeGreaterThanOrEqual(4);
      expect(JSON.parse(llmServer.requests[0] ?? "{}")).toMatchObject({ model: "gpt-4o-mini" });
      // The model was offered tools it can actually fill in, and got real answers back.
      const offered = JSON.parse(llmServer.requests[0] ?? "{}") as {
        tools?: Array<{ function: { name: string; parameters: { properties?: Record<string, unknown> } } }>;
      };
      const ask = offered.tools?.find((tool) => tool.function.name.includes("ask_owner"));
      expect(ask?.function.parameters.properties).toHaveProperty("question");
      // The search result itself is in the next request, not just "3 records".
      expect(llmServer.requests[1]).toContain('\\"id\\":\\"');
      expect(llmServer.requests[1]).toContain("<data>");
      // The owner does not answer mid-attempt; the worker is told where to put an unanswered question (commit e2cecb17).
      expect(llmServer.requests[2]).toContain(
        "Question saved for the owner (they do not answer mid-attempt). Review any related authoritative records below first. For an unstated low/medium detail, call harness.record_assumption. For a high-impact unknown (auth, billing, security, data deletion), call harness.flag_blocked instead of guessing.",
      );
      const questions = created.stateDb.writer.all("SELECT subject FROM inbox_items WHERE kind = 'question'", []);
      expect(questions).toEqual([{ subject: "Should add accept strings?" }]);

      // Prove NativeWorkerLoop persisted turn_log and attempt_checkpoints in state.db.
      const turnCount = created.stateDb.writer
        .get("SELECT COUNT(*) AS c FROM turn_log") as { c?: number } | undefined;
      expect(Number(turnCount?.c ?? 0)).toBeGreaterThanOrEqual(1);
      const cpCount = created.stateDb.writer
        .get("SELECT COUNT(*) AS c FROM attempt_checkpoints") as { c?: number } | undefined;
      expect(Number(cpCount?.c ?? 0)).toBeGreaterThanOrEqual(1);

      // Prove src/index.ts landed on harness/integration.
      const landedContent = runGit(created.workspaceDir, ["show", "harness/integration:src/index.ts"]);
      expect(landedContent).toContain("export function add(a: number, b: number)");

      runtimeMgr.close();
    } finally {
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  });

  it("registers all 6 foreign runtime adapters with gemini off by default and probes honestly", async () => {
    const profileDir = trackTempDir("ef-m4-probe-");
    const opened = openHarnessDatabases(
      globalDatabasePath(profileDir),
      stateDatabasePath(profileDir),
      "0.1.0-test",
    );
    try {
      const entries = await probeAllForeignRuntimes({
        broker: opened.broker,
        openCodeBinaryPath: "nonexistent-opencode-binary-m4",
        openCodeConnection: {
          connectionId: "conn-none",
          provider: "openai",
          model: "gpt-4o",
          baseUrl: "http://127.0.0.1:18080/v1",
          paid: false,
        },
        openCodeJobs: {
          attach: () => ({ ok: false, mode: "degraded", reason: "test" }),
          killProcessTree: () => undefined,
          degradedReason: () => null,
        } as never,
      });

      expect(Object.keys(entries).sort()).toEqual([...FOREIGN_RUNTIME_KEYS].sort());
      expect(entries.opencode.installed).toBe(false);
      expect(entries.opencode.status).toBe("missing");
      expect(entries.gemini.enabled).toBe(false);
      expect(entries.gemini.optedIn).toBe(false);
      expect(entries.gemini.status).toBe("disabled");
      expect(entries.gemini.gateReason).toBe("opt_in_required");
      expect(entries.gemini.compliant).toBe(false);

      // Opt-in enables probing of gemini-cli.
      const optedInEntries = await probeAllForeignRuntimes({
        broker: opened.broker,
        openCodeBinaryPath: "nonexistent-opencode-binary-m4",
        openCodeConnection: {
          connectionId: "conn-none",
          provider: "openai",
          model: "gpt-4o",
          baseUrl: "http://127.0.0.1:18080/v1",
          paid: false,
        },
        openCodeJobs: {
          attach: () => ({ ok: false, mode: "degraded", reason: "test" }),
          killProcessTree: () => undefined,
          degradedReason: () => null,
        } as never,
        geminiOptIn: true,
      });
      expect(optedInEntries.gemini.enabled).toBe(true);
      expect(optedInEntries.gemini.optedIn).toBe(true);
      expect(optedInEntries.gemini.gateReason).not.toBe("opt_in_required");
    } finally {
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  });

  it("throttles and gates ThreePoolCapacityScheduler admissions when AllowancePacingController sees exhausted usage/429 headers", async () => {
    const nowMs = 1_700_000_000_000;
    const bridge = new DaemonAllowancePacingBridge("proj-pacing", () => null, () => nowMs);
    const governor = await ThreePoolCapacityScheduler.create({
      totalRamGb: 16,
      dagDisjointWidth: 4,
    });

    // Initially healthy: admission is granted and thinkingCap > 0.
    const initial = await bridge.gateSchedulerAdmission({
      governor,
      connectionId: "conn-openai",
      provider: "openai",
      modelId: "gpt-4o",
      taskId: "task-1",
    });
    expect(initial.allowed).toBe(true);
    expect(governor.thinkingCap()).toBeGreaterThan(0);

    // Feed real exhausted rate-limit headers + 429 response.
    await bridge.observeProviderResponse({
      connectionId: "conn-openai",
      provider: "openai",
      modelId: "gpt-4o",
      status: 429,
      headers: {
        "retry-after": "30",
        "x-ratelimit-limit-requests": "100",
        "x-ratelimit-remaining-requests": "0",
      },
    });

    const throttled = await bridge.gateSchedulerAdmission({
      governor,
      connectionId: "conn-openai",
      provider: "openai",
      modelId: "gpt-4o",
      taskId: "task-2",
    });
    expect(throttled.allowed).toBe(false);
    expect(governor.thinkingCap()).toBe(0);
  });
});
