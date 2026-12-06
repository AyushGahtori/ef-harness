import { GATEWAY_ROLES, type GatewayRole } from "./model-gateway.js";

/**
 * Per-role model choice set from the EF settings page in OpenCode (fusion plan D5, Phase A). Stored in global.db
 * settings under `role_models` and read by the model gateway on every call, so a change applies to the next call
 * without a restart. A role left out uses the provider's default model.
 */
export const ROLE_MODELS_SETTING = "role_models";

export interface SettingsStore {
  getSetting(key: string): unknown;
  setSetting(key: string, value: unknown): void;
}

export function readRoleModels(store: SettingsStore): Partial<Record<GatewayRole, string>> {
  const raw = store.getSetting(ROLE_MODELS_SETTING);
  const value = typeof raw === "string" ? safeParse(raw) : raw;
  const out: Partial<Record<GatewayRole, string>> = {};
  if (!value || typeof value !== "object") return out;
  for (const role of GATEWAY_ROLES) {
    const model = (value as Record<string, unknown>)[role];
    if (typeof model === "string" && model.trim().length > 0) out[role] = model.trim();
  }
  return out;
}

/** `models.roles.set {roles}`: replaces the stored choices. Unknown roles and non-text models are refused. */
export function writeRoleModels(store: SettingsStore, input: unknown): Partial<Record<GatewayRole, string>> {
  const roles = input && typeof input === "object" ? (input as Record<string, unknown>).roles : undefined;
  if (!roles || typeof roles !== "object" || Array.isArray(roles)) throw new Error("roles must be an object of role to model");
  const next: Partial<Record<GatewayRole, string>> = {};
  for (const [role, model] of Object.entries(roles as Record<string, unknown>)) {
    if (!(GATEWAY_ROLES as readonly string[]).includes(role)) throw new Error(`unknown role: ${role}`);
    if (model === null || model === "") continue;
    if (typeof model !== "string" || model.length > 200) throw new Error(`model for ${role} must be a short text`);
    next[role as GatewayRole] = model.trim();
  }
  store.setSetting(ROLE_MODELS_SETTING, JSON.stringify(next));
  return next;
}

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}
