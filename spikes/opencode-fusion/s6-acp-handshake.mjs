// S6 (keyless part): does stock OpenCode v2.4.5 still speak ACP over stdio the way the v1.19.6-certified EF adapter
// expects? Drives `opencode acp` in an isolated sandbox through initialize -> session/new and records the agent's
// answers: protocol version, capabilities, auth methods, session id, modes/models.
//
// What this does NOT cover: an actual worker attempt (`probe-live-opencode.mts` PROBE_STAGE=build reaching
// build.task_accepted). That needs a real model key and the H6 config-generator port, see REPORT.md (S6).
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeRecorder, opencodeExe, sleep } from "./lib/opencode-server.mjs";

const rec = makeRecorder("S6-handshake");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-spike-acp-"));
const dirs = Object.fromEntries(
  ["data", "cache", "config", "state", "home", "project"].map((name) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    return [name, dir];
  }),
);
const env = {
  ...process.env,
  XDG_DATA_HOME: dirs.data,
  XDG_CACHE_HOME: dirs.cache,
  XDG_CONFIG_HOME: dirs.config,
  XDG_STATE_HOME: dirs.state,
  OPENCODE_TEST_HOME: dirs.home,
};
const child = spawn(opencodeExe(), ["acp", "--print-logs", "--log-level", "info"], {
  cwd: dirs.project,
  env,
  stdio: ["pipe", "pipe", "pipe"],
  windowsHide: true,
});
let stdoutBuffer = "";
let stderr = "";
const waiting = new Map();
const notifications = [];
child.stdout.on("data", (chunk) => {
  stdoutBuffer += chunk;
  let newline;
  while ((newline = stdoutBuffer.indexOf("\n")) >= 0) {
    const line = stdoutBuffer.slice(0, newline).trim();
    stdoutBuffer = stdoutBuffer.slice(newline + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    if (message.id !== undefined && waiting.has(message.id)) {
      waiting.get(message.id)(message);
      waiting.delete(message.id);
    } else notifications.push(message);
  }
});
child.stderr.on("data", (chunk) => (stderr += chunk));
let nextId = 1;
const call = (method, params, timeoutMs = 20_000) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error(`${method} timed out`));
    }, timeoutMs);
    waiting.set(id, (message) => {
      clearTimeout(timer);
      resolve(message);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });

const details = {};
try {
  const init = await call("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "ef-spike", version: "0.0.0" },
  });
  details.initialize = init.result ?? init.error;
  rec.check("initialize answers with a result", Boolean(init.result), {
    protocolVersion: init.result?.protocolVersion,
    agentInfo: init.result?.agentInfo,
  });
  rec.note("agent capabilities", init.result?.agentCapabilities);
  rec.note(
    "auth methods",
    init.result?.authMethods?.map((m) => ({ id: m.id, name: m.name })),
  );
  const created = await call("session/new", { cwd: dirs.project, mcpServers: [] });
  details.sessionNew = created.result ?? created.error;
  rec.check(
    "session/new yields a session id",
    typeof created.result?.sessionId === "string",
    created.result
      ? {
          sessionId: created.result.sessionId,
          modes: created.result.modes?.availableModes?.map((m) => m.id),
          models: created.result.models?.availableModels?.length,
        }
      : created.error,
  );
  if (created.result?.sessionId) {
    // With no provider key, a prompt must fail fast and cleanly rather than hang: that is what the EF adapter needs
    // to classify as a typed error (never a silent stall).
    const started = Date.now();
    const prompt = await call(
      "session/prompt",
      { sessionId: created.result.sessionId, prompt: [{ type: "text", text: "Say hello." }] },
      30_000,
    ).catch((error) => ({ timeout: String(error) }));
    details.promptWithoutKey = {
      ms: Date.now() - started,
      outcome: prompt.result ?? prompt.error ?? prompt,
    };
    rec.note("session/prompt with no provider connected", details.promptWithoutKey);
  }
} catch (error) {
  rec.check("handshake ran to completion", false, String(error?.stack ?? error));
} finally {
  child.kill();
  await sleep(500);
  const result = rec.finish({
    opencode: "v2.4.5 stock",
    details,
    stderrTail: stderr.slice(-600),
    notificationCount: notifications.length,
  });
  console.log(`\nS6-handshake verdict: ${result.verdict}`);
  process.exitCode = result.verdict === "pass" ? 0 : 1;
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {}
}
