// covers: launch blockers B5, B10, S5, S12 and the daily cap over project spend — fake models only, no network
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { writeConnectionRouting } from "../../src/connections/routing-settings.js";
import { insertUsageReceipts } from "../../src/connections/usage-and-keys.js";
import { BuildCoordinator, type BuildCoordinatorOptions } from "../../src/execution/build-coordinator.js";
import { resolveCodingConnection } from "../../src/execution/coding-connection.js";
import { codingStop } from "../../src/execution/coding-failures.js";
import { leaveOutList, leaveOutTask, retryTask, waitingState } from "../../src/execution/held-tasks.js";
import { noModelReason } from "../../src/execution/model-ready.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";
import { seedMultiFeatureProject } from "./execution-test-helpers.js";

// Every build here is a real one (git worktrees, sandboxed checks, final audit).
vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

const cleanup: string[] = [];
const closers: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  for (const dir of cleanup.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows can hold a worktree open for a moment.
    }
  }
});

interface Call {
  readonly path: string;
  readonly body: string;
}
type Answer = { status: number; body: string; headers?: Record<string, string> } | "drop" | "silent";

/** A provider that answers each coding call with the next thing `answer` says. */
async function fakeProvider(answer: (call: Call, n: number) => Answer): Promise<{ url: string; calls: Call[] }> {
  const calls: Call[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += String(chunk)));
    req.on("end", () => {
      if (req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "tiny-coder" }] }));
        return;
      }
      const call = { path: req.url ?? "", body };
      calls.push(call);
      const said = answer(call, calls.length);
      if (said === "silent") return; // never answers
      if (said === "drop") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(": started\n\n", () => res.destroy());
        return;
      }
      res.writeHead(said.status, { "content-type": said.status === 200 ? "text/event-stream" : "application/json", ...said.headers });
      res.end(said.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/v1`, calls };
}

const chat = (delta: unknown, finish: string): Answer => ({
  status: 200,
  body: `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`,
});
const tools = (...calls: [string, Record<string, unknown>][]): Answer =>
  chat({ tool_calls: calls.map(([name, args], index) => ({ index, id: `c${String(index)}`, function: { name, arguments: JSON.stringify(args) } })) }, "tool_calls");
const alpha = (prefix: string) => `export function alpha(value: string): string {\n  return \`${prefix}:\${value}\`;\n}\n`;
const writeFiles = (prefix = "alpha"): Answer =>
  tools(
    ["write_new_file", { path: "src/alpha.ts", content: alpha(prefix) }],
    ["write_new_file", { path: "src/index.ts", content: 'import { alpha } from "./alpha.js";\n\nexport const app = alpha("a");\n' }],
  );
const submit = (): Answer => tools(["harness.submit_candidate", {}]);
/** Writes the files, then submits; works for any number of tasks or attempts. */
const goodCoder = (call: Call): Answer => (call.body.includes("write_new_file (") || call.body.includes("src/alpha.ts (") ? submit() : writeFiles());
const inTurn = (...answers: Answer[]) => (call: Call, n: number): Answer => answers[n - 1] ?? goodCoder(call);

async function project(options: Partial<BuildCoordinatorOptions> = {}) {
  const profileDir = tempProfile("ef-code-prof-");
  const workspaceDir = tempProfile("ef-code-ws-");
  cleanup.push(profileDir, workspaceDir);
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
      check: { checkId: "check-alpha", entryPoint: "src/alpha.ts", exportName: "alpha", // JSON, so the check compares the value and not only that the call works.
      input: "x", expected: '"alpha:x"' },
    },
  ]);
  runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
  const gateway = createModelGateway({ projectId: runtime.projectId });
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const coordinator = new BuildCoordinator({
    projectRuntime: manager,
    modelGateway: gateway,
    pipelineOrchestrator: new PipelineOrchestrator({ projectRuntime: manager, modelGateway: gateway }),
    profileDir,
    getBroker: () => opened.broker,
    getTelemetry: () => opened.telemetry,
    openCodeBinaryPath: "no-such-opencode-binary",
    localModelUrls: { ollama: "http://127.0.0.1:9/v1", lmstudio: "http://127.0.0.1:9/v1" },
    onEvents: (batch) => events.push(...batch),
    ...options,
  });
  const landed = () =>
    spawnSync("git", ["show", "harness/integration:src/alpha.ts"], { cwd: runtime.workspaceDir, encoding: "utf8", windowsHide: true }).stdout;
  return { coordinator, runtime, broker: opened.broker, gateway, events, landed, profileDir };
}

const useOllama = (broker: Parameters<typeof writeConnectionRouting>[0]) =>
  writeConnectionRouting(broker, { activeBackend: { kind: "local", id: "ollama", model: "default", effort: "high" } });

/** A build on a local model whose provider behaves as `answer` says. */
async function localBuild(answer: (call: Call, n: number) => Answer) {
  const provider = await fakeProvider(answer);
  const made = await project({ localModelUrls: { ollama: provider.url, lmstudio: "http://127.0.0.1:9/v1" } });
  useOllama(made.broker);
  return { ...made, calls: provider.calls };
}

describe("which connection writes code (B5)", () => {
  it("finds a subscription, a local model or a key, and refuses nothing before Start", async () => {
    const provider = await fakeProvider(goodCoder);
    const { coordinator, runtime, broker } = await project();

    // The check before a build, wired as the daemon wires it.
    (coordinator.opts as { modelCheck?: unknown }).modelCheck = () => noModelReason(coordinator, runtime);
    const nothing = await noModelReason(coordinator, runtime);
    expect(nothing).toContain("No AI connection can write code");
    await expect(coordinator.startBuild(runtime, { skipPhase0: true })).rejects.toThrow("No AI connection can write code");

    coordinator.readVaultKeyInMemory = async () => ({ provider: "anthropic", apiKey: "k" });
    expect(await resolveCodingConnection(coordinator, runtime)).toMatchObject({ kind: "key", provider: "anthropic" });

    writeConnectionRouting(broker, { activeBackend: { kind: "cli", id: "claude-code", model: "default", effort: "high" } });
    expect(await resolveCodingConnection(coordinator, runtime)).toMatchObject({ kind: "subscription", id: "claude-code" });
    expect(await noModelReason(coordinator, runtime)).toBeNull();

    useOllama(broker);
    expect(await noModelReason(coordinator, runtime)).toContain("Ollama is not running");
    (coordinator.opts as { localModelUrls?: unknown }).localModelUrls = { ollama: provider.url };
    expect(await resolveCodingConnection(coordinator, runtime)).toMatchObject({ kind: "local", model: "tiny-coder" });
  });

  it("writes and lands a task on a local model with no key and nothing picked", async () => {
    const { coordinator, runtime, calls, landed, events } = await localBuild(inTurn(writeFiles(), submit()));
    const result = await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 0 });
    expect(result, JSON.stringify(events.slice(-10))).toMatchObject({ status: "completed" });
    // Write, then submit: an accepted submit ends the attempt, with no further calls.
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ path: "/v1/chat/completions" });
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ model: "tiny-coder" });
    expect(landed()).toContain("export function alpha");
  });

  it("writes and lands a task on a subscription chosen in Connections", async () => {
    const { coordinator, runtime, broker, gateway, landed, events } = await project();
    writeConnectionRouting(broker, { activeBackend: { kind: "cli", id: "claude-code", model: "default", effort: "high" } });
    const asked: string[] = [];
    gateway.completeRoleTurn = (async (role: string, input: { systemPrompt: string }) => {
      asked.push(`${role}\n${input.systemPrompt}`);
      const call =
        asked.length === 1
          ? [
              { name: "write_new_file", arguments: { path: "src/alpha.ts", content: alpha("alpha") } },
              { name: "write_new_file", arguments: { path: "src/index.ts", content: 'import { alpha } from "./alpha.js";\n\nexport const app = alpha("a");\n' } },
            ]
          : [{ name: "harness.submit_candidate", arguments: {} }];
      return { text: JSON.stringify({ say: "ok", tool_calls: call }), usage: { inputTokens: 1, outputTokens: 1 } };
    }) as never;
    const result = await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 0 });
    expect(result, JSON.stringify(events.slice(-10))).toMatchObject({ status: "completed" });
    expect(asked[0]).toContain("worker\n");
    expect(asked[0]).toContain("write_new_file");
    expect(landed()).toContain("export function alpha");
  });
});

const error = (status: number, code: string, message: string, headers?: Record<string, string>): Answer => ({
  status,
  body: JSON.stringify({ error: { code, message } }),
  ...(headers ? { headers } : {}),
});

describe("model errors while coding (B10, S12)", () => {
  it.each([
    ["a rate limit with a long wait", error(429, "rate_limit_exceeded", "slow down", { "retry-after": "3600" }), "is limiting requests"],
    ["a used-up plan", error(429, "x", "You have reached your usage limit."), "reached its usage limit"],
    ["a bad key", error(401, "invalid_api_key", "bad key"), "refused the sign-in or API key"],
    ["no credit", error(400, "invalid_request_error", "Your credit balance is too low to access the API."), "has no credit left"],
    ["a dropped stream", "drop" as const, "kept failing"],
  ])("pauses on %s and fails no task", async (name, bad, said) => {
    let broken = true;
    const { coordinator, runtime, events, landed } = await localBuild((call) => (broken ? bad : goodCoder(call)));
    const paused = await coordinator.startBuild(runtime, { skipPhase0: true });
    expect(paused, JSON.stringify(events.slice(-10))).toMatchObject({ status: "paused", failedTaskIds: [] });
    expect(paused.message).toContain(said);
    expect(events.find((event) => event.type === "build.paused")?.payload.message).toContain(said);
    expect(JSON.stringify(events)).not.toContain("empty_candidate_diff");

    // The resume is the same for every kind of pause, so it is run for one.
    if (name !== "a used-up plan") return;
    broken = false;
    const resumed = await coordinator.resumeBuild(runtime, { skipPhase0: true });
    expect(resumed, JSON.stringify(events.slice(-10))).toMatchObject({ status: "completed" });
    expect(landed()).toContain("export function alpha");
  });

  it("carries on after one dropped connection", async () => {
    const { coordinator, runtime, calls, events } = await localBuild(inTurn("drop", writeFiles(), submit()));
    const result = await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 0 });
    expect(result, JSON.stringify(events.slice(-10))).toMatchObject({ status: "completed" });
    expect(calls).toHaveLength(3);
  });

  it("ends the build on Stop while the model has not answered", async () => {
    const { coordinator, runtime, calls, events } = await localBuild(() => "silent");
    const running = coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 0 });
    await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 20_000 });
    const stoppedAt = Date.now();
    await coordinator.stop(runtime);
    const result = await running;
    // Long before the call would give up by itself.
    expect(Date.now() - stoppedAt).toBeLessThan(10_000);
    expect(result.status, JSON.stringify(events.slice(-8))).not.toBe("completed");
    expect(events.some((e) => e.type === "build.stopped")).toBe(true);
    // A stop is the person's own, never a fault of the connection.
    expect(events.some((e) => JSON.stringify(e.payload).includes("model_"))).toBe(false);
  });

  it("waits out a short rate limit and carries on", async () => {
    const { coordinator, runtime, events } = await localBuild(inTurn(error(429, "rate_limit_exceeded", "slow", { "retry-after": "1" })));
    const result = await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 0 });
    expect(result, JSON.stringify(events.slice(-10))).toMatchObject({ status: "completed" });
    expect(events.some((event) => event.payload.reason === "model_rate_limit_wait")).toBe(true);
    expect(events.find((event) => event.type === "build.rate_limit_wait")?.payload.retryAt).toEqual(expect.any(Number));
  });

  it("asks a refusing model once and says which task it refused", async () => {
    const { coordinator, runtime, calls, events } = await localBuild(() => chat({ content: "" }, "content_filter"));
    const result = await coordinator.startBuild(runtime, { skipPhase0: true });
    expect(result, JSON.stringify(events.slice(-10))).toMatchObject({ status: "paused", failedTaskIds: [], heldTaskIds: ["task-alpha"] });
    expect(result.message).toContain('refused the coding step of "Export alpha"');
    expect(calls).toHaveLength(1);
  });

  it("says a task is too big instead of failing it", () => {
    const stop = codingStop({ outcome: "parked", reason: "context_overflow" }, null, { connection: "Ollama", model: "tiny", taskTitle: "Big" });
    expect(stop).toMatchObject({ scope: "task" });
    expect(stop?.message).toContain('"Big" is too big for tiny');
    expect(codingStop({ outcome: "parked", reason: "stop" }, null, { connection: "Ollama", model: "tiny", taskTitle: "Big" })).toBeNull();
  });

  it("replaces a model the provider does not have, from the provider's own list, once", async () => {
    const provider = await fakeProvider((call) =>
      call.body.includes('"claude-gone-1"')
        ? error(404, "not_found_error", "model: claude-gone-1")
        : { status: 401, body: JSON.stringify({ error: { message: "stop here" } }) },
    );
    let listed = 0;
    const { coordinator, runtime, broker, events } = await project({
      relayUpstreamBaseUrl: provider.url,
      providerFetch: (async () => {
        listed += 1;
        return new Response(JSON.stringify({ data: [{ id: "claude-sonnet-5-6" }] }), { status: 200 });
      }) as typeof fetch,
    });
    coordinator.readVaultKeyInMemory = async () => ({ provider: "anthropic", apiKey: "k" });
    broker.setSetting("role_models", JSON.stringify({ worker: "claude-gone-1" }));
    await coordinator.startBuild(runtime, { skipPhase0: true });
    expect(listed, JSON.stringify(events.slice(-10))).toBe(1);
    expect(provider.calls.map((call) => (JSON.parse(call.body) as { model: string }).model)).toEqual(["claude-gone-1", "claude-sonnet-5-6"]);

  });

  it("says which model to change when the provider's list cannot be read", async () => {
    const provider = await fakeProvider(() => error(404, "not_found_error", "model: claude-gone-1"));
    const unlisted = await project({
      relayUpstreamBaseUrl: provider.url,
      providerFetch: (async () => new Response("no", { status: 500 })) as typeof fetch,
    });
    unlisted.coordinator.readVaultKeyInMemory = async () => ({ provider: "anthropic", apiKey: "k" });
    unlisted.broker.setSetting("role_models", JSON.stringify({ worker: "claude-gone-1" }));
    const paused = await unlisted.coordinator.startBuild(unlisted.runtime, { skipPhase0: true });
    expect(paused).toMatchObject({ status: "paused", failedTaskIds: [] });
    expect(paused.message).toContain("claude-gone-1 is not available on your anthropic connection. Choose another model");
  });
});

describe("retrying a rejected task (S5)", () => {
  it("gives a worker that says it is blocked one more try with its reason, then stops spending", async () => {
    const reason = "The folder src/db is outside my write scope";
    const { coordinator, runtime, calls, events } = await localBuild(() => tools(["harness_flag_blocked", { reason }]));
    const result = await coordinator.startBuild(runtime, { skipPhase0: true });
    expect(result.status).not.toBe("completed");
    expect(result.failedTaskIds).toHaveLength(1);
    const said = events.filter((event) => event.type === "build.task_failed").map((event) => (event.payload as { reason?: string; detail?: string }));
    expect(said).toEqual([expect.objectContaining({ reason: "worker_blocked", detail: reason }), expect.objectContaining({ reason: "worker_blocked" })]);
    expect(calls.length).toBeLessThanOrEqual(3);
    expect(calls.at(-1)!.body).toContain(reason);
  });

  it("keeps the first attempt's files and tells the second what failed", async () => {
    // The first attempt exports the wrong name, so its check fails; the second only renames.
    const rename = (file: string, from: string, to: string) => `${file}\n<<<<<<< SEARCH\n${from}\n=======\n${to}\n>>>>>>> REPLACE`;
    const { coordinator, runtime, calls, events, landed } = await localBuild(
      inTurn(
        tools(["write_new_file", { path: "src/alpha.ts", content: alpha("alpha").replace("function alpha", "function beta") }]),
        submit(),
        tools(["search_replace", { blocks: rename("src/alpha.ts", "export function beta(value: string): string {", "export function alpha(value: string): string {") }]),
        tools(["write_new_file", { path: "src/index.ts", content: 'import { alpha } from "./alpha.js";\n\nexport const app = alpha("a");\n' }]),
        submit(),
      ),
    );
    const result = await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 1 });
    const second = calls[2]?.body ?? "";
    expect(second, JSON.stringify(events.slice(-10))).toContain("Why your last attempt was rejected");
    expect(second).toContain("still in the worktree");
    expect(second).toContain("src/alpha.ts. Read them");
    expect(second).toContain("check-alpha");
    expect(result, JSON.stringify(events.slice(-10))).toMatchObject({ status: "completed" });
    expect(landed()).toContain("function alpha");
  });

  it("keeps the rejected files also when the try before it was blocked", async () => {
    const { coordinator, runtime, calls, events } = await localBuild(
      inTurn(
        tools(["harness_flag_blocked", { reason: "I do not know the name" }]),
        tools(["write_new_file", { path: "src/alpha.ts", content: alpha("alpha").replace("function alpha", "function beta") }]),
        submit(),
        tools(["harness_flag_blocked", { reason: "enough" }]),
      ),
    );
    await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 2 });
    const third = calls[3]?.body ?? "";
    expect(third, JSON.stringify(events.slice(-10))).toContain("still in the worktree");
    expect(third).toContain("src/alpha.ts. Read them");
  });
});

describe("the ways out of a task the build cannot finish (B10, S5)", () => {
  const refuseUnless = (model: string) => (call: Call) =>
    call.body.includes(`"model":"${model}"`) ? goodCoder(call) : chat({ content: "" }, "content_filter");

  it("tries the task again with another model and finishes", async () => {
    const { coordinator, runtime, broker, events, landed } = await localBuild(refuseUnless("big-coder"));
    const paused = await coordinator.startBuild(runtime, { skipPhase0: true });
    expect(paused, JSON.stringify(events.slice(-10))).toMatchObject({ status: "paused" });
    expect(waitingState(coordinator, runtime).held).toMatchObject([{ taskId: "task-alpha", reason: "refusal" }]);
    // Nothing stronger is set up: the same model tries again, and the person is told.
    expect(retryTask(coordinator, runtime, "task-alpha")).toEqual({ model: "the same model", note: "No stronger model is set up, so this task is tried again with the same model." });

    broker.setSetting("build_crew", JSON.stringify({ levels: { L3: { model: "big-coder" } } }));
    expect(retryTask(coordinator, runtime, "task-alpha")).toEqual({ model: "big-coder" });
    const done = await coordinator.resumeBuild(runtime, { skipPhase0: true });
    expect(done, JSON.stringify(events.slice(-10))).toMatchObject({ status: "completed" });
    expect(landed()).toContain("export function alpha");
  });

  it("leaves a task out, says so, and can bring it back", async () => {
    const { coordinator, runtime, events } = await localBuild(refuseUnless("nobody"));
    await coordinator.startBuild(runtime, { skipPhase0: true });
    expect(leaveOutList(coordinator, runtime, "task-alpha")).toEqual([{ taskId: "task-alpha", title: "Export alpha" }]);
    expect(coordinator.loadWaveTasks(runtime.stateDb)).toHaveLength(1);
    leaveOutTask(coordinator, runtime, "task-alpha");
    expect(coordinator.loadWaveTasks(runtime.stateDb)).toHaveLength(0);
    expect(waitingState(coordinator, runtime)).toMatchObject({ held: [], leftOut: [{ taskId: "task-alpha" }] });
    const done = await coordinator.resumeBuild(runtime, { skipPhase0: true });
    expect(done, JSON.stringify(events.slice(-10))).toMatchObject({ status: "completed", leftOutTaskIds: ["task-alpha"] });
    expect(done.message).toContain("1 left out");

    retryTask(coordinator, runtime, "task-alpha", "other-model");
    expect(coordinator.loadWaveTasks(runtime.stateDb)).toHaveLength(1);
  });

  it("says when a rate limit ends", async () => {
    const limited = error(429, "rate_limit_exceeded", "slow down", { "retry-after": "3600" });
    const { coordinator, runtime, events } = await localBuild(() => limited);
    const before = Date.now();
    await coordinator.startBuild(runtime, { skipPhase0: true });
    const at = waitingState(coordinator, runtime).retryAt;
    expect(at).toBeGreaterThan(before + 3_000_000);
    expect(events.find((event) => event.type === "build.paused")?.payload.retryAt).toBe(at);
  });
});

describe("the daily spending cap", () => {
  it("counts what planning and coding recorded in each project's own database", async () => {
    const { coordinator, runtime } = await project();
    coordinator.setGlobalDailySpendCapMicroUsd(5_000_000);
    expect(coordinator.checkGlobalDailySpendCap().allowed).toBe(true);
    insertUsageReceipts(runtime.telemetryDb, [
      {
        timestamp: Date.now(), project: runtime.projectId, feature: "planning", taskId: "planning", role: "planner",
        connection: "anthropic", model: "claude-sonnet-5-6", phase: "paperwork", currency: "micro_usd", inputTokens: 1,
        cachedTokens: 0, outputTokens: 1, reasoningTokens: 0, costMicroUsd: 6_000_000, windowDeltaPpm: 0,
        premiumRequests: 0, tokPerSec: 0, gpuMs: 0, pricingSource: "estimated", priceTableVersion: "test",
        provider: "anthropic", kModel: "claude-sonnet-5-6", windowKind: "5h", allowanceUsedPpm: 0, resetAt: 0,
      },
    ]);
    expect(coordinator.checkGlobalDailySpendCap()).toEqual({ allowed: false, spentMicroUsd: 6_000_000, capMicroUsd: 5_000_000 });
  });
});
