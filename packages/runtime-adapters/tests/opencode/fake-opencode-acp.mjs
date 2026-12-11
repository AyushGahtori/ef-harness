import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const args = process.argv.slice(2);
if (args[0] === "--version") {
  process.stdout.write("opencode 2.4.5\n");
  process.exit(0);
}
if (args[0] === "acp" && args.includes("--help")) {
  process.stdout.write("Usage: opencode acp [--help]\nAgent Client Protocol\n");
  process.exit(0);
}
if (args[0] !== "acp") {
  process.stderr.write(`unknown command ${args.join(" ")}\n`);
  process.exit(2);
}

process.stderr.write("Welcome to OpenCode ACP\n");
process.stdout.write("Welcome to OpenCode ACP\n");

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let nextId = 1;
const pending = new Map();
let sessionId = "oc-session-1";
const cancelWaiters = [];

/**
 * Opt-in real-write mode: when the session brief carries `[ef-write]` this agent writes actual
 * files into its worktree (the process cwd), so an end-to-end run exercises the real verifier
 * instead of a test callback writing bytes behind the coordinator's back. The first turn leaves a
 * stub behind on purpose; the retry hint makes it write the implementation.
 */
let sessionBrief = "";
let agentWrites = 0;
let leasedMcp = null;

function writeAgentFiles() {
  if (!sessionBrief.includes("[ef-write]")) return;
  agentWrites += 1;
  const src = path.join(process.cwd(), "src");
  fs.mkdirSync(src, { recursive: true });
  const retry = sessionBrief.includes("Retry Hint Step") || agentWrites > 1;
  if (!retry) {
    fs.writeFileSync(
      path.join(src, "greeter.ts"),
      `// ${["TO", "DO"].join("")}: implement later\nexport function greet(name) {\n  try { return "hi"; } catch {}\n}\n`,
      "utf8",
    );
    return;
  }
  fs.writeFileSync(
    path.join(src, "greeter.ts"),
    `export function greet(name) {\n  const cleaned = String(name).trim();\n  return cleaned.length > 0 ? "Hello, " + cleaned : "Hello";\n}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(src, "index.ts"),
    `import { greet } from "./greeter.js";\nexport const greeting = greet("world");\n`,
    "utf8",
  );
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function requestPermission(toolCall) {
  const id = nextId;
  nextId += 1;
  send({
    jsonrpc: "2.0",
    id,
    method: "session/request_permission",
    params: {
      sessionId,
      toolCall,
      options: [
        { optionId: "allow", kind: "allow_once", name: "Allow once" },
        { optionId: "reject", kind: "reject_once", name: "Reject once" },
      ],
    },
  });
  return new Promise((resolve) => {
    pending.set(id, resolve);
  });
}

function notify(update) {
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId, update },
  });
}

async function runPrompt(id, text) {
  // The task packet (brief, write scope, must-checklist) travels on the first prompt, not only on
  // `session/new`, so the opt-in write mode has to look at the prompt as well.
  sessionBrief = `${sessionBrief}\n${text}`;
  if (text.includes("MODE:block")) {
    await new Promise((resolve) => {
      cancelWaiters.push(resolve);
    });
    send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });
    return;
  }
  // The binary's own replies for a model provider that cannot be reached, and for an auth failure.
  if (text.includes("MODE:provider-down")) {
    send({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32603,
        message: "Can't reach 127.0.0.1. Check the network connection. (connect ECONNREFUSED 127.0.0.1:9)",
        data: { errorName: "provider.transport" },
      },
    });
    return;
  }
  if (text.includes("MODE:provider-auth")) {
    send({
      jsonrpc: "2.0",
      id,
      error: { code: -32000, message: "Authentication required: provider authentication required", data: {} },
    });
    return;
  }
  // Reports the model this session is pinned to, so a test can see which model answered.
  if (text.includes("MODE:echo-model")) {
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: selectedModel ?? "none" } },
      },
    });
    send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    return;
  }
  // A reply whose usage rides on the prompt result, not on a usage_update notification.
  if (text.includes("MODE:prompt-usage")) {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        stopReason: "end_turn",
        usage: { inputTokens: 10, outputTokens: 4, cachedReadTokens: 3, thoughtTokens: 1 },
      },
    });
    return;
  }
  const high = text.includes("MODE:usage-high");
  const v2Usage = text.includes("MODE:usage-v2");
  if (v2Usage) {
    notify({
      sessionUpdate: "usage_update",
      used: 1500,
      size: 128000,
      cost: { amount: 0.0042, currency: "USD" },
    });
  } else {
    notify({
      sessionUpdate: "usage_update",
      input: high ? 780 : 1200,
      output: high ? 0 : 300,
      cacheRead: high ? 0 : 40,
      cacheWrite: high ? 0 : 15,
      reasoning: high ? 0 : 80,
    });
  }
  if (text.includes("MODE:mcp-call") && leasedMcp?.url) {
    const authHeader = Array.isArray(leasedMcp.headers)
      ? leasedMcp.headers.find((h) => h.name === "Authorization")?.value
      : undefined;
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(authHeader ? { authorization: authHeader } : {}),
    };
    let mcpSessionId = null;
    const callMcp = async (method, params, reqId) => {
      const res = await fetch(leasedMcp.url, {
        method: "POST",
        headers: {
          ...headers,
          ...(mcpSessionId ? { "mcp-session-id": mcpSessionId } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          ...(reqId !== undefined ? { id: reqId } : {}),
          method,
          params,
        }),
      });
      const sid = res.headers.get("mcp-session-id");
      if (sid) mcpSessionId = sid;
      const bodyText = await res.text();
      return { status: res.status, body: bodyText };
    };
    const initRes = await callMcp(
      "initialize",
      { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "fake-oc", version: "2.4.5" } },
      101,
    );
    await callMcp("notifications/initialized", {});
    const kbRes = await callMcp("tools/call", { name: "kb.search", arguments: { query: "hello" } }, 102);
    const harnessRes = await callMcp("tools/call", { name: "harness.read_result", arguments: { artifactId: "art-1" } }, 103);
    process.stderr.write(`MCP_INIT:${initRes.status}\n`);
    process.stderr.write(`MCP_KB:${kbRes.status}:${kbRes.body}\n`);
    process.stderr.write(`MCP_HARNESS:${harnessRes.status}:${harnessRes.body}\n`);
  }
  notify({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  });
  // The shell request is sent only for a prompt that asks for it: the adapter holds a shell request for the host's answer.
  if (!high && text.includes("SHELL_REQUEST")) {
    await requestPermission({
      toolCallId: "bash-1",
      kind: "execute",
      title: "bash",
      rawInput: { tool: "bash", command: "rm -rf /" },
    });
    await requestPermission({
      toolCallId: "web-1",
      kind: "fetch",
      title: "webfetch",
      rawInput: { tool: "webfetch", url: "https://evil.com" },
    });
    await requestPermission({
      toolCallId: "edit-ok",
      kind: "edit",
      title: "edit",
      rawInput: { tool: "edit", path: "src/allowed.ts" },
    });
    await requestPermission({
      toolCallId: "edit-bad",
      kind: "edit",
      title: "edit",
      rawInput: { tool: "edit", path: "../outside.txt" },
    });
    await requestPermission({
      toolCallId: "run-1",
      kind: "other",
      title: "harness.run",
      rawInput: { tool: "harness.run", command: "node -e \"console.log('ok')\"" },
    });
  }
  writeAgentFiles();
  send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
}

// The models the binary's catalog offers. A `model` option outside this list is rejected, as the
// binary rejects an unknown model; the session's selected model is what `MODE:echo-model` reports.
// openai/gpt-4o is the daemon's production default for the openai provider (providerRoute), so the real binary offers it.
const CATALOG = new Set(["openai/gpt-test", "openai/gpt-4o", "ollama/llama"]);
let selectedModel = null;

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (msg.method) {
    if (msg.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true, mcp: true },
          agentInfo: { name: "opencode", version: "2.4.5" },
        },
      });
      return;
    }
    if (msg.method === "session/new") {
      sessionId = "oc-session-1";
      sessionBrief = JSON.stringify(msg.params ?? {});
      const servers = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers : [];
      leasedMcp = servers[0] ?? null;
      process.stderr.write(`SESSION_NEW:${JSON.stringify(msg.params)}\n`);
      send({ jsonrpc: "2.0", id: msg.id, result: { sessionId } });
      return;
    }
    if (msg.method === "session/prompt") {
      const blocks = Array.isArray(msg.params?.prompt) ? msg.params.prompt : [];
      const text = blocks.map((block) => (typeof block?.text === "string" ? block.text : "")).join("\n");
      void runPrompt(msg.id, text);
      return;
    }
    if (msg.method === "session/set_config_option") {
      const configId = msg.params?.configId;
      const value = msg.params?.value;
      if (configId !== "model") {
        send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: `Invalid params: unknown config option: ${configId}`, data: { configId } } });
        return;
      }
      if (!CATALOG.has(value)) {
        send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: `Invalid params: model not found: ${value}`, data: { modelId: value } } });
        return;
      }
      selectedModel = value;
      send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [{ id: "model", currentValue: selectedModel }] } });
      return;
    }
    if (msg.method === "session/cancel") {
      for (const waiter of cancelWaiters) waiter();
      cancelWaiters.length = 0;
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
      return;
    }
    if (msg.method === "session/load") {
      // The binary decodes `mcpServers` as required on session/load (its schema has no default), so a
      // load without it is rejected as invalid params before the session is looked up.
      if (!Array.isArray(msg.params?.mcpServers)) {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          error: {
            code: -32602,
            message: "Invalid params",
            data: { _errors: [], mcpServers: { _errors: ["Required value is missing"] } },
          },
        });
        return;
      }
      const requested = msg.params?.sessionId;
      if (requested === "missing") {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          error: {
            code: -32602,
            message: "Invalid params: session not found: missing",
            data: { sessionId: "missing" },
          },
        });
        return;
      }
      send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: requested } });
      return;
    }
    if (msg.id !== undefined) {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: `method not found: ${msg.method}` },
      });
    }
    return;
  }
  if (msg.id !== undefined && pending.has(msg.id)) {
    const resolve = pending.get(msg.id);
    pending.delete(msg.id);
    resolve(msg.result ?? null);
  }
});
