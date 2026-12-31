// covers: AREA-EXEC — a worker on a CLI or a ChatGPT plan keeps one conversation per attempt. Real driver, real
// text-model bridge and real gateway; only the CLI binary and the provider's endpoint are stand-ins.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { GitWorkspace } from "@ef-harness/planner";
import { promptCacheKeyOf } from "@ef-harness/worker-loop";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { writeConnectionRouting } from "../../src/connections/routing-settings.js";
import { readUsageReceiptRows } from "../../src/connections/usage-and-keys.js";
import type { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { codingEndpoint } from "../../src/execution/coding-run.js";
import { runNativeWorkerLoopAttempt } from "../../src/execution/native-worker-driver.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";
import { seedMultiFeatureProject } from "./execution-test-helpers.js";

vi.mock("@ef-harness/governor", async (original) => ({
  ...(await original<object>()),
  WindowsDpapiSecretsVault: class {
    async readPlaintextForKernel(): Promise<string> {
      return JSON.stringify({ accessToken: "stand-in-access" });
    }
  },
}));

vi.setConfig({ testTimeout: 120_000 });

const cleanup: string[] = [];
const closers: (() => void)[] = [];
const savedPath = process.env.PATH;
afterEach(() => {
  process.env.PATH = savedPath;
  vi.unstubAllGlobals();
  for (const close of closers.splice(0).reverse()) close();
  for (const dir of cleanup.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows can hold a folder open for a moment.
    }
  }
});

const STEPS = 12;
/** Small enough that the history passes the masking threshold near the last steps. */
const CONTEXT_WINDOW = 9_800;

/** The reply of the model at its n-th call: read one more file. */
const readFile = (n: number): string => JSON.stringify({ say: "ok", tool_calls: [{ name: "read_file", arguments: { path: `src/f${String(n)}.ts` } }] });

async function setUp(route: { kind: "cli" | "oauth"; id: string }) {
  const profileDir = tempProfile("ef-resume-prof-");
  const workspaceDir = tempProfile("ef-resume-ws-");
  cleanup.push(profileDir, workspaceDir);
  const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
  const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
  closers.push(() => {
    manager.close();
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
  });
  const runtime = await manager.createProject({ workspaceDir, title: "Resume" });
  const git = (...args: string[]) =>
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@local", ...args], { cwd: workspaceDir, encoding: "utf8", windowsHide: true });
  if (!fs.existsSync(path.join(workspaceDir, ".git"))) git("init", "-q");
  fs.mkdirSync(path.join(workspaceDir, "src"), { recursive: true });
  for (let n = 1; n <= STEPS; n += 1) {
    const lines = Array.from({ length: 30 }, (_, line) => `export const value_${String(n)}_${String(line)} = "some longer text to read";`);
    fs.writeFileSync(path.join(workspaceDir, "src", `f${String(n)}.ts`), `${lines.join("\n")}\n`);
  }
  git("add", "-A");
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
  writeConnectionRouting(opened.broker, { activeBackend: { ...route, model: "default", effort: "high" } });
  const broker = {
    ...opened.broker,
    writer: {
      // The ChatGPT sign-in, without a real one.
      get: (sql: string, params: unknown[]) =>
        sql.includes("FROM connections") && params[1] === "siwc" ? { id: "conn-siwc", vault_ref: "ref" } : opened.broker.writer.get(sql, params),
      run: (sql: string, params: unknown[]) => opened.broker.writer.run(sql, params),
    },
    getSetting: (key: string) => opened.broker.getSetting(key),
    listConnections: () => opened.broker.listConnections(),
  } as unknown as typeof opened.broker;
  const gateway = createModelGateway({
    projectId: runtime.projectId,
    telemetry: opened.telemetry,
    connectionsCtx: { broker, project: runtime.stateDb, profileDir },
  });
  const self = { opts: { modelGateway: gateway } } as unknown as BuildCoordinator;

  /** One attempt of up to `steps` model calls through the real worker. */
  const attempt = async (n: number, steps: number): Promise<void> => {
    const attemptId = `attempt-${String(n)}`;
    const target = { kind: "subscription" as const, id: route.id, model: "default" };
    const { driver } = await codingEndpoint(self, runtime, target, { token: `token-${String(n)}`, taskId: "task-alpha" });
    runtime.stateDb.writer
      .prepare(
        "INSERT INTO attempts(id, task, n, epoch, brief_version, runtime, model, connection, worktree_slot, base_commit, state, started_at) VALUES (?, ?, ?, 1, 1, ?, ?, ?, ?, ?, ?, 0)",
      )
      .run([attemptId, "task-alpha", n, "native", "default", "vault", workspaceDir, "base", "running"]);
    await runNativeWorkerLoopAttempt({
      stateDb: runtime.stateDb,
      git: new GitWorkspace(workspaceDir),
      sandboxEngine: {} as never,
      worktreePath: workspaceDir,
      taskId: "task-alpha",
      featureId: "feat-alpha",
      attemptId,
      attemptNumber: n,
      epoch: 1,
      baseCommitSha: git("rev-parse", "HEAD").stdout.trim(),
      title: "Add alpha",
      brief: "Add alpha",
      writeScope: ["src/alpha.ts"],
      requirements: [],
      level: "junior",
      provider: driver.provider,
      model: driver.model,
      baseUrl: driver.baseUrl,
      apiKey: driver.apiKey,
      fetchImpl: driver.fetchImpl!,
      textModel: driver.textModel!,
      contextWindow: CONTEXT_WINDOW,
      maxSteps: steps,
    });
  };
  return { attempt, receipts: () => readUsageReceiptRows(opened.telemetry, { project: runtime.projectId }) };
}

describe("a worker on a command-line tool", () => {
  it("is sent the whole prompt once, then only what is new, anew after masking and for a new attempt", async () => {
    const bin = tempProfile("ef resume bin ");
    cleanup.push(bin);
    const log = path.join(bin, "calls.log");
    const script = path.join(bin, "claude.cjs");
    fs.writeFileSync(
      script,
      `#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
if (argv[0] === 'auth') { console.log('{}'); process.exit(0); }
let stdin = '';
process.stdin.on('data', (c) => (stdin += c));
process.stdin.on('end', () => {
  const log = ${JSON.stringify(log)};
  const n = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\\n').length + 1 : 1;
  const at = argv.indexOf('--resume');
  const resumed = at >= 0 ? argv[at + 1] : null;
  const session = resumed || 'session-' + n;
  fs.appendFileSync(log, JSON.stringify({ resumed, session, stdin }) + '\\n');
  const reply = JSON.stringify({ say: 'ok', tool_calls: [{ name: 'read_file', arguments: { path: 'src/f' + ((n - 1) % ${String(STEPS)} + 1) + '.ts' } }] });
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: reply, session_id: session, usage: { input_tokens: 100, cache_read_input_tokens: resumed ? 900 : 0, output_tokens: 10 } }));
});
`,
    );
    if (process.platform === "win32") fs.writeFileSync(path.join(bin, "claude.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0claude.cjs" %*\r\n`);
    else {
      fs.copyFileSync(script, path.join(bin, "claude"));
      fs.chmodSync(path.join(bin, "claude"), 0o755);
    }
    process.env.PATH = `${bin}${path.delimiter}${savedPath ?? ""}`;

    const { attempt, receipts } = await setUp({ kind: "cli", id: "claude-code" });
    await attempt(1, STEPS);
    const calls = () =>
      fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { resumed: string | null; session: string; stdin: string });
    const first = calls();
    expect(first).toHaveLength(STEPS);
    expect(first[0]!.resumed).toBeNull();
    expect(first[0]!.stdin).toContain("Add alpha");

    const starts = first.flatMap((call, index) => (call.resumed === null ? [index + 1] : []));
    // The opening call, and one more where older results were masked.
    expect(starts).toHaveLength(2);
    first.forEach((call, index) => {
      if (call.resumed === null) return;
      expect(call.resumed).toBe(first[index - 1]!.session);
      expect(call.stdin.length).toBeLessThan(first[0]!.stdin.length + 4_000);
      expect(call.stdin).not.toContain("## Tools");
      // The newest result only.
      expect(call.stdin).toContain(`f${String(index)}.ts`);
      if (index > 1) expect(call.stdin).not.toContain(`value_${String(index - 1)}_0`);
    });
    const restarted = first[starts[1]! - 1]!;
    expect(restarted.stdin).toContain("## Tools");
    expect(restarted.stdin).toContain("[masked output:");

    await attempt(2, 2);
    const all = calls();
    expect(all[STEPS]!.resumed).toBeNull();
    expect(all[STEPS]!.stdin).toContain("## Tools");
    expect(all[STEPS + 1]!.resumed).toBe(all[STEPS]!.session);

    const rows = receipts();
    expect(rows).toHaveLength(STEPS + 2);
    expect(rows.filter((row) => row.cachedTokens === 900)).toHaveLength(STEPS + 2 - 3);
  });
});

describe("a worker on a ChatGPT plan", () => {
  it("sends each request as the one before plus new items, under one cache key per attempt", async () => {
    const sent: { body: { input: unknown[]; prompt_cache_key?: string }; session: string | undefined }[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      sent.push({
        body: JSON.parse(String(init.body)) as { input: unknown[]; prompt_cache_key?: string },
        session: (init.headers as Record<string, string>)["session-id"],
      });
      const events = [
        { type: "response.output_text.delta", delta: readFile(sent.length) },
        { type: "response.completed", response: { usage: { input_tokens: 2000, output_tokens: 10, input_tokens_details: { cached_tokens: 1500 } } } },
      ];
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    });
    const { attempt, receipts } = await setUp({ kind: "oauth", id: "openai" });
    await attempt(1, 5);
    expect(sent).toHaveLength(5);
    const key = sent[0]!.body.prompt_cache_key!;
    expect(key).toBeTruthy();
    for (const [index, call] of sent.entries()) {
      expect(call.body.prompt_cache_key).toBe(key);
      expect(call.session).toBe(promptCacheKeyOf(key));
      if (index === 0) continue;
      const before = sent[index - 1]!.body.input;
      expect(call.body.input.slice(0, before.length)).toEqual(before);
      expect(call.body.input.length).toBeGreaterThan(before.length);
    }

    await attempt(2, 1);
    expect(sent[5]!.body.prompt_cache_key).not.toBe(key);
    expect(receipts().map((row) => row.cachedTokens)).toEqual(Array.from({ length: 6 }, () => 1500));
  });
});
