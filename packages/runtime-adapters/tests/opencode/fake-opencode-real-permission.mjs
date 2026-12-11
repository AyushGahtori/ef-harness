/*
 * Fake opencode ACP peer replaying the exact shapes opencode 1.19.6 emits:
 *  - session/request_permission: title = file path, kind = "edit", rawInput.filepath,
 *    locations[].path, options once/always/reject;
 *  - fs/write_text_file delegated to the client (we must refuse it, not answer garbage);
 *  - session/update tool_call_update with a completed diff entry after the write.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";

const args = process.argv.slice(2);
if (args[0] === "--version") {
  process.stdout.write("opencode 1.19.6\n");
  process.exit(0);
}
if (args[0] === "acp" && args.includes("--help")) {
  process.stdout.write("Usage: opencode acp [--help]\nAgent Client Protocol\n");
  process.exit(0);
}
if (args[0] !== "acp") process.exit(2);

const sessionId = "oc-real-permission-1";
const options = [
  { optionId: "once", kind: "allow_once", name: "Allow once" },
  { optionId: "always", kind: "allow_always", name: "Always allow" },
  { optionId: "reject", kind: "reject_once", name: "Reject" },
];
const pending = new Map();
let nextId = 1;

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

function call(method, params) {
  const id = nextId;
  nextId += 1;
  send({ jsonrpc: "2.0", id, method, params });
  return new Promise((resolve) => pending.set(id, resolve));
}

const requestPermission = (toolCall) =>
  call("session/request_permission", { sessionId, toolCall, options });

function notify(update) {
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
}

async function runPrompt(id) {
  const worktree = process.cwd();
  const inScope = path.join(worktree, "src", "hello.ts");
  const outOfScope = path.join(worktree, "src", "other.ts");
  const content = "export function greet(name: string): string {\n  return `Hello, ${name}`;\n}\n";
  const toolCall = (toolCallId, target) => ({
    toolCallId,
    title: target,
    kind: "edit",
    status: "pending",
    locations: [{ path: target }],
    rawInput: { filepath: target, diff: `--- a\n+++ b\n@@ -0,0 +1,3 @@\n` },
  });

  const allowed = await requestPermission(toolCall("oc-tool-in-scope", inScope));
  const allowedOutcome = allowed?.outcome?.outcome === "selected" ? allowed.outcome.optionId : "cancelled";
  process.stderr.write(`REPLY oc-tool-in-scope ${allowedOutcome}\n`);
  if (allowedOutcome === "once" || allowedOutcome === "always") {
    mkdirSync(path.dirname(inScope), { recursive: true });
    writeFileSync(inScope, content, "utf8");
    notify({
      sessionUpdate: "tool_call_update",
      toolCallId: "oc-tool-in-scope",
      status: "completed",
      content: [{ type: "diff", path: inScope, oldText: "", newText: content }],
    });
  }

  // opencode also mirrors an allowed edit through the client when the capability is claimed; we
  // no longer claim it, so this must come back as a JSON-RPC error rather than a fake success.
  const fsWrite = await call("fs/write_text_file", { sessionId, path: inScope, content });
  process.stderr.write(`FS_WRITE ${fsWrite?.error ? "error" : "ok"}\n`);

  const denied = await requestPermission(toolCall("oc-tool-out-of-scope", outOfScope));
  const deniedOutcome = denied?.outcome?.outcome === "selected" ? denied.outcome.optionId : "cancelled";
  process.stderr.write(`REPLY oc-tool-out-of-scope ${deniedOutcome}\n`);

  send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
}

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (message.method) {
    if (message.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: "opencode", version: "1.19.6" } },
      });
      return;
    }
    if (message.method === "session/new") {
      send({ jsonrpc: "2.0", id: message.id, result: { sessionId } });
      return;
    }
    if (message.method === "session/prompt") {
      void runPrompt(message.id);
      return;
    }
    // The adapter pins the configured model after session/new; reply with the option's new value, as the binary does.
    if (message.method === "session/set_config_option") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: { configOptions: [{ id: "model", currentValue: message.params?.value }] },
      });
      return;
    }
    if (message.id !== undefined) send({ jsonrpc: "2.0", id: message.id, result: {} });
    return;
  }
  if (message.id !== undefined && pending.has(message.id)) {
    const resolve = pending.get(message.id);
    pending.delete(message.id);
    resolve(message.error ? { error: message.error } : (message.result ?? null));
  }
});
