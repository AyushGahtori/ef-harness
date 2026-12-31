// covers: AREA-CONN — Antigravity does every job with a stand-in `agy` (the output of 1.5.25): planning turns, coding, merge, repair, packages
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { GitWorkspace } from "@ef-harness/planner";
import { clearAntigravityRefusal } from "../../src/connections/cli-antigravity-policy.js";
import { readAntigravityConversation, saveAntigravityConversation } from "../../src/execution/antigravity-build.js";
import { runAntigravityJob } from "../../src/execution/antigravity-job.js";
import { repairAuditFindings } from "../../src/execution/audit-repair.js";
import { composeWithMergeAgent, recordMergeAttempt } from "../../src/execution/merge-agent.js";
import { setConnectionRoutingRpc } from "../../src/connections/connections-hub-rpc.js";
import { writeConnectionRouting } from "../../src/connections/routing-settings.js";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import { scriptedArchitectModel, seedSettledDiscoveryDecisions } from "../pipeline/offline-pipeline-fixture.js";
import { releaseSpecExpansionZ3 } from "@ef-harness/spec-expansion";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { assertNothingOpenIn, tempProfile } from "../bootstrap/support.js";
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
  if (argv[argv.indexOf('--mode') + 1] === 'plan') return answer(resumed);
  const said = JSON.parse(stdin).message.content;
  const job = /Resolve a merge conflict/.test(said) ? 'merge' : /The finished app was checked/.test(said) ? 'repair' : /PACKAGE-JOB/.test(said) ? 'package' : 'task';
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
  // A saved conversation it no longer has, in words EF does not know.
  if (argv.includes('agy-lost')) {
    out({ event: 'result', result: { conversation_id: '', status: 'ERROR', response: '', error: 'trajectory could not be restored' } });
    process.exitCode = 1;
    return;
  }
  out({ event: 'init', conversation_id: id, init: { model: 'gemini-4-hydrogen-high', cwd: process.cwd(), permission_mode: 'request-review' } });
  fs.mkdirSync('src', { recursive: true });
  if (job !== 'task') return side(job, id, said, mcp);
  const prefix = resumed ? 'alpha' : 'wrong';
  fs.writeFileSync('src/alpha.ts', 'export function alpha(value: string): string {\\n  return \`' + prefix + ':\${value}\`;\\n}\\n');
  fs.writeFileSync('src/index.ts', 'import { alpha } from "./alpha.js";\\n\\nexport const app = alpha("a");\\n');
  // Seen live: the turn that fixed the work ended in SUCCESS with an empty response.
  const usage = { input_tokens: resumed ? 100 : 1000, output_tokens: 20, thinking_tokens: 0, cache_read_tokens: resumed ? 900 : 0 };
  out({ event: 'step_update', step_update: { conversation_id: id, step_index: resumed ? 3 : 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_file', tool_info: { name: 'write_file', parameters: { Path: 'src/alpha.ts' } } } });
  out({ event: 'step_update', step_update: { conversation_id: id, step_index: resumed ? 4 : 2, state: 'DONE', step_type: 'agent_response', text_delta: resumed ? '' : 'DONE', usage } });
  out({ event: 'result', result: { conversation_id: id, status: 'SUCCESS', response: resumed ? '' : 'DONE\\n', usage: resumed ? { input_tokens: 1100, output_tokens: 40, cache_read_tokens: 900 } : usage } });
});

/** One answer and no files: what planning and review get. */
function answer(resumed) {
  const schema = argv.includes('--json-schema') ? fs.readFileSync(argv[argv.indexOf('--json-schema') + 1], 'utf8') : null;
  const said = JSON.parse(stdin).message.content;
  const before = fs.existsSync(process.env.AGY_LOG) ? fs.readFileSync(process.env.AGY_LOG, 'utf8') : '';
  fs.appendFileSync(process.env.AGY_LOG, JSON.stringify({ argv, stdin, cwd: process.cwd(), mcp: fs.existsSync('.agents'), files: fs.readdirSync('.'), schema }) + '\\n');
  const out = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
  if (process.env.AGY_QUOTA) {
    out({ event: 'result', result: { conversation_id: '', status: 'ERROR', response: '', error: 'RESOURCE_EXHAUSTED: quota exceeded' } });
    process.exitCode = 1;
    return;
  }
  if (/SLOW/.test(said)) return void setTimeout(() => {}, 60000);
  let response = /BADJSON/.test(said) && !before.includes('BADJSON') ? 'Sure, here is the plan.' : '{"ok":true}';
  // The architect's question lists the requirements its design has to cover.
  if (process.env.AGY_ARCHITECTURE && said.includes('feature_map')) {
    const lines = said.split(/\\r?\\n/);
    const from = lines.findIndex((line) => /^requirements \\(\\d+\\):$/.test(line));
    const to = lines.indexOf('research:', from);
    const design = JSON.parse(process.env.AGY_ARCHITECTURE);
    design.feature_map[0].requirements = from < 0 ? [] : lines.slice(from + 1, to < 0 ? lines.length : to).flatMap((line) => (/^- (\\S+?):(?: |$)/.exec(line) || []).slice(1));
    response = JSON.stringify(design);
  }
  const usage = { input_tokens: resumed ? 50 : 500, output_tokens: 5, thinking_tokens: 0, cache_read_tokens: resumed ? 450 : 0 };
  out({ event: 'init', conversation_id: 'agy-plan-1', init: {} });
  out({ event: 'step_update', step_update: { conversation_id: 'agy-plan-1', step_index: resumed ? 3 : 1, state: 'DONE', step_type: 'agent_response', text_delta: response, usage } });
  out({ event: 'result', result: { conversation_id: 'agy-plan-1', status: 'SUCCESS', response, usage: { input_tokens: 999999, output_tokens: 999, cache_read_tokens: 999 } } });
}

/** A job outside the plan, on the folder it is started in. */
async function side(job, id, said, mcp) {
  const out = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
  const alpha = (more) => 'export function alpha(value: string): string {\\n  return "alpha:" + value;\\n}\\n' + more;
  if (job === 'merge') fs.writeFileSync('src/alpha.ts', alpha('export const beta = 1;\\nexport const gamma = 2;\\n'));
  if (job === 'repair') fs.writeFileSync('src/alpha.ts', alpha('// repaired\\n'));
  if (job === 'package') {
    const { Client } = await import(process.env.MCP_CLIENT);
    const { StreamableHTTPClientTransport } = await import(process.env.MCP_TRANSPORT);
    const server = mcp.mcpServers['ef-harness'];
    const client = new Client({ name: 'agy', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(server.serverUrl), { requestInit: { headers: server.headers } }));
    const call = async (name, args) => (await client.callTool({ name, arguments: args })).content[0].text;
    const answers = {
      tools: (await client.listTools()).tools.map((tool) => tool.name),
      granted: await call('harness.request_dependency', { pkg: 'lucide-react', reason: 'icons' }),
      lookalike: await call('harness.request_dependency', { pkg: 'expresss', reason: 'typo' }),
      assumption: await call('harness.record_assumption', { topic: 'toast length', assumption: 'three seconds', impact: 'low' }),
    };
    await client.close();
    fs.appendFileSync(process.env.AGY_LOG, JSON.stringify({ answers }) + '\\n');
  }
  out({ event: 'result', result: { conversation_id: id, status: 'SUCCESS', response: 'done', usage: { input_tokens: 10, output_tokens: 1 } } });
}
`;

const cleanup: string[] = [];
const closers: (() => void)[] = [];
const savedPath = process.env.PATH;
afterEach(() => {
  process.env.PATH = savedPath;
  delete process.env.AGY_LOG;
  delete process.env.AGY_QUOTA;
  delete process.env.AGY_ARCHITECTURE;
  clearAntigravityRefusal();
  for (const close of closers.splice(0).reverse()) close();
  const dirs = cleanup.splice(0);
  assertNothingOpenIn(...dirs);
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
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
    opened.readers.closeAll();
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
  broker.writer.run("INSERT INTO settings (key, value) VALUES (?, ?)", ["ef_antigravity_cli_opt_in", JSON.stringify({ enabled: true, optedIn: true, noticeVersion: 2 })]);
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
    // Stands for the package manager's lockfile step.
    lockfileRunner: async (_manager: string, stage: string) => {
      fs.writeFileSync(path.join(stage, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n\nimporters: {}\n");
    },
    openCodeBinaryPath: "no-such-opencode-binary",
    localModelUrls: { ollama: "http://127.0.0.1:9/v1", lmstudio: "http://127.0.0.1:9/v1" },
    onEvents: (batch) => events.push(...batch),
    onToolCall: (call) => toolCalls.push(call.name),
  });
  // Some tests call the merge and repair jobs directly; in a build, the run that calls them closes their sandboxes.
  closers.push(() => coordinator.disposeCheckSandboxes());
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

  it("keeps one folder and one conversation when the look at the start of the build missed agy", async () => {
    const { coordinator, runtime, workers, calls } = await project();
    workers();
    const probe = coordinator.probeRuntime.bind(coordinator);
    coordinator.probeRuntime = async (...args) => ({ ...(await probe(...args)), activeRuntime: "worker-loop", fallbackActive: true });
    const result = await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 2 });
    expect(result).toMatchObject({ status: "completed" });
    const [first, second] = calls();
    expect(second!.cwd).toBe(first!.cwd);
    expect(readAntigravityConversation(runtime, "task-alpha")).toBeNull();
  });

  // "agy-lost" answers with an error; any other unknown id is answered in a new conversation without a word.
  it.each(["agy-lost", "agy-before-restart"])("starts a new conversation with the whole task when %s cannot be continued", async (saved) => {
    const { coordinator, runtime, workers, calls, show, events } = await project();
    workers();
    saveAntigravityConversation(runtime, "task-alpha", { id: saved, model: "gemini-4-hydrogen-high" });
    const result = await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 2 });
    expect(result, JSON.stringify(events.slice(-12))).toMatchObject({ status: "completed" });
    expect(show("src/alpha.ts").stdout).toContain("alpha:${value}");
    const [lost, fresh] = calls();
    expect(lost!.argv[lost!.argv.indexOf("--conversation") + 1]).toBe(saved);
    expect(fresh!.argv).not.toContain("--conversation");
    expect(fresh!.stdin).toContain("Write scope");
    expect(fresh!.stdin).toContain("The work was interrupted before it was finished.");
    expect(events.map((event) => event.type).filter((type) => /task_failed|task_held|build\.paused/.test(type))).toEqual([]);
  });

  it("stops at once on a spent quota and says why", async () => {
    process.env.AGY_QUOTA = "1";
    const { coordinator, runtime, workers, calls, events } = await project();
    workers();
    await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 2 });
    expect(calls()).toHaveLength(1);
    expect(events.find((event) => event.type === "build.paused")?.payload.message).toContain("EF stopped using Antigravity for this build");
  });

  it("resolves a merge conflict and repairs a final finding as whole jobs, in the task's conversation", async () => {
    const { coordinator, runtime, workers, calls, events } = await project();
    workers();
    await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 2 });
    const repo = runtime.workspaceDir;
    const git = new GitWorkspace(repo, path.join(path.dirname(repo), `${path.basename(repo)}-slots`));
    cleanup.push(path.join(path.dirname(repo), `${path.basename(repo)}-slots`));
    const run = (...args: string[]) => {
      const done = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@local.invalid", ...args], { cwd: repo, encoding: "utf8" });
      expect(done.status, `${args.join(" ")} ${done.stderr}`).toBe(0);
      return done.stdout.trim();
    };
    /** A commit on `ref` that adds one export to the file both sides changed. */
    const side = (ref: string, from: string, line: string) => {
      const slot = path.join(git.repo, "..", `${path.basename(repo)}-${line.length}-${ref.length}`);
      cleanup.push(slot);
      run("worktree", "add", "-q", "--detach", slot, from);
      fs.appendFileSync(path.join(slot, "src", "alpha.ts"), `${line}\n`);
      run("-C", slot, "commit", "-qam", line);
      run("update-ref", ref, run("-C", slot, "rev-parse", "HEAD"));
      run("worktree", "remove", "--force", slot);
    };
    const base = run("rev-parse", "harness/integration");
    side("refs/heads/harness/f/feat-alpha", base, "export const beta = 1;");
    side("refs/heads/harness/integration", base, "export const gamma = 22222;");
    fs.writeFileSync(process.env.AGY_LOG!, "");
    // A finished task's conversation is dropped; a task cut short still has one.
    saveAntigravityConversation(runtime, "task-alpha", { id: "agy-conv-1", model: "gemini-4-hydrogen-high" });

    const composed = await composeWithMergeAgent(coordinator, runtime, git, { featureId: "feat-alpha", dependencyFeatureIds: [] });
    expect(composed, JSON.stringify(events.slice(-8))).toMatchObject({ ok: true });
    const [merge] = calls();
    expect(merge!.argv[merge!.argv.indexOf("--conversation") + 1]).toBe("agy-conv-1");
    expect(merge!.stdin).toContain("Conflicted files");
    expect(Object.keys(merge!.mcp!.mcpServers)).toEqual(["ef-harness"]);

    fs.writeFileSync(process.env.AGY_LOG!, "");
    run("update-ref", "refs/heads/harness/integration", run("rev-parse", "harness/f/feat-alpha"));
    coordinator.completionAudit = async () => ({ ran: false, runId: null });
    await repairAuditFindings(coordinator, runtime, git, {
      audit: { ran: true, runId: "r", blockingFindings: [{ id: "f1", severity: "high", filePath: "src/alpha.ts", detail: "alpha is not documented" }] },
      integrationCommits: {},
      projectKind: null,
      options: { repairRounds: 1 },
    });
    expect(calls()).toHaveLength(1);
    expect(run("show", "harness/integration:src/alpha.ts")).toContain("// repaired");
  });

  it("answers its package and note tools for the attempt that holds the lease", async () => {
    const { coordinator, runtime, workers, calls } = await project();
    workers();
    const repo = path.join(path.dirname(runtime.workspaceDir), `${path.basename(runtime.workspaceDir)}-pkg`);
    cleanup.push(repo);
    fs.mkdirSync(repo);
    const run = (...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@local.invalid", ...args], { cwd: repo });
    run("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(repo, "package.json"), '{"name":"app","dependencies":{}}\n');
    fs.writeFileSync(path.join(repo, ".gitignore"), "node_modules/\n");
    run("add", "-A");
    run("commit", "-qm", "start");
    runtime.stateDb.setMeta("package_install", "allowed");
    const git = new GitWorkspace(repo, `${repo}-slots`, {
      storeRoot: `${repo}-store`,
      capacity: () => 0,
      protect: async () => undefined,
      install: async (_manager, stage) => {
        fs.mkdirSync(path.join(stage, "node_modules", "lucide-react"), { recursive: true });
        fs.writeFileSync(path.join(stage, "node_modules", "lucide-react", "package.json"), '{"version":"1.2.3"}');
      },
    });
    cleanup.push(`${repo}-slots`, `${repo}-store`);
    const sdk = (file: string) => pathToFileURL(createRequire(path.resolve("packages/mcp-server/package.json")).resolve(`@modelcontextprotocol/sdk/client/${file}`)).href;
    process.env.MCP_CLIENT = sdk("index.js");
    process.env.MCP_TRANSPORT = sdk("streamableHttp.js");
    recordMergeAttempt(coordinator, runtime.stateDb, "task-alpha", "att-repair-pkg", repo, "HEAD");
    const done = await runAntigravityJob(coordinator, runtime, {
      git,
      taskId: "task-alpha",
      featureId: "feat-alpha",
      attemptId: "att-repair-pkg",
      worktreePath: repo,
      writeScope: ["src/a.ts"],
      baseCommit: "HEAD",
      title: "Add an icon",
      brief: "PACKAGE-JOB",
      connection: { kind: "openai_compatible", connectionId: "antigravity", baseUrl: "http://127.0.0.1:9", apiKey: "", model: "gemini-4-hydrogen-high" } as never,
    });
    expect(done).toEqual({ stop: null, blocked: null });
    const { answers } = calls().at(-1) as unknown as { answers: { tools: string[]; granted: string; lookalike: string; assumption: string } };
    expect(answers.tools).toEqual(expect.arrayContaining(["harness.request_dependency", "harness.record_assumption", "harness.ask_owner", "harness.flag_blocked"]));
    expect(JSON.parse(answers.granted)).toMatchObject({ ok: true, message: expect.stringContaining("lucide-react@1.2.3") });
    expect(JSON.parse(answers.lookalike)).toMatchObject({ ok: false, message: expect.stringContaining("express") });
    expect(JSON.parse(answers.assumption)).toMatchObject({ ok: true });
    expect(fs.readFileSync(path.join(repo, "package.json"), "utf8")).toContain("lucide-react");
  });
});

describe("Antigravity as the only connection", () => {
  const route = { kind: "cli" as const, id: "antigravity", model: "default", effort: "high" as const };

  it("plans an app from the settled decisions up to the plan preview", async () => {
    process.env.AGY_ARCHITECTURE = String(await scriptedArchitectModel().complete({ prompt: "" } as never));
    const { gateway, broker, calls, profileDir, coordinator } = await project();
    writeConnectionRouting(broker, { activeBackend: route });
    const workspaceDir = tempProfile("ef agy plan ");
    cleanup.push(workspaceDir);
    const fresh = await coordinator.opts.projectRuntime.createProject({ workspaceDir, title: "Standups" });
    const sessions: Array<{ close: () => Promise<void> }> = [];
    const orchestrator = new PipelineOrchestrator({
      projectRuntime: coordinator.opts.projectRuntime,
      modelGateway: gateway,
      allowDeterministicFallback: true,
      canvasSessionFor: (active) => {
        const session = openCanvasDaemonSession({ state: active.stateDb, profileDir });
        sessions.push(session);
        return session;
      },
      disableZ3Wasm: true,
      researchNetwork: "denied",
    });
    try {
      const planned = await orchestrator.run({ discoveryReadiness: seedSettledDiscoveryDecisions(fresh) });
      expect(planned.status).toBe("plan_preview");
      expect(orchestrator.readPlanSnapshot(fresh.stateDb).tasks.length).toBeGreaterThan(0);
      expect(calls().length).toBeGreaterThan(2);
      for (const call of calls()) expect(call.argv[call.argv.indexOf("--mode") + 1]).toBe("plan");
    } finally {
      for (const session of sessions) await session.close();
      await releaseSpecExpansionZ3();
    }
  });

  it("builds and lands with every role set to it", async () => {
    const { coordinator, runtime, broker, calls, show, events } = await project();
    writeConnectionRouting(broker, { activeBackend: route });
    const result = await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 2 });
    expect(result, JSON.stringify(events.slice(-12))).toMatchObject({ status: "completed" });
    expect(show("src/alpha.ts").stdout).toContain('alpha:${value}');
    const modes = calls().map((call) => call.argv[call.argv.indexOf("--mode") + 1]);
    expect(modes).toContain("accept-edits");
  });
});

describe("Antigravity answering planning and review", () => {
  const route = { kind: "cli" as const, id: "antigravity", model: "default", effort: "high" as const };
  const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };
  type Gateway = Awaited<ReturnType<typeof project>>["gateway"];
  const ask = (gateway: Gateway, texts: readonly string[], more: Record<string, unknown> = {}) =>
    gateway.completeRoleTurn("planner", {
      systemPrompt: "You plan.",
      messages: texts.map((text, i) => ({ role: i % 2 ? "assistant" : "user", text })),
      expectJson: true,
      responseSchema: schema,
      taskId: "plan-1",
      ...more,
    } as Parameters<Gateway["completeRoleTurn"]>[1]);

  async function chosen() {
    const made = await project();
    const ctx = { broker: made.broker, profileDir: made.profileDir } as unknown as Parameters<typeof setConnectionRoutingRpc>[0];
    setConnectionRoutingRpc(ctx, { activeBackend: route });
    return { ...made, ctx };
  }

  it("answers with a schema from an empty folder, then is sent only what is new, and counts one turn's tokens", async () => {
    const { gateway, calls } = await chosen();
    const first = await ask(gateway, ["plan the app"]);
    expect(first.parsed).toEqual({ ok: true });
    expect(first.usage).toMatchObject({ inputTokens: 500, outputTokens: 5 });
    const second = await ask(gateway, ["plan the app", '{"ok":true}', "now the tasks"]);
    expect(second.usage).toMatchObject({ inputTokens: 500, cacheReadInputTokens: 450 });
    const [one, two] = calls() as unknown as Array<{ argv: string[]; stdin: string; cwd: string; mcp: boolean; files: string[]; schema: string }>;
    expect(one!.argv).toEqual(expect.arrayContaining(["--mode", "plan", "--model", "gemini-4-hydrogen-high", "--json-schema"]));
    expect(JSON.parse(one!.schema)).toEqual(schema);
    expect(one!.files).toEqual([]);
    expect(one!.stdin).toContain("Answer from this message only");
    expect(two!.argv[two!.argv.indexOf("--conversation") + 1]).toBe("agy-plan-1");
    expect(two!.stdin).toContain("now the tasks");
    expect(two!.stdin).not.toContain("plan the app");
  });

  it("repairs an answer that is not JSON once, and stops when cancelled", async () => {
    const { gateway, calls } = await chosen();
    expect((await ask(gateway, ["BADJSON please"])).parsed).toEqual({ ok: true });
    expect(calls()).toHaveLength(2);
    const stop = new AbortController();
    const slow = ask(gateway, ["SLOW"], { signal: stop.signal, taskId: "plan-2" });
    await expect.poll(() => calls().length, { timeout: 10_000 }).toBe(3);
    stop.abort();
    await expect(slow).rejects.toThrow(/abort|cancel/i);
  });

  it("stops for planning at a spent quota and starts no further agy", async () => {
    const { gateway, calls } = await chosen();
    process.env.AGY_QUOTA = "1";
    await expect(ask(gateway, ["plan"])).rejects.toThrow("EF stopped using Antigravity because its usage limit is reached");
    await expect(ask(gateway, ["plan again"])).rejects.toThrow("EF stopped using Antigravity");
    expect(calls()).toHaveLength(1);
    clearAntigravityRefusal();
  });

  it("is off after accepting only the first notice", async () => {
    const { gateway, broker, calls } = await chosen();
    broker.writer.run("UPDATE settings SET value = ? WHERE key = ?", [JSON.stringify({ enabled: true, optedIn: true, noticeVersion: 1 }), "ef_antigravity_cli_opt_in"]);
    await expect(ask(gateway, ["plan"])).rejects.toThrow("read its warning");
    expect(() => calls()).toThrow();
  });
});
