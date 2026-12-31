import crypto from "node:crypto";
import { ANTIGRAVITY_NEEDS_PLANNER } from "./cli-antigravity-policy.js";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import type { AddressInfo } from "node:net";
import { WindowsDpapiSecretsVault } from "@ef-harness/governor";
import { geminiCli } from "@ef-harness/runtime-adapters";
import {
  CLI_COMMAND_CATALOG,
  SUBSCRIPTION_CLI_IDS,
  buildRefreshedEnvPath,
  launchVisibleTerminalCommand,
  probeSubscriptionCli,
  type CliProbeSnapshot,
  type ReasoningEffortLevel,
  type SubscriptionCliId,
  SUBSCRIPTION_DEFAULT_MODELS,
} from "./cli-command-catalog.js";
import { offeredModels, PROVIDER_DEFAULTS } from "../models/model-catalog.js";
import { ProbeCache, type CliCard } from "./quick-catalog.js";
import { sharedCliOutputLog } from "./cli-output-log.js";
import { CliTurnError, runCliTurn } from "./cli-structured-turn.js";
import {
  DEFAULT_COPILOT_MODELS,
  NativeOAuthTurnError,
  probeGitHubCopilotModels,
  runGitHubCopilotTurn,
  runLocalRuntimeTurn,
  runOpenAiSiwcTurn,
} from "./native-oauth-turn.js";
import {
  isSubscriptionCliId,
  readConnectionRouting,
  writeConnectionRouting,
  type ConnectionDefaultSettings,
  type RouteTarget,
} from "./routing-settings.js";
import {
  listConnections,
  saveConnectionKey,
  type ConnectionKeyContext,
} from "./usage-and-keys.js";

/**
 * Full backend RPC implementation for `EF Center -> Connections`:
 * - Unified catalog (saved vault keys/OAuth, live refreshed CLI probes, Ollama/LM Studio local models, role routing, CLI terminal logs)
 * - Direct browser OAuth PKCE flows (OpenRouter PKCE, OpenAI Sign in with ChatGPT PKCE, GitHub Copilot Device Flow)
 * - Guided CLI installer & visible login terminal launcher + 1-line headless JSON smoke test
 * - Per-subscription Model + Thinking/Reasoning Effort routing synced live to global.db
 */

export interface ApiProviderSpec {
  readonly id: string;
  readonly displayName: string;
  readonly billingKind: "api_key" | "plan_allowance" | "local";
  readonly billingLabel: string;
  readonly keyPrefixHint: string;
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly supportedEfforts: readonly ReasoningEffortLevel[];
  readonly consoleUrl: string;
}

export const API_PROVIDER_CATALOG: readonly ApiProviderSpec[] = [
  {
    id: "deepseek",
    displayName: "DeepSeek API",
    billingKind: "api_key",
    billingLabel: "Pay per Token (Off-peak 50% off)",
    keyPrefixHint: "sk-...",
    defaultModel: PROVIDER_DEFAULTS.deepseek.strong,
    models: offeredModels("deepseek"),
    supportedEfforts: ["off", "low", "high", "max"],
    consoleUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    id: "openai",
    displayName: "OpenAI API / ChatGPT Plan",
    billingKind: "api_key",
    billingLabel: "API Key or ChatGPT Plus/Pro Plan",
    keyPrefixHint: "sk-proj-...",
    defaultModel: PROVIDER_DEFAULTS.openai.strong,
    models: offeredModels("openai"),
    supportedEfforts: ["off", "low", "medium", "high", "max"],
    consoleUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "anthropic",
    displayName: "Anthropic Claude API",
    billingKind: "api_key",
    billingLabel: "Pay per Token (Claude Console)",
    keyPrefixHint: "sk-ant-...",
    defaultModel: PROVIDER_DEFAULTS.anthropic.strong,
    models: offeredModels("anthropic"),
    supportedEfforts: ["off", "low", "medium", "high", "max"],
    consoleUrl: "https://console.anthropic.com/settings/keys",
  },
  {
    id: "gemini",
    displayName: "Google Gemini API",
    billingKind: "api_key",
    billingLabel: "Pay per Token (AI Studio / Vertex)",
    keyPrefixHint: "AIza...",
    defaultModel: PROVIDER_DEFAULTS.gemini.strong,
    models: offeredModels("gemini"),
    supportedEfforts: ["off", "low", "medium", "high"],
    consoleUrl: "https://aistudio.google.com/apikey",
  },
  {
    id: "openrouter",
    displayName: "OpenRouter",
    billingKind: "api_key",
    billingLabel: "Pay per Token (OpenRouter Credits)",
    keyPrefixHint: "sk-or-v1-...",
    defaultModel: PROVIDER_DEFAULTS.openrouter.strong,
    models: offeredModels("openrouter"),
    supportedEfforts: ["off", "low", "medium", "high", "max"],
    consoleUrl: "https://openrouter.ai/keys",
  },
  {
    id: "copilot",
    displayName: "GitHub Copilot",
    billingKind: "plan_allowance",
    billingLabel: "GitHub Copilot Plan Allowance",
    keyPrefixHint: "GitHub Device OAuth",
    defaultModel: "claude-sonnet-5.6",
    models: DEFAULT_COPILOT_MODELS,
    supportedEfforts: ["off", "low", "medium", "high", "max"],
    consoleUrl: "https://github.com/settings/copilot",
  },
  {
    id: "custom",
    displayName: "Another service (OpenAI-compatible)",
    billingKind: "api_key",
    billingLabel: "Custom Endpoint / Gateway",
    keyPrefixHint: "any key",
    defaultModel: "custom-model",
    models: ["custom-model"],
    supportedEfforts: ["off", "low", "medium", "high"],
    consoleUrl: "",
  },
];

export interface LocalRuntimeSnapshot {
  readonly id: "ollama" | "lmstudio";
  readonly displayName: string;
  readonly baseUrl: string;
  readonly reachable: boolean;
  readonly models: readonly string[];
}

export interface OAuthFlowState {
  readonly flowId: string;
  readonly provider: "siwc" | "openrouter" | "copilot";
  readonly status: "pending" | "completed" | "failed" | "cancelled";
  readonly authUrl: string;
  readonly userCode?: string;
  readonly message: string;
  readonly startedAt: number;
  readonly completedAt: number | null;
}

interface ActiveOAuthHandle {
  state: OAuthFlowState;
  cancel: () => void;
}

const activeOAuthFlows = new Map<string, ActiveOAuthHandle>();

function openSystemBrowser(url: string): boolean {
  try {
    // Only ever open http/https URLs.
    if (!/^https?:\/\//i.test(url)) return false;
    if (process.platform === "win32") {
      // Pass URL directly to Windows ShellExecute via rundll32 so `&` query parameters in
      // OAuth URLs are never truncated or interpreted by cmd.exe.
      const child = spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.unref();
      return true;
    }
    const cmd = process.platform === "darwin" ? "open" : "xdg-open";
    const child = spawn(cmd, [url], { detached: true, stdio: "ignore" });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function base64Url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function createPkcePair(): { readonly verifier: string; readonly challenge: string } {
  const verifier = base64Url(crypto.randomBytes(32));
  const challenge = base64Url(crypto.createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

/** Where the owner's "yes, use it" for Antigravity CLI is stored, in the shape the Gemini one has. */
export const ANTIGRAVITY_SETTINGS_KEY = "ef_antigravity_cli_opt_in";
const ANTIGRAVITY_NOTICE_VERSION = 1;

/** True when the owner turned this CLI on, or it needs no turning on. */
export function isCliOptedIn(ctx: Pick<ConnectionKeyContext, "broker">, id: SubscriptionCliId): boolean {
  if (!CLI_COMMAND_CATALOG[id].requiresOptIn) return true;
  const key = id === "gemini" ? geminiCli.SETTINGS_KEY : ANTIGRAVITY_SETTINGS_KEY;
  try {
    const row = ctx.broker.writer.get("SELECT value FROM settings WHERE key = ?", [key]) as
      | { value?: unknown }
      | undefined;
    if (typeof row?.value !== "string") return false;
    const parsed = JSON.parse(row.value) as { enabled?: unknown; optedIn?: unknown };
    return parsed.enabled === true && parsed.optedIn === true;
  } catch {
    return false;
  }
}

export async function probeLocalRuntimes(): Promise<readonly LocalRuntimeSnapshot[]> {
  const probeEndpoint = async (
    id: "ollama" | "lmstudio",
    displayName: string,
    baseUrl: string,
    modelsPath: string,
    extract: (data: unknown) => string[],
  ): Promise<LocalRuntimeSnapshot> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1_200);
    try {
      const res = await fetch(`${baseUrl}${modelsPath}`, { signal: ctrl.signal });
      if (!res.ok) return { id, displayName, baseUrl, reachable: false, models: [] };
      const json: unknown = await res.json();
      return { id, displayName, baseUrl, reachable: true, models: extract(json) };
    } catch {
      return { id, displayName, baseUrl, reachable: false, models: [] };
    } finally {
      clearTimeout(timer);
    }
  };

  return Promise.all([
    probeEndpoint("ollama", "Ollama (Local)", "http://127.0.0.1:11434", "/api/tags", (data) => {
      const models = (data as { models?: Array<{ name?: unknown }> } | null)?.models;
      return Array.isArray(models)
        ? models.map((m) => (typeof m?.name === "string" ? m.name : "")).filter((n) => n.length > 0)
        : [];
    }),
    probeEndpoint("lmstudio", "LM Studio (Local)", "http://127.0.0.1:1234", "/v1/models", (data) => {
      const list = (data as { data?: Array<{ id?: unknown }> } | null)?.data;
      return Array.isArray(list)
        ? list.map((m) => (typeof m?.id === "string" ? m.id : "")).filter((n) => n.length > 0)
        : [];
    }),
  ]);
}

export async function probeAllSubscriptionClis(
  ctx: ConnectionKeyContext,
  targetIds: readonly SubscriptionCliId[] = SUBSCRIPTION_CLI_IDS,
): Promise<readonly CliProbeSnapshot[]> {
  const refreshedPath = await buildRefreshedEnvPath();
  const saved = listConnections(ctx);
  const hasProvider = (providers: readonly string[]): boolean =>
    saved.some((c) => c.enabled && providers.includes(c.provider));

  return Promise.all(
    targetIds.map((id) => {
      const providerMatches =
        id === "codex"
          ? ["openai", "codex", "siwc"]
          : id === "copilot"
            ? ["copilot", "github"]
            : id === "claude-code"
              ? ["anthropic"]
              : id === "opencode"
                ? ["deepseek", "openai", "anthropic", "openrouter", "gemini"]
                : [id];
      return probeSubscriptionCli(id, {
        optedIn: isCliOptedIn(ctx, id),
        brokerHasAuth: hasProvider(providerMatches),
        refreshedPath,
      });
    }),
  );
}

const probeCaches = new Map<string, ProbeCache<readonly LocalRuntimeSnapshot[], readonly string[]>>();

function checkingCard(id: SubscriptionCliId): CliCard {
  const spec = CLI_COMMAND_CATALOG[id];
  return {
    id,
    displayName: spec.displayName,
    provider: spec.provider,
    billingKind: spec.billingKind,
    billingLabel: spec.billingLabel,
    authMode: spec.authMode,
    requiresOptIn: spec.requiresOptIn,
    optedIn: true,
    policyNotice: spec.policyNotice ?? null,
    installed: false,
    resolvedBinary: null,
    version: null,
    signedIn: false,
    authDetail: "Checking this computer…",
    status: "checking",
    defaultModel: spec.defaultModel,
    models: spec.models,
    supportedEfforts: spec.supportedEfforts,
    defaultMaxConcurrency: spec.defaultMaxConcurrency,
    install: spec.install,
    loginCommandText: [spec.loginCommand.bin, ...spec.loginCommand.args].join(" "),
    loginNote: spec.loginCommand.note,
    probedAt: 0,
  };
}

/** With `quick`, saved keys and routing come back at once and tool checks carry on behind the answer. */
export async function getConnectionsCatalogRpc(
  ctx: ConnectionKeyContext,
  params: Record<string, unknown> = {},
  onProbeSettled: (() => void) | null = null,
): Promise<Record<string, unknown>> {
  const saved = listConnections(ctx);
  const copilotConnected = saved.some((c) => c.enabled && c.provider === "copilot");
  const copilotModels = () => (copilotConnected ? probeGitHubCopilotModels(ctx) : Promise.resolve(DEFAULT_COPILOT_MODELS));
  let clis: readonly CliCard[];
  let localModels: readonly LocalRuntimeSnapshot[];
  let liveCopilotModels: readonly string[];
  let checking: readonly string[] = [];
  if (params.quick === true) {
    let cache = probeCaches.get(ctx.profileDir);
    if (!cache) probeCaches.set(ctx.profileDir, (cache = new ProbeCache()));
    cache.onSettled = onProbeSettled;
    const read = cache.read(
      {
        ids: SUBSCRIPTION_CLI_IDS,
        placeholder: checkingCard,
        cli: async (id) => (await probeAllSubscriptionClis(ctx, [id]))[0]!,
        local: probeLocalRuntimes,
        models: copilotModels,
      },
      params.refresh === true,
    );
    clis = read.clis;
    localModels = read.local ?? [];
    liveCopilotModels = read.models ?? DEFAULT_COPILOT_MODELS;
    checking = read.checking;
  } else {
    [clis, localModels, liveCopilotModels] = await Promise.all([probeAllSubscriptionClis(ctx), probeLocalRuntimes(), copilotModels()]);
  }
  const apiProviders = API_PROVIDER_CATALOG.map((spec) =>
    spec.id === "copilot" && liveCopilotModels.length > 0
      ? { ...spec, models: liveCopilotModels, defaultModel: liveCopilotModels.includes(spec.defaultModel) ? spec.defaultModel : liveCopilotModels[0]! }
      : spec,
  );
  const routing = readConnectionRouting(ctx.broker);
  const oauthFlows = [...activeOAuthFlows.values()].map((h) => h.state);
  const cliLogs = sharedCliOutputLog.list(40);
  return {
    saved,
    clis,
    localModels,
    apiProviders,
    routing,
    oauthFlows,
    cliLogs,
    geminiOptIn: isCliOptedIn(ctx, "gemini"),
    antigravityOptIn: isCliOptedIn(ctx, "antigravity"),
    platform: process.platform,
    checking,
  };
}

export async function runTargetSmokeTestRpc(
  ctx: ConnectionKeyContext,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const kind = typeof params.kind === "string" ? params.kind.trim() : "";
  const id = typeof params.id === "string" ? params.id.trim() : "";
  const model = typeof params.model === "string" ? params.model.trim() : "";
  const effortRaw = typeof params.effort === "string" ? params.effort.trim() : "low";
  const effort: ReasoningEffortLevel =
    effortRaw === "off" || effortRaw === "low" || effortRaw === "medium" || effortRaw === "high" || effortRaw === "max"
      ? effortRaw
      : "low";

  const smokeInput = {
    model: model || (SUBSCRIPTION_DEFAULT_MODELS[id] ?? "default"),
    effort,
    messages: [
      {
        role: "user" as const,
        content: 'Reply with ONLY valid JSON: {"status":"ok","harness":"ef"}',
      },
    ],
    expectJson: true,
  };

  try {
    const res =
      kind === "local"
        ? await runLocalRuntimeTurn(id === "lmstudio" ? "lmstudio" : "ollama", smokeInput)
        : kind === "oauth" && id === "copilot"
          ? await runGitHubCopilotTurn(ctx, smokeInput)
          : kind === "oauth" && id === "openai"
            ? await runOpenAiSiwcTurn(ctx, smokeInput)
            : null;
    if (!res) {
      return { ok: false, message: `Unsupported test target: ${kind}:${id}` };
    }
    return {
      ok: true,
      elapsedMs: res.elapsedMs,
      model: res.model,
      text: res.text.slice(0, 240),
      parsedJson: res.parsedJson ?? null,
    };
  } catch (error) {
    if (error instanceof NativeOAuthTurnError) {
      return { ok: false, code: error.code, message: error.message, hint: error.hint };
    }
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
      hint: "Check your connection settings and retry.",
    };
  }
}

export function toggleConnectionRpc(
  ctx: ConnectionKeyContext,
  params: Record<string, unknown>,
): { readonly ok: boolean; readonly id: string; readonly enabled: boolean } {
  const id = typeof params.id === "string" ? params.id.trim() : "";
  const enabled = params.enabled === true;
  if (!id) throw new Error("connection id is required");
  ctx.broker.writer.run("UPDATE connections SET enabled = ? WHERE id = ?", [enabled ? 1 : 0, id]);
  return { ok: true, id, enabled };
}

export function removeConnectionRpc(
  ctx: ConnectionKeyContext,
  params: Record<string, unknown>,
): { readonly ok: boolean; readonly id: string } {
  const id = typeof params.id === "string" ? params.id.trim() : "";
  if (!id) throw new Error("connection id is required");
  ctx.broker.writer.run("DELETE FROM connection_profiles WHERE connection_id = ?", [id]);
  ctx.broker.writer.run("DELETE FROM connections WHERE id = ?", [id]);
  return { ok: true, id };
}

export function setGeminiOptInRpc(
  ctx: ConnectionKeyContext,
  params: Record<string, unknown>,
): { readonly ok: true; readonly optedIn: boolean } {
  const optedIn = params.enabled === true || params.optedIn === true;
  // `cliId: "antigravity"` turns that one on; with no cliId this is the Gemini toggle it has always been.
  const antigravity = params.cliId === "antigravity";
  const payload = JSON.stringify({
    enabled: optedIn,
    optedIn,
    optedInAt: optedIn ? new Date().toISOString() : null,
    noticeVersion: antigravity ? ANTIGRAVITY_NOTICE_VERSION : geminiCli.NOTICE_VERSION,
  });
  ctx.broker.writer.run(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [antigravity ? ANTIGRAVITY_SETTINGS_KEY : geminiCli.SETTINGS_KEY, payload],
  );
  return { ok: true, optedIn };
}

export function setConnectionRoutingRpc(
  ctx: ConnectionKeyContext,
  params: Record<string, unknown>,
): ReturnType<typeof writeConnectionRouting> {
  const isAntigravity = (route: RouteTarget | null | undefined): boolean => route?.kind === "cli" && route.id === "antigravity";
  const roles = (params.roleRoutes && typeof params.roleRoutes === "object" ? params.roleRoutes : {}) as Record<string, RouteTarget | null>;
  if (
    isAntigravity(params.activeBackend as RouteTarget | null | undefined) ||
    Object.entries(roles).some(([role, route]) => role !== "worker" && isAntigravity(route))
  ) {
    throw new Error(ANTIGRAVITY_NEEDS_PLANNER);
  }
  const next = writeConnectionRouting(ctx.broker, {
    ...(params.activeBackend !== undefined
      ? { activeBackend: params.activeBackend as RouteTarget | null }
      : {}),
    ...(params.roleRoutes && typeof params.roleRoutes === "object"
      ? { roleRoutes: params.roleRoutes as Record<string, RouteTarget | null> }
      : {}),
    ...(params.connectionDefaults && typeof params.connectionDefaults === "object"
      ? { connectionDefaults: params.connectionDefaults as Record<string, ConnectionDefaultSettings> }
      : {}),
    ...(typeof params.allowPaidFallback === "boolean"
      ? { allowPaidFallback: params.allowPaidFallback }
      : {}),
  });
  return next;
}

export async function launchCliInstallRpc(
  params: Record<string, unknown>,
): Promise<{ readonly launched: boolean; readonly commandText: string; readonly error?: string }> {
  const cliId = typeof params.cliId === "string" ? params.cliId.trim() : "";
  if (!isSubscriptionCliId(cliId)) throw new Error(`Unknown CLI: ${cliId}`);
  const spec = CLI_COMMAND_CATALOG[cliId];
  const commandText =
    process.platform === "win32"
      ? spec.install.windows
      : process.platform === "darwin"
        ? spec.install.macos
        : spec.install.linux;
  return launchVisibleTerminalCommand({
    commandText,
    title: `Install ${spec.displayName}`,
  });
}

export async function launchCliLoginRpc(
  ctx: ConnectionKeyContext,
  params: Record<string, unknown>,
): Promise<{ readonly launched: boolean; readonly commandText: string; readonly error?: string }> {
  const cliId = typeof params.cliId === "string" ? params.cliId.trim() : "";
  if (!isSubscriptionCliId(cliId)) throw new Error(`Unknown CLI: ${cliId}`);
  const spec = CLI_COMMAND_CATALOG[cliId];
  if (!isCliOptedIn(ctx, cliId)) {
    throw new Error(`Acknowledge the ${spec.displayName} policy toggle before launching its login.`);
  }
  const commandText = [spec.loginCommand.bin, ...spec.loginCommand.args].join(" ");
  return launchVisibleTerminalCommand({
    commandText,
    title: `Sign in to ${spec.displayName}`,
  });
}

export async function runCliSmokeTestRpc(
  ctx: ConnectionKeyContext,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const cliId = typeof params.cliId === "string" ? params.cliId.trim() : "";
  if (!isSubscriptionCliId(cliId)) throw new Error(`Unknown CLI: ${cliId}`);
  const spec = CLI_COMMAND_CATALOG[cliId];
  if (!isCliOptedIn(ctx, cliId)) {
    throw new Error(`Enable ${spec.displayName} opt-in first.`);
  }
  const model = typeof params.model === "string" && params.model.trim().length > 0 ? params.model.trim() : spec.defaultModel;
  const effort = (typeof params.effort === "string" ? params.effort : "low") as ReasoningEffortLevel;

  if (cliId === "antigravity") {
    // No test message: it would be a model turn that is not a coding task.
    const probe = await probeSubscriptionCli(cliId, { optedIn: true });
    return probe.signedIn
      ? { ok: true, cliId, model, effort, elapsedMs: 0, text: "Installed and signed in. No test message is sent: Antigravity only takes whole coding tasks." }
      : { ok: false, cliId, failureClass: "auth_required", message: probe.authDetail, hint: probe.authDetail };
  }

  try {
    const res = await runCliTurn({
      cliId,
      mode: "structured",
      stage: "connection_test",
      role: "smokeTest",
      prompt: 'Reply ONLY with this exact JSON object and nothing else: {"ok":true,"status":"ready"}',
      model,
      effort,
      expectJson: true,
      timeoutMs: 45_000,
      stallTimeoutMs: 35_000,
    });
    return {
      ok: true,
      runId: res.runId,
      cliId,
      model: res.model,
      effort: res.effort,
      elapsedMs: res.elapsedMs,
      text: res.text,
      usage: res.usage,
    };
  } catch (error) {
    if (error instanceof CliTurnError) {
      return {
        ok: false,
        runId: error.runId,
        cliId,
        failureClass: error.failureClass,
        message: error.message,
        hint: error.hint,
        exitCode: error.exitCode,
      };
    }
    return {
      ok: false,
      cliId,
      failureClass: "nonzero_exit_crash",
      message: error instanceof Error ? error.message : String(error),
      hint: "Inspect the CLI Terminal Log for details.",
    };
  }
}

/**
 * Starts a direct browser OAuth flow (OpenRouter PKCE, OpenAI ChatGPT SIWC PKCE, or GitHub Copilot Device Flow).
 * Always binds loopback servers to `127.0.0.1:0` (ephemeral free port) with a 5-minute cancelable timer (L2)
 * and returns the copyable `authUrl` (and `userCode`) in case the system browser doesn't pop up (L1).
 */
export async function startBrowserOAuthRpc(
  ctx: ConnectionKeyContext,
  params: Record<string, unknown>,
): Promise<OAuthFlowState> {
  const providerRaw = typeof params.provider === "string" ? params.provider.trim().toLowerCase() : "";
  if (providerRaw !== "openrouter" && providerRaw !== "siwc" && providerRaw !== "copilot") {
    throw new Error(`Unsupported OAuth provider: ${providerRaw}`);
  }
  const projectId = typeof params.projectId === "string" && params.projectId.length > 0 ? params.projectId : "m1";
  const flowId = `oauth-${providerRaw}-${Date.now().toString(36)}`;

  // Cancel any prior pending flow for the same provider so ports never leak.
  for (const [existingId, handle] of activeOAuthFlows.entries()) {
    if (handle.state.provider === providerRaw && handle.state.status === "pending") {
      handle.cancel();
      activeOAuthFlows.delete(existingId);
    }
  }

  if (providerRaw === "copilot") {
    const clientId = process.env.EF_GITHUB_COPILOT_CLIENT_ID?.trim() || "Iv1.b507a08c87ecfe98";
    const res = await fetch("https://github.com/login/device/code", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: clientId, scope: "read:user" }),
    }).catch(() => null);

    if (!res || !res.ok) {
      const state: OAuthFlowState = {
        flowId,
        provider: "copilot",
        status: "failed",
        authUrl: "https://github.com/login/device",
        message: res
          ? "GitHub did not start the sign-in. You can still sign in with the Copilot command line tool (type copilot, then /login)."
          : "EF could not reach GitHub. Check your internet connection, then try again.",
        startedAt: Date.now(),
        completedAt: Date.now(),
      };
      activeOAuthFlows.set(flowId, { state, cancel: () => undefined });
      return state;
    }

    const body = (await res.json()) as {
      device_code?: string;
      user_code?: string;
      verification_uri?: string;
      interval?: number;
      expires_in?: number;
    };
    const authUrl = body.verification_uri || "https://github.com/login/device";
    const userCode = body.user_code || "";
    const deviceCode = body.device_code || "";
    // RFC 8628: always add a small safety buffer above GitHub's minimum interval, and back off by +5s
    // whenever GitHub responds with `slow_down` (fixed setInterval loops can get stuck on `slow_down` forever).
    let nextPollMs = Math.max(5_500, (body.interval ?? 5) * 1000 + 500);
    const expiresAt = Date.now() + Math.min(900_000, (body.expires_in ?? 900) * 1000);

    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    const handle: ActiveOAuthHandle = {
      state: {
        flowId,
        provider: "copilot",
        status: "pending",
        authUrl,
        userCode,
        message: `Enter code ${userCode} at ${authUrl} in your browser to link GitHub Copilot.`,
        startedAt: Date.now(),
        completedAt: null,
      },
      cancel: () => {
        cancelled = true;
        if (pollTimer !== null) clearTimeout(pollTimer);
        handle.state = { ...handle.state, status: "cancelled", message: "Sign-in cancelled.", completedAt: Date.now() };
      },
    };
    activeOAuthFlows.set(flowId, handle);
    openSystemBrowser(authUrl);

    const scheduleNextPoll = (): void => {
      if (cancelled) return;
      pollTimer = setTimeout(() => {
        if (cancelled) return;
        if (Date.now() > expiresAt) {
          handle.state = {
            ...handle.state,
            status: "failed",
            message: "Device code expired. Click Connect GitHub Copilot to try again.",
            completedAt: Date.now(),
          };
          return;
        }
        void (async () => {
          let tokenBody: {
            access_token?: string;
            error?: string;
            error_description?: string;
            interval?: number;
          };
          try {
            const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
              method: "POST",
              headers: { Accept: "application/json", "Content-Type": "application/json" },
              body: JSON.stringify({
                client_id: clientId,
                device_code: deviceCode,
                grant_type: "urn:ietf:params:oauth:grant-type:device_code",
              }),
            });
            tokenBody = (await tokenRes.json()) as typeof tokenBody;
          } catch {
            // Transient network error while polling; keep waiting until expiry.
            scheduleNextPoll();
            return;
          }

          if (tokenBody.access_token) {
            try {
              const nowMs = Date.now();
              const connId = `conn-copilot-${nowMs.toString(36)}`;
              const vaultRef = `oauth-${connId}`;

              // Fetch GitHub username for clear confirmation in the Connections UI
              let ghLogin = "";
              try {
                const userRes = await fetch("https://api.github.com/user", {
                  headers: {
                    Accept: "application/vnd.github+json",
                    Authorization: `Bearer ${tokenBody.access_token}`,
                    "User-Agent": "EF-Harness",
                  },
                });
                if (userRes.ok) {
                  const userJson = (await userRes.json()) as { login?: unknown };
                  if (typeof userJson.login === "string") ghLogin = userJson.login;
                }
              } catch {
                // Optional display label only
              }

              try {
                const vault = new WindowsDpapiSecretsVault({
                  global: ctx.broker,
                  state: ctx.project,
                  vaultDir: path.join(ctx.profileDir, "vault"),
                });
                await vault.storeSecret({
                  projectId,
                  envScope: "prod",
                  name: `OAUTH_${connId.replace(/[^A-Za-z0-9_]/g, "_")}`,
                  value: JSON.stringify({ accessToken: tokenBody.access_token, provider: "copilot", login: ghLogin }),
                  providerHint: "copilot",
                  secretId: vaultRef,
                });
              } catch {
                // Keep going if DPAPI store unavailable in test environments; vault_ref still recorded.
              }

              const label = ghLogin ? `GitHub Copilot (@${ghLogin})` : "GitHub Copilot (Device OAuth)";
              ctx.broker.writer.run("DELETE FROM connections WHERE provider = 'copilot' AND route = 'copilot_sdk'");
              ctx.broker.writer.run(
                "INSERT OR REPLACE INTO connections (id, provider, route, plan, vault_ref, currency, scale, enabled, created_at) VALUES (?, 'copilot', 'copilot_sdk', 'plan', ?, ?, 1000, 1, ?)",
                [connId, vaultRef, `allowance:${connId}`, nowMs],
              );
              ctx.broker.writer.run(
                "INSERT OR REPLACE INTO connection_profiles (connection_id, kind, profile_json, updated_at) VALUES (?, 'github_device_flow', ?, ?)",
                [connId, JSON.stringify({ label, accountLabel: ghLogin || label, billingKind: "plan_allowance" }), nowMs],
              );
              handle.state = {
                ...handle.state,
                status: "completed",
                message: `${label} connected via GitHub Device OAuth!`,
                completedAt: Date.now(),
              };
            } catch (saveErr) {
              handle.state = {
                ...handle.state,
                status: "failed",
                message: `GitHub authorized, but saving connection failed: ${saveErr instanceof Error ? saveErr.message : String(saveErr)}`,
                completedAt: Date.now(),
              };
            }
            return;
          }

          if (tokenBody.error === "slow_down") {
            const serverIntervalMs =
              typeof tokenBody.interval === "number" && tokenBody.interval > 0
                ? tokenBody.interval * 1000 + 500
                : nextPollMs + 5_000;
            nextPollMs = Math.max(nextPollMs + 5_000, serverIntervalMs);
            scheduleNextPoll();
            return;
          }

          if (tokenBody.error === "authorization_pending" || !tokenBody.error) {
            scheduleNextPoll();
            return;
          }

          handle.state = {
            ...handle.state,
            status: "failed",
            message: `GitHub sign-in stopped: ${tokenBody.error_description || tokenBody.error}`,
            completedAt: Date.now(),
          };
        })();
      }, nextPollMs);
    };
    scheduleNextPoll();

    return handle.state;
  }

  // Loopback PKCE server for OpenRouter or OpenAI SIWC (ChatGPT Plus/Pro)
  let currentPkce = createPkcePair();
  let currentState = base64Url(crypto.randomBytes(16));
  let currentNonce = base64Url(crypto.randomBytes(16));

  let hostIdRow = ctx.broker.writer.get("SELECT value FROM settings WHERE key = ?", ["siwc_ext_agent_host_id"]) as
    | { value?: unknown }
    | undefined;
  let extAgentHostId = "";
  if (typeof hostIdRow?.value === "string" && hostIdRow.value.length > 0) {
    try {
      const parsed: unknown = JSON.parse(hostIdRow.value);
      extAgentHostId = typeof parsed === "string" ? parsed : hostIdRow.value;
    } catch {
      extAgentHostId = hostIdRow.value;
    }
  }
  if (!extAgentHostId || !extAgentHostId.startsWith("urn:uuid:")) {
    extAgentHostId = `urn:uuid:${crypto.randomUUID()}`;
    ctx.broker.writer.run(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ["siwc_ext_agent_host_id", JSON.stringify(extAgentHostId)],
    );
  }

  let savedClientId = "";
  try {
    const clientRow = ctx.broker.writer.get("SELECT value FROM settings WHERE key = ?", ["siwc_issued_client_id"]) as
      | { value?: unknown }
      | undefined;
    if (typeof clientRow?.value === "string" && clientRow.value.length > 0) {
      const parsed: unknown = JSON.parse(clientRow.value);
      if (typeof parsed === "string" && parsed.trim().length > 0) savedClientId = parsed.trim();
    }
  } catch {
    savedClientId = "";
  }

  const server = http.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  const callbackPath = providerRaw === "siwc" ? "/auth/callback" : "/callback";
  const callbackUrl = `http://127.0.0.1:${String(addr.port)}${callbackPath}`;

  const buildSiwcAuthUrl = (clientIdToUse: string): string => {
    const siwcParams = new URLSearchParams({
      response_type: "code",
      client_id: clientIdToUse,
      redirect_uri: callbackUrl,
      scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
      resource: "https://api.openai.com/v1",
      code_challenge: currentPkce.challenge,
      code_challenge_method: "S256",
      state: currentState,
      nonce: currentNonce,
      ext_agent_host_id: extAgentHostId,
    });
    if (clientIdToUse === "dynamic_agent_client") {
      siwcParams.set("agent_name_hint", "EF Harness");
    }
    return `https://auth.openai.com/api/accounts/authorize?${siwcParams.toString()}`;
  };

  const authUrl =
    providerRaw === "openrouter"
      ? `https://openrouter.ai/auth?callback_url=${encodeURIComponent(callbackUrl)}&code_challenge=${encodeURIComponent(currentPkce.challenge)}&code_challenge_method=S256`
      : buildSiwcAuthUrl(savedClientId || "dynamic_agent_client");

  const closeTimer = setTimeout(() => {
    server.close();
    if (handle.state.status === "pending") {
      handle.state = {
        ...handle.state,
        status: "failed",
        message: "Browser sign-in timed out after 5 minutes. Click Connect to try again.",
        completedAt: Date.now(),
      };
    }
  }, 300_000);

  const handle: ActiveOAuthHandle = {
    state: {
      flowId,
      provider: providerRaw,
      status: "pending",
      authUrl,
      message:
        providerRaw === "openrouter"
          ? "Complete 'Continue with OpenRouter' in your browser (mints a user-controlled credit key)."
          : "Sign in to ChatGPT in your browser and approve 'Use your ChatGPT plan'.",
      startedAt: Date.now(),
      completedAt: null,
    },
    cancel: () => {
      clearTimeout(closeTimer);
      server.close();
      handle.state = { ...handle.state, status: "cancelled", message: "Sign-in cancelled.", completedAt: Date.now() };
    },
  };
  activeOAuthFlows.set(flowId, handle);

  let exchanging = false;
  let retriedAfterRegistration = false;

  const finishHtml = (res: http.ServerResponse, ok: boolean, title: string, detail: string): void => {
    const color = ok ? "#67e8f9" : "#fda4af";
    const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    res.writeHead(ok ? 200 : 400, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      `<html><body style='background:#0b101d;color:${color};font-family:system-ui;padding:32px;max-width:600px'><h2>${esc(title)}</h2><p style='color:#cbd5e1;line-height:1.5'>${esc(detail)}</p><p style='color:#64748b;font-size:13px'>You can close this tab and return to EF Center → Connections.</p></body></html>`,
    );
  };

  server.on("request", (req, res) => {
    const reqUrl = new URL(req.url ?? "/", callbackUrl);
    if (reqUrl.pathname !== callbackPath) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    if (exchanging) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<html><body style='background:#0b101d;color:#cbd5e1;font-family:system-ui;padding:32px'><h2>Completing sign-in…</h2></body></html>");
      return;
    }

    const code = reqUrl.searchParams.get("code");
    const errParam = reqUrl.searchParams.get("error");
    const returnedState = reqUrl.searchParams.get("state");

    if (providerRaw === "siwc" && returnedState && returnedState !== currentState) {
      clearTimeout(closeTimer);
      server.close();
      finishHtml(res, false, "State verification failed", "OAuth state mismatch. Please click Connect ChatGPT Plus / Pro again in EF Harness.");
      handle.state = {
        ...handle.state,
        status: "failed",
        message: "OAuth state mismatch. Please click Connect ChatGPT Plus / Pro again.",
        completedAt: Date.now(),
      };
      return;
    }

    if (errParam || !code) {
      clearTimeout(closeTimer);
      server.close();
      const msg = errParam ? `Provider declined sign-in: ${errParam}` : "Missing authorization code in callback.";
      finishHtml(res, false, "Sign-in did not finish", msg);
      handle.state = {
        ...handle.state,
        status: "failed",
        message: msg,
        completedAt: Date.now(),
      };
      return;
    }

    exchanging = true;

    void (async () => {
      try {
        if (providerRaw === "openrouter") {
          const exchange = await fetch("https://openrouter.ai/api/v1/auth/keys", {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ code, code_verifier: currentPkce.verifier, code_challenge_method: "S256" }),
          });
          const data = (await exchange.json()) as { key?: string; error?: string };
          if (!exchange.ok || !data.key) {
            throw new Error(data.error || `OpenRouter exchange failed (HTTP ${String(exchange.status)})`);
          }
          await saveConnectionKey(ctx, {
            projectId,
            provider: "openrouter",
            label: "OpenRouter (Browser OAuth)",
            rawKey: data.key,
          });
          clearTimeout(closeTimer);
          server.close();
          handle.state = {
            ...handle.state,
            status: "completed",
            message: "OpenRouter connected and key saved securely in OS vault!",
            completedAt: Date.now(),
          };
          finishHtml(res, true, "Connected to EF Harness!", "OpenRouter key saved securely in your OS vault.");
          return;
        }

        // OpenAI SIWC token exchange (per https://developers.openai.com/siwc/token-sharing-open-source/sign-in)
        const callbackClientId = reqUrl.searchParams.get("client_id")?.trim() || "";
        const issuedClientId = callbackClientId || savedClientId || "dynamic_agent_client";
        if (issuedClientId && issuedClientId !== "dynamic_agent_client") {
          savedClientId = issuedClientId;
          ctx.broker.writer.run(
            "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            ["siwc_issued_client_id", JSON.stringify(issuedClientId)],
          );
        }

        const formBody = new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: callbackUrl,
          client_id: issuedClientId,
          code_verifier: currentPkce.verifier,
          resource: "https://api.openai.com/v1",
        });
        const exchange = await fetch("https://auth.openai.com/api/accounts/oauth/token", {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
          },
          body: formBody.toString(),
        });
        const data = (await exchange.json().catch(() => ({}))) as {
          access_token?: string;
          refresh_token?: string;
          id_token?: string;
          expires_in?: number;
          scope?: string;
          error_description?: string;
          error?: string;
        };

        // Per OpenAI SIWC spec: if code exchange returns `invalid_grant` after dynamic registration,
        // discard that code and immediately redirect to a fresh authorization using the newly issued client_id.
        if (
          (!exchange.ok || !data.access_token) &&
          data.error === "invalid_grant" &&
          !retriedAfterRegistration &&
          issuedClientId &&
          issuedClientId !== "dynamic_agent_client"
        ) {
          retriedAfterRegistration = true;
          currentPkce = createPkcePair();
          currentState = base64Url(crypto.randomBytes(16));
          currentNonce = base64Url(crypto.randomBytes(16));
          const retryUrl = buildSiwcAuthUrl(issuedClientId);
          handle.state = {
            ...handle.state,
            authUrl: retryUrl,
            message: "Client registered with OpenAI — completing fresh ChatGPT authorization in browser…",
          };
          exchanging = false;
          res.writeHead(302, { Location: retryUrl });
          res.end();
          return;
        }

        if (!exchange.ok || !data.access_token) {
          throw new Error(
            data.error_description ||
              data.error ||
              `OpenAI token exchange failed (HTTP ${String(exchange.status)})`,
          );
        }

        // Extract optional email from ID token payload for display label
        let accountEmail = "";
        if (typeof data.id_token === "string" && data.id_token.split(".").length >= 2) {
          try {
            const payloadB64 = data.id_token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
            const payloadJson = JSON.parse(Buffer.from(payloadB64, "base64").toString("utf8")) as {
              email?: unknown;
            };
            if (typeof payloadJson.email === "string") accountEmail = payloadJson.email;
          } catch {
            // Optional display metadata only
          }
        }

        const grantedScope = String(data.scope ?? "");
        const hasPlanScope = grantedScope.includes("chatgpt.tokens.use.direct");
        const nowMs = Date.now();
        const connId = `conn-siwc-${nowMs.toString(36)}`;
        const vaultRef = `oauth-${connId}`;
        const expiresAt = typeof data.expires_in === "number" ? nowMs + data.expires_in * 1000 : null;

        try {
          const vault = new WindowsDpapiSecretsVault({
            global: ctx.broker,
            state: ctx.project,
            vaultDir: path.join(ctx.profileDir, "vault"),
          });
          await vault.storeSecret({
            projectId,
            envScope: "prod",
            name: `OAUTH_${connId.replace(/[^A-Za-z0-9_]/g, "_")}`,
            value: JSON.stringify({
              accessToken: data.access_token,
              refreshToken: data.refresh_token ?? null,
              idToken: data.id_token ?? null,
              clientId: issuedClientId,
              extAgentHostId,
              expiresAt,
              scope: grantedScope,
            }),
            providerHint: "openai",
            secretId: vaultRef,
          });
        } catch {
          // Non-fatal fallback if DPAPI unavailable in test sandbox
        }

        const label = hasPlanScope
          ? accountEmail
            ? `ChatGPT Plus / Pro (${accountEmail})`
            : "ChatGPT Plus / Pro Plan"
          : "ChatGPT (Plan Usage Scope Missing)";

        // Remove any stale SIWC rows so reconnecting replaces cleanly without duplicates
        ctx.broker.writer.run("DELETE FROM connections WHERE provider = 'openai' AND route = 'siwc'");
        ctx.broker.writer.run(
          "INSERT OR REPLACE INTO connections (id, provider, route, plan, vault_ref, currency, scale, enabled, created_at) VALUES (?, 'openai', 'siwc', 'chatgpt_plan', ?, ?, 1000, ?, ?)",
          [connId, vaultRef, `allowance:${connId}`, hasPlanScope ? 1 : 0, nowMs],
        );
        ctx.broker.writer.run(
          "INSERT OR REPLACE INTO connection_profiles (connection_id, kind, profile_json, updated_at) VALUES (?, 'sign_in_with_chatgpt', ?, ?)",
          [
            connId,
            JSON.stringify({
              label,
              accountLabel: accountEmail || label,
              billingKind: "plan_allowance",
              hasPlanScope,
              clientId: issuedClientId,
              expiresAt,
            }),
            nowMs,
          ],
        );

        clearTimeout(closeTimer);
        server.close();
        handle.state = {
          ...handle.state,
          status: hasPlanScope ? "completed" : "failed",
          message: hasPlanScope
            ? `${label} connected via Sign in with ChatGPT!`
            : "Signed in, but 'Use your ChatGPT plan' permission (chatgpt.tokens.use.direct) was not granted. Retry or use Codex CLI.",
          completedAt: Date.now(),
        };
        finishHtml(res, hasPlanScope, hasPlanScope ? "Connected to EF Harness!" : "Plan permission not granted", handle.state.message);
      } catch (error) {
        clearTimeout(closeTimer);
        server.close();
        const msg = error instanceof Error ? error.message : String(error);
        handle.state = {
          ...handle.state,
          status: "failed",
          message: msg,
          completedAt: Date.now(),
        };
        finishHtml(res, false, "Could not complete sign-in", msg);
      }
    })();
  });

  openSystemBrowser(authUrl);
  return handle.state;
}

export function getOAuthStatusRpc(params: Record<string, unknown>): {
  readonly flow: OAuthFlowState | null;
  readonly flows: readonly OAuthFlowState[];
} {
  const flowId = typeof params.flowId === "string" ? params.flowId : "";
  const flow = flowId ? (activeOAuthFlows.get(flowId)?.state ?? null) : null;
  return {
    flow,
    flows: [...activeOAuthFlows.values()].map((h) => h.state),
  };
}

export function cancelOAuthFlowRpc(params: Record<string, unknown>): { readonly ok: boolean } {
  const flowId = typeof params.flowId === "string" ? params.flowId : "";
  const handle = activeOAuthFlows.get(flowId);
  if (!handle) return { ok: false };
  handle.cancel();
  return { ok: true };
}
