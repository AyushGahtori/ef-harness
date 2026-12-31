import type { GlobalBrokerDb } from "@ef-harness/db";
import type { GatewayRole } from "../models/model-gateway.js";
import type { ReasoningEffortLevel, SubscriptionCliId } from "./cli-command-catalog.js";
import { SUBSCRIPTION_CLI_IDS } from "./cli-command-catalog.js";

/**
 * Persistent connection, model, and thinking/reasoning effort routing settings stored in `global.db`.
 *
 * Allows seamless 1-click toggling between:
 * - Any API key connection (`api:<provider>`)
 * - Direct browser OAuth subscriptions (`oauth:siwc`, `oauth:copilot`, `oauth:openrouter`)
 * - Subscription CLI runtimes (`cli:cursor`, `cli:codex`, `cli:copilot`, `cli:gemini`, `cli:claude-code`, `cli:opencode`, `cli:antigravity`)
 * - Local models (`local:ollama`, `local:lmstudio`)
 *
 * And lets the user configure exact Model + Thinking/Reasoning Effort per connection AND per EF role/stage.
 */

export const CONNECTION_ROUTING_SETTING = "ef_connection_routing";

export type RouteBackendKind = "api" | "oauth" | "cli" | "local";

export interface RouteTarget {
  readonly kind: RouteBackendKind;
  /** Provider or CLI id (e.g. "cursor", "codex", "copilot", "gemini", "deepseek", "openai", "anthropic", "openrouter", "ollama"). */
  readonly id: string;
  readonly model: string;
  readonly effort: ReasoningEffortLevel;
}

export interface ConnectionDefaultSettings {
  readonly model: string;
  readonly effort: ReasoningEffortLevel;
  readonly maxConcurrency?: number;
}

export interface ConnectionRoutingState {
  /** Global default active backend — 1-click toggle switches the whole harness immediately. */
  readonly activeBackend: RouteTarget | null;
  /** Optional per-role overrides (`discoveryPrimary`, `architect`, `featurePlanner`, `taskAuthor`, `worker`, etc.). */
  readonly roleRoutes: Readonly<Partial<Record<GatewayRole, RouteTarget>>>;
  /** Remembered default model, thinking effort & max concurrency per connection key (`cli:cursor`, `api:deepseek`, etc.). */
  readonly connectionDefaults: Readonly<Record<string, ConnectionDefaultSettings>>;
  /** Explicit user opt-in for paid API fallback when a subscription plan reaches its quota limit. */
  readonly allowPaidFallback: boolean;
  readonly updatedAt: number;
}

const VALID_KINDS = new Set<RouteBackendKind>(["api", "oauth", "cli", "local"]);
const VALID_EFFORTS = new Set<ReasoningEffortLevel>(["off", "low", "medium", "high", "max"]);

export function isSubscriptionCliId(value: string): value is SubscriptionCliId {
  return (SUBSCRIPTION_CLI_IDS as readonly string[]).includes(value);
}

function sanitizeRouteTarget(raw: unknown): RouteTarget | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const kind = typeof r.kind === "string" && VALID_KINDS.has(r.kind as RouteBackendKind) ? (r.kind as RouteBackendKind) : null;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  const model = typeof r.model === "string" ? r.model.trim() : "";
  const effort =
    typeof r.effort === "string" && VALID_EFFORTS.has(r.effort as ReasoningEffortLevel)
      ? (r.effort as ReasoningEffortLevel)
      : "high";
  if (!kind || id.length === 0) return null;
  return { kind, id, model, effort };
}

export function emptyRoutingState(): ConnectionRoutingState {
  return {
    activeBackend: null,
    roleRoutes: {},
    connectionDefaults: {},
    allowPaidFallback: false,
    updatedAt: 0,
  };
}

export function readConnectionRouting(broker: GlobalBrokerDb | null | undefined): ConnectionRoutingState {
  if (!broker) return emptyRoutingState();
  try {
    const row = broker.writer.get("SELECT value FROM settings WHERE key = ?", [CONNECTION_ROUTING_SETTING]) as
      | { value?: unknown }
      | undefined;
    if (typeof row?.value !== "string" || row.value.trim().length === 0) return emptyRoutingState();
    const parsed = JSON.parse(row.value) as Record<string, unknown>;
    const activeBackend = sanitizeRouteTarget(parsed.activeBackend);
    const roleRoutes: Partial<Record<GatewayRole, RouteTarget>> = {};
    if (parsed.roleRoutes && typeof parsed.roleRoutes === "object" && !Array.isArray(parsed.roleRoutes)) {
      for (const [role, val] of Object.entries(parsed.roleRoutes as Record<string, unknown>)) {
        const clean = sanitizeRouteTarget(val);
        if (clean) roleRoutes[role as GatewayRole] = clean;
      }
    }
    const connectionDefaults: Record<string, ConnectionDefaultSettings> = {};
    if (
      parsed.connectionDefaults &&
      typeof parsed.connectionDefaults === "object" &&
      !Array.isArray(parsed.connectionDefaults)
    ) {
      for (const [key, val] of Object.entries(parsed.connectionDefaults as Record<string, unknown>)) {
        if (!val || typeof val !== "object") continue;
        const v = val as Record<string, unknown>;
        const model = typeof v.model === "string" ? v.model.trim() : "";
        const effort =
          typeof v.effort === "string" && VALID_EFFORTS.has(v.effort as ReasoningEffortLevel)
            ? (v.effort as ReasoningEffortLevel)
            : "high";
        const maxConcurrency =
          typeof v.maxConcurrency === "number" && Number.isFinite(v.maxConcurrency)
            ? Math.max(1, Math.min(8, Math.round(v.maxConcurrency)))
            : undefined;
        connectionDefaults[key] = {
          model,
          effort,
          ...(maxConcurrency !== undefined ? { maxConcurrency } : {}),
        };
      }
    }
    return {
      activeBackend,
      roleRoutes,
      connectionDefaults,
      allowPaidFallback: parsed.allowPaidFallback === true,
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return emptyRoutingState();
  }
}

export function writeConnectionRouting(
  broker: GlobalBrokerDb,
  patch: Partial<{
    readonly activeBackend: RouteTarget | null;
    readonly roleRoutes: Record<string, RouteTarget | null>;
    readonly connectionDefaults: Record<string, ConnectionDefaultSettings>;
    readonly allowPaidFallback: boolean;
  }>,
): ConnectionRoutingState {
  const prev = readConnectionRouting(broker);
  const nextActive =
    patch.activeBackend !== undefined
      ? patch.activeBackend === null
        ? null
        : sanitizeRouteTarget(patch.activeBackend)
      : prev.activeBackend;

  const nextRoleRoutes: Partial<Record<GatewayRole, RouteTarget>> = { ...prev.roleRoutes };
  if (patch.roleRoutes) {
    for (const [role, target] of Object.entries(patch.roleRoutes)) {
      if (target === null) {
        delete nextRoleRoutes[role as GatewayRole];
      } else {
        const clean = sanitizeRouteTarget(target);
        if (clean) nextRoleRoutes[role as GatewayRole] = clean;
      }
    }
  }

  const nextDefaults: Record<string, ConnectionDefaultSettings> = { ...prev.connectionDefaults };
  if (patch.connectionDefaults) {
    for (const [key, val] of Object.entries(patch.connectionDefaults)) {
      if (!val || typeof val !== "object") continue;
      nextDefaults[key] = {
        model: typeof val.model === "string" ? val.model.trim() : "",
        effort: VALID_EFFORTS.has(val.effort) ? val.effort : "high",
        ...(typeof val.maxConcurrency === "number" && Number.isFinite(val.maxConcurrency)
          ? { maxConcurrency: Math.max(1, Math.min(8, Math.round(val.maxConcurrency))) }
          : {}),
      };
    }
  }

  const next: ConnectionRoutingState = {
    activeBackend: nextActive,
    roleRoutes: nextRoleRoutes,
    connectionDefaults: nextDefaults,
    allowPaidFallback: patch.allowPaidFallback ?? prev.allowPaidFallback,
    updatedAt: Date.now(),
  };

  broker.writer.run(
    `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [CONNECTION_ROUTING_SETTING, JSON.stringify(next)],
  );
  return next;
}

/**
 * Resolves the effective route for a gateway role (role override wins over global `activeBackend`).
 */
export function resolveEffectiveRouteForRole(
  broker: GlobalBrokerDb | null | undefined,
  role: GatewayRole,
): RouteTarget | null {
  const state = readConnectionRouting(broker);
  return state.roleRoutes[role] ?? state.activeBackend ?? null;
}
