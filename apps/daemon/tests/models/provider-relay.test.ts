// covers: AREA-CONN — provider relay picks the route and counts the usage
import { afterEach, describe, expect, it } from "vitest";
import { providerRoute, startProviderRelay, type ProviderRelay } from "../../src/models/provider-relay.js";

const relays: ProviderRelay[] = [];

afterEach(async () => {
  while (relays.length > 0) {
    const relay = relays.pop();
    if (relay) await relay.close();
  }
});

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

function fakeFetch(respond: (captured: Captured) => Response): { fetch: typeof fetch; captured: Captured[] } {
  const captured: Captured[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
      headers[key.toLowerCase()] = value;
    }
    const body = typeof init?.body === "string" ? init.body : Buffer.from(init?.body as Uint8Array).toString("utf8");
    const record: Captured = { url: String(input), method: init?.method ?? "GET", headers, body };
    captured.push(record);
    return respond(record);
  }) as unknown as typeof fetch;
  return { fetch: impl, captured };
}

async function openRelay(provider: string, fetchImpl: typeof fetch): Promise<ProviderRelay> {
  const route = providerRoute(provider);
  const relay = await startProviderRelay({
    provider,
    apiKey: "test-key-not-real",
    upstreamBaseUrl: route.upstreamBaseUrl,
    basePath: route.basePath,
    fetchImpl,
  });
  relays.push(relay);
  return relay;
}

describe("provider relay", () => {
  it("forwards an OpenAI-shaped completion to the allowlisted upstream with the vault key", async () => {
    const { fetch, captured } = fakeFetch(
      () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const relay = await openRelay("deepseek", fetch);
    const response = await globalThis.fetch(`${relay.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer child-supplied" },
      body: JSON.stringify({ model: "deepseek-flash", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ choices: [{ message: { content: "ok" } }] });
    expect(captured).toHaveLength(1);
    expect(captured[0]?.url).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(captured[0]?.method).toBe("POST");
    // The child's credential is replaced by the host-held key, never forwarded verbatim.
    expect(captured[0]?.headers.authorization).toBe("Bearer test-key-not-real");
    expect(captured[0]?.body).toContain("deepseek-flash");
  });

  it("uses the anthropic header shape and version for the anthropic provider", async () => {
    const { fetch, captured } = fakeFetch(() => new Response("{}", { status: 200 }));
    const relay = await openRelay("anthropic", fetch);
    const response = await globalThis.fetch(`${relay.baseUrl}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-sonnet-4-5", messages: [] }),
    });
    expect(response.status).toBe(200);
    expect(captured[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(captured[0]?.headers["x-api-key"]).toBe("test-key-not-real");
    expect(captured[0]?.headers["anthropic-version"]).toBe("2023-06-01");
  });

  it("refuses paths outside its base path and non-allowlisted endpoints", async () => {
    const { fetch, captured } = fakeFetch(() => new Response("{}", { status: 200 }));
    const relay = await openRelay("deepseek", fetch);
    const outside = await globalThis.fetch(`http://127.0.0.1:${new URL(relay.baseUrl).port}/admin`, { method: "GET" });
    expect(outside.status).toBe(404);
    const notAllowed = await globalThis.fetch(`${relay.baseUrl}/files/secret`, {
      method: "POST",
      body: "{}",
      headers: { "content-type": "application/json" },
    });
    expect(notAllowed.status).toBe(403);
    expect(captured).toHaveLength(0);
  });

  it("refuses absolute-form URLs so it cannot be used as an open proxy", async () => {
    const { fetch, captured } = fakeFetch(() => new Response("{}", { status: 200 }));
    const relay = await openRelay("deepseek", fetch);
    const port = new URL(relay.baseUrl).port;
    const response = await globalThis.fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ absolute: true }),
      headers: { "content-type": "application/json" },
    });
    // Origin-form is allowed; a path carrying an embedded absolute URL is refused before any
    // upstream call (400 from the origin-form guard, 403 would be the endpoint allowlist).
    expect(response.status).toBe(200);
    const absolute = await globalThis.fetch(`http://127.0.0.1:${port}/v1/https://evil.example/v1/chat/completions`, {
      method: "POST",
      body: "{}",
      headers: { "content-type": "application/json" },
    });
    expect(absolute.status).toBe(400);
    expect(captured).toHaveLength(1);
  });

  it("propagates upstream errors and streams the body through", async () => {
    const { fetch } = fakeFetch(
      () => new Response(JSON.stringify({ error: { message: "bad key" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );
    const relay = await openRelay("deepseek", fetch);
    const response = await globalThis.fetch(`${relay.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(401);
    expect(await response.text()).toContain("bad key");
  });

  it("exposes the provider route the runtime must select (deepseek uses the opencode catalog id)", () => {
    expect(providerRoute("deepseek")).toEqual({
      upstreamBaseUrl: "https://api.deepseek.com/v1",
      basePath: "/v1",
      model: "deepseek-flash",
    });
    expect(providerRoute("anthropic").model).toBe("claude-sonnet-5-6");
    expect(providerRoute("unknown-provider").model).toBe("gpt-6-sol");
  });

  it("injects per-attempt DeepSeek model, thinking, and reasoning_effort on forwarded chat requests", async () => {
    const { fetch, captured } = fakeFetch(() => new Response('{"id":"ok"}', { status: 200 }));
    const relay = await startProviderRelay({
      provider: "deepseek",
      apiKey: "vk-secret",
      upstreamBaseUrl: "https://api.deepseek.com/v1",
      basePath: "/v1",
      attemptTokens: () => ["tok-complex"],
      attemptPolicy: (token) =>
        token === "tok-complex" ? { model: "deepseek-flash", reasoningEffort: "max" } : null,
      fetchImpl: fetch,
    });
    relays.push(relay);

    const res = await globalThis.fetch(`${relay.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer tok-complex",
      },
      body: JSON.stringify({
        model: "deepseek-flash",
        temperature: 0.7,
        messages: [{ role: "user", content: "implement auth" }],
      }),
    });

    expect(res.status).toBe(200);
    const forwarded = JSON.parse(captured[0]?.body ?? "{}") as Record<string, unknown>;
    expect(forwarded.model).toBe("deepseek-flash");
    expect(forwarded.thinking).toEqual({ type: "enabled" });
    expect(forwarded.reasoning_effort).toBe("max");
    expect(forwarded.temperature).toBeUndefined();
  });

  it("forwards x-session-affinity and injects prompt_cache_key on OpenAI-family bodies", async () => {
    const { fetch, captured } = fakeFetch(() => new Response('{"id":"ok"}', { status: 200 }));
    const relay = await startProviderRelay({
      provider: "openai",
      apiKey: "vk-openai",
      upstreamBaseUrl: "https://api.openai.com/v1",
      basePath: "/v1",
      attemptTokens: () => ["tok-wave"],
      attemptPolicy: (token) =>
        token === "tok-wave" ? { projectId: "proj-42", waveId: "w-7" } : null,
      fetchImpl: fetch,
    });
    relays.push(relay);

    const res = await globalThis.fetch(`${relay.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer tok-wave",
        "x-session-affinity": "proj-42:wave:w-7",
      },
      body: JSON.stringify({
        model: "gpt-4o",
        messages: [{ role: "user", content: "hello wave" }],
      }),
    });

    expect(res.status).toBe(200);
    expect(captured[0]?.headers["x-session-affinity"]).toBe("proj-42:wave:w-7");
    const forwarded = JSON.parse(captured[0]?.body ?? "{}") as Record<string, unknown>;
    expect(forwarded.prompt_cache_key).toBe("proj-42:wave:w-7");
  });
});
