// Checks the real Antigravity CLI does a whole coding task the way EF Harness gives it one. Run on the machine that
// has `agy`, signed in:
//   node scripts/dev/agy-live-check.mjs             two small coding turns on gemini-4-hydrogen-medium
//   node scripts/dev/agy-live-check.mjs --planning  two small single answers with a schema on gemini-4-hydrogen-high
// Each runs in a throwaway folder in TEMP that is removed afterwards.
// Set AGY_BIN when `agy` is somewhere else.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const PLANNING = process.argv.includes("--planning");
const MODEL = PLANNING ? "gemini-4-hydrogen-high" : "gemini-4-hydrogen-medium";
const LIMIT_MS = 180_000;

function findAgy() {
  if (process.env.AGY_BIN) return process.env.AGY_BIN;
  const name = process.platform === "win32" ? "agy.exe" : "agy";
  const folders = (process.env.PATH ?? process.env.Path ?? "").split(path.delimiter);
  if (process.platform === "win32") {
    folders.push(path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "agy", "bin"));
  }
  return folders.map((folder) => path.join(folder, name)).find((file) => fs.existsSync(file)) ?? null;
}

/** Error text only, without anything that could identify the account. */
const safe = (text) =>
  String(text)
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[email]")
    .replace(/[A-Za-z0-9_\-.]{32,}/g, "[long value]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);

const agy = findAgy();
if (!agy) {
  console.log("FAIL  agy was not found. Install it, or set AGY_BIN to its full path.");
  process.exit(1);
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef agy check "));
const git = (...args) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8", windowsHide: true }).stdout?.trim() ?? "";

/** One message, started the way EF starts it: a whole task, one NDJSON line on stdin, `--conversation` to go on. */
function turn({ prompt, conversation, schema }) {
  const args = ["--input-format", "stream-json", "--output-format", "stream-json", "--mode", schema ? "plan" : "accept-edits"];
  args.push("--print-timeout", "0", "--disable-slash-commands", "--model", MODEL);
  if (conversation) args.push("--conversation", conversation);
  if (schema) args.push("--json-schema", schema);
  return new Promise((resolve) => {
    const child = spawn(agy, args, { cwd: root, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
      else child.kill("SIGKILL");
    }, LIMIT_MS);
    child.stdout.on("data", (chunk) => (out += chunk.toString("utf8")));
    child.stderr.on("data", (chunk) => (err += chunk.toString("utf8")));
    child.stdin.on("error", () => {});
    const done = (exit) => {
      clearTimeout(timer);
      const events = out.split(/\r?\n/).flatMap((line) => {
        try {
          return [JSON.parse(line)];
        } catch {
          return [];
        }
      });
      const result = events.find((event) => event.event === "result")?.result ?? null;
      // The result line totals the whole conversation; this turn is the sum of its steps.
      const steps = new Map();
      const tools = [];
      for (const event of events) {
        const step = event.event === "step_update" ? event.step_update : null;
        if (step?.usage) steps.set(step.step_index, step.usage);
        if (step?.tool_name && step.state === "ACTIVE") tools.push(step.tool_name);
      }
      const sum = (key) => [...steps.values()].reduce((total, usage) => total + (Number(usage[key]) || 0), 0);
      // An empty reply is fine: the files are the answer, and a refused shell command can leave one.
      const ok = exit === 0 && result?.status === "SUCCESS";
      const why = timedOut
        ? "no result in time"
        : safe(result?.error || err || out || `exit ${exit}`);
      resolve({
        exit,
        ok,
        why,
        tools,
        response: String(result?.response ?? ""),
        cached: sum("cache_read_tokens"),
        fresh: sum("input_tokens"),
        output: sum("output_tokens"),
        id: result?.conversation_id || events[0]?.conversation_id || "",
      });
    };
    child.on("error", (error) => {
      err += error.message;
      done(1);
    });
    child.on("close", (code) => done(code ?? 1));
    child.stdin.end(`${JSON.stringify({ event: "user", message: { role: "user", content: prompt } })}\n`);
  });
}

/** A stand-in for EF's MCP server: it only notes whether `agy` found it in `.agents/mcp_config.json`. */
let mcpCalls = 0;
const mcp = http.createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    mcpCalls += 1;
    let call = {};
    try {
      call = JSON.parse(body);
    } catch {
      // Not a JSON-RPC post.
    }
    if (call.id === undefined) return void response.writeHead(202).end();
    const result =
      call.method === "initialize"
        ? { protocolVersion: call.params?.protocolVersion ?? "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "ef-harness", version: "0" } }
        : { tools: [] };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result }));
  });
});

let failed = 0;
function report(pass, name, detail = "") {
  if (!pass) failed += 1;
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `: ${detail}` : ""}`);
}

/** What the turn changed, and what it cost. */
function show(label, result) {
  const edits = git("status", "--porcelain", "--untracked-files=all")
    .split("\n")
    .filter((line) => line && !line.includes(".agents/"));
  console.log(`      ${label}: exit ${result.exit}, ${result.fresh} new and ${result.cached} cached input tokens, ${result.output} output tokens`);
  console.log(`      tools: ${result.tools.join(", ") || "none"}; files changed: ${edits.join(", ") || "none"}`);
  git("add", "-A", "--", ".", ":!.agents");
  git("-c", "user.name=check", "-c", "user.email=check@example.invalid", "commit", "-qm", label);
  return edits.length;
}

/** Planning and review: one answer each, from an empty folder, the second in the same conversation. */
async function planning() {
  const schema = path.join(os.tmpdir(), `${path.basename(root)}.schema.json`);
  fs.writeFileSync(schema, JSON.stringify({ type: "object", properties: { answer: { type: "number" } }, required: ["answer"], additionalProperties: false }));
  const note = "\nAnswer from this message only. Do not use any tools. Return ONLY one JSON object with a number field named answer.";
  // With a schema agy sends its own answer and then the checked one in the same reply. The last one counts, as in EF.
  const parsed = (text) => {
    const plain = text.replace(/^\s*```(?:json)?|```\s*$/g, "");
    for (let at = plain.indexOf("{"); at >= 0; at = plain.indexOf("{", at + 1)) {
      try {
        return JSON.parse(plain.slice(at)).answer;
      } catch {
        // Not where the last one starts.
      }
    }
    return undefined;
  };
  const tokens = (result) => `${result.fresh} new and ${result.cached} cached input tokens, ${result.output} output tokens`;
  const check = (name, result, expected) => {
    const pass = result.ok && parsed(result.response) === expected;
    report(pass, name, pass ? tokens(result) : `${result.ok ? safe(result.response) || "empty reply" : result.why} (${tokens(result)})`);
  };
  try {
    const first = await turn({ schema, prompt: `What is 2 + 3?${note}` });
    check("answer follows the schema", first, 5);
    if (!first.id) return report(false, "resumed turn", "the first turn gave no conversation id");
    const second = await turn({ schema, conversation: first.id, prompt: `Add 4 to that.${note}` });
    check("resumed turn", second, 9);
    report(second.id === first.id && second.cached > 0, "the cache is reused", second.id === first.id ? `${second.cached} tokens read from cache` : "a different conversation");
    report(fs.readdirSync(root).length === 0, "nothing was written to the folder");
  } finally {
    fs.rmSync(schema, { force: true });
  }
}

try {
  if (PLANNING) {
    await planning();
  } else {
    git("init", "-q");
    git("-c", "user.name=check", "-c", "user.email=check@example.invalid", "commit", "-qm", "start", "--allow-empty");
    await new Promise((resolve) => mcp.listen(0, "127.0.0.1", resolve));
    fs.mkdirSync(path.join(root, ".agents"));
    fs.writeFileSync(
      path.join(root, ".agents", "mcp_config.json"),
      JSON.stringify({ mcpServers: { "ef-harness": { serverUrl: `http://127.0.0.1:${mcp.address().port}/mcp`, headers: { Authorization: "Bearer check" } } } }),
    );

    const first = await turn({
      prompt:
        "Write add.mjs exporting a function add(a, b) that returns their sum, and add.test.mjs that checks it with node:assert. Only write and edit files; do not run any command. Then reply DONE.",
    });
    const made = show("task", first);
    report(first.ok && made > 0 && fs.existsSync(path.join(root, "add.mjs")), "whole task writes its files", first.ok ? "" : first.why);

    if (first.id) {
      const second = await turn({
        conversation: first.id,
        prompt: 'EF\'s checks rejected your work:\nadd("2", "3") must return 5, not "23".\nYour files are still in the folder. Fix them.',
      });
      const fixed = show("after the rejection", second);
      report(second.ok && fixed > 0, "rejection is fixed in the same conversation", second.ok ? "" : second.why);
      report(second.id === first.id && second.cached > 0, "the cache is reused", second.id === first.id ? `${second.cached} tokens read from cache` : "a different conversation");
    } else {
      report(false, "rejection is fixed in the same conversation", "the first turn gave no conversation id");
    }
    console.log(`INFO  .agents/mcp_config.json ${mcpCalls > 0 ? "was read: agy called the MCP server" : "was NOT used: agy never called the MCP server"}`);
  }
} finally {
  mcp.close();
  mcp.closeAllConnections();
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    console.log(`Could not remove ${root}`);
  }
}
process.exit(failed === 0 ? 0 : 1);
