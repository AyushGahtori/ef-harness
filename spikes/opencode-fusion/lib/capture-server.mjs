// A loopback HTTP server that records exactly what a provider client sends (method, path, headers, raw body
// bytes) and answers with a small, protocol-correct reply so the caller completes normally.
// It is the stand-in for a PAID provider endpoint (a named test double, per CONTRIBUTING_AGENTS.md): the request
// bytes it records are the real ones the real client produced.
import http from "node:http";

const reply = (path) => {
  if (path.includes("/messages")) {
    return {
      id: "msg_spike",
      type: "message",
      role: "assistant",
      model: "spike",
      content: [{ type: "text", text: "hello" }],
      stop_reason: "end_turn",
      usage: {
        input_tokens: 1,
        output_tokens: 1,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    };
  }
  if (path.includes("/responses")) {
    return {
      id: "resp_spike",
      object: "response",
      status: "completed",
      model: "spike",
      output: [
        {
          type: "message",
          id: "m1",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "hello", annotations: [] }],
        },
      ],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    };
  }
  return {
    id: "chatcmpl-spike",
    object: "chat.completion",
    created: 0,
    model: "spike",
    choices: [
      { index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };
};

export async function startCaptureServer() {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      requests.push({
        method: req.method,
        path: req.url,
        headers: { ...req.headers },
        body: body.toString("utf8"),
        bytes: body.length,
      });
      const wantsStream = /"stream"\s*:\s*true/.test(body.toString("utf8"));
      if (wantsStream) {
        // minimal SSE so streaming callers also finish; the body is what we care about
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(reply(req.url ?? "")));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    reset: () => requests.splice(0, requests.length),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
