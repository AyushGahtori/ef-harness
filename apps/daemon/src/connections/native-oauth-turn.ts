import crypto from "node:crypto";
import path from "node:path";
import { WindowsDpapiSecretsVault } from "@ef-harness/governor";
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
}

export interface NativeTurnResult {
  readonly text: string;
  readonly parsedJson?: unknown;
  readonly model: string;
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

  const sendRequest = async (includeEffort: boolean): Promise<Response> => {
    const body: Record<string, unknown> = {
      model,
      messages: input.messages.map((m) => ({ role: m.role, content: m.content })),
      stream: false,
    };
    if (includeEffort && mappedEffort) {
      body.reasoning_effort = mappedEffort;
    }
    return fetch(`${apiBaseUrl}/chat/completions`, {
      method: "POST",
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

  let res = await sendRequest(Boolean(mappedEffort));
  // If the selected Copilot model does not accept `reasoning_effort`, retry cleanly without it.
  if (res.status === 400 && mappedEffort) {
    const errBody = await res.text().catch(() => "");
    if (/reasoning_effort|unsupported_parameter|unknown/i.test(errBody)) {
      res = await sendRequest(false);
    } else {
      throw new NativeOAuthTurnError(
        `GitHub Copilot rejected model "${model}" (HTTP 400): ${errBody.slice(0, 220)}`,
        "model_unsupported",
        `Choose a different model on the GitHub Copilot card (for example claude-sonnet-5.6 or gpt-6.2-sol).`,
      );
    }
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

  const data = (await res.json()) as {
    model?: string;
    choices?: Array<{ message?: { content?: unknown } }>;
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
  if (text.length > 0) input.onDelta?.(text);

  const extracted = input.expectJson ? extractJsonFromCliText(text) : null;
  const parsedJson = extracted && extracted.ok ? extracted.value : undefined;
  return {
    text,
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

  const res = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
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

  const rawSse = await res.text();
  const chunks: string[] = [];
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let reasoningTokens = 0;

  for (const line of rawSse.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const dataStr = line.slice(5).trim();
    if (!dataStr || dataStr === "[DONE]") continue;
    try {
      const evt = JSON.parse(dataStr) as {
        type?: string;
        delta?: string;
        response?: {
          output_text?: string;
          usage?: {
            input_tokens?: number;
            output_tokens?: number;
            input_tokens_details?: { cached_tokens?: number };
            output_tokens_details?: { reasoning_tokens?: number };
          };
        };
      };
      if (evt.type === "response.output_text.delta" && typeof evt.delta === "string") {
        chunks.push(evt.delta);
        input.onDelta?.(evt.delta);
      } else if (evt.type === "response.completed" && evt.response) {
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
    } catch {
      // Ignore non-JSON SSE keepalive lines
    }
  }

  const text = chunks.join("").trim();
  const extracted = input.expectJson ? extractJsonFromCliText(text) : null;
  const parsedJson = extracted && extracted.ok ? extracted.value : undefined;
  return {
    text,
    ...(parsedJson !== undefined ? { parsedJson } : {}),
    model,
    usage: { inputTokens, outputTokens, cachedInputTokens, reasoningTokens },
    elapsedMs: Math.max(0, Date.now() - startedAt),
  };
}

export async function runLocalRuntimeTurn(
  runtimeId: "ollama" | "lmstudio",
  input: NativeTurnInput,
): Promise<NativeTurnResult> {
  const startedAt = Date.now();
  const baseUrl = runtimeId === "ollama" ? "http://127.0.0.1:11434" : "http://127.0.0.1:1234";
  const model = input.model && input.model !== "default" ? input.model : "llama3";
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        model,
        messages: input.messages.map((m) => ({ role: m.role, content: m.content })),
        stream: false,
      }),
      ...(input.signal ? { signal: input.signal } : {}),
    });
  } catch (err) {
    throw new NativeOAuthTurnError(
      `Local runtime ${runtimeId} (${baseUrl}) is unreachable: ${err instanceof Error ? err.message : String(err)}`,
      "network_error",
      `Make sure ${runtimeId === "ollama" ? "Ollama" : "LM Studio"} is running locally, then retry.`,
    );
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new NativeOAuthTurnError(
      `Local runtime ${runtimeId} returned HTTP ${String(res.status)}: ${errText.slice(0, 200)}`,
      "model_unsupported",
      `Verify model "${model}" is pulled/loaded in ${runtimeId === "ollama" ? "Ollama" : "LM Studio"}.`,
    );
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: unknown } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const text = typeof data.choices?.[0]?.message?.content === "string" ? data.choices[0].message.content.trim() : "";
  if (text.length > 0) input.onDelta?.(text);
  const extracted = input.expectJson ? extractJsonFromCliText(text) : null;
  const parsedJson = extracted && extracted.ok ? extracted.value : undefined;
  return {
    text,
    ...(parsedJson !== undefined ? { parsedJson } : {}),
    model,
    usage: {
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
      cachedInputTokens: 0,
      reasoningTokens: 0,
    },
    elapsedMs: Math.max(0, Date.now() - startedAt),
  };
}
