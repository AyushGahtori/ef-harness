// covers: AREA-CONN — Antigravity codes whole tasks with a stand-in `agy` (the output of 1.5.25): write, reject, fix, land
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { ANTIGRAVITY_PLANNING_REFUSAL } from "../../src/connections/cli-antigravity-policy.js";
import { setConnectionRoutingRpc } from "../../src/connections/connections-hub-rpc.js";
import { writeConnectionRouting } from "../../src/connections/routing-settings.js";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";
import { seedMultiFeatureProject } from "./execution-test-helpers.js";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

// The first conversation turn writes a wrong answer; a turn with `--conversation` writes the right one.
const STAND_IN = `#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
if (argv[0] === '--version') { console.log('1.5.25'); process.exit(0); }
if (argv[0] === 'models' || argv[0] === 'usage') { fs.appendFileSync(process.env.AGY_LOG, JSON.stringify({ argv }) + '\\n'); process.exit(0); }
let stdin = '';
process.stdin.on('data', (c) => (stdin += c));
process.stdin.on('end', () => {
  const resumed = argv.includes('--conversation');
  const mcp = fs.existsSync('.agents/mcp_config.json') ? JSON.parse(fs.readFileSync('.agents/mcp_config.json', 'utf8')) : null;
  fs.appendFileSync(process.env.AGY_LOG, JSON.stringify({ argv, stdin, cwd: process.cwd(), mcp }) + '\\n');
  const out = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
  if (process.env.AGY_QUOTA) {
    console.log('error: RESOURCE_EXHAUSTED: quota exceeded');
    out({ event: 'result', result: { conversation_id: '', status: 'ERROR', response: '', error: 'RESOURCE_EXHAUSTED: quota exceeded' } });
    process.exitCode = 1;
    return;
  }
  const id = 'agy-conv-1';
  out({ event: 'init', conversation_id: id, init: { model: 'gemini-4-hydrogen-high', cwd: process.cwd(), permission_mode: 'request-review' } });
  fs.mkdirSync('src', { recursive: true });
  const prefix = resumed ? 'alpha' : 'wrong';
  fs.writeFileSync('src/alpha.ts', 'export function alpha(value: string): string {\\n  return \`' + prefix + ':\${value}\`;\\n}\\n');
  fs.writeFileSync('src/index.ts', 'import { alpha } from "./alpha.js";\\n\\nexport const app = alpha("a");\\n');
  // Seen live: the turn that fixed the work ended in SUCCESS with an empty response.
  const usage = { input_tokens: resumed ? 100 : 1000, output_tokens: 20, thinking_tokens: 0, cache_read_tokens: resumed ? 900 : 0 };
  out({ event: 'step_update', step_update: { conversation_id: id, step_index: resumed ? 3 : 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_file', tool_info: { name: 'write_file', parameters: { Path: 'src/alpha.ts' } } } });
  out({ event: 'step_update', step_update: { conversation_id: id, step_index: resumed ? 4 : 2, state: 'DONE', step_type: 'agent_response', text_delta: resumed ? '' : 'DONE', usage } });
  out({ event: 'result', result: { conversation_id: id, status: 'SUCCESS', response: resumed ? '' : 'DONE\\n', usage: resumed ? { input_tokens: 1100, output_tokens: 40, cache_read_tokens: 900 } : usage } });
});
`;

const cleanup: string[] = [];
const closers: (() => void)[] = [];
const savedPath = process.env.PATH;
afterEach(() => {
  process.env.PATH = savedPath;
  delete process.env.AGY_LOG;
  delete process.env.AGY_QUOTA;
  for (const close of closers.splice(0).reverse()) close();
  for (const dir of cleanup.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function project() {
  const profileDir = tempProfile("ef agy prof ");
  const workspaceDir = tempProfile("ef agy ws ");
  const bin = tempProfile("ef agy bin ");
  cleanup.push(profileDir, workspaceDir, bin);
  const script = path.join(bin, process.platform === "win32" ? "agy.cjs" : "agy");
  fs.writeFileSync(script, STAND_IN);
  if (process.platform === "win32") fs.writeFileSync(path.join(bin, "agy.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0agy.cjs" %*\r\n`);
  else fs.chmodSync(script, 0o755);
  process.env.PATH = `${bin}${path.delimiter}${savedPath ?? ""}`;
  const log = path.join(bin, "calls.log");
  process.env.AGY_LOG = log;

  const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
  const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
  closers.push(() => {
    manager.close();
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
  });
  const runtime = await manager.createProject({ workspaceDir, title: "Coding" });
  new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
  seedMultiFeatureProject(runtime.stateDb, [
    {
      featureId: "feat-alpha",
      taskId: "task-alpha",
      title: "Export alpha",
      writeScope: ["src/alpha.ts", "src/index.ts"],
      check: { checkId: "check-alpha", entryPoint: "src/alpha.ts", exportName: "alpha", input: "x", expected: '"alpha:x"' },
    },
  ]);
  runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
  const broker = opened.broker;
  broker.writer.run("INSERT INTO settings (key, value) VALUES (?, ?)", ["ef_antigravity_cli_opt_in", JSON.stringify({ enabled: true, optedIn: true })]);
  const gateway = createModelGateway({ projectId: runtime.projectId, connectionsCtx: { broker, profileDir, project: runtime.stateDb } as never });
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const toolCalls: string[] = [];
  const coordinator = new BuildCoordinator({
    projectRuntime: manager,
    modelGateway: gateway,
    pipelineOrchestrator: new PipelineOrchestrator({ projectRuntime: manager, modelGateway: gateway }),
    profileDir,
    getBroker: () => broker,
    getTelemetry: () => opened.telemetry,
    openCodeBinaryPath: "no-such-opencode-binary",
    localModelUrls: { ollama: "http://127.0.0.1:9/v1", lmstudio: "http://127.0.0.1:9/v1" },
    onEvents: (batch) => events.push(...batch),
    onToolCall: (call) => toolCalls.push(call.name),
  });
  const workers = () =>
    writeConnectionRouting(broker, { roleRoutes: { worker: { kind: "cli", id: "antigravity", model: "default", effort: "high" } } });
  const calls = () =>
    fs
      .readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { argv: string[]; stdin: string; cwd: string; mcp: { mcpServers: Record<string, unknown> } | null });
  const show = (file: string) => spawnSync("git", ["show", `harness/integration:${file}`], { cwd: runtime.workspaceDir, encoding: "utf8" });
  return { coordinator, runtime, broker, gateway, events, toolCalls, workers, calls, show, profileDir };
}

describe("Antigravity as the coding worker", () => {
  it("gets the whole task, fixes a rejection in the same conversation and lands", async () => {
    const { coordinator, runtime, workers, calls, show, events, toolCalls } = await project();
    workers();
    const result = await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 2 });
    expect(result, JSON.stringify(events.slice(-12))).toMatchObject({ status: "completed" });
    expect(show("src/alpha.ts").stdout).toContain("alpha:${value}");
    expect(show(".agents/mcp_config.json").status).not.toBe(0);

    const [first, second, ...more] = calls();
    expect(more).toEqual([]);
    expect(first!.argv).toEqual(expect.arrayContaining(["--mode", "accept-edits", "--model", "gemini-4-hydrogen-high"]));
    for (const flag of ["--dangerously-skip-permissions", "--continue", "--agent", "--conversation"]) expect(first!.argv).not.toContain(flag);
    expect(Object.keys(first!.mcp!.mcpServers)).toEqual(["ef-harness"]);
    expect(second!.argv[second!.argv.indexOf("--conversation") + 1]).toBe("agy-conv-1");
    expect(second!.cwd).toBe(first!.cwd);
    const said = (JSON.parse(second!.stdin) as { message: { content: string } }).message.content;
    expect(said).toContain("EF's checks rejected your work");
    expect(said).not.toContain("Write scope");
    expect(toolCalls).toContain("write_file");
  });

  it("stops at once on a spent quota and says why", async () => {
    process.env.AGY_QUOTA = "1";
    const { coordinator, runtime, workers, calls, events } = await project();
    workers();
    await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 2 });
    expect(calls()).toHaveLength(1);
    expect(events.find((event) => event.type === "build.paused")?.payload.message).toContain("EF stopped using Antigravity for this build");
  });

  it("is refused for planning, by the settings and by the gateway", async () => {
    const { broker, gateway, profileDir } = await project();
    const route = { kind: "cli" as const, id: "antigravity", model: "default", effort: "high" as const };
    const ctx = { broker, profileDir } as unknown as Parameters<typeof setConnectionRoutingRpc>[0];
    expect(() => setConnectionRoutingRpc(ctx, { activeBackend: route })).toThrow(ANTIGRAVITY_PLANNING_REFUSAL);
    expect(() => setConnectionRoutingRpc(ctx, { roleRoutes: { planner: route } })).toThrow(ANTIGRAVITY_PLANNING_REFUSAL);
    expect(() => setConnectionRoutingRpc(ctx, { roleRoutes: { worker: route } })).not.toThrow();

    writeConnectionRouting(broker, { activeBackend: route, roleRoutes: { worker: null } });
    await expect(
      gateway.completeRoleTurn("planner", { systemPrompt: "s", messages: [{ role: "user", content: "plan" }] } as Parameters<typeof gateway.completeRoleTurn>[1]),
    ).rejects.toThrow(ANTIGRAVITY_PLANNING_REFUSAL);
  });
});
