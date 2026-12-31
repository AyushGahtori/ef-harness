/**
 * The one place that decides which AI connection writes code (launch blocker B5). The check before a build and every
 * coding attempt use the same answer, so a build never starts that cannot code.
 */
import { ApiKeyGlobalDbConnections, type ApiKeyProviderId } from "@ef-harness/providers";
import { readNewestEnabledProviderKey } from "../connections/usage-and-keys.js";
import { readConnectionRouting, resolveEffectiveRouteForRole } from "../connections/routing-settings.js";
import { extractTools, chatEventStream, parseToolReply, toolInstructions } from "../models/host-tool-protocol.js";
import { extractMessagesFromBody } from "../models/provider-relay.js";
import { parseOpenCodeHostModel } from "../models/task-model-policy.js";
import { readRoleModels } from "../models/role-model-settings.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import type { BuildCoordinator } from "./build-coordinator.js";
import { readBuildCrew } from "./build-crew.js";
import { ollamaContextTokens, ollamaTooSmall } from "./ollama-context.js";

export type LocalServerId = "ollama" | "lmstudio";

export const LOCAL_SERVER_URLS: Readonly<Record<LocalServerId, string>> = {
  ollama: "http://127.0.0.1:11434/v1",
  lmstudio: "http://127.0.0.1:1234/v1",
};

/** The app's own current model, when nothing was picked: the plugin starts the session without naming one. */
export const APP_CURRENT_MODEL = "opencode:app/current";

export type CodingConnection =
  | { readonly kind: "key"; readonly provider: string; readonly apiKey: string; readonly model?: string; readonly upstream?: string }
  | { readonly kind: "app"; readonly model: string }
  | { readonly kind: "local"; readonly server: LocalServerId; readonly baseUrl: string; readonly model: string; readonly contextTokens?: number }
  | { readonly kind: "subscription"; readonly id: string; readonly model: string }
  /** `refused` marks a model that is there but cannot do the work, so its reason is the one to show. */
  | { readonly kind: "none"; readonly reason: string; readonly refused?: boolean };

const NOTHING =
  "No AI connection can write code. Open Connections and add an API key, choose a signed-in subscription or a local model, or start Ollama or LM Studio.";

const serverName = (server: LocalServerId): string => (server === "ollama" ? "Ollama" : "LM Studio");

/** How a connection is named to the person. */
export function connectionName(target: CodingConnection): string {
  if (target.kind === "key") return `your ${target.provider} connection`;
  if (target.kind === "local") return serverName(target.server);
  if (target.kind === "subscription") return `your ${target.id} subscription`;
  return "the app's model";
}

/** The models a local server has, or null when it does not answer. */
export async function localModels(self: BuildCoordinator, server: LocalServerId): Promise<readonly string[] | null> {
  const base = self.opts.localModelUrls?.[server] ?? LOCAL_SERVER_URLS[server];
  try {
    const response = await fetch(`${base}/models`, { signal: AbortSignal.timeout(1_500) });
    if (!response.ok) return null;
    const body = (await response.json()) as { data?: readonly { id?: unknown }[] };
    return (body.data ?? []).map((row) => row.id).filter((id): id is string => typeof id === "string");
  } catch {
    return null;
  }
}

async function localConnection(self: BuildCoordinator, server: LocalServerId, wanted?: string): Promise<CodingConnection> {
  const listed = await localModels(self, server);
  if (listed === null) return { kind: "none", reason: `${serverName(server)} is not running. Start it, then try again.` };
  // A server that also holds an embedding model must not be asked to write code with it.
  const model = wanted && wanted !== "default" ? wanted : listed.find((id) => !/embed/i.test(id));
  if (!model) return { kind: "none", reason: `${serverName(server)} has no model loaded. Load one, then try again.` };
  const baseUrl = self.opts.localModelUrls?.[server] ?? LOCAL_SERVER_URLS[server];
  const tokens = server === "ollama" ? await ollamaContextTokens(baseUrl, model) : null;
  const tooSmall = ollamaTooSmall(model, tokens);
  if (tooSmall !== null) return { kind: "none", reason: tooSmall, refused: true };
  return { kind: "local", server, baseUrl, model, ...(tokens === null ? {} : { contextTokens: tokens }) };
}

async function savedKey(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  provider: ApiKeyProviderId,
): Promise<{ readonly provider: string; readonly apiKey: string } | null> {
  const broker = self.opts.getBroker();
  if (!broker) return null;
  try {
    return await readNewestEnabledProviderKey({ broker, project: runtime.stateDb, profileDir: self.opts.profileDir }, provider);
  } catch {
    return null;
  }
}

/** A custom provider's key goes to its own address and nowhere else. */
export function customUpstream(self: BuildCoordinator, provider: string): { readonly upstream?: string } {
  const broker = self.opts.getBroker();
  if (provider !== "custom" || !broker) return {};
  const url = new ApiKeyGlobalDbConnections(self.opts.profileDir, broker)
    .list()
    .filter((row) => row.enabled && row.provider === "custom")
    .sort((left, right) => right.createdAt - left.createdAt)[0]?.customBaseUrl;
  return url ? { upstream: url } : {};
}

/**
 * In this order: the app model picked for this task; a local, subscription or key connection chosen for Workers (or
 * for everything) in Connections, as planning does; the newest saved key; an app model picked for any role; the app's
 * current model; a running local server.
 */
export async function resolveCodingConnection(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  picked?: string,
): Promise<CodingConnection> {
  const broker = self.opts.getBroker();
  const bridge = self.opts.hostBridge;
  const appReachable = bridge !== undefined && (bridge.hasHost?.("models") ?? true);
  if (appReachable && parseOpenCodeHostModel(picked)) return { kind: "app", model: picked as string };

  const route = broker ? resolveEffectiveRouteForRole(broker, "worker") : null;
  const wanted = route && route.model !== "default" && route.model.length > 0 ? route.model : undefined;
  if (route?.kind === "local") return localConnection(self, route.id === "lmstudio" ? "lmstudio" : "ollama", wanted);
  if (route?.kind === "cli" || route?.kind === "oauth") {
    const defaults = readConnectionRouting(broker).connectionDefaults[`${route.kind}:${route.id}`];
    return { kind: "subscription", id: route.id, model: wanted ?? (defaults?.model || "default") };
  }
  if (route?.kind === "api") {
    const key = await savedKey(self, runtime, route.id as ApiKeyProviderId);
    if (!key) return { kind: "none", reason: `The connection chosen for Workers (${route.id}) has no API key. Add one under System, Connections, or choose another.` };
    return { kind: "key", ...key, ...(wanted ? { model: wanted } : {}), ...customUpstream(self, key.provider) };
  }

  const key = await self.readVaultKeyInMemory(runtime);
  if (key) return { kind: "key", ...key, ...customUpstream(self, key.provider) };

  if (appReachable) {
    const roles = broker ? Object.values(readRoleModels(broker)) : [];
    const levels = Object.values(readBuildCrew(broker).levels ?? {}).map((level) => level?.model);
    const named = [...levels, ...roles].find((model) => parseOpenCodeHostModel(model) !== null);
    return { kind: "app", model: named ?? APP_CURRENT_MODEL };
  }
  let refused: CodingConnection | null = null;
  for (const server of ["ollama", "lmstudio"] as const) {
    const found = await localConnection(self, server);
    if (found.kind === "local") return found;
    if (found.kind === "none" && found.refused) refused = found;
  }
  return refused ?? { kind: "none", reason: NOTHING };
}

export interface TextAnswer {
  readonly text: string;
  /** Counts the cached tokens. */
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number;
}

export interface TextAsk {
  readonly stageGuide: string;
  readonly history: readonly { readonly role: "user" | "assistant"; readonly text: string }[];
  readonly last: { readonly role: "user" | "assistant"; readonly text: string };
  readonly signal?: AbortSignal;
}

/**
 * A stand-in for a provider's chat endpoint, for a model that only answers in text (an app or subscription model).
 * The tools are described to it and its JSON reply becomes ordinary tool calls.
 */
export function textModelFetch(
  model: string,
  ask: (request: TextAsk) => Promise<TextAnswer>,
  onError: (error: unknown) => void,
): typeof fetch {
  return async (_url, init) => {
    const raw = Buffer.from(typeof init?.body === "string" ? init.body : "", "utf8");
    const { systemText, history } = extractMessagesFromBody(raw);
    const tools = extractTools(raw);
    const guide = systemText || "Write the code this task asks for.";
    const encoder = new TextEncoder();
    let keepAlive: ReturnType<typeof setInterval> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        // The answer comes in one piece and may take longer than the worker waits for a silent stream.
        controller.enqueue(encoder.encode(": waiting\n\n"));
        keepAlive = setInterval(() => controller.enqueue(encoder.encode(": waiting\n\n")), 10_000);
        try {
          const answer = await ask({
            stageGuide: tools.length > 0 ? `${guide}\n\n${toolInstructions(tools)}` : guide,
            history: history.slice(0, -1),
            last: history.at(-1) ?? { role: "user", text: "" },
            ...(init?.signal ? { signal: init.signal } : {}),
          });
          let index = 0;
          const reply = parseToolReply(answer.text, () => `text_${Date.now().toString(36)}_${String((index += 1))}`);
          controller.enqueue(encoder.encode(chatEventStream(model, reply, answer)));
          controller.close();
        } catch (error) {
          onError(error);
          controller.error(error);
        } finally {
          clearInterval(keepAlive);
        }
      },
      cancel() {
        clearInterval(keepAlive);
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
}
