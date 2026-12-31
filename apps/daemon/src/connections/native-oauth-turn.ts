import crypto from "node:crypto";
import path from "node:path";
import { WindowsDpapiSecretsVault } from "@ef-harness/governor";
import { promptCacheKeyOf } from "@ef-harness/worker-loop";
import type { ReasoningEffortLevel } from "./cli-command-catalog.js";
import { extractJsonFromCliText } from "./cli-structured-turn.js";
import type { ConnectionKeyContext } from "./usage-and-keys.js";

/**
 * Native OAuth & Local runtime turn executor:
 * - GitHub Copilot (via GitHub Device OAuth token -> copilot_internal/v2/token -> api.githubcopilot.com/chat/completions)
 * - OpenAI Sign in with ChatGPT (via SIWC OAuth access/refresh token -> api.openai.com/v1/responses with store:false, stream:true)
 * - Local OpenAI-compatible runtimes (Ollama 127.0.0.1:11434 & LM Studio 127.0.0.1:1234)
 */

export interface NativeTurnMessage {
  readonly role: "system" | "user" | "assistant";
  readonly content: string;
}

export interface NativeTurnInput {
  readonly model: string;
  readonly effort: ReasoningEffortLevel;
  readonly messages: readonly NativeTurnMessage[];
  readonly expectJson?: boolean;
  readonly signal?: AbortSignal;
  readonly onDelta?: (delta: string) => void;
  /** Prompt-cache lineage: calls that share it are routed to one cache. ChatGPT sends it as `prompt_cache_key`. */
  readonly cacheKey?: string;
  /**
   * How many leading messages a later call sends again unchanged. Neither route has a marker syntax in the
   * vendored OpenCode, so nothing is sent for it yet.
   */
  readonly stableMessageCount?: number;
}

export interface NativeTurnResult {
  readonly text: string;
  readonly parsedJson?: unknown;
  readonly model: string;
  /** Set when the output limit ran out before the answer was complete. */
  readonly finishReason?: "length";
  readonly usage: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedInputTokens: number;
    readonly reasoningTokens: number;
  };
  readonly elapsedMs: number;
}

export class NativeOAuthTurnError extends Error {
  constructor(
    message: string,
    readonly code: "not_connected" | "auth_expired" | "quota_exceeded" | "model_unsupported" | "network_error",
    readonly hint: string,
  ) {
    super(message);
    this.name = "NativeOAuthTurnError";
  }
}

export const DEFAULT_COPILOT_MODELS: readonly string[] = [
  "claude-sonnet-5.6",
  "claude-opus-5.6",
  "claude-haiku-5.5",
  "gpt-6.2-sol",
  "gpt-6-luna",
  "gpt-5.3-codex",
];

interface CachedCopilotSession {
  readonly tokenHash: string;
  readonly sessionToken: string;
  readonly apiBaseUrl: string;
  readonly expiresAtMs: number;
}

let cachedCopilotSession: CachedCopilotSession | null = null;
let cachedCopilotModels: { readonly models: readonly string[]; readonly fetchedAtMs: number } | null = null;

/** A request that never got an answer: the network, or a server that is not there. */
async function post(who: string, hint: string, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, method: "POST" });
  } catch (err) {
    if (init.signal?.aborted) throw err;
    throw new NativeOAuthTurnError(`Could not reach ${who}: ${err instanceof Error ? err.message : String(err)}`, "network_error", hint);
  }
}

/** A connection lost after the answer began. Half an answer is never returned as a whole one. */
function cutOff(who: string): NativeOAuthTurnError {
  return new NativeOAuthTurnError(`The connection to ${who} dropped in the middle of the answer.`, "network_error", "Check your network, then retry.");
}

async function readBody<T>(who: string, read: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (signal?.aborted || err instanceof NativeOAuthTurnError) throw err;
    throw cutOff(who);
  }
}

/** Calls `onData` for each `data:` line of a server-sent event stream, as it arrives. */
async function readSseData(res: Response, onData: (data: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = "";
  const take = (line: string): void => {
    const data = line.startsWith("data:") ? line.slice(5).trim() : "";
    if (data) onData(data);
  };
  if (!res.body) buffer = await res.text();
  else {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) take(line);
    }
    buffer += decoder.decode();
  }
  for (const line of buffer.split(/\r?\n/)) take(line);
}

function parseEvent<T>(data: string): T | null {
  if (data === "[DONE]") return null;
  try {
    return JSON.parse(data) as T;
  } catch {
    return null; // keepalive or comment line
  }
}

/** A finished call with nothing in it is a failure the person should hear about, not an empty answer. */
function requireAnswer(who: string, text: string, truncated: boolean): void {
  if (text.length > 0) return;
  throw new NativeOAuthTurnError(
    truncated ? `${who} used up its output limit before writing an answer.` : `${who} sent an empty answer.`,
    "model_unsupported",
    "Retry, or pick another model on this connection in EF Center → Connections.",
  );
}

function createVault(ctx: ConnectionKeyContext): WindowsDpapiSecretsVault {
  return new WindowsDpapiSecretsVault({
    global: ctx.broker,
    state: ctx.project,
    vaultDir: path.join(ctx.profileDir, "vault"),
  });
}

async function readOAuthConnectionRecord(
  ctx: ConnectionKeyContext,
  provider: string,
  route: string,
): Promise<{
  readonly connId: string;
  readonly vaultRef: string;
  readonly payload: Record<string, unknown>;
} | null> {
  const row = ctx.broker.writer.get(
    "SELECT id, vault_ref FROM connections WHERE provider = ? AND route = ? AND enabled = 1 ORDER BY created_at DESC LIMIT 1",
    [provider, route],
  ) as { id?: unknown; vault_ref?: unknown } | undefined;
  if (!row || typeof row.id !== "string" || typeof row.vault_ref !== "string" || row.vault_ref.length === 0) {
    return null;
  }
  const vault = createVault(ctx);
  let plaintext: string;
  try {
    plaintext = await vault.readPlaintextForKernel(row.vault_ref);
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(plaintext) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return { connId: row.id, vaultRef: row.vault_ref, payload: parsed as Record<string, unknown> };
  } catch {
    return null;
  }
}

async function exchangeGitHubCopilotSessionToken(
  githubAccessToken: string,
  signal?: AbortSignal,
): Promise<{ readonly sessionToken: string; readonly apiBaseUrl: string }> {
  const tokenHash = crypto.createHash("sha256").update(githubAccessToken).digest("hex").slice(0, 16);
  const now = Date.now();
  if (
    cachedCopilotSession &&
    cachedCopilotSession.tokenHash === tokenHash &&
    cachedCopilotSession.expiresAtMs - now > 60_000
  ) {
    return {
      sessionToken: cachedCopilotSession.sessionToken,
      apiBaseUrl: cachedCopilotSession.apiBaseUrl,
    };
  }

  let res: Response;
  try {
    res = await fetch("https://api.github.com/copilot_internal/v2/token", {
      method: "GET",
      headers: {
        Authorization: `token ${githubAccessToken}`,
        Accept: "application/json",
        "Editor-Version": "vscode/1.99.0",
        "Editor-Plugin-Version": "copilot-chat/0.26.0",
        "User-Agent": "GitHubCopilotChat/0.26.0",
      },
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    throw new NativeOAuthTurnError(
      `Could not reach GitHub Copilot token endpoint: ${err instanceof Error ? err.message : String(err)}`,
      "network_error",
      "Check your internet connection and retry.",
    );
  }

  if (res.status === 401 || res.status === 403) {
    cachedCopilotSession = null;
    const bodyText = await res.text().catch(() => "");
    throw new NativeOAuthTurnError(
      `GitHub Copilot authorization rejected (HTTP ${String(res.status)})${bodyText ? `: ${bodyText.slice(0, 180)}` : ""}`,
      "auth_expired",
      "Verify your GitHub Copilot subscription at github.com/settings/copilot or click Reconnect GitHub Copilot in EF Center → Connections.",
    );
  }

  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    throw new NativeOAuthTurnError(
      `GitHub Copilot token exchange failed (HTTP ${String(res.status)}): ${bodyText.slice(0, 180)}`,
      "network_error",
      "Retry in a few seconds or switch to another active backend in EF Center → Connections.",
    );
  }

  const json = (await res.json()) as {
    token?: unknown;
    expires_at?: unknown;
    endpoints?: { api?: unknown };
  };
  if (typeof json.token !== "string" || json.token.length === 0) {
    throw new NativeOAuthTurnError(
      "GitHub Copilot token response did not contain a session token.",
      "auth_expired",
      "Click Reconnect GitHub Copilot in EF Center → Connections.",
    );
  }

  const apiBaseUrl =
    typeof json.endpoints?.api === "string" && json.endpoints.api.startsWith("https://")
      ? json.endpoints.api.replace(/\/+$/, "")
      : "https://api.githubcopilot.com";
  const expiresAtMs =
    typeof json.expires_at === "number" && json.expires_at > 1_000_000_000
      ? json.expires_at * 1000
      : now + 20 * 60_000;

  cachedCopilotSession = { tokenHash, sessionToken: json.token, apiBaseUrl, expiresAtMs };
  return { sessionToken: json.token, apiBaseUrl };
}

/**
 * Probes live available models on the user's connected GitHub Copilot account (0 tokens, cached 5 min).
 */
export async function probeGitHubCopilotModels(ctx: ConnectionKeyContext): Promise<readonly string[]> {
  const now = Date.now();
  if (cachedCopilotModels && now - cachedCopilotModels.fetchedAtMs < 5 * 60_000) {
    return cachedCopilotModels.models;
  }
  const record = await readOAuthConnectionRecord(ctx, "copilot", "copilot_sdk");
  const accessToken = typeof record?.payload.accessToken === "string" ? record.payload.accessToken : "";
  if (!accessToken) return DEFAULT_COPILOT_MODELS;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5_000);
  try {
    const { sessionToken, apiBaseUrl } = await exchangeGitHubCopilotSessionToken(accessToken, ctrl.signal);
    const res = await fetch(`${apiBaseUrl}/models`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        Accept: "application/json",
        "Copilot-Integration-Id": "vscode-chat",
        "Editor-Version": "vscode/1.99.0",
        "Editor-Plugin-Version": "copilot-chat/0.26.0",
        "User-Agent": "GitHubCopilotChat/0.26.0",
      },
      signal: ctrl.signal,
    });
    if (!res.ok) return DEFAULT_COPILOT_MODELS;
    const json = (await res.json()) as {
      data?: Array<{ id?: unknown; model_picker_enabled?: unknown; capabilities?: { type?: unknown } }>;
    };
    const items = Array.isArray(json.data) ? json.data : [];
    const models: string[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      if (typeof item?.id !== "string" || item.id.length === 0) continue;
      if (item.capabilities?.type && item.capabilities.type !== "chat") continue;
      if (item.model_picker_enabled === false) continue;
      if (!seen.has(item.id)) {
        seen.add(item.id);
        models.push(item.id);
      }
    }
    const finalList = models.length > 0 ? models : DEFAULT_COPILOT_MODELS;
    cachedCopilotModels = { models: finalList, fetchedAtMs: now };
    return finalList;
  } catch {
    return DEFAULT_COPILOT_MODELS;
  } finally {
    clearTimeout(timer);
  }
}

function mapCopilotReasoningEffort(effort: ReasoningEffortLevel): "low" | "medium" | "high" | undefined {
  if (effort === "off") return undefined;
  if (effort === "low") return "low";
  if (effort === "medium") return "medium";
  return "high";
}

export async function runGitHubCopilotTurn(
  ctx: ConnectionKeyContext,
  input: NativeTurnInput,
): Promise<NativeTurnResult> {
  const startedAt = Date.now();
  const record = await readOAuthConnectionRecord(ctx, "copilot", "copilot_sdk");
  const accessToken = typeof record?.payload.accessToken === "string" ? record.payload.accessToken : "";
  if (!accessToken) {
    throw new NativeOAuthTurnError(
      "GitHub Copilot is not connected yet.",
      "not_connected",
      "Open EF Center → Connections and click Connect GitHub Copilot in Browser.",
    );
  }

  const { sessionToken, apiBaseUrl } = await exchangeGitHubCopilotSessionToken(accessToken, input.signal);
  const model = input.model && input.model !== "default" ? input.model : "claude-sonnet-5.6";
  const mappedEffort = mapCopilotReasoningEffort(input.effort);

  // Copilot bills by token. These are the cache fields its own clients send, each only to the family that knows it.
  const family = /^claude-/.test(model) ? "claude" : /^(?:gpt-|o\d|codex)/.test(model) ? "openai" : null;
  const cacheKey = family === "openai" && input.cacheKey ? `${promptCacheKeyOf(input.cacheKey)}:${model}` : undefined;
  const marked = new Set<number>();
  if (family === "claude") {
    // The instructions, the end of what a later call repeats, and the end of this request.
    marked.add(input.messages.map((m) => m.role).lastIndexOf("system"));
    marked.add((input.stableMessageCount ?? 0) - 1);
    marked.add(input.messages.length - 1);
  }

  const sendRequest = async (includeEffort: boolean, includeCache: boolean): Promise<Response> => {
    const body: Record<string, unknown> = {
      model,
      messages: input.messages.map((m, index) => ({
        role: m.role,
        content: m.content,
        ...(includeCache && marked.has(index) ? { copilot_cache_control: { type: "ephemeral" } } : {}),
      })),
      stream: false,
    };
    if (includeCache && cacheKey !== undefined) body.prompt_cache_key = cacheKey;
    if (includeEffort && mappedEffort) {
      body.reasoning_effort = mappedEffort;
    }
    return post("GitHub Copilot", "Check your internet connection and retry.", `${apiBaseUrl}/chat/completions`, {
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "Copilot-Integration-Id": "vscode-chat",
        "Editor-Version": "vscode/1.99.0",
        "Editor-Plugin-Version": "copilot-chat/0.26.0",
        "User-Agent": "GitHubCopilotChat/0.26.0",
        "Openai-Intent": "conversation-panel",
      },
      body: JSON.stringify(body),
      ...(input.signal ? { signal: input.signal } : {}),
    });
  };

  let includeEffort = Boolean(mappedEffort);
  let includeCache = cacheKey !== undefined || marked.size > 0;
  let res = await sendRequest(includeEffort, includeCache);
  // A field the server does not accept is left out and the request sent again, once for each.
  while (res.status === 400 && (includeEffort || includeCache)) {
    const errBody = await res.text().catch(() => "");
    if (includeCache && /prompt_cache_key|copilot_cache_control/i.test(errBody)) {
      includeCache = false;
    } else if (includeEffort && /reasoning_effort|unsupported_parameter|unknown/i.test(errBody)) {
      includeEffort = false;
    } else {
      throw new NativeOAuthTurnError(
        `GitHub Copilot rejected model "${model}" (HTTP 400): ${errBody.slice(0, 220)}`,
        "model_unsupported",
        `Choose a different model on the GitHub Copilot card (for example claude-sonnet-5.6 or gpt-6.2-sol).`,
      );
    }
    res = await sendRequest(includeEffort, includeCache);
  }

  if (res.status === 401 || res.status === 403) {
    cachedCopilotSession = null;
    const errText = await res.text().catch(() => "");
    throw new NativeOAuthTurnError(
      `GitHub Copilot denied access (HTTP ${String(res.status)}): ${errText.slice(0, 200)}`,
      "auth_expired",
      "Check your Copilot plan entitlement or click Reconnect GitHub Copilot in EF Center → Connections.",
    );
  }
  if (res.status === 429) {
    const errText = await res.text().catch(() => "");
    throw new NativeOAuthTurnError(
      `GitHub Copilot rate limit or premium quota reached (HTTP 429): ${errText.slice(0, 200)}`,
      "quota_exceeded",
      "Wait for the Copilot quota window to reset, lower concurrency, or switch active backend in EF Center → Connections.",
    );
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new NativeOAuthTurnError(
      `GitHub Copilot request failed (HTTP ${String(res.status)}): ${errText.slice(0, 220)}`,
      res.status === 400 || res.status === 404 ? "model_unsupported" : "network_error",
      `Verify model "${model}" is enabled on your GitHub Copilot plan in EF Center → Connections.`,
    );
  }

  const data = (await readBody("GitHub Copilot", () => res.json(), input.signal)) as {
    model?: string;
    choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown } }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      prompt_tokens_details?: { cached_tokens?: number };
      completion_tokens_details?: { reasoning_tokens?: number };
    };
  };
  const rawContent = data.choices?.[0]?.message?.content;
  const text =
    typeof rawContent === "string"
      ? rawContent.trim()
      : Array.isArray(rawContent)
        ? rawContent
            .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
            .join("")
            .trim()
        : "";
  const truncated = data.choices?.[0]?.finish_reason === "length";
  requireAnswer("GitHub Copilot", text, truncated);
  input.onDelta?.(text);

  const extracted = input.expectJson ? extractJsonFromCliText(text) : null;
  const parsedJson = extracted && extracted.ok ? extracted.value : undefined;
  return {
    text,
    ...(truncated ? { finishReason: "length" as const } : {}),
    ...(parsedJson !== undefined ? { parsedJson } : {}),
    model: typeof data.model === "string" && data.model.length > 0 ? data.model : model,
    usage: {
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
      cachedInputTokens: data.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      reasoningTokens: data.usage?.completion_tokens_details?.reasoning_tokens ?? 0,
    },
    elapsedMs: Math.max(0, Date.now() - startedAt),
  };
}

export async function runOpenAiSiwcTurn(
  ctx: ConnectionKeyContext,
  input: NativeTurnInput,
): Promise<NativeTurnResult> {
  const startedAt = Date.now();
  const record = await readOAuthConnectionRecord(ctx, "openai", "siwc");
  if (!record) {
    throw new NativeOAuthTurnError(
      "ChatGPT Plus / Pro (Sign in with ChatGPT) is not connected yet.",
      "not_connected",
      "Open EF Center → Connections and click Connect ChatGPT Plus / Pro in Browser (or use OpenAI Codex CLI).",
    );
  }

  let accessToken = typeof record.payload.accessToken === "string" ? record.payload.accessToken : "";
  const refreshToken = typeof record.payload.refreshToken === "string" ? record.payload.refreshToken : "";
  const clientId = typeof record.payload.clientId === "string" ? record.payload.clientId : "";
  const expiresAt = typeof record.payload.expiresAt === "number" ? record.payload.expiresAt : 0;

  if ((!accessToken || (expiresAt > 0 && Date.now() >= expiresAt - 60_000)) && refreshToken && clientId) {
    const refreshRes = await fetch("https://auth.openai.com/api/accounts/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clientId,
        resource: "https://api.openai.com/v1",
      }).toString(),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const refreshData = (await refreshRes.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
    };
    if (!refreshRes.ok || !refreshData.access_token) {
      throw new NativeOAuthTurnError(
        `ChatGPT session refresh failed (${refreshData.error || `HTTP ${String(refreshRes.status)}`}).`,
        "auth_expired",
        "Click Reconnect ChatGPT Plus / Pro in EF Center → Connections.",
      );
    }
    accessToken = refreshData.access_token;
    try {
      const vault = createVault(ctx);
      await vault.storeSecret({
        projectId: "m1",
        envScope: "prod",
        name: `OAUTH_${record.connId.replace(/[^A-Za-z0-9_]/g, "_")}`,
        value: JSON.stringify({
          ...record.payload,
          accessToken,
          refreshToken: refreshData.refresh_token ?? refreshToken,
          expiresAt: typeof refreshData.expires_in === "number" ? Date.now() + refreshData.expires_in * 1000 : null,
        }),
        providerHint: "openai",
        secretId: record.vaultRef,
      });
    } catch {
      // Non-fatal; in-memory refreshed token still works for this turn
    }
  }

  if (!accessToken) {
    throw new NativeOAuthTurnError(
      "No valid ChatGPT access token found.",
      "auth_expired",
      "Click Reconnect ChatGPT Plus / Pro in EF Center → Connections.",
    );
  }

  const model = input.model && input.model !== "default" ? input.model : "gpt-6.2-sol";
  const body: Record<string, unknown> = {
    model,
    store: false,
    stream: true,
    input: input.messages.map((m) => ({ role: m.role, content: m.content })),
  };
  if (input.effort !== "off") {
    body.reasoning = { effort: input.effort === "max" ? "high" : input.effort };
  }
  // OpenCode sends the session's affinity both as the body key and as the `session-id` header, and nothing else.
  const cacheKey = input.cacheKey && input.cacheKey.length > 0 ? promptCacheKeyOf(input.cacheKey) : undefined;
  if (cacheKey !== undefined) body.prompt_cache_key = cacheKey;

  const res = await post("ChatGPT", "Check your internet connection and retry.", "https://api.openai.com/v1/responses", {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      ...(cacheKey !== undefined ? { "session-id": cacheKey } : {}),
    },
    body: JSON.stringify(body),
    ...(input.signal ? { signal: input.signal } : {}),
  });

  if (res.status === 429) {
    const errText = await res.text().catch(() => "");
    throw new NativeOAuthTurnError(
      `ChatGPT plan allowance limit reached (HTTP 429): ${errText.slice(0, 200)}`,
      "quota_exceeded",
      "Your ChatGPT weekly/5h allowance was reached. Wait for reset or switch backend in EF Center → Connections.",
    );
  }
  if (res.status === 401 || res.status === 403) {
    const errText = await res.text().catch(() => "");
    throw new NativeOAuthTurnError(
      `ChatGPT authorization rejected (HTTP ${String(res.status)}): ${errText.slice(0, 200)}`,
      "auth_expired",
      "Reconnect ChatGPT Plus / Pro in EF Center → Connections.",
    );
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new NativeOAuthTurnError(
      `OpenAI Responses API failed (HTTP ${String(res.status)}): ${errText.slice(0, 220)}`,
      res.status === 400 || res.status === 404 ? "model_unsupported" : "network_error",
      "Verify the selected model on the ChatGPT card in EF Center → Connections.",
    );
  }

  const chunks: string[] = [];
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let reasoningTokens = 0;
  let finished = false;
  let truncated = false;
  let refused: string | null = null;

  await readBody("ChatGPT", () => readSseData(res, (data) => {
    const evt = parseEvent<{
      type?: string;
      delta?: string;
      message?: string;
      code?: string;
      response?: {
        output_text?: string;
        error?: { code?: string; message?: string } | null;
        incomplete_details?: { reason?: string } | null;
        usage?: {
          input_tokens?: number;
          output_tokens?: number;
          input_tokens_details?: { cached_tokens?: number };
          output_tokens_details?: { reasoning_tokens?: number };
        };
      };
    }>(data);
    if (!evt) return;
    if (evt.type === "response.output_text.delta" && typeof evt.delta === "string") {
      chunks.push(evt.delta);
      input.onDelta?.(evt.delta);
    } else if (evt.type === "response.failed" || evt.type === "error") {
      const error = evt.response?.error ?? evt;
      refused = `${error.code ?? ""} ${error.message ?? ""}`.trim() || "the request failed";
    } else if ((evt.type === "response.completed" || evt.type === "response.incomplete") && evt.response) {
      finished = true;
      truncated = evt.type === "response.incomplete";
      if (chunks.length === 0 && typeof evt.response.output_text === "string") {
        chunks.push(evt.response.output_text);
      }
      const u = evt.response.usage;
      if (u) {
        inputTokens = u.input_tokens ?? inputTokens;
        outputTokens = u.output_tokens ?? outputTokens;
        cachedInputTokens = u.input_tokens_details?.cached_tokens ?? cachedInputTokens;
        reasoningTokens = u.output_tokens_details?.reasoning_tokens ?? reasoningTokens;
      }
    }
  }), input.signal);

  if (refused !== null) {
    const limited = /rate_limit|usage_limit|quota/i.test(refused);
    throw new NativeOAuthTurnError(
      `ChatGPT could not answer: ${String(refused).slice(0, 220)}`,
      limited ? "quota_exceeded" : "model_unsupported",
      limited ? "Wait for your ChatGPT allowance to reset or switch backend in EF Center → Connections." : "Retry, or pick another model on the ChatGPT card in EF Center → Connections.",
    );
  }
  if (!finished) throw cutOff("ChatGPT");

  const text = chunks.join("").trim();
  requireAnswer("ChatGPT", text, truncated);
  const extracted = input.expectJson ? extractJsonFromCliText(text) : null;
  const parsedJson = extracted && extracted.ok ? extracted.value : undefined;
  return {
    text,
    ...(truncated ? { finishReason: "length" as const } : {}),
    ...(parsedJson !== undefined ? { parsedJson } : {}),
    model,
    usage: { inputTokens, outputTokens, cachedInputTokens, reasoningTokens },
    elapsedMs: Math.max(0, Date.now() - startedAt),
  };
}

const LOCAL_RUNTIMES = {
  ollama: { name: "Ollama", baseUrl: "http://127.0.0.1:11434" },
  lmstudio: { name: "LM Studio", baseUrl: "http://127.0.0.1:1234" },
} as const;

function notRunning(name: string, baseUrl: string): string {
  return `Make sure ${name} is running on this computer (${baseUrl}), then retry.`;
}

/** The first installed model that can chat, for a connection saved without a model. */
async function firstLocalModel(name: string, baseUrl: string, signal: AbortSignal | undefined): Promise<string> {
  let ids: string[] = [];
  try {
    const res = await fetch(`${baseUrl}/v1/models`, signal ? { signal } : {});
    const data = (await res.json()) as { data?: Array<{ id?: unknown }> | null };
    ids = (data.data ?? []).map((m) => (typeof m.id === "string" ? m.id : "")).filter((id) => id.length > 0);
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new NativeOAuthTurnError(`${name} is not answering at ${baseUrl}.`, "network_error", notRunning(name, baseUrl));
  }
  const model = ids.find((id) => !/embed/i.test(id));
  if (!model) {
    throw new NativeOAuthTurnError(
      `${name} is running but has no chat model.`,
      "model_unsupported",
      name === "Ollama" ? "Download one first, for example: ollama pull qwen3-coder" : "Load a model in LM Studio first.",
    );
  }
  return model;
}

/**
 * Ollama keeps only as much of a prompt as its context length holds and says nothing about the rest.
 * On most computers that default is 4,096 tokens, so an answer to half the question is caught here.
 */
async function assertOllamaContextFits(model: string, promptChars: number, signal: AbortSignal | undefined): Promise<void> {
  let window = 0;
  try {
    const timeout = AbortSignal.timeout(2_000);
    const res = await fetch(`${LOCAL_RUNTIMES.ollama.baseUrl}/api/ps`, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    const data = (await res.json()) as { models?: Array<{ name?: unknown; context_length?: unknown }> | null };
    const loaded = (data.models ?? []).find((m) => m.name === model || m.name === `${model}:latest`);
    window = typeof loaded?.context_length === "number" ? loaded.context_length : 0;
  } catch {
    return; // An older Ollama without this answer: nothing to compare against.
  }
  const needed = Math.ceil(promptChars / 4);
  if (window > 0 && needed > window) {
    throw new NativeOAuthTurnError(
      `Ollama gave ${model} room for ${String(window)} tokens, but this step needs about ${String(needed)}. It would have read only part of the request.`,
      "model_unsupported",
      "Raise the context length in Ollama's settings (or set OLLAMA_CONTEXT_LENGTH) to 32000 or more, restart Ollama, then retry.",
    );
  }
}

export async function runLocalRuntimeTurn(
  runtimeId: "ollama" | "lmstudio",
  input: NativeTurnInput,
): Promise<NativeTurnResult> {
  const startedAt = Date.now();
  const { name, baseUrl } = LOCAL_RUNTIMES[runtimeId];
  const model = input.model && input.model !== "default" ? input.model : await firstLocalModel(name, baseUrl, input.signal);
  // Streamed: a slow computer can take longer than the request timeout to finish a whole answer.
  const res = await post(name, notRunning(name, baseUrl), `${baseUrl}/v1/chat/completions`, {
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({
      model,
      messages: input.messages.map((m) => ({ role: m.role, content: m.content })),
      stream: true,
      stream_options: { include_usage: true },
    }),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    const tooLong = /context (length|size|window)|too (long|many tokens)/i.test(errText);
    throw new NativeOAuthTurnError(
      `${name} returned HTTP ${String(res.status)}: ${errText.slice(0, 200)}`,
      "model_unsupported",
      tooLong
        ? `Load "${model}" with a longer context (32000 tokens or more), or pick a model that has one.`
        : `Check that the model "${model}" is downloaded and loaded in ${name}.`,
    );
  }

  interface Reply {
    readonly error?: { readonly message?: string } | string;
    readonly choices?: Array<{ finish_reason?: string | null; delta?: { content?: unknown }; message?: { content?: unknown } }>;
    readonly usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  }
  const chunks: string[] = [];
  let finishReason: string | null = null;
  let usage: Reply["usage"] = null;
  let failed: string | null = null;
  const take = (reply: Reply): void => {
    if (reply.error) failed = typeof reply.error === "string" ? reply.error : (reply.error.message ?? "the request failed");
    const choice = reply.choices?.[0];
    const content = choice?.delta?.content ?? choice?.message?.content;
    if (typeof content === "string" && content.length > 0) {
      chunks.push(content);
      input.onDelta?.(content);
    }
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    if (reply.usage) usage = reply.usage;
  };
  const streamed = (res.headers?.get("content-type") ?? "").includes("event-stream");
  await readBody(
    name,
    async () => {
      if (!streamed) return take((await res.json()) as Reply);
      let done = false;
      await readSseData(res, (data) => {
        if (data === "[DONE]") done = true;
        const reply = parseEvent<Reply>(data);
        if (reply) take(reply);
      });
      if (!done && finishReason === null && failed === null) throw cutOff(name);
    },
    input.signal,
  );
  if (failed !== null) {
    throw new NativeOAuthTurnError(`${name} could not answer: ${String(failed).slice(0, 200)}`, "model_unsupported", `Check the model "${model}" in ${name}, then retry.`);
  }
  const text = chunks.join("").trim();
  if (runtimeId === "ollama") {
    await assertOllamaContextFits(model, input.messages.reduce((sum, m) => sum + m.content.length, 0), input.signal);
  }
  const truncated = (finishReason as string | null) === "length";
  requireAnswer(name, text, truncated);
  const extracted = input.expectJson ? extractJsonFromCliText(text) : null;
  const parsedJson = extracted && extracted.ok ? extracted.value : undefined;
  const counted = usage as Reply["usage"];
  return {
    text,
    ...(truncated ? { finishReason: "length" as const } : {}),
    ...(parsedJson !== undefined ? { parsedJson } : {}),
    model,
    usage: {
      inputTokens: counted?.prompt_tokens ?? 0,
      outputTokens: counted?.completion_tokens ?? 0,
      cachedInputTokens: 0,
      reasoningTokens: 0,
    },
    elapsedMs: Math.max(0, Date.now() - startedAt),
  };
}
