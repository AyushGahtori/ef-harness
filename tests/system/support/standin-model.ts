// A model server on 127.0.0.1 for the desktop smoke test: the OpenAI chat protocol the app speaks, answered by the same
// scripted model as the whole-path test. No provider is called and no key exists.
import http from "node:http";
import { goodAnswer } from "../../../apps/daemon/tests/bug-gate/good-model.js";

interface Message {
  readonly role?: string;
  readonly content?: unknown;
}

const textOf = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => String((part as { text?: unknown }).text ?? "")).join("") : "";

export interface StandIn {
  /** The base address to register, with /v1. */
  readonly url: string;
  /** Every request's messages, for the evidence of a failed step. */
  readonly seen: (readonly Message[])[];
  /** While true, a coding request gets no answer: the build stays in the middle of a task, to be stopped. */
  holdWorkers: boolean;
  close(): Promise<void>;
}

/**
 * The last task connects the app in files the starter already has, and the scripted model can only create files. Its
 * write scope also takes the journey file the plan asks for, so for that task it creates that one.
 */
function forFinalWiring(prompt: string, reply: string): string {
  if (!/^write scope .*e2e\/\*\*/m.test(prompt) || !reply.includes('"write_new_file"')) return reply;
  const content = 'export const journey = "a person completes the main journey of the app";\n';
  return JSON.stringify({ say: "ok", tool_calls: [{ name: "write_new_file", arguments: { path: "e2e/journey.spec.ts", content } }] });
}

export function startStandInModel(): Promise<StandIn> {
  const seen: (readonly Message[])[] = [];
  const held = { holdWorkers: false };
  const server = http.createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      if (request.method === "GET") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ object: "list", data: [{ id: "scripted", object: "model" }] }));
        return;
      }
      const parsed = JSON.parse(body || "{}") as { messages?: Message[]; stream?: boolean };
      const messages = parsed.messages ?? [];
      seen.push(messages);
      const turns = messages.filter((message) => message.role !== "system").map((message) => textOf(message.content));
      const text = messages.map((message) => textOf(message.content)).join("\n");
      // The stage is named in the prompt; the coding and design models are told apart by the answer each must give.
      const role = text.includes("write scope ") ? "worker" : text.includes("You are the EF Harness system architect") ? "architect" : "other";
      if (role === "worker" && held.holdWorkers) return;
      // Two questions the app asks that the backend test never meets: what a first chat message is, and a chat title.
      const reply = text.includes('Label the latest message')
        ? JSON.stringify({ kind: "build", reply: "" })
        : text.includes("Reply with only the title")
          ? "Daily standup notes"
          : forFinalWiring(text, goodAnswer({ role, text, turns }).text);
      // What each coding task was given and got: a task the stand-in cannot do shows here why.
      if (role === "worker") console.log(`stand-in coder: ${/^write scope .*$/m.exec(text)?.[0] ?? "no write scope"} -> ${reply.slice(0, 120).replaceAll("\n", " ")}`);
      const base = { id: "standin", created: 0, model: "scripted" };
      const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
      if (parsed.stream === true) {
        response.writeHead(200, { "content-type": "text/event-stream" });
        for (const choice of [
          { index: 0, delta: { role: "assistant", content: reply }, finish_reason: null },
          { index: 0, delta: {}, finish_reason: "stop" },
        ]) {
          response.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [choice], usage })}\n\n`);
        }
        response.end("data: [DONE]\n\n");
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }], usage }));
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resolve(
        Object.assign(held, {
          url: `http://127.0.0.1:${String(port)}/v1`,
          seen,
          close: () =>
            new Promise<void>((done) => {
              server.closeAllConnections();
              server.close(() => done());
            }),
        }),
      );
    });
  });
}
