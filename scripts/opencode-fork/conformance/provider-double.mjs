// CONFORMANCE PROVIDER DOUBLE (a double, named as one). It is a loopback HTTP server that speaks the OpenAI-compatible
// chat-completions protocol over a real socket: GET /v1/models and POST /v1/chat/completions (JSON or SSE when stream is
// set). It answers with the assistant text "ok" and real usage counts. A user prompt that contains PERMISSION_TRIGGER
// makes it request a tool call (a `write` into the worktree, which the adapter's policy gates with a permission request);
// once a tool result is in the conversation it answers "ok" again. It exists because the P3.1 live conformance run must not
// need a paid provider key. It is not production code and is used only by runtime-adapter-suite.mjs. Every request is
// recorded in `requests`, so a run can show which endpoints the binary called.
import http from "node:http"

export const DOUBLE_MODEL = "gpt-5.2"
export const PERMISSION_TRIGGER = "PERMISSION_PROBE"
// A prompt with this trigger makes the double request a bash tool call running the command the probe passes to
// startProviderDouble({ bashCommand }). The ACP ask probe uses it to make the binary raise session/request_permission.
export const BASH_TRIGGER = "PERMISSION_PROBE_BASH"
// A prompt with this trigger makes the double request a read tool call of `probe.readPath` (the fork's read tool takes `path`).
export const READ_TRIGGER = "PERMISSION_PROBE_READ"
const REPLY = "ok"
const USAGE = { prompt_tokens: 12, completion_tokens: 1, total_tokens: 13 }
const ID = "chatcmpl-conformance-double"

function textOf(content) {
  if (typeof content === "string") return content
  if (Array.isArray(content)) return content.map((part) => (typeof part?.text === "string" ? part.text : "")).join(" ")
  return ""
}

/**
 * The reply for a conversation. A tool result already in it finishes the turn with text. A user message carrying
 * BASH_TRIGGER asks for the bash command in `probe.bashCommand`. A user message carrying PERMISSION_TRIGGER asks for an
 * edit of `probe.editPath` (default README.md in the worktree).
 */
export function decideReply(messages, probe = {}) {
  const list = Array.isArray(messages) ? messages : []
  if (list.some((message) => message?.role === "tool")) return { kind: "text" }
  const user = [...list].reverse().find((message) => message?.role === "user")
  const text = user ? textOf(user.content) : ""
  if (text.includes(BASH_TRIGGER) && typeof probe.bashCommand === "string") {
    return { kind: "tool", tool: { name: "bash", arguments: { command: probe.bashCommand, description: "conformance ask probe" } } }
  }
  if (text.includes(READ_TRIGGER) && typeof probe.readPath === "string") {
    return { kind: "tool", tool: { name: "read", arguments: { path: probe.readPath } } }
  }
  if (text.includes(PERMISSION_TRIGGER)) {
    return {
      kind: "tool",
      tool: {
        name: "edit",
        arguments: {
          path: probe.editPath ?? "README.md",
          oldString: "runtime adapter conformance worktree",
          newString: "runtime adapter conformance worktree (permission probe)",
        },
      },
    }
  }
  return { kind: "text" }
}

function completionJson(model, reply) {
  const message =
    reply.kind === "tool"
      ? {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "call_conformance_1", type: "function", function: { name: reply.tool.name, arguments: JSON.stringify(reply.tool.arguments) } },
          ],
        }
      : { role: "assistant", content: REPLY }
  return {
    id: ID,
    object: "chat.completion",
    created: 0,
    model,
    choices: [{ index: 0, message, finish_reason: reply.kind === "tool" ? "tool_calls" : "stop" }],
    usage: USAGE,
  }
}

function sseChunks(model, reply) {
  const base = { id: ID, object: "chat.completion.chunk", created: 0, model }
  if (reply.kind === "tool") {
    return [
      {
        ...base,
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              content: null,
              tool_calls: [{ index: 0, id: "call_conformance_1", type: "function", function: { name: reply.tool.name, arguments: "" } }],
            },
            finish_reason: null,
          },
        ],
      },
      {
        ...base,
        choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(reply.tool.arguments) } }] }, finish_reason: null }],
      },
      { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: USAGE },
    ]
  }
  return [
    { ...base, choices: [{ index: 0, delta: { role: "assistant", content: REPLY }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: USAGE },
  ]
}

/** Starts the double on 127.0.0.1 with an ephemeral port. Resolves with { url, requests, close }. */
export function startProviderDouble(probe = {}) {
  const requests = []
  const server = http.createServer((req, res) => {
    let body = ""
    req.setEncoding("utf8")
    req.on("data", (chunk) => {
      body += chunk
    })
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url })
      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ object: "list", data: [{ id: DOUBLE_MODEL, object: "model", created: 0, owned_by: "double" }] }))
        return
      }
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        let parsed
        try {
          parsed = JSON.parse(body || "{}")
        } catch {
          res.writeHead(400, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: { message: "double: request body is not JSON" } }))
          return
        }
        const model = typeof parsed.model === "string" ? parsed.model : DOUBLE_MODEL
        const reply = decideReply(parsed.messages, probe)
        const roles = (Array.isArray(parsed.messages) ? parsed.messages : []).map((message) => message?.role)
        const lastUser = [...(Array.isArray(parsed.messages) ? parsed.messages : [])].reverse().find((message) => message?.role === "user")
        // toolContent: what the binary handed back from tool calls (a denied tool returns its refusal here).
        const toolContent = (Array.isArray(parsed.messages) ? parsed.messages : [])
          .filter((message) => message?.role === "tool")
          .map((message) => textOf(message.content))
          .join("\n")
          .slice(0, 2000)
        requests.push({ method: req.method, url: req.url, reply: reply.kind, roles, lastUser: textOf(lastUser?.content).slice(0, 160), toolContent })
        if (parsed.stream) {
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
          for (const chunk of sseChunks(model, reply)) res.write(`data: ${JSON.stringify(chunk)}\n\n`)
          res.end("data: [DONE]\n\n")
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify(completionJson(model, reply)))
        return
      }
      res.writeHead(404, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: { message: `double: no route for ${req.method} ${req.url}` } }))
    })
  })
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      resolve({
        url: `http://127.0.0.1:${port}`,
        requests,
        close: () => new Promise((done) => server.close(() => done())),
      })
    })
  })
}
