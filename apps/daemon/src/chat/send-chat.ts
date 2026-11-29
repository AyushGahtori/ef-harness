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
  post(request: ChatTransportRequest): Promise<{ readonly status: number; readonly body: string }>;
}

interface ProviderChat {
  readonly url: string;
  readonly model: string;
  readonly style: "openai" | "anthropic" | "gemini";
}

const PROVIDER_CHATS: Readonly<Record<string, ProviderChat>> = {
  deepseek: { url: "https://api.deepseek.com/chat/completions", model: "deepseek-chat", style: "openai" },
  openai: { url: "https://api.openai.com/v1/chat/completions", model: "gpt-4o-mini", style: "openai" },
  openrouter: {
    url: "https://openrouter.ai/api/v1/chat/completions",
    model: "deepseek/deepseek-chat",
    style: "openai",
  },
  anthropic: { url: "https://api.anthropic.com/v1/messages", model: "claude-3-5-haiku-latest", style: "anthropic" },
  gemini: {
    url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent",
    model: "gemini-2.0-flash",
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
      return { status: response.status, body: (await response.text()).slice(0, 20_000) };
    },
  };
}

export function safeChatFailure(error: unknown): string {
  const detail = error instanceof Error ? error.message : "";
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
    text.startsWith("The chat endpoint")
  );
}

export async function completeChat(input: {
  readonly provider: string;
  readonly apiKey: string;
  readonly messages: readonly ChatTurn[];
  readonly transport: ChatTransport;
  readonly baseUrl?: string;
}): Promise<string> {
  const provider = PROVIDER_CHATS[input.provider];
  if (!provider) throw new Error("This provider cannot answer from the composer yet.");
  const url = chatUrl(provider.url, input.baseUrl);
  const headers = chatHeaders(provider.style, input.apiKey);
  const body = JSON.stringify(chatBody(provider, input.messages));
  const response = await input.transport.post({ url, headers, body });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`The provider did not answer (${String(response.status)}).`);
  }
  const text = readReply(provider.style, response.body);
  if (text.length === 0) throw new Error("The provider returned an empty reply.");
  return text;
}

function chatUrl(fallback: string, override: string | undefined): string {
  if (!override || override.trim().length === 0) return fallback;
  let url: URL;
  try {
    url = new URL(override);
  } catch {
    throw new Error("The chat endpoint was refused.");
  }
  const host = url.hostname.toLowerCase();
  const loopback = host === "127.0.0.1" || host === "::1" || host === "localhost";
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
      max_tokens: 1024,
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
  return {
    model: provider.model,
    messages: messages.map((message) => ({ role: message.role, content: message.text })),
  };
}

function readReply(style: ProviderChat["style"], body: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return "";
  }
  if (style === "anthropic") {
    const content = record(parsed)?.content;
    if (!Array.isArray(content)) return "";
    return content
      .map((part) => {
        const text = record(part)?.text;
        return typeof text === "string" ? text : "";
      })
      .join("")
      .trim();
  }
  if (style === "gemini") {
    const candidates = record(parsed)?.candidates;
    const first = Array.isArray(candidates) ? record(candidates[0]) : null;
    const parts = record(first?.content)?.parts;
    if (!Array.isArray(parts)) return "";
    return parts
      .map((part) => {
        const text = record(part)?.text;
        return typeof text === "string" ? text : "";
      })
      .join("")
      .trim();
  }
  const choices = record(parsed)?.choices;
  const message = Array.isArray(choices) ? record(record(choices[0])?.message) : null;
  const content = message?.content;
  return typeof content === "string" ? content.trim() : "";
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
