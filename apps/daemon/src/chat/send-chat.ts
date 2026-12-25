import { connectionTrouble, connectionTroubleText } from "@ef-harness/shared-contracts";

import { PROVIDER_DEFAULTS } from "../models/model-catalog.js";

export interface ChatTurn {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface ChatTransportRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface ChatTransport {
  post(
    request: ChatTransportRequest,
  ): Promise<{ readonly status: number; readonly body: string; readonly truncated?: boolean }>;
}

/** Keep a provider body that can still be parsed. The old 20k cut broke JSON and looked like an empty reply. */
const BODY_CAP = 500_000;

export type ChatFailureReason = "http" | "not-json" | "truncated" | "empty";

export interface ChatFailureLog {
  readonly provider: string;
  readonly model: string;
  readonly status: number;
  readonly bodyChars: number;
  readonly truncated: boolean;
  readonly json: boolean;
  readonly reason: ChatFailureReason;
  readonly finishReason: string | null;
  readonly contentKind: string;
  readonly topKeys: readonly string[];
  readonly snippet: string;
}

export class ChatProviderError extends Error {
  readonly log: ChatFailureLog;

  constructor(message: string, log: ChatFailureLog) {
    super(message);
    this.name = "ChatProviderError";
    this.log = log;
  }
}

interface ProviderChat {
  readonly url: string;
  readonly model: string;
  readonly style: "openai" | "anthropic" | "gemini";
}

const PROVIDER_CHATS: Readonly<Record<string, ProviderChat>> = {
  deepseek: { url: "https://api.deepseek.com/chat/completions", model: "deepseek-flash", style: "openai" },
  openai: { url: "https://api.openai.com/v1/chat/completions", model: PROVIDER_DEFAULTS.openai.cheap, style: "openai" },
  openrouter: {
    url: "https://openrouter.ai/api/v1/chat/completions",
    model: PROVIDER_DEFAULTS.openrouter.cheap,
    style: "openai",
  },
  anthropic: { url: "https://api.anthropic.com/v1/messages", model: PROVIDER_DEFAULTS.anthropic.cheap, style: "anthropic" },
  gemini: {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${PROVIDER_DEFAULTS.gemini.cheap}:generateContent`,
    model: PROVIDER_DEFAULTS.gemini.cheap,
    style: "gemini",
  },
};

export function fetchChatTransport(): ChatTransport {
  return {
    async post(request) {
      const response = await fetch(request.url, {
        method: "POST",
        headers: request.headers,
        body: request.body,
        signal: AbortSignal.timeout(30_000),
      });
      const raw = await response.text();
      const truncated = raw.length > BODY_CAP;
      return { status: response.status, body: truncated ? raw.slice(0, BODY_CAP) : raw, truncated };
    },
  };
}

export function safeChatFailure(error: unknown): string {
  const detail = error instanceof Error ? error.message : "";
  if (/read-?only|SQLITE_READONLY/i.test(detail) || (error instanceof Error && error.name === "ReadOnlyDatabaseError")) {
    return "Local project storage is read-only. Restart EF Harness or close stale background daemon processes.";
  }
  // EF's own spending limit already says what to do.
  if (error instanceof Error && error.name === "BudgetExceededError") return detail;
  const trouble = connectionTrouble(error);
  if (trouble !== null) return connectionTroubleText(trouble);
  // What follows "It said:" is the provider's raw answer.
  if (detail.includes(" It said:")) return detail.split(" It said:")[0]!.replace(/ \(HTTP \d+\)$/, "");
  if (
    detail.startsWith("The provider") ||
    detail.startsWith("This provider") ||
    detail.startsWith("The chat endpoint")
  ) {
    return detail;
  }
  return "The provider did not answer.";
}

export function isLocalChatNotice(text: string): boolean {
  return (
    text === "Sending..." ||
    text.startsWith("The message is saved.") ||
    text.startsWith("The provider") ||
    text.startsWith("This provider") ||
    text.startsWith("The chat endpoint") ||
    text.startsWith("Your AI ") ||
    text.startsWith("EF could not reach your AI")
  );
}

/**
 * Legacy/internal raw chat transport helper.
 * Structured protocol calls, role routing, budget enforcement, and usage receipts
 * are handled by `ModelGateway` in `../models/model-gateway.js`.
 * @deprecated Use `ModelGateway` for structured and role-aware model calls.
 */
export async function completeChat(input: {
  readonly provider: string;
  readonly apiKey: string;
  readonly messages: readonly ChatTurn[];
  readonly transport: ChatTransport;
  readonly baseUrl?: string;
  readonly note?: (fields: Record<string, unknown>) => void;
}): Promise<string> {
  const provider = PROVIDER_CHATS[input.provider];
  if (!provider) throw new Error("This provider cannot answer from the composer yet.");
  const url = resolveSafeChatUrl(provider.url, input.baseUrl);
  const headers = chatHeaders(provider.style, input.apiKey);
  const body = JSON.stringify(chatBody(provider, input.messages));
  const response = await input.transport.post({ url, headers, body });
  const shape = inspectReply(provider.style, response.body);
  const truncated = response.truncated === true;
  const baseLog = {
    provider: input.provider,
    model: provider.model,
    status: response.status,
    bodyChars: response.body.length,
    truncated,
    json: shape.json,
    finishReason: shape.finishReason,
    contentKind: shape.contentKind,
    topKeys: shape.topKeys,
    snippet: redactChatText(response.body).slice(0, 480),
  };
  if (response.status < 200 || response.status >= 300) {
    throw new ChatProviderError(`The provider did not answer (${String(response.status)}).`, {
      ...baseLog,
      reason: "http",
    });
  }
  if (!shape.json) {
    throw new ChatProviderError(
      truncated ? "The provider reply was too large to read." : "The provider returned a reply that was not JSON.",
      { ...baseLog, reason: truncated ? "truncated" : "not-json" },
    );
  }
  if (shape.text.length === 0) {
    throw new ChatProviderError("The provider returned an empty reply.", { ...baseLog, reason: "empty" });
  }
  if (provider.style === "openai" && shape.used !== "content") {
    input.note?.({ used: shape.used, finishReason: shape.finishReason, contentKind: shape.contentKind });
  }
  return shape.text;
}

export function redactChatText(value: string): string {
  return value
    .replace(/(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{6,}/g, "[redacted-key]")
    .replace(/(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{6,}/g, "[redacted-key]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]");
}

export function resolveSafeChatUrl(fallback: string, override: string | undefined): string {
  if (!override || override.trim().length === 0) return fallback;
  let url: URL;
  try {
    url = new URL(override);
  } catch {
    throw new Error("The chat endpoint was refused.");
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new Error("The chat endpoint was refused.");
  }
  if (url.searchParams.has("key") || url.searchParams.has("api_key")) {
    throw new Error("The chat endpoint was refused.");
  }
  const host = url.hostname.toLowerCase();
  const loopback = host === "127.0.0.1" || host === "::1" || host === "[::1]" || host === "localhost";
  if (url.protocol === "https:") return url.toString();
  if (url.protocol === "http:" && loopback) return url.toString();
  throw new Error("The chat endpoint was refused.");
}

function chatHeaders(style: ProviderChat["style"], apiKey: string): Readonly<Record<string, string>> {
  const key = apiKey.replace(/[\r\n]/g, "");
  if (style === "anthropic") {
    return {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
    };
  }
  if (style === "gemini") {
    return {
      "content-type": "application/json",
      "x-goog-api-key": key,
    };
  }
  return {
    "content-type": "application/json",
    authorization: `Bearer ${key}`,
  };
}

function chatBody(provider: ProviderChat, messages: readonly ChatTurn[]): unknown {
  if (provider.style === "anthropic") {
    return {
      model: provider.model,
      max_tokens: 64_000,
      messages: messages.map((message) => ({ role: message.role, content: message.text })),
    };
  }
  if (provider.style === "gemini") {
    return {
      contents: messages.map((message) => ({
        role: message.role === "assistant" ? "model" : "user",
        parts: [{ text: message.text }],
      })),
    };
  }
  if (provider.model === "deepseek-flash") {
    return {
      model: provider.model,
      max_tokens: 393_216,
      thinking: { type: "enabled" },
      reasoning_effort: "low",
      messages: messages.map((message) => ({ role: message.role, content: message.text })),
    };
  }
  return {
    model: provider.model,
    messages: messages.map((message) => ({ role: message.role, content: message.text })),
  };
}

interface ReplyShape {
  readonly text: string;
  readonly json: boolean;
  readonly finishReason: string | null;
  readonly contentKind: string;
  readonly topKeys: readonly string[];
  readonly used: "content" | "parts" | "reasoning" | "none";
}

function inspectReply(style: ProviderChat["style"], body: string): ReplyShape {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { text: "", json: false, finishReason: null, contentKind: "unparsed", topKeys: [], used: "none" };
  }
  const root = record(parsed);
  const topKeys = root ? Object.keys(root).slice(0, 12) : [];
  if (style === "anthropic") {
    const content = root?.content;
    const text = textParts(content);
    return {
      text,
      json: true,
      finishReason: typeof root?.stop_reason === "string" ? root.stop_reason : null,
      contentKind: valueKind(content),
      topKeys,
      used: text.length > 0 ? "parts" : "none",
    };
  }
  if (style === "gemini") {
    const candidates = root?.candidates;
    const first = Array.isArray(candidates) ? record(candidates[0]) : null;
    const parts = record(first?.content)?.parts;
    const text = textParts(parts);
    return {
      text,
      json: true,
      finishReason: typeof first?.finishReason === "string" ? first.finishReason : null,
      contentKind: valueKind(parts),
      topKeys,
      used: text.length > 0 ? "parts" : "none",
    };
  }
  const choices = root?.choices;
  const choice = Array.isArray(choices) ? record(choices[0]) : null;
  const message = record(choice?.message);
  const content = message?.content;
  const direct = typeof content === "string" ? content.trim() : textParts(content);
  if (direct.length > 0) {
    return {
      text: direct,
      json: true,
      finishReason: typeof choice?.finish_reason === "string" ? choice.finish_reason : null,
      contentKind: valueKind(content),
      topKeys,
      used: typeof content === "string" ? "content" : "parts",
    };
  }
  const reasoning = typeof message?.reasoning_content === "string" ? message.reasoning_content.trim() : "";
  return {
    text: reasoning,
    json: true,
    finishReason: typeof choice?.finish_reason === "string" ? choice.finish_reason : null,
    contentKind: valueKind(content),
    topKeys,
    used: reasoning.length > 0 ? "reasoning" : "none",
  };
}

function textParts(value: unknown): string {
  if (!Array.isArray(value)) return "";
  return value
    .map((part) => {
      if (typeof part === "string") return part;
      const text = record(part)?.text;
      return typeof text === "string" ? text : "";
    })
    .join("")
    .trim();
}

function valueKind(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "missing";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
