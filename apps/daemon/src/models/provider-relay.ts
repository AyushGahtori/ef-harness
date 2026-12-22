import { randomUUID, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { Socket } from "node:net";
import type { ReasoningEffort } from "@ef-harness/worker-loop";
import { waveLineageKey } from "./cache-policy.js";
import { chatEventStream, extractTools, messagesEventStream, parseToolReply, toolInstructions } from "./host-tool-protocol.js";
import { PROVIDER_DEFAULTS } from "./model-catalog.js";
import type { HostModelBridge, HostModelRequest } from "./model-gateway.js";
import { parseOpenCodeHostModel } from "./task-model-policy.js";

/**
 * Loopback provider relay for foreign coding runtimes.
 *
 * `OpenCodeRuntimeAdapter` is only allowed to talk to a loopback base URL (the child never sees the
 * real provider origin, and the key never leaves the host in cleartext beyond the child env). Until
 * now the coordinator pointed the child at `http://127.0.0.1:18080/v1`, where nothing was listening,
 * so every real OpenCode session failed to reach a provider. This relay is that missing endpoint:
 * the child speaks OpenAI/Anthropic-shaped HTTP to `127.0.0.1`, and the host forwards each request to
 * the single allowlisted upstream origin with the saved vault key attached.
 */
export interface ProviderRelay {
  /** Base URL to hand to the child process, e.g. `http://127.0.0.1:53211/v1`. */
  readonly baseUrl: string;
  /** Upstream origin this relay is allowed to reach (never exposed to the child). */
  readonly upstream: string;
  close(): Promise<void>;
}

export interface RelayAttemptPolicy {
  readonly model?: string;
  readonly reasoningEffort?: ReasoningEffort;
  readonly projectId?: string;
  readonly waveId?: string;
  readonly promptCacheKey?: string;
}

export interface ProviderRelayOptions {
  /** Upstream base including any path prefix, e.g. `https://api.deepseek.com/v1`. */
  readonly upstreamBaseUrl: string;
  /** Path prefix the child uses, e.g. `/v1`. Requests outside it are refused. */
  readonly basePath: string;
  readonly provider: string;
  readonly apiKey: string;
  readonly requestTimeoutMs?: number;
  readonly maxBodyBytes?: number;
  /**
   * Per-attempt credentials the child may present. The child never receives the vault key; it gets
   * a short-lived attempt token, and only a request bearing a current token is forwarded with the
   * vault key substituted. Anything else is refused with 401 before any upstream call.
   */
  readonly attemptTokens?: () => readonly string[];
  /** Per-attempt model & thinking-effort override keyed by the child's attempt bearer token. */
  readonly attemptPolicy?: (token: string) => RelayAttemptPolicy | null;
  /** Observability for every forwarded request; never receives the key or the body. */
  readonly onUpstream?: (info: {
    readonly path: string;
    readonly status: number;
    readonly elapsedMs: number;
    readonly model?: string;
    readonly headers?: Readonly<Record<string, string>>;
  }) => void;
  /** Injected for tests; defaults to the global fetch. */
  readonly fetchImpl?: typeof fetch;
  /** Optional host bridge for `opencode:<providerID>/<modelID>` worker subscription relay. */
  readonly hostBridge?: HostModelBridge;
}

const FORWARDED_REQUEST_HEADERS = [
  "content-type",
  "accept",
  "accept-encoding",
  "anthropic-version",
  "anthropic-beta",
  "openai-organization",
  "x-stainless-lang",
  "x-session-affinity",
  "user-agent",
] as const;

const FORWARDED_RESPONSE_HEADERS = ["content-type", "cache-control", "request-id", "x-request-id"] as const;

const DEFAULT_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_BODY_BYTES = 8 * 1024 * 1024;

export async function startProviderRelay(options: ProviderRelayOptions): Promise<ProviderRelay> {
  const upstream = normalizeUpstream(options.upstreamBaseUrl);
  const basePath = normalizeBasePath(options.basePath);
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const sockets = new Set<Socket>();

  const server = http.createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const message = error instanceof RelayError ? error.message : "provider relay failed";
      res.writeHead(error instanceof RelayError ? error.status : 502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message, type: "ef_provider_relay" } }));
    });
  });
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    if (!isLoopbackPeer(socket.remoteAddress)) socket.destroy();
  });
  server.keepAliveTimeout = 5_000;
  server.requestTimeout = timeoutMs;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new RelayError(500, "provider relay did not bind a loopback port");
  }
  const baseUrl = `http://127.0.0.1:${String(address.port)}${basePath}`;

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    if (method !== "POST" && method !== "GET") {
      throw new RelayError(405, `method ${method} is not allowed on the provider relay`);
    }
    const rawUrl = req.url ?? "/";
    if (rawUrl.includes("://")) {
      throw new RelayError(400, "the provider relay only accepts origin-form paths");
    }
    const path = rawUrl.split("?")[0] ?? "/";
    if (!path.startsWith(basePath)) {
      throw new RelayError(404, `path ${path} is outside the relayed base path ${basePath}`);
    }
    const suffix = path.slice(basePath.length);
    if (!isAllowedEndpoint(suffix)) {
      throw new RelayError(403, `path ${path} is not an allowlisted provider endpoint`);
    }
    const presentedToken = credentialOf(req);
    assertAttemptToken(presentedToken, options.attemptTokens);
    const rawBody = await readBody(req, maxBodyBytes);
    const policy = presentedToken.length > 0 ? (options.attemptPolicy?.(presentedToken) ?? null) : null;
    const body = applyAttemptPolicyToBody(rawBody, method, suffix, options.provider, policy);
    const hostTarget = resolveHostRelayModel(body, policy?.model);
    if (hostTarget) {
      const started = Date.now();
      await forwardToHostBridge({
        hostBridge: options.hostBridge,
        hostTarget,
        rawBody: body,
        suffix,
        path,
        policy,
        timeoutMs,
        res,
        onUpstream: options.onUpstream,
        started,
      });
      return;
    }
    const target = `${upstream}${suffix}${rawUrl.includes("?") ? rawUrl.slice(rawUrl.indexOf("?")) : ""}`;
    const headers = relayHeaders(req, options.provider, options.apiKey);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
    const started = Date.now();
    try {
      const upstreamResponse = await fetchImpl(target, {
        method,
        headers,
        signal: controller.signal,
        ...(body.byteLength > 0 ? { body: new Uint8Array(body) } : {}),
      });
      options.onUpstream?.({
        path,
        status: upstreamResponse.status,
        elapsedMs: Date.now() - started,
        ...(policy?.model ? { model: policy.model } : {}),
        headers: collectRateLimitHeaders(upstreamResponse.headers),
      });
      res.writeHead(upstreamResponse.status, responseHeaders(upstreamResponse));
      if (upstreamResponse.body === null) {
        res.end();
        return;
      }
      await writeStream(upstreamResponse.body, res);
    } catch (error) {
      options.onUpstream?.({ path, status: 0, elapsedMs: Date.now() - started });
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    baseUrl,
    upstream,
    async close(): Promise<void> {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

/** Provider default upstream base (path prefix included) and the model opencode should select. */
export function providerRoute(provider: string): { readonly upstreamBaseUrl: string; readonly basePath: string; readonly model: string } {
  switch (provider) {
    case "anthropic":
      return { upstreamBaseUrl: "https://api.anthropic.com/v1", basePath: "/v1", model: PROVIDER_DEFAULTS.anthropic.strong };
    case "openrouter":
      return { upstreamBaseUrl: "https://openrouter.ai/api/v1", basePath: "/v1", model: PROVIDER_DEFAULTS.openrouter.cheap };
    case "gemini":
      return {
        upstreamBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
        basePath: "/v1beta",
        model: PROVIDER_DEFAULTS.gemini.strong,
      };
    case "deepseek":
      return { upstreamBaseUrl: "https://api.deepseek.com/v1", basePath: "/v1", model: PROVIDER_DEFAULTS.deepseek.cheap };
    case "openai":
    default:
      return { upstreamBaseUrl: "https://api.openai.com/v1", basePath: "/v1", model: PROVIDER_DEFAULTS.openai.strong };
  }
}

function isAllowedEndpoint(suffix: string): boolean {
  return (
    suffix === "/chat/completions" ||
    suffix === "/responses" ||
    suffix === "/messages" ||
    suffix.endsWith(":generateContent") ||
    suffix === "/models" ||
    suffix === "/embeddings"
  );
}

/** Rejects any loopback client that cannot present a live attempt token, before any upstream call. */
function assertAttemptToken(presented: string, attemptTokens: (() => readonly string[]) | undefined): void {
  if (!attemptTokens) return;
  const tokens = attemptTokens().filter((token) => token.length > 0);
  const accepted = presented.length > 0 && tokens.some((token) => constantTimeEqual(presented, token));
  if (!accepted) {
    throw new RelayError(401, "the provider relay requires a live attempt token");
  }
}

function applyAttemptPolicyToBody(
  rawBody: Buffer,
  method: string,
  suffix: string,
  provider: string,
  policy: RelayAttemptPolicy | null,
): Buffer {
  if (!policy || method !== "POST" || (suffix !== "/chat/completions" && suffix !== "/responses") || rawBody.byteLength === 0) {
    return rawBody;
  }
  const cacheKey =
    policy.promptCacheKey?.trim() ||
    (policy.projectId && policy.waveId ? waveLineageKey(policy.projectId, policy.waveId) : "");
  const isOpenAiFamily = provider === "openai" || provider === "openrouter";
  if (
    provider !== "deepseek" &&
    !policy.model &&
    !policy.reasoningEffort &&
    !(isOpenAiFamily && cacheKey.length > 0)
  ) {
    return rawBody;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody.toString("utf8"));
  } catch {
    // A body that is not JSON is forwarded to the provider unchanged.
    return rawBody;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return rawBody;
  }
  const body = parsed as Record<string, unknown>;
  if (policy.model && policy.model.trim().length > 0) {
    body.model = policy.model.trim();
  }
  if (isOpenAiFamily && cacheKey.length > 0 && body.prompt_cache_key === undefined) {
    body.prompt_cache_key = cacheKey;
  }
  if (provider === "deepseek" && policy.reasoningEffort !== undefined) {
    if (policy.reasoningEffort === "off") {
      body.thinking = { type: "disabled" };
      body.reasoning_effort = "none";
    } else {
      body.thinking = { type: "enabled" };
      body.reasoning_effort = policy.reasoningEffort;
      delete body.temperature;
      delete body.max_tokens;
      delete body.max_completion_tokens;
    }
  }
  return Buffer.from(JSON.stringify(body), "utf8");
}

function credentialOf(req: http.IncomingMessage): string {
  const authorization = req.headers.authorization;
  if (typeof authorization === "string" && authorization.toLowerCase().startsWith("bearer ")) {
    return authorization.slice("bearer ".length).trim();
  }
  const apiKey = req.headers["x-api-key"];
  if (typeof apiKey === "string") return apiKey.trim();
  const googleKey = req.headers["x-goog-api-key"];
  if (typeof googleKey === "string") return googleKey.trim();
  return "";
}

function constantTimeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) {
    // Burn a comparison anyway so a length mismatch is not a free timing oracle.
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

function relayHeaders(req: http.IncomingMessage, provider: string, apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = req.headers[name];
    if (typeof value === "string" && value.length > 0) headers[name] = value;
  }
  // The child's own credentials are replaced: the vault key only ever travels host -> provider.
  if (provider === "anthropic") {
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = headers["anthropic-version"] ?? "2023-06-01";
  } else if (provider === "gemini") {
    headers["x-goog-api-key"] = apiKey;
  } else {
    headers.authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

function responseHeaders(response: Response): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = response.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  return headers;
}

function collectRateLimitHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (
      lower === "retry-after" ||
      lower.startsWith("x-ratelimit-") ||
      lower.startsWith("anthropic-ratelimit-") ||
      lower.startsWith("x-codex-")
    ) {
      out[lower] = value;
    }
  });
  return out;
}

async function readBody(req: http.IncomingMessage, maxBodyBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    total += buffer.byteLength;
    if (total > maxBodyBytes) throw new RelayError(413, "request body exceeds the relay limit");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function writeStream(body: ReadableStream<Uint8Array>, res: http.ServerResponse): Promise<void> {
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) res.write(Buffer.from(value));
    }
    res.end();
  } finally {
    reader.releaseLock();
  }
}

function normalizeUpstream(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new RelayError(400, "provider relay upstream must be http or https");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function normalizeBasePath(raw: string): string {
  if (!raw.startsWith("/")) throw new RelayError(400, "relay base path must start with a slash");
  return raw.replace(/\/+$/, "");
}

function isLoopbackPeer(remote: string | undefined): boolean {
  if (remote === undefined) return false;
  return remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
}

function resolveHostRelayModel(rawBody: Buffer, policyModel: string | undefined) {
  const fromPolicy = parseOpenCodeHostModel(policyModel);
  if (fromPolicy) return fromPolicy;
  if (rawBody.byteLength === 0) return null;
  try {
    const parsed = JSON.parse(rawBody.toString("utf8")) as { model?: unknown };
    return typeof parsed.model === "string" ? parseOpenCodeHostModel(parsed.model) : null;
  } catch {
    return null;
  }
}

export function extractMessagesFromBody(rawBody: Buffer): {
  readonly systemText: string;
  readonly history: Array<{ readonly role: "user" | "assistant"; readonly text: string }>;
  readonly maxOutputTokens?: number;
  readonly temperature?: number;
} {
  let systemText = "";
  const history: Array<{ readonly role: "user" | "assistant"; readonly text: string }> = [];
  if (rawBody.byteLength === 0) return { systemText, history };
  try {
    const parsed = JSON.parse(rawBody.toString("utf8")) as Record<string, unknown>;
    if (typeof parsed.system === "string") systemText = parsed.system;
    const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
    for (const entry of messages) {
      if (!entry || typeof entry !== "object") continue;
      const msg = entry as Record<string, unknown>;
      const role = msg.role;
      const content =
        typeof msg.content === "string"
          ? msg.content
          : Array.isArray(msg.content)
            ? msg.content
                .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
                .join("\n")
            : "";
      if (role === "system") {
        systemText = systemText ? `${systemText}\n\n${content}` : content;
      } else if (role === "assistant" || role === "user") {
        history.push({ role, text: content });
      }
    }
    const maxOutputTokens =
      typeof parsed.max_completion_tokens === "number"
        ? parsed.max_completion_tokens
        : typeof parsed.max_tokens === "number"
          ? parsed.max_tokens
          : undefined;
    const temperature = typeof parsed.temperature === "number" ? parsed.temperature : undefined;
    return {
      systemText,
      history,
      ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
    };
  } catch {
    return { systemText, history };
  }
}

function wantsStream(rawBody: Buffer): boolean {
  try {
    return (JSON.parse(rawBody.toString("utf8")) as { stream?: unknown }).stream === true;
  } catch {
    return false;
  }
}

async function forwardToHostBridge(input: {
  readonly hostBridge: HostModelBridge | undefined;
  readonly hostTarget: { readonly providerID: string; readonly modelID: string; readonly raw: string };
  readonly rawBody: Buffer;
  readonly suffix: string;
  readonly path: string;
  readonly policy: RelayAttemptPolicy | null;
  readonly timeoutMs: number;
  readonly res: http.ServerResponse;
  readonly onUpstream: ProviderRelayOptions["onUpstream"];
  readonly started: number;
}): Promise<void> {
  if (!input.hostBridge || (input.hostBridge.hasHost && !input.hostBridge.hasHost("models"))) {
    throw new RelayError(503, `no connected host available for ${input.hostTarget.raw}`);
  }
  const extracted = extractMessagesFromBody(input.rawBody);
  const lastVolatile = extracted.history.at(-1) ?? { role: "user" as const, text: "" };
  const priorHistory = extracted.history.slice(0, -1);
  const tools = extractTools(input.rawBody);
  const stageGuide = extracted.systemText || "Worker execution relay.";
  const request: HostModelRequest = {
    role: "worker",
    providerID: input.hostTarget.providerID,
    modelID: input.hostTarget.modelID,
    layout: {
      role: "worker",
      stageGuide: tools.length > 0 ? `${stageGuide}\n\n${toolInstructions(tools)}` : stageGuide,
      history: priorHistory,
      volatile: [lastVolatile],
    },
    ...(tools.length > 0 ? { expectJson: true } : {}),
    ...(input.policy?.promptCacheKey ? { lineageKey: input.policy.promptCacheKey } : {}),
    ...(extracted.maxOutputTokens !== undefined ? { maxOutputTokens: extracted.maxOutputTokens } : {}),
    ...(extracted.temperature !== undefined ? { temperature: extracted.temperature } : {}),
    ...(input.policy?.reasoningEffort !== undefined ? { reasoningEffort: input.policy.reasoningEffort } : {}),
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);
  // The worker reads a stream. Headers go out at once and a comment line follows every few seconds, because the app
  // answers in one piece and may take longer than the worker waits for a silent connection.
  const streaming = wantsStream(input.rawBody);
  let keepAlive: NodeJS.Timeout | undefined;
  if (streaming) {
    input.res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    input.res.write(": waiting for the app\n\n");
    keepAlive = setInterval(() => input.res.write(": waiting\n\n"), 10_000);
  }
  try {
    const response = await input.hostBridge.requestModel(request, {
      signal: controller.signal,
      timeoutMs: input.timeoutMs,
    });
    input.onUpstream?.({
      path: input.path,
      status: 200,
      elapsedMs: Date.now() - input.started,
      model: input.hostTarget.raw,
    });
    const inTokens = response.tokens?.input ?? 0;
    const outTokens = response.tokens?.output ?? 0;
    if (streaming) {
      const reply =
        tools.length > 0
          ? parseToolReply(response.text, () => `host_${randomUUID()}`)
          : { text: response.text, calls: [] };
      const format = input.suffix === "/messages" ? messagesEventStream : chatEventStream;
      input.res.end(format(input.hostTarget.raw, reply, { inputTokens: inTokens, outputTokens: outTokens }));
      return;
    }
    const payload =
      input.suffix === "/messages"
        ? {
            id: `msg_${Date.now().toString(36)}`,
            type: "message",
            role: "assistant",
            model: input.hostTarget.raw,
            content: [{ type: "text", text: response.text }],
            stop_reason: response.finishReason ?? "end_turn",
            usage: { input_tokens: inTokens, output_tokens: outTokens },
          }
        : {
            id: `chatcmpl-${Date.now().toString(36)}`,
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model: input.hostTarget.raw,
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: response.text },
                finish_reason: response.finishReason ?? "stop",
              },
            ],
            usage: { prompt_tokens: inTokens, completion_tokens: outTokens, total_tokens: inTokens + outTokens },
          };
    input.res.writeHead(200, { "content-type": "application/json" });
    input.res.end(JSON.stringify(payload));
  } catch (error) {
    input.onUpstream?.({ path: input.path, status: 502, elapsedMs: Date.now() - input.started, model: input.hostTarget.raw });
    // Headers are already sent on a stream, so the only way to report a failure is to drop the connection.
    if (streaming) {
      input.res.destroy();
      return;
    }
    if (error instanceof RelayError) throw error;
    throw new RelayError(502, error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timer);
    if (keepAlive) clearInterval(keepAlive);
  }
}

class RelayError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ProviderRelayError";
  }
}
