// Phase 0 spike plugin for stock OpenCode v2.4.5. NOT shipped: it exists only to prove (or disprove) the
// fusion plan's assumptions S1, S2, S3, S5 and S7 against the real OpenCode server.
//
// It is a plain ES module so the stock `opencode.exe` can load it from `<project>/.opencode/plugins/`
// without any build step. Every observation is appended to the JSONL file named by EF_SPIKE_LOG, so the
// drivers assert on what the plugin saw, not on a local flag.
//
// Modes (EF_SPIKE_MODE): "language" (default) serves ef-harness/brain through ctx.aisdk.hook("language");
// "http" serves ef-http/brain through ctx.session.hook("http.request") instead (the plan's fallback).
import { Plugin } from "@opencode/plugin";
import { Schema } from "effect";
import fs from "node:fs";
import net from "node:net";
import { pathToFileURL } from "node:url";

const LOG = process.env.EF_SPIKE_LOG;
const MODE = process.env.EF_SPIKE_MODE ?? "language";
const PROVIDER = "ef-harness";
const HTTP_PROVIDER = "ef-http";
const MODEL = "brain";
const PACKAGE = "@ef-harness/spike-brain";

const log = (kind, data = {}) => {
  if (!LOG) return;
  fs.appendFileSync(LOG, JSON.stringify({ t: Date.now(), kind, ...data }) + "\n");
};

const counters = { brainCalls: 0, httpRequests: 0, titleCalls: 0 };
const state = { lastSessionID: undefined, ctx: undefined };
const s1 = { status: "idle", startedAt: 0, result: undefined };

const lastText = (prompt) => {
  for (let i = prompt.length - 1; i >= 0; i--) {
    const message = prompt[i];
    if (message.role === "system") continue;
    return { index: i, message };
  }
  return undefined;
};

const textOf = (message) =>
  (Array.isArray(message.content) ? message.content : [])
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");

const toolResultOf = (message) =>
  (Array.isArray(message.content) ? message.content : []).filter(
    (part) => part.type === "tool-result",
  );

// The same decision the production brain will make: look only at the latest turn.
function decide(prompt) {
  const last = lastText(prompt);
  if (!last) return { kind: "empty" };
  if (last.message.role === "tool") {
    const results = toolResultOf(last.message);
    return { kind: "tool-result", results };
  }
  const text = textOf(last.message);
  if (text.includes("S1PIPE")) return { kind: "pipe", text };
  if (text.includes("S5KEY")) return { kind: "key", text };
  if (text.includes("S3SYNTH")) return { kind: "synth", text };
  if (text.includes("QUESTION")) return { kind: "question", text };
  return { kind: "echo", text };
}

const QUESTION_INPUT = {
  questions: [
    {
      header: "Required: Platform",
      question: "Which platform should the app target?",
      options: [
        { label: "Web (Recommended)", description: "Runs in the browser" },
        { label: "Desktop", description: "Electron shell" },
      ],
    },
    {
      header: "Auth",
      question: "Which sign-in methods?",
      multiple: true,
      options: [
        { label: "Email", description: "Email and password" },
        { label: "Google", description: "Google OAuth" },
      ],
    },
  ],
};

function streamFor(decision) {
  const parts = [{ type: "stream-start", warnings: [] }];
  const id = `brain-${counters.brainCalls}`;
  parts.push({ type: "reasoning-start", id: `${id}-r` });
  parts.push({ type: "reasoning-delta", id: `${id}-r`, delta: "Reviewing your requirements" });
  parts.push({ type: "reasoning-end", id: `${id}-r` });
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };
  const say = (text) => {
    parts.push({ type: "text-start", id });
    parts.push({ type: "text-delta", id, delta: text });
    parts.push({ type: "text-end", id });
  };
  if (decision.kind === "question") {
    say("I have two questions before planning.");
    parts.push({
      type: "tool-call",
      toolCallId: `call-q-${counters.brainCalls}`,
      toolName: "question",
      input: JSON.stringify(QUESTION_INPUT),
    });
    parts.push({ type: "finish", finishReason: { unified: "tool-calls", raw: "tool_use" }, usage });
  } else if (decision.kind === "tool-result") {
    const text = decision.results
      .map((result) => JSON.stringify(result.output ?? result.result ?? result))
      .join(" | ");
    say(`ANSWERS-RECEIVED ${text}`);
    parts.push({ type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage });
  } else {
    say(`ECHO ${decision.text ?? ""}`);
    parts.push({ type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage });
  }
  return parts;
}

class BrainModel {
  specificationVersion = "v3";
  provider = PROVIDER;
  supportedUrls = {};
  constructor(modelId) {
    this.modelId = modelId;
  }
  async doGenerate() {
    throw new Error("brain only streams");
  }
  async doStream(options) {
    counters.brainCalls += 1;
    const decision = decide(options.prompt);
    log("brain.doStream", {
      n: counters.brainCalls,
      decision: decision.kind,
      tools: (options.tools ?? []).map((tool) => tool.name),
      promptRoles: options.prompt.map((message) => message.role),
      headerNames: Object.keys(options.headers ?? {}),
    });
    if (decision.kind === "pipe") return runSideProbe("S1PIPE");
    if (decision.kind === "key") return runSideProbe("S5KEY");
    const parts = streamFor(decision);
    const stream = new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    });
    return { stream };
  }
}

// S5: can a plugin read the API key a user connected through OpenCode's own connect flow?
async function probeKey(providerID) {
  const ctx = state.ctx;
  const out = { providerID };
  try {
    const active = await ctx.integration.connection.active(providerID);
    out.active = active ? JSON.parse(JSON.stringify(active)) : null;
    if (active) {
      const credential = await ctx.integration.connection.resolve(active);
      out.resolved = credential === undefined ? null : credential;
    }
  } catch (error) {
    out.error = String(error?.stack ?? error);
  }
  return out;
}

// S1: open the harnessd named pipe from inside this (Bun) process and report what happened.
async function probePipe(pipePath) {
  const result = {
    pipePath,
    runtime: typeof Bun !== "undefined" ? `bun ${Bun.version}` : `node ${process.version}`,
  };
  await new Promise((resolve) => {
    const socket = net.connect(pipePath);
    const timer = setTimeout(() => {
      result.error = "connect timeout";
      socket.destroy();
      resolve();
    }, 5000);
    socket.once("connect", () => {
      result.connected = true;
      clearTimeout(timer);
      socket.end();
      resolve();
    });
    socket.once("error", (error) => {
      result.error = String(error);
      clearTimeout(timer);
      resolve();
    });
  });
  return result;
}

function runSideProbe(name) {
  const run = async () => {
    if (name === "S5KEY") return probeKey(process.env.EF_SPIKE_KEY_PROVIDER ?? "deepseek");
    if (name === "S1PIPE") return probePipe(process.env.EF_HARNESS_PIPE);
    return {};
  };
  const stream = new ReadableStream({
    async start(controller) {
      const result = await run();
      log(`probe.${name}`, result);
      controller.enqueue({ type: "stream-start", warnings: [] });
      controller.enqueue({ type: "text-start", id: "p" });
      controller.enqueue({ type: "text-delta", id: "p", delta: `${name} done` });
      controller.enqueue({ type: "text-end", id: "p" });
      controller.enqueue({
        type: "finish",
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
      });
      controller.close();
    },
  });
  return { stream };
}

// The `http.request` fallback: answer the model request ourselves with an OpenAI chat-completions SSE body.
function sseFor(decision) {
  const chunk = (delta, finish) =>
    `data: ${JSON.stringify({
      id: "chatcmpl-ef",
      object: "chat.completion.chunk",
      created: 0,
      model: MODEL,
      choices: [{ index: 0, delta, finish_reason: finish ?? null }],
    })}\n\n`;
  let body = chunk({ role: "assistant", content: "" });
  body += chunk({ reasoning_content: "Reviewing your requirements" });
  if (decision.kind === "question") {
    body += chunk({ content: "I have two questions before planning." });
    body += chunk({
      tool_calls: [
        {
          index: 0,
          id: `call-q-${counters.httpRequests}`,
          type: "function",
          function: { name: "question", arguments: JSON.stringify(QUESTION_INPUT) },
        },
      ],
    });
    body += chunk({}, "tool_calls");
  } else if (decision.kind === "tool-result") {
    body += chunk({ content: `ANSWERS-RECEIVED ${decision.results.length}` });
    body += chunk({}, "stop");
  } else {
    body += chunk({ content: `ECHO ${decision.text ?? ""}` });
    body += chunk({}, "stop");
  }
  body += `data: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const messagesOfOpenAIBody = async (request) => {
  const body = await request.clone().json();
  return body.messages ?? [];
};

function decideOpenAI(messages) {
  const last = messages[messages.length - 1];
  if (!last) return { kind: "empty" };
  if (last.role === "tool") return { kind: "tool-result", results: [last] };
  const text = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
  return text.includes("QUESTION") ? { kind: "question", text } : { kind: "echo", text };
}

export default Plugin.define({
  id: "ef-spike",
  setup: async (ctx) => {
    state.ctx = ctx;
    log("setup", {
      mode: MODE,
      runtime: typeof Bun !== "undefined" ? `bun ${Bun.version}` : `node ${process.version}`,
    });

    const providerID = MODE === "http" ? HTTP_PROVIDER : PROVIDER;
    const model = {
      id: MODEL,
      modelID: MODEL,
      providerID,
      name: "EF Brain (spike)",
      capabilities: { tools: true, input: ["text"], output: ["text"] },
      variants: [],
      time: { released: 0 },
      cost: [],
      status: "active",
      enabled: true,
      limit: { context: 200000, output: 32000 },
    };
    await ctx.provider.transform((editor) => {
      editor.add({
        info: {
          id: providerID,
          name: "EF Harness (spike)",
          activation: "enabled",
          package:
            MODE === "http" ? "@opencode/ai/providers/openai-compatible" : `aisdk:${PACKAGE}`,
          ...(MODE === "http" ? { settings: { baseURL: "http://127.0.0.1:9/v1" } } : {}),
        },
        models: [model],
      });
    });

    await ctx.agent.transform((editor) => {
      editor.update("ef-company", (agent) => {
        agent.name = "EF Company";
        agent.description = "EF Harness spike agent: answers come from harnessd, not an LLM";
        agent.mode = "primary";
        agent.model = { providerID, id: MODEL };
        agent.permissions = [
          { action: "*", resource: "*", effect: "deny" },
          { action: "question", resource: "*", effect: "allow" },
        ];
      });
      editor.default("ef-company");
    });

    if (MODE === "language") {
      await ctx.aisdk.hook(
        "sdk",
        (event) => {
          if (event.package !== PACKAGE) return;
          event.sdk = { languageModel: (modelID) => new BrainModel(modelID) };
        },
        { providerID },
      );
      log("hook.registered", { hook: "aisdk.sdk" });
    } else {
      await ctx.session.hook("http.request", async (event) => {
        if (event.model.providerID !== providerID) return;
        counters.httpRequests += 1;
        const messages = await messagesOfOpenAIBody(event.request);
        const decision = decideOpenAI(messages);
        log("http.request", {
          n: counters.httpRequests,
          requestKind: event.kind,
          decision: decision.kind,
        });
        event.response = sseFor(decision);
      });
    }

    // Counts every model request OpenCode dispatches, whatever the route (S3 needs "zero model requests").
    await ctx.session.hook("model.request", (event) => {
      log("model.request", { requestKind: event.kind, providerID: event.model.providerID });
    });
    await ctx.session.hook("title", (event) => {
      counters.titleCalls += 1;
      event.result = "EF spike session";
      log("hook.title", { n: counters.titleCalls });
    });
    await ctx.session.hook("prompt", (event) => {
      state.lastSessionID = event.sessionID;
      log("hook.prompt", { sessionID: event.sessionID, text: event.prompt?.text });
    });
    await ctx.session.hook("fork", (event) => log("hook.fork", { sessionID: event.sessionID }));

    // S7: record every event so we can tell whether a revert is observable (and whether it was vetoable).
    const watcher = (async () => {
      try {
        for await (const event of ctx.event.subscribe()) {
          if (/revert|form|inbox|synthetic|execution/.test(event.type))
            log("event", { type: event.type });
        }
      } catch (error) {
        log("event.error", { error: String(error) });
      }
    })();
    void watcher;

    // The driver reaches the plugin through one RPC, so S3/S5/S7 can be exercised on demand.
    await ctx.rpc.register(
      {
        id: "ef-spike",
        methods: {
          counters: { input: Schema.Unknown, output: Schema.Unknown },
          synthetic: { input: Schema.Unknown, output: Schema.Unknown },
          probeKey: { input: Schema.Unknown, output: Schema.Unknown },
          probePipe: { input: Schema.Unknown, output: Schema.Unknown },
          s1Start: { input: Schema.Unknown, output: Schema.Unknown },
          s1Status: { input: Schema.Unknown, output: Schema.Unknown },
        },
        events: {},
      },
      {
        counters: async () => ({ ...counters, lastSessionID: state.lastSessionID }),
        synthetic: async (input) => {
          const { sessionID, count = 10, resume = false } = input;
          const results = [];
          for (let i = 0; i < count; i++) {
            const item = await ctx.session.synthetic({
              sessionID,
              text: `Milestone ${i + 1}`,
              description: `Milestone ${i + 1}`,
              metadata: { ef: true, n: i + 1 },
              resume,
            });
            results.push(item?.id ?? null);
          }
          log("synthetic.done", { count, resume });
          return { ids: results, counters: { ...counters } };
        },
        probeKey: async (input) => probeKey(input?.providerID ?? "deepseek"),
        probePipe: async (input) => probePipe(input?.pipePath ?? process.env.EF_HARNESS_PIPE),
        // S1: run the long pipe soak inside this (Bun) process; the bridge module is bundled by the driver.
        s1Start: async (input) => {
          const bridge = await import(pathToFileURL(process.env.EF_SPIKE_S1_MODULE).href);
          s1.status = "running";
          s1.startedAt = Date.now();
          bridge
            .runSoak(input)
            .then((result) => {
              s1.status = "done";
              s1.result = result;
              log("s1.done", { result });
            })
            .catch((error) => {
              s1.status = "error";
              s1.result = { error: String(error?.stack ?? error) };
            });
          return { started: true };
        },
        s1Status: async () => ({ ...s1 }),
      },
    );
    log("setup.done");
    return () => log("cleanup");
  },
});
