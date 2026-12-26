// The AI of the Windows walk: a server on this computer that answers like an OpenAI-compatible service. What it says is
// the scripted to-do list model of the whole-path tests. No request leaves the computer and none is written down: the
// log says only which part of EF asked.
//
//   node --import tsx scripts/ci/walk/stand-in.mts <port> <log file>
import { appendFileSync } from "node:fs";
import http from "node:http";
import { goodAnswer } from "../../../apps/daemon/tests/bug-gate/good-model.js";
import type { ModelRequest, Said } from "../../../apps/daemon/tests/bug-gate/scripted-host.js";
import { webModel } from "../../../apps/daemon/tests/bug-gate/web-model.js";

const [port = "4177", logFile = "stand-in.log"] = process.argv.slice(2);
const web = webModel();

interface Body {
  readonly stream?: boolean;
  readonly messages?: readonly { readonly role?: string; readonly content?: unknown }[];
  readonly tools?: readonly { readonly function?: { readonly name?: string }; readonly name?: string }[];
}

const textOf = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => (part as { text?: string }).text ?? "").join("\n") : "";

/** The good model's question names a criterion by its id; a real model asks in words. */
const forThisApp = (said: { text: string }): { text: string } => ({
  text: said.text.replace(/"text":"For the standup app, how should we handle [^"]*"/, '"text":"Which of these fits your to-do list best?"'),
});

function answer(body: Body, requestId: string): { said: Said; role: string } {
  const turns = (body.messages ?? []).map((message) => textOf(message.content));
  const role = /^gw-([A-Za-z0-9_]+)-/.exec(requestId)?.[1] ?? ((body.tools?.length ?? 0) > 0 ? "worker" : "unknown");
  const request: ModelRequest = { role, text: turns.join("\n"), turns: turns.filter((_, index) => body.messages?.[index]?.role !== "system") };
  return { said: web.answer(request) ?? forThisApp(goodAnswer(request)), role };
}

const plain = (name: string): string => name.replace(/[^A-Za-z0-9]+/g, "").toLowerCase();

/** A worker's answer names its tool calls in text; a request that offered tools gets them as real tool calls. */
function asReply(text: string, body: Body): { content: string; calls: { name: string; arguments: string }[] } {
  const offered = (body.tools ?? []).map((tool) => tool.function?.name ?? tool.name ?? "");
  if (offered.length === 0) return { content: text, calls: [] };
  let parsed: { say?: string; tool_calls?: { name: string; arguments: unknown }[] };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    return { content: text, calls: [] };
  }
  if (!Array.isArray(parsed.tool_calls)) return { content: text, calls: [] };
  return {
    content: parsed.say ?? "",
    calls: parsed.tool_calls.map((call) => ({
      name: offered.find((name) => plain(name) === plain(call.name)) ?? call.name,
      arguments: JSON.stringify(call.arguments),
    })),
  };
}

const usage = { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 };
let count = 0;

http
  .createServer((req, res) => {
    const send = (status: number, value: unknown): void => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.method === "GET" && /\/models$/.test(req.url ?? "")) return send(200, { object: "list", data: [{ id: "custom-model", object: "model" }] });
    if (req.method !== "POST" || !/\/chat\/completions$/.test(req.url ?? "")) return send(404, { error: { message: "not found" } });
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Body;
      const { said, role } = answer(body, String(req.headers["x-client-request-id"] ?? ""));
      const id = `chatcmpl-walk-${String((count += 1))}`;
      appendFileSync(logFile, `${new Date().toISOString()} #${String(count)} asked by ${role}; ${"text" in Object(said) ? "answered" : "no answer"}\n`);
      if (said === "silent" || "error" in said) return send(500, { error: { message: "the stand-in has no answer" } });
      const { content, calls } = asReply(said.text, body);
      const finish = calls.length > 0 ? "tool_calls" : "stop";
      const toolCalls = calls.map((call, index) => ({ index, id: `call_${String(count)}_${String(index)}`, type: "function", function: call }));
      const base = { id, created: 0, model: "custom-model" };
      if (body.stream !== true) {
        const message = { role: "assistant", content, ...(calls.length > 0 ? { tool_calls: toolCalls } : {}) };
        return send(200, { ...base, object: "chat.completion", choices: [{ index: 0, message, finish_reason: finish }], usage });
      }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const event = (value: object): void => void res.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", ...value })}\n\n`);
      event({ choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] });
      if (calls.length > 0) event({ choices: [{ index: 0, delta: { tool_calls: toolCalls }, finish_reason: null }] });
      event({ choices: [{ index: 0, delta: {}, finish_reason: finish }] });
      event({ choices: [], usage });
      res.end("data: [DONE]\n\n");
    });
  })
  .listen(Number(port), "127.0.0.1", () => console.log(`stand-in model on http://127.0.0.1:${port}/v1`));
