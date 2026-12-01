/* Temporary live probe: real OpenCode + real provider through the loopback relay. Delete before commit. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ApprovalGateStore } from "./src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "./src/pipeline/pipeline-orchestrator.js";
import { BuildCoordinator } from "./src/execution/build-coordinator.js";
import { createModelGateway } from "./src/models/model-gateway.js";
import { providerRoute, startProviderRelay } from "./src/models/provider-relay.js";
import { ProjectRuntimeManager } from "./src/project/project-runtime.js";
import { openHarnessDatabases } from "./src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "./src/bootstrap/paths.js";
import { saveConnectionKey } from "./src/connections/usage-and-keys.js";
import { openCanvasDaemonSession } from "./src/canvas/session.js";

import { readNewestEnabledProviderKey } from "./src/connections/usage-and-keys.js";

/**
 * The key is never printed or persisted. Preferred source is the environment; the fallback is the
 * daemon's own DPAPI vault in the live profile, read through the same code path the daemon uses.
 */
async function resolveKey(): Promise<{ readonly key: string; readonly source: string }> {
  const fromEnv = process.env.DEEPSEEK_API_KEY;
  if (fromEnv) return { key: fromEnv, source: "env" };
  const vaultProfileDir = process.env.EF_HARNESS_PROFILE ?? path.join(process.env.TEMP ?? os.tmpdir(), "ef-live-profile");
  const opened = openHarnessDatabases(globalDatabasePath(vaultProfileDir), stateDatabasePath(vaultProfileDir), "0.1.0");
  try {
    const found = await readNewestEnabledProviderKey({ broker: opened.broker, project: opened.project, profileDir: vaultProfileDir });
    if (found?.provider === "deepseek" && found.apiKey.length > 0) return { key: found.apiKey, source: "vault" };
    console.log("vault: null");
  } finally {
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
  }
  throw new Error("no DeepSeek key: set DEEPSEEK_API_KEY or seed the vault in the live profile");
}

const resolved = await resolveKey();
const key = resolved.key;
console.log("key_source", resolved.source);
// Hard watchdog: a stuck live turn must never leave an orphan process burning tokens.
const watchdogMs = Number(process.env.PROBE_TIMEOUT_MS ?? 240_000);
const watchdog = setTimeout(() => {
  console.error(`probe timeout after ${watchdogMs}ms`);
  process.exit(124);
}, watchdogMs);
// The watchdog must not be the reason the process stays alive: without `unref()` it held the event
// loop open and a finished probe looked like a timeout (exit 124 after printing its result).
watchdog.unref?.();
process.on("exit", () => clearTimeout(watchdog));
const stage = process.env.PROBE_STAGE ?? "relay";

if (stage === "relay") {
  const route = providerRoute("deepseek");
  const relay = await startProviderRelay({
    provider: "deepseek",
    apiKey: key,
    upstreamBaseUrl: route.upstreamBaseUrl,
    basePath: route.basePath,
  });
  console.log("relay", relay.baseUrl, "->", relay.upstream);
  try {
    const response = await fetch(`${relay.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: route.model,
        messages: [{ role: "user", content: "Reply with exactly: relay-ok" }],
        max_tokens: 8,
      }),
    });
    const text = await response.text();
    console.log("status", response.status, "body", text.slice(0, 300));
  } finally {
    await relay.close();
  }
} else if (stage === "build") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-live-"));
  const profileDir = path.join(root, "profile");
  const workspaceDir = path.join(root, "ws");
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "0.1.0-live");
  const runtimeMgr = new ProjectRuntimeManager({ profileDir, appVersion: "0.1.0-live", broker: opened.broker });
  const runtime = await runtimeMgr.createProject({ workspaceDir, title: "Live greeting" });
  const modelGateway = createModelGateway({ telemetry: opened.telemetry, projectId: "live" });
  const saved = (await saveConnectionKey(
    { broker: opened.broker, project: runtime.stateDb, profileDir },
    { projectId: runtime.projectId, label: "DeepSeek", rawKey: key, provider: "deepseek" },
  )) as { outcome?: unknown };
  console.log("vault", saved.outcome);

  const db = runtime.stateDb;
  const rev = Number((db.writer.prepare("SELECT COALESCE(MAX(rev),0) AS n FROM change_sets").get([]) as { n?: unknown }).n ?? 0) + 1;
  const cs = "cs-live";
  db.writer
    .prepare("INSERT OR IGNORE INTO change_sets(id, rev, origin, author, created_at, summary) VALUES (?, ?, 'planner', 'planner', 1000, 'live')")
    .run([cs, rev]);
  const node = (id: string, kind: string, title: string, text: string, fields: Record<string, unknown>) => {
    db.writer
      .prepare(
        `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, ?, 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run([id, kind, `hash-${id}`, title, text, JSON.stringify(fields), cs, rev, rev]);
  };
  node("feat-live", "feature", "Greeting feature", "", { feature: "feat-live", surface: "web" });
  node("req-live", "spec_item", "Greets a name", "When greet is called with a name it returns Hello, <name>!", {
    feature: "feat-live",
    text: "Greets a name",
  });
  // A real visible check in `state.db`. This is the acceptance evidence for the task: it is red on
  // the base commit (contract stub) and green only when `greet("World")` returns `Hello, World!`.
  node("chk-live-hello", "check", "chk-live-hello", "greet returns Hello, World!", {
    visibility: "visible",
    kind: "unit",
    entry_point: "src/hello.ts",
    export: "greet",
    input: "World",
    expected: "Hello, World!",
    assertion: "greet('World') returns 'Hello, World!'",
    feature: "feat-live",
    verifies: ["req-live"],
    belongs_to: ["feat-live"],
  });
  node("task-live", "task", "Create src/hello.ts greeting helper", "Create src/hello.ts greeting helper", {
    feature: "feat-live",
    write_scope: ["src/hello.ts", "src/index.ts"],
    band: "wave1",
    implements: ["req-live"],
  });
  db.writer
    .prepare("INSERT OR REPLACE INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev) VALUES ('task-live','feat-live','READY','L1',1,0,?)")
    .run([rev]);
  db.writer
    .prepare("INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev) VALUES ('chk-live-hello','verifies','req-live',?,?)")
    .run([cs, rev]);
  db.writer
    .prepare("INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev) VALUES ('task-live','implements','req-live',?,?)")
    .run([cs, rev]);

  const approval = new ApprovalGateStore(db);
  approval.approveStart({ explicitStartBuildClick: true });
  const orchestrator = new PipelineOrchestrator({
    projectRuntime: runtimeMgr,
    modelGateway,
    canvasSessionFor: (active) => openCanvasDaemonSession({ state: active.stateDb, profileDir }),
  });
  const coordinator = new BuildCoordinator({
    projectRuntime: runtimeMgr,
    modelGateway,
    pipelineOrchestrator: orchestrator,
    profileDir,
    getBroker: () => opened.broker,
    openCodeBinaryPath: process.env.OPENCODE_BIN ?? path.join(process.env.APPDATA ?? "", "npm", "opencode.cmd"),
    onEvents: (events) => {
      for (const event of events) console.log("event", event.type, JSON.stringify(event.payload).slice(0, 240));
    },
  });
  // Docker is not on this host. The opt-in is recorded so a missing A/B/D tier
  // runs unsandboxed and says so. openEnforcingSelector still prefers a real tier.
  runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
  console.log("tier_policy", "no docker; sandbox_run_unsandboxed=true; A/B/D still wins when launchable");
  const started = Date.now();
  const result = await coordinator.startBuild(runtime, {
    maxRetriesPerTask: 1,
  });
  console.log("result", result.status, result.message, "accepted", result.acceptedTaskIds, "ms", Date.now() - started);
  try {
    const landed = fs.existsSync(path.join(workspaceDir, "src", "hello.ts"))
      ? fs.readFileSync(path.join(workspaceDir, "src", "hello.ts"), "utf8")
      : "";
    console.log("worktree_file_bytes", landed.length);
    const show = await import("node:child_process").then((cp) =>
      cp.spawnSync("git", ["show", "harness/integration:src/hello.ts"], { cwd: workspaceDir, encoding: "utf8" }),
    );
    console.log("integration_status", show.status, String(show.stdout ?? "").slice(0, 200), String(show.stderr ?? "").slice(0, 200));
  } catch (error) {
    console.log("inspect_failed", error instanceof Error ? error.message : String(error));
  }
  runtimeMgr.close();
  opened.broker.close();
  opened.project.close();
  opened.telemetry.close();
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  } catch {
    /* temp cleanup is best effort */
  }
  // Exit explicitly: a lingering timer in the scheduler must not make a finished probe look timed
  // out (it previously ended through the watchdog after printing a complete result).
  process.exit(0);
}

// --- stage: agent --- direct adapter probe (permissions + writes) --------------------------
if (stage === "agent") {
  const { opencode } = await import("@ef-harness/runtime-adapters");
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ef-agent-"));
  fs.mkdirSync(path.join(workRoot, "src"), { recursive: true });
  fs.writeFileSync(path.join(workRoot, "README.md"), "# agent probe\n");
  const gitSync = (args: string[]) =>
    spawnSync("git", args, { cwd: workRoot, encoding: "utf8", windowsHide: true });
  gitSync(["init", "--initial-branch=main"]);
  gitSync(["add", "."]);
  gitSync(["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-m", "init"]);
  const route = providerRoute("deepseek");
  const relay = await startProviderRelay({
    provider: "deepseek",
    apiKey: key,
    upstreamBaseUrl: route.upstreamBaseUrl,
    basePath: route.basePath,
  });
  const { acp } = await import("@ef-harness/runtime-adapters");
  const mcpLease = await acp.openAttemptMcpLease({
    projectId: "probe",
    taskId: "task-agent",
    attemptId: "att-agent-1",
    epoch: 1,
    worktreePath: workRoot,
    baseCommit: "0".repeat(40),
    goal: "Create src/hello.ts",
    writeScope: ["src/hello.ts"],
    tools: ["kb.get", "kb.search", "harness.run", "harness.read_result"],
  });
  const { createWindowsCompatibleAcpSpawner, createWindowsCompatibleCommandRunner } = await import("./src/execution/opencode-windows.js");
  const adapter = new opencode.OpenCodeRuntimeAdapter({
    binaryPath: process.env.OPENCODE_BIN ?? path.join(process.env.APPDATA ?? "", "npm", "opencode.cmd"),
    commandRunner: createWindowsCompatibleCommandRunner(),
    spawnAcp: createWindowsCompatibleAcpSpawner(),
    jobs: new opencode.InMemoryWindowsJobObject(),
    connection: {
      connectionId: "conn-deepseek",
      provider: "deepseek",
      model: route.model,
      baseUrl: relay.baseUrl,
      apiKey: key,
      paid: true,
    },
    hostEnv: process.env,
    turnTimeoutMs: 240_000,
  });
  const started = await adapter.startSession({
    attemptId: "att-agent-1",
    taskId: "task-agent",
    worktreePath: workRoot,
    configDir: path.join(os.tmpdir(), `ef-agent-config-${String(Date.now())}`),
    brief: "Create src/hello.ts exporting greet(name: string): string returning `Hello, <name>`, and src/index.ts that imports greet from `./hello` and re-exports it. Then stop.",
    writeScope: ["src/hello.ts"],
    mustChecklist: [],
    pinnedBaseCommitSha: "0".repeat(40),
    contextCeilingTokens: 60_000,
    connection: {
      connectionId: "conn-deepseek",
      provider: "deepseek",
      model: route.model,
      baseUrl: relay.baseUrl,
      apiKey: key,
      paid: true,
    },
    mcp: { url: mcpLease.url, bearerToken: mcpLease.bearerToken },
  });
  console.log("session", started.sessionId, "mode", started.mode);
  const turn = await adapter
    .sendTurn(started.sessionId, "Create the file src/hello.ts exactly as the brief requires, then stop.")
    .catch((error: unknown) => {
      console.log("turn_error", error instanceof Error ? error.message : String(error));
      return null;
    });
  if (turn) {
    const prompt = turn.deliveredPrompt;
    console.log("prompt_len", prompt.length, "has_brief", prompt.includes("TASK BRIEF:"), "head", JSON.stringify(prompt.slice(0, 200)));
  }
  console.log("turn", JSON.stringify(turn && { stopReason: turn.stopReason, turnId: turn.turnId }));
  const inspected = adapter.inspect(started.sessionId);
  console.log("decisions", JSON.stringify(inspected.decisions));
  console.log("stderr", JSON.stringify(inspected.stderr.slice(0, 1500)));
  const events = [];
  for await (const event of adapter.events(started.sessionId)) {
    events.push(event);
    if (event.type === "turn_completed") break;
  }
  console.log("events", JSON.stringify(events).slice(0, 4000));
  const helloPath = path.join(workRoot, "src", "hello.ts");
  console.log(
    "hello_ts",
    fs.existsSync(helloPath) ? { bytes: fs.statSync(helloPath).size, preview: fs.readFileSync(helloPath, "utf8").slice(0, 120) } : null,
  );
  console.log("config_dir", path.dirname(inspected.configPath));
  console.log("files", fs.readdirSync(path.join(workRoot, "src")));
  await adapter.closeSession(started.sessionId).catch(() => undefined);
  await mcpLease.close();
  await relay.close();
}