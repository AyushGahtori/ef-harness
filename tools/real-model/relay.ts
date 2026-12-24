/**
 * Local OpenAI-compatible HTTP relay for driving EF Harness with a real intelligence
 * reading requests from disk and writing answers back without any paid API call.
 *
 * Each POST /v1/chat/completions is saved to:
 *   <runDir>/requests/NNN.json  (sanitized raw request + metadata)
 *   <runDir>/requests/NNN.md    (readable view: stage, format, tokens, prompts, messages, tools)
 *
 * The relay sends SSE headers immediately and emits ": keepalive" comments while polling for:
 *   <runDir>/answers/NNN.json
 * Once that file appears, the relay streams its content / tool_calls / usage back in OpenAI
 * SSE format (or JSON when stream !== true) and records a line in <runDir>/ledger.jsonl.
 */
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface RelayToolCallInput {
  readonly id?: string;
  readonly name: string;
  readonly arguments: string | Record<string, unknown>;
}

export interface RelayAnswerFile {
  readonly content?: string;
  readonly text?: string;
  readonly reasoning?: string;
  readonly tool_calls?: readonly RelayToolCallInput[];
  readonly finish_reason?: string;
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly total_tokens?: number;
  };
  readonly error?: {
    readonly status?: number;
    readonly message: string;
  };
}

export interface RelayLedgerEntry {
  readonly id: string;
  readonly seq: number;
  readonly ts: string;
  readonly elapsedMs: number;
  readonly stage: string;
  readonly roleHint: string;
  readonly model: string;
  readonly stream: boolean;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly toolCallCount: number;
  readonly finishReason: string;
  readonly aborted: boolean;
  readonly error?: string;
}

export interface PendingRequestInfo {
  readonly id: string;
  readonly seq: number;
  readonly stage: string;
  readonly model: string;
  readonly estInputTokens: number;
  readonly toolCount: number;
  readonly startedAt: number;
  readonly requestMdPath: string;
  readonly answerJsonPath: string;
}

export interface RealModelRelayHandle {
  readonly port: number;
  readonly baseUrl: string;
  readonly runDir: string;
  pending(): readonly PendingRequestInfo[];
  stats(): {
    readonly completed: number;
    readonly pending: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
  };
  close(): Promise<void>;
}

export interface StartRelayOptions {
  readonly runDir: string;
  readonly port?: number;
  readonly keepAliveMs?: number;
  readonly pollMs?: number;
  readonly onLog?: (line: string) => void;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function padId(n: number): string {
  return String(n).padStart(3, "0");
}

function nextSequenceStart(requestsDir: string): number {
  if (!fs.existsSync(requestsDir)) return 0;
  let max = 0;
  for (const name of fs.readdirSync(requestsDir)) {
    const m = /^(\d+)\.json$/.exec(name);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > max) max = n;
    }
  }
  return max;
}

function flattenContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const rec = part as Record<string, unknown>;
          if (typeof rec.text === "string") return rec.text;
          if (rec.type === "image_url") return "[image attachment]";
        }
        return JSON.stringify(part);
      })
      .join("\n");
  }
  if (content === null || content === undefined) return "";
  return JSON.stringify(content);
}

function detectStageAndRole(
  headers: http.IncomingHttpHeaders,
  body: Record<string, unknown>,
  allText: string,
): { readonly stage: string; readonly roleHint: string } {
  const clientReqId = typeof headers["x-client-request-id"] === "string" ? headers["x-client-request-id"] : "";
  const roleMatch = /^gw-([A-Za-z0-9_]+)-/.exec(clientReqId);
  const roleHint = roleMatch?.[1] ?? (Array.isArray(body.tools) && body.tools.length > 0 ? "worker" : "unknown");

  const promptId = /prompt_id:\s*([A-Za-z0-9._@-]+)/.exec(allText)?.[1];
  if (promptId) return { stage: `prompt:${promptId}`, roleHint };

  const executing = /executing\s+([A-Za-z0-9._@-]+)/i.exec(allText)?.[1];
  if (executing) return { stage: `stage:${executing}`, roleHint };

  if (Array.isArray(body.tools) && body.tools.length > 0) {
    const step = /step\s+(\d+)/i.exec(allText)?.[1];
    return { stage: step ? `worker:step-${step}` : "worker", roleHint };
  }

  if (allText.includes("settled answers for pairs that cannot both be true")) {
    return { stage: "spec_expansion:answer-check", roleHint };
  }
  if (allText.includes("feature_map") && allText.includes("components")) {
    return { stage: "architecture", roleHint };
  }
  if (allText.includes("Classify the user's message") || allText.includes('"small"')) {
    return { stage: "chat:classify", roleHint };
  }
  return { stage: roleHint !== "unknown" ? roleHint : "general", roleHint };
}

function formatRequestMarkdown(input: {
  readonly id: string;
  readonly ts: string;
  readonly stage: string;
  readonly roleHint: string;
  readonly model: string;
  readonly stream: boolean;
  readonly responseFormat: unknown;
  readonly maxTokens: number | undefined;
  readonly temperature: number | undefined;
  readonly reasoningEffort: unknown;
  readonly systemParts: readonly string[];
  readonly messages: readonly Record<string, unknown>[];
  readonly tools: readonly Record<string, unknown>[];
  readonly tokenBreakdown: {
    readonly system: number;
    readonly messages: number;
    readonly tools: number;
    readonly total: number;
  };
  readonly answerPath: string;
}): string {
  const lines: string[] = [];
  lines.push(`# Request ${input.id} — ${input.stage}`);
  lines.push("");
  lines.push(`- **Timestamp:** ${input.ts}`);
  lines.push(`- **Stage:** ${input.stage}`);
  lines.push(`- **Role hint:** ${input.roleHint}`);
  lines.push(`- **Model requested:** ${input.model}`);
  lines.push(`- **Stream:** ${String(input.stream)}`);
  lines.push(
    `- **Required answer format:** ${input.responseFormat ? JSON.stringify(input.responseFormat) : input.tools.length > 0 ? "tool_calls or text" : "free text / prompt-specified"}`,
  );
  if (input.maxTokens !== undefined) lines.push(`- **Max output tokens:** ${String(input.maxTokens)}`);
  if (input.temperature !== undefined) lines.push(`- **Temperature:** ${String(input.temperature)}`);
  if (input.reasoningEffort !== undefined) lines.push(`- **Reasoning effort:** ${JSON.stringify(input.reasoningEffort)}`);
  lines.push(
    `- **Estimated tokens (chars/4):** total ~${String(input.tokenBreakdown.total)} (system ~${String(input.tokenBreakdown.system)}, messages ~${String(input.tokenBreakdown.messages)}, tools ~${String(input.tokenBreakdown.tools)})`,
  );
  lines.push(`- **Write answer to:** \`${input.answerPath}\``);
  lines.push("");

  lines.push("## System Prompt");
  lines.push("");
  if (input.systemParts.length === 0) {
    lines.push("_(none)_");
  } else {
    for (let i = 0; i < input.systemParts.length; i += 1) {
      if (input.systemParts.length > 1) lines.push(`### System ${String(i + 1)}`);
      lines.push("```text");
      lines.push(input.systemParts[i] ?? "");
      lines.push("```");
      lines.push("");
    }
  }

  lines.push("## Messages");
  lines.push("");
  const nonSystem = input.messages.filter((m) => m.role !== "system");
  if (nonSystem.length === 0) {
    lines.push("_(none)_");
  } else {
    nonSystem.forEach((msg, index) => {
      const role = String(msg.role ?? "unknown");
      const toolCallId = typeof msg.tool_call_id === "string" ? ` (tool_call_id=${msg.tool_call_id})` : "";
      lines.push(`### [${String(index + 1)}] ${role}${toolCallId}`);
      const text = flattenContent(msg.content);
      if (text.length > 0) {
        lines.push("```text");
        lines.push(text);
        lines.push("```");
      }
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        lines.push("**tool_calls:**");
        lines.push("```json");
        lines.push(JSON.stringify(msg.tool_calls, null, 2));
        lines.push("```");
      }
      lines.push("");
    });
  }

  lines.push("## Tools");
  lines.push("");
  if (input.tools.length === 0) {
    lines.push("_(none)_");
  } else {
    for (const tool of input.tools) {
      const fn = (tool.function && typeof tool.function === "object" ? tool.function : tool) as Record<string, unknown>;
      const name = String(fn.name ?? "unnamed");
      const desc = typeof fn.description === "string" ? fn.description : "";
      lines.push(`- **${name}**: ${desc}`);
      if (fn.parameters !== undefined) {
        lines.push("  ```json");
        lines.push(`  ${JSON.stringify(fn.parameters)}`);
        lines.push("  ```");
      }
    }
    lines.push("");
  }

  return lines.join("\n");
}

function readAnswerIfReady(answerPath: string): RelayAnswerFile | null {
  if (!fs.existsSync(answerPath)) return null;
  try {
    const raw = fs.readFileSync(answerPath, "utf8").trim();
    if (raw.length === 0) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    // The reply itself, written without its envelope: an empty answer would reach EF instead of what was said.
    const known = ["content", "text", "tool_calls", "error", "reasoning", "abort"].some((key) => key in parsed);
    return known ? (parsed as RelayAnswerFile) : { content: raw };
  } catch {
    // Still being written; retry on next poll tick.
    return null;
  }
}

function normalizeToolCalls(
  id: string,
  calls: readonly RelayToolCallInput[] | undefined,
): Array<{ readonly id: string; readonly name: string; readonly arguments: string }> {
  if (!Array.isArray(calls) || calls.length === 0) return [];
  return calls.map((call, index) => ({
    id: call.id && call.id.trim().length > 0 ? call.id.trim() : `call_${id}_${String(index)}`,
    name: call.name,
    arguments: typeof call.arguments === "string" ? call.arguments : JSON.stringify(call.arguments ?? {}),
  }));
}

function sseData(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function sanitizeHeaders(headers: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (lower === "authorization" || lower === "x-api-key" || lower === "x-goog-api-key") {
      out[lower] = "[redacted]";
      continue;
    }
    if (typeof v === "string") out[lower] = v;
    else if (Array.isArray(v)) out[lower] = v.join(", ");
  }
  return out;
}

async function readBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  return Buffer.concat(chunks);
}

export async function startRealModelRelay(options: StartRelayOptions): Promise<RealModelRelayHandle> {
  const runDir = path.resolve(options.runDir);
  const requestsDir = path.join(runDir, "requests");
  const answersDir = path.join(runDir, "answers");
  const ledgerPath = path.join(runDir, "ledger.jsonl");
  const relayInfoPath = path.join(runDir, "relay.json");

  fs.mkdirSync(requestsDir, { recursive: true });
  fs.mkdirSync(answersDir, { recursive: true });

  const keepAliveMs = options.keepAliveMs ?? 5_000;
  const pollMs = options.pollMs ?? 200;
  const log = options.onLog ?? ((line: string) => console.log(line));

  let seq = nextSequenceStart(requestsDir);
  let completedCount = 0;
  let totalInTokens = 0;
  let totalOutTokens = 0;
  const pendingMap = new Map<string, PendingRequestInfo>();
  const sockets = new Set<Socket>();
  const activeTimers = new Set<ReturnType<typeof setInterval>>();

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      log(`[relay] ERROR ${msg}`);
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: msg, type: "relay_error" } }));
      } else if (!res.writableEnded) {
        res.destroy();
      }
    });
  });

  // Never drop waiting connections on Node's default 5-minute request timeout.
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.keepAliveTimeout = 60_000;

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  async function handleHostGenerate(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const rawBuf = await readBody(req);
    const payload = JSON.parse(rawBuf.toString("utf8")) as Record<string, unknown>;
    const mySeq = ++seq;
    const id = padId(mySeq);
    const ts = new Date().toISOString();
    const startedAt = Date.now();

    const roleHint = typeof payload.role === "string" ? payload.role : "unknown";
    const model =
      typeof payload.providerID === "string" && typeof payload.modelID === "string"
        ? `opencode:${payload.providerID}/${payload.modelID}`
        : "opencode:real/model";
    const layout = (payload.layout && typeof payload.layout === "object" ? payload.layout : {}) as Record<string, unknown>;
    const roleText = typeof layout.role === "string" ? layout.role : "";
    const stageGuide = typeof layout.stageGuide === "string" ? layout.stageGuide : "";
    const snapshot = layout.snapshot ? JSON.stringify(layout.snapshot) : "";
    const history = Array.isArray(layout.history) ? (layout.history as Record<string, unknown>[]) : [];
    const volatile = Array.isArray(layout.volatile) ? (layout.volatile as Record<string, unknown>[]) : [];
    const messages: Record<string, unknown>[] = [
      ...history.map((m) => ({ role: m.role ?? "user", content: m.text ?? m.content ?? "" })),
      ...volatile.map((m) => ({ role: m.role ?? "user", content: m.text ?? m.content ?? "" })),
    ];
    const systemParts = [roleText, stageGuide, snapshot ? `<project_snapshot>\n${snapshot}\n</project_snapshot>` : ""].filter(
      (s) => s.trim().length > 0,
    );
    const systemText = systemParts.join("\n\n");
    const nonSystemText = messages.map((m) => `${String(m.role)}: ${flattenContent(m.content)}`).join("\n");
    const allText = `${systemText}\n${nonSystemText}`;
    const hasHostTools = stageGuide.includes("## Tools") && stageGuide.includes('"tool_calls"');
    const stageInfo = detectStageAndRole(req.headers, {}, allText);
    const stage =
      roleHint === "worker" || hasHostTools
        ? /step\s+(\d+)/i.exec(allText)?.[1]
          ? `worker:step-${/step\s+(\d+)/i.exec(allText)?.[1]}`
          : "worker"
        : stageInfo.stage !== "general"
          ? stageInfo.stage
          : roleHint;

    const tokenBreakdown = {
      system: systemText.length > 0 ? estimateTokens(systemText) : 0,
      messages: nonSystemText.length > 0 ? estimateTokens(nonSystemText) : 0,
      tools: 0,
      total: estimateTokens(allText),
    };

    const reqJsonPath = path.join(requestsDir, `${id}.json`);
    const reqMdPath = path.join(requestsDir, `${id}.md`);
    const ansJsonPath = path.join(answersDir, `${id}.json`);

    fs.writeFileSync(
      reqJsonPath,
      JSON.stringify({ id, seq: mySeq, ts, transport: "host.generate", stage, roleHint, model, tokenBreakdown, payload }, null, 2),
      "utf8",
    );
    fs.writeFileSync(
      reqMdPath,
      formatRequestMarkdown({
        id,
        ts,
        stage,
        roleHint,
        model,
        stream: false,
        responseFormat: hasHostTools
          ? 'JSON {"say":"...","tool_calls":[{"name":"...","arguments":{}}]} (or set tool_calls in answers/NNN.json)'
          : payload.expectJson
            ? { type: "json_object" }
            : undefined,
        maxTokens: typeof payload.maxOutputTokens === "number" ? payload.maxOutputTokens : undefined,
        temperature: typeof payload.temperature === "number" ? payload.temperature : undefined,
        reasoningEffort: payload.reasoningEffort,
        systemParts,
        messages,
        tools: [],
        tokenBreakdown,
        answerPath: ansJsonPath,
      }),
      "utf8",
    );

    pendingMap.set(id, {
      id,
      seq: mySeq,
      stage,
      model,
      estInputTokens: tokenBreakdown.total,
      toolCount: hasHostTools ? 1 : 0,
      startedAt,
      requestMdPath: reqMdPath,
      answerJsonPath: ansJsonPath,
    });
    log(`[relay] #${id} WAITING [host] stage=${stage} role=${roleHint} est_in=${String(tokenBreakdown.total)} -> requests/${id}.md`);

    let aborted = false;
    req.on("close", () => {
      if (!res.writableEnded) aborted = true;
    });

    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    });
    res.write(`: waiting for host answer ${id}\n\n`);
    const keepAliveTimer = setInterval(() => {
      if (aborted || res.writableEnded || res.destroyed) return;
      res.write(`: keepalive ${id} ${String(Math.round((Date.now() - startedAt) / 1000))}s\n\n`);
    }, keepAliveMs);
    activeTimers.add(keepAliveTimer);

    const answer = await new Promise<RelayAnswerFile | null>((resolve) => {
      const check = (): void => {
        if (aborted || res.destroyed) {
          clearInterval(poller);
          activeTimers.delete(poller);
          resolve(null);
          return;
        }
        const found = readAnswerIfReady(ansJsonPath);
        if (found) {
          clearInterval(poller);
          activeTimers.delete(poller);
          resolve(found);
        }
      };
      const poller = setInterval(check, pollMs);
      activeTimers.add(poller);
      check();
    });

    clearInterval(keepAliveTimer);
    activeTimers.delete(keepAliveTimer);
    pendingMap.delete(id);

    const elapsedMs = Date.now() - startedAt;
    if (!answer) {
      log(`[relay] #${id} ABORTED [host] after ${String(Math.round(elapsedMs / 1000))}s`);
      fs.appendFileSync(
        ledgerPath,
        `${JSON.stringify({ id, seq: mySeq, ts: new Date().toISOString(), elapsedMs, stage, roleHint, model, stream: false, inputTokens: tokenBreakdown.total, outputTokens: 0, toolCallCount: 0, finishReason: "aborted", aborted: true })}\n`,
        "utf8",
      );
      if (!res.writableEnded) res.end();
      return;
    }

    if (answer.error) {
      res.write(sseData({ ok: false, error: { message: answer.error.message } }));
      res.end();
      return;
    }

    const rawContent = typeof answer.content === "string" ? answer.content : typeof answer.text === "string" ? answer.text : "";
    const toolCalls = Array.isArray(answer.tool_calls) ? answer.tool_calls : [];
    const finalText =
      toolCalls.length > 0 && hasHostTools
        ? JSON.stringify({
            say: rawContent || "ok",
            tool_calls: toolCalls.map((tc) => ({
              name: tc.name,
              arguments: typeof tc.arguments === "string" ? JSON.parse(tc.arguments) : tc.arguments,
            })),
          })
        : rawContent;

    const promptTokens = answer.usage?.prompt_tokens ?? tokenBreakdown.total;
    const outputTokens = answer.usage?.completion_tokens ?? Math.max(1, Math.ceil(finalText.length / 4));
    const finishReason = answer.finish_reason ?? "stop";

    res.write(
      sseData({
        ok: true,
        result: {
          text: finalText,
          finishReason,
          tokens: { input: promptTokens, output: outputTokens },
        },
      }),
    );
    res.end();

    completedCount += 1;
    totalInTokens += promptTokens;
    totalOutTokens += outputTokens;
    fs.appendFileSync(
      ledgerPath,
      `${JSON.stringify({ id, seq: mySeq, ts: new Date().toISOString(), elapsedMs, stage, roleHint, model, stream: false, inputTokens: promptTokens, outputTokens, toolCallCount: toolCalls.length, finishReason, aborted: false })}\n`,
      "utf8",
    );
    log(`[relay] #${id} DONE [host] stage=${stage} elapsed=${(elapsedMs / 1000).toFixed(1)}s in=${String(promptTokens)} out=${String(outputTokens)} tools=${String(toolCalls.length)}`);
  }

  async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const pathname = (req.url ?? "/").split("?")[0] ?? "/";

    if (method === "GET" && (pathname === "/health" || pathname === "/status")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          completed: completedCount,
          pending: [...pendingMap.values()],
          totals: { inputTokens: totalInTokens, outputTokens: totalOutTokens },
        }),
      );
      return;
    }

    if (method === "GET" && (pathname === "/v1/models" || pathname === "/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          object: "list",
          data: [
            { id: "real-model-relay", object: "model", created: Math.floor(Date.now() / 1000), owned_by: "local" },
            { id: "custom-model", object: "model", created: Math.floor(Date.now() / 1000), owned_by: "local" },
          ],
        }),
      );
      return;
    }

    if (method === "POST" && pathname === "/shutdown") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      setTimeout(() => {
        void closeServer();
      }, 50);
      return;
    }

    if (method === "POST" && (pathname === "/v1/host/generate" || pathname === "/host/generate")) {
      await handleHostGenerate(req, res);
      return;
    }

    if (method !== "POST" || (pathname !== "/v1/chat/completions" && pathname !== "/chat/completions")) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `Unknown path ${method} ${pathname}`, type: "not_found" } }));
      return;
    }

    const rawBuf = await readBody(req);
    const body = JSON.parse(rawBuf.toString("utf8")) as Record<string, unknown>;
    const mySeq = ++seq;
    const id = padId(mySeq);
    const ts = new Date().toISOString();
    const startedAt = Date.now();

    const model = typeof body.model === "string" && body.model.length > 0 ? body.model : "real-model-relay";
    const stream = body.stream === true;
    const messages = Array.isArray(body.messages) ? (body.messages as Record<string, unknown>[]) : [];
    const tools = Array.isArray(body.tools) ? (body.tools as Record<string, unknown>[]) : [];

    const systemParts: string[] = [];
    if (typeof body.system === "string" && body.system.length > 0) systemParts.push(body.system);
    for (const msg of messages) {
      if (msg.role === "system") systemParts.push(flattenContent(msg.content));
    }

    const systemText = systemParts.join("\n\n");
    const nonSystemText = messages
      .filter((m) => m.role !== "system")
      .map((m) => `${String(m.role)}: ${flattenContent(m.content)}${m.tool_calls ? JSON.stringify(m.tool_calls) : ""}`)
      .join("\n");
    const toolsText = tools.length > 0 ? JSON.stringify(tools) : "";
    const allText = `${systemText}\n${nonSystemText}`;

    const tokenBreakdown = {
      system: systemText.length > 0 ? estimateTokens(systemText) : 0,
      messages: nonSystemText.length > 0 ? estimateTokens(nonSystemText) : 0,
      tools: toolsText.length > 0 ? estimateTokens(toolsText) : 0,
      total: estimateTokens(systemText + nonSystemText + toolsText),
    };

    const { stage, roleHint } = detectStageAndRole(req.headers, body, allText);
    const maxTokens =
      typeof body.max_completion_tokens === "number"
        ? body.max_completion_tokens
        : typeof body.max_tokens === "number"
          ? body.max_tokens
          : undefined;
    const temperature = typeof body.temperature === "number" ? body.temperature : undefined;

    const reqJsonPath = path.join(requestsDir, `${id}.json`);
    const reqMdPath = path.join(requestsDir, `${id}.md`);
    const ansJsonPath = path.join(answersDir, `${id}.json`);

    fs.writeFileSync(
      reqJsonPath,
      JSON.stringify(
        {
          id,
          seq: mySeq,
          ts,
          stage,
          roleHint,
          model,
          stream,
          tokenBreakdown,
          headers: sanitizeHeaders(req.headers),
          body,
        },
        null,
        2,
      ),
      "utf8",
    );

    fs.writeFileSync(
      reqMdPath,
      formatRequestMarkdown({
        id,
        ts,
        stage,
        roleHint,
        model,
        stream,
        responseFormat: body.response_format,
        maxTokens,
        temperature,
        reasoningEffort: body.reasoning_effort ?? body.thinking,
        systemParts,
        messages,
        tools,
        tokenBreakdown,
        answerPath: ansJsonPath,
      }),
      "utf8",
    );

    const pendingInfo: PendingRequestInfo = {
      id,
      seq: mySeq,
      stage,
      model,
      estInputTokens: tokenBreakdown.total,
      toolCount: tools.length,
      startedAt,
      requestMdPath: reqMdPath,
      answerJsonPath: ansJsonPath,
    };
    pendingMap.set(id, pendingInfo);
    log(
      `[relay] #${id} WAITING stage=${stage} role=${roleHint} est_in=${String(tokenBreakdown.total)} tools=${String(tools.length)} stream=${String(stream)} -> requests/${id}.md`,
    );

    let aborted = false;
    req.on("close", () => {
      if (!res.writableEnded) {
        aborted = true;
      }
    });

    let keepAliveTimer: ReturnType<typeof setInterval> | undefined;
    if (stream) {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });
      res.write(`: waiting for answer ${id}\n\n`);
      keepAliveTimer = setInterval(() => {
        if (aborted || res.writableEnded || res.destroyed) return;
        const sec = Math.round((Date.now() - startedAt) / 1000);
        res.write(`: keepalive ${id} ${String(sec)}s\n\n`);
      }, keepAliveMs);
      activeTimers.add(keepAliveTimer);
    }

    const answer = await new Promise<RelayAnswerFile | null>((resolve) => {
      const check = (): void => {
        if (aborted || res.destroyed) {
          clearInterval(poller);
          activeTimers.delete(poller);
          resolve(null);
          return;
        }
        const found = readAnswerIfReady(ansJsonPath);
        if (found) {
          clearInterval(poller);
          activeTimers.delete(poller);
          resolve(found);
        }
      };
      const poller = setInterval(check, pollMs);
      activeTimers.add(poller);
      check();
    });

    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
      activeTimers.delete(keepAliveTimer);
    }
    pendingMap.delete(id);

    const elapsedMs = Date.now() - startedAt;
    if (!answer) {
      log(`[relay] #${id} ABORTED by client after ${String(Math.round(elapsedMs / 1000))}s`);
      const entry: RelayLedgerEntry = {
        id,
        seq: mySeq,
        ts: new Date().toISOString(),
        elapsedMs,
        stage,
        roleHint,
        model,
        stream,
        inputTokens: tokenBreakdown.total,
        outputTokens: 0,
        toolCallCount: 0,
        finishReason: "aborted",
        aborted: true,
      };
      fs.appendFileSync(ledgerPath, `${JSON.stringify(entry)}\n`, "utf8");
      if (!res.writableEnded) res.end();
      return;
    }

    if (answer.error) {
      const status = answer.error.status ?? 500;
      const errMsg = answer.error.message;
      if (!res.headersSent) {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: errMsg, type: "relay_simulated_error" } }));
      } else {
        res.write(sseData({ error: { message: errMsg, type: "relay_simulated_error" } }));
        res.end();
      }
      const entry: RelayLedgerEntry = {
        id,
        seq: mySeq,
        ts: new Date().toISOString(),
        elapsedMs,
        stage,
        roleHint,
        model,
        stream,
        inputTokens: tokenBreakdown.total,
        outputTokens: 0,
        toolCallCount: 0,
        finishReason: "error",
        aborted: false,
        error: errMsg,
      };
      fs.appendFileSync(ledgerPath, `${JSON.stringify(entry)}\n`, "utf8");
      log(`[relay] #${id} ERROR status=${String(status)} msg=${errMsg}`);
      return;
    }

    const content = typeof answer.content === "string" ? answer.content : typeof answer.text === "string" ? answer.text : "";
    const reasoning = typeof answer.reasoning === "string" ? answer.reasoning : "";
    const toolCalls = normalizeToolCalls(id, answer.tool_calls);
    const finishReason = answer.finish_reason ?? (toolCalls.length > 0 ? "tool_calls" : "stop");

    const rawOutChars =
      content.length +
      reasoning.length +
      toolCalls.reduce((sum, tc) => sum + tc.name.length + tc.arguments.length + 16, 0);
    const promptTokens = answer.usage?.prompt_tokens ?? tokenBreakdown.total;
    const completionTokens = answer.usage?.completion_tokens ?? (rawOutChars > 0 ? estimateTokens(String(rawOutChars)) : 1);
    const computedOutTokens =
      answer.usage?.completion_tokens ?? Math.max(1, Math.ceil(rawOutChars / 4));
    const totalTokens = answer.usage?.total_tokens ?? promptTokens + computedOutTokens;
    void completionTokens;

    const completionId = `chatcmpl-real-${id}`;
    const created = Math.floor(Date.now() / 1000);

    if (stream) {
      const sendChunk = (delta: Record<string, unknown>, finish: string | null = null): void => {
        res.write(
          sseData({
            id: completionId,
            object: "chat.completion.chunk",
            created,
            model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }),
        );
      };

      let sentRole = false;
      if (reasoning.length > 0) {
        sendChunk({ role: "assistant", reasoning_content: reasoning });
        sentRole = true;
      }
      if (content.length > 0) {
        const CHUNK_SIZE = 2048;
        for (let offset = 0; offset < content.length; offset += CHUNK_SIZE) {
          const piece = content.slice(offset, offset + CHUNK_SIZE);
          sendChunk(sentRole ? { content: piece } : { role: "assistant", content: piece });
          sentRole = true;
        }
      }
      if (toolCalls.length > 0) {
        toolCalls.forEach((tc, index) => {
          sendChunk({
            ...(sentRole ? {} : { role: "assistant" }),
            tool_calls: [
              {
                index,
                id: tc.id,
                type: "function",
                function: { name: tc.name, arguments: tc.arguments },
              },
            ],
          });
          sentRole = true;
        });
      }
      sendChunk({}, finishReason);
      res.write(
        sseData({
          id: completionId,
          object: "chat.completion.chunk",
          created,
          model,
          choices: [],
          usage: {
            prompt_tokens: promptTokens,
            completion_tokens: computedOutTokens,
            total_tokens: totalTokens,
          },
        }),
      );
      res.write("data: [DONE]\n\n");
      res.end();
    } else {
      const message: Record<string, unknown> = {
        role: "assistant",
        content: content.length > 0 ? content : toolCalls.length > 0 ? null : "",
      };
      if (reasoning.length > 0) message.reasoning_content = reasoning;
      if (toolCalls.length > 0) {
        message.tool_calls = toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: tc.arguments },
        }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: completionId,
          object: "chat.completion",
          created,
          model,
          choices: [{ index: 0, message, finish_reason: finishReason }],
          usage: {
            prompt_tokens: promptTokens,
            completion_tokens: computedOutTokens,
            total_tokens: totalTokens,
          },
        }),
      );
    }

    completedCount += 1;
    totalInTokens += promptTokens;
    totalOutTokens += computedOutTokens;

    const entry: RelayLedgerEntry = {
      id,
      seq: mySeq,
      ts: new Date().toISOString(),
      elapsedMs,
      stage,
      roleHint,
      model,
      stream,
      inputTokens: promptTokens,
      outputTokens: computedOutTokens,
      toolCallCount: toolCalls.length,
      finishReason,
      aborted: false,
    };
    fs.appendFileSync(ledgerPath, `${JSON.stringify(entry)}\n`, "utf8");
    log(
      `[relay] #${id} DONE stage=${stage} elapsed=${(elapsedMs / 1000).toFixed(1)}s in=${String(promptTokens)} out=${String(computedOutTokens)} tools=${String(toolCalls.length)} finish=${finishReason}`,
    );
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${String(addr.port)}/v1`;
  fs.writeFileSync(
    relayInfoPath,
    JSON.stringify({ url: baseUrl, port: addr.port, pid: process.pid, runDir }, null, 2),
    "utf8",
  );
  log(`[relay] listening on ${baseUrl} (runDir=${runDir})`);

  let closed = false;
  async function closeServer(): Promise<void> {
    if (closed) return;
    closed = true;
    for (const timer of activeTimers) clearInterval(timer);
    activeTimers.clear();
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  return {
    port: addr.port,
    baseUrl,
    runDir,
    pending: () => [...pendingMap.values()],
    stats: () => ({
      completed: completedCount,
      pending: pendingMap.size,
      inputTokens: totalInTokens,
      outputTokens: totalOutTokens,
    }),
    close: closeServer,
  };
}

function parseCliArgs(argv: readonly string[]): { readonly runDir: string; readonly port: number } {
  let runDir = path.resolve("tools/real-model/runs/default");
  let port = 0;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dir" && argv[i + 1]) {
      runDir = path.resolve(argv[++i]!);
    } else if (arg === "--port" && argv[i + 1]) {
      port = Number(argv[++i]);
    }
  }
  return { runDir, port };
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  void (async () => {
    const { runDir, port } = parseCliArgs(process.argv.slice(2));
    const handle = await startRealModelRelay({ runDir, port });
    const shutdown = async () => {
      await handle.close();
      process.exit(0);
    };
    process.on("SIGINT", () => void shutdown());
    process.on("SIGTERM", () => void shutdown());
  })().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
