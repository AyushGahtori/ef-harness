import type { ReasoningEffort } from "@ef-harness/worker-loop";

export const DEEPSEEK_FLASH_MODEL = "deepseek-flash" as const;
/** The strong DeepSeek model the planning roles use by default. */
export const DEEPSEEK_PRO_MODEL = "deepseek-v4-pro" as const;
/** DeepSeek-V4.1-Flash documented maximum output (`max_output_tokens`). */
export const DEEPSEEK_MAX_OUTPUT_TOKENS = 393_216 as const;
export const OPENAI_MAX_OUTPUT_TOKENS = 128_000 as const;
export const DEFAULT_PROVIDER_MAX_OUTPUT_TOKENS = 64_000 as const;
export const OPENCODE_HOST_MODEL_PREFIX = "opencode:" as const;

export interface ParsedHostModelRef {
  readonly providerID: string;
  readonly modelID: string;
  readonly raw: string;
}

/**
 * Parses a role model string like `opencode:<providerID>/<modelID>`.
 * Returns null for direct EF vault models (e.g. `deepseek-flash`).
 */
export function parseOpenCodeHostModel(model: string | undefined): ParsedHostModelRef | null {
  if (!model) return null;
  const trimmed = model.trim();
  if (!trimmed.startsWith(OPENCODE_HOST_MODEL_PREFIX)) return null;
  const rest = trimmed.slice(OPENCODE_HOST_MODEL_PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash <= 0 || slash >= rest.length - 1) return null;
  const providerID = rest.slice(0, slash).trim();
  const modelID = rest.slice(slash + 1).trim();
  if (!providerID || !modelID) return null;
  return { providerID, modelID, raw: trimmed };
}

export function isOpenCodeHostModel(model: string | undefined): boolean {
  return parseOpenCodeHostModel(model) !== null;
}

export function outputCeilingForProvider(provider: string): number {
  const host = parseOpenCodeHostModel(provider);
  const effective = host ? host.providerID : provider.startsWith(OPENCODE_HOST_MODEL_PREFIX) ? provider.slice(OPENCODE_HOST_MODEL_PREFIX.length) : provider;
  if (effective === "openai") return OPENAI_MAX_OUTPUT_TOKENS;
  if (effective === "deepseek") return DEEPSEEK_MAX_OUTPUT_TOKENS;
  return DEFAULT_PROVIDER_MAX_OUTPUT_TOKENS;
}

export const TASK_KINDS = [
  "architecture",
  "planning",
  "discovery_critic",
  "discovery_review",
  "discovery_clarify",
  "format_repair",
  "spec_expansion",
  "research",
  "worker_code",
  "final_audit",
  "ci_repair",
  "chat",
  "patch_repair",
] as const;

export type TaskKind = (typeof TASK_KINDS)[number];

/**
 * Per-kind output ceilings (`max_tokens`), including reasoning headroom: about twice the
 * expected output plus reasoning. A call that hits its ceiling fails fast and is repaired
 * instead of burning the provider's whole output maximum.
 */
export const OUTPUT_CEILINGS: Readonly<Record<TaskKind, number>> = Object.freeze({
  architecture: 96_000,
  planning: 64_000,
  spec_expansion: 48_000,
  worker_code: 48_000,
  discovery_critic: 32_000,
  final_audit: 32_000,
  ci_repair: 32_000,
  discovery_review: 16_000,
  research: 16_000,
  format_repair: 16_000,
  patch_repair: 16_000,
  discovery_clarify: 8_000,
  chat: 8_000,
});
export type TaskBand = "S" | "M" | "L";
export type TaskCriticality = "normal" | "high" | "critical";
export type PolicyPressureLevel = "GREEN" | "YELLOW" | "ORANGE" | "RED";
export type PolicyFallbackRole = "discoveryPrimary" | "discoveryStrongerReviewer" | "planner" | "worker";

export interface TaskProfile {
  readonly kind: TaskKind;
  readonly band?: TaskBand;
  readonly criticality?: TaskCriticality;
  readonly retryAttempt?: number;
  readonly pressureLevel?: PolicyPressureLevel;
}

export interface ResolvedTaskModelPolicy {
  readonly model: string;
  readonly reasoningEffort: ReasoningEffort;
  readonly thinkingEnabled: boolean;
  readonly fallbackRole: PolicyFallbackRole;
}

function stepDownEffort(effort: ReasoningEffort): ReasoningEffort {
  if (effort === "max") return "high";
  if (effort === "high") return "low";
  if (effort === "low") return "off";
  return "off";
}

function baseDeepSeekPolicy(profile: TaskProfile): ResolvedTaskModelPolicy {
  const retry = Math.max(0, Math.floor(profile.retryAttempt ?? 0));
  switch (profile.kind) {
    case "architecture":
    case "planning":
      return {
        model: DEEPSEEK_FLASH_MODEL,
        reasoningEffort: "max",
        thinkingEnabled: true,
        fallbackRole: "planner",
      };
    case "discovery_critic":
      return {
        model: DEEPSEEK_FLASH_MODEL,
        reasoningEffort: "max",
        thinkingEnabled: true,
        fallbackRole: "discoveryStrongerReviewer",
      };
    case "final_audit":
      return {
        model: DEEPSEEK_FLASH_MODEL,
        reasoningEffort: profile.criticality === "critical" ? "max" : "high",
        thinkingEnabled: true,
        fallbackRole: "planner",
      };
    case "worker_code": {
      const effort: ReasoningEffort = profile.band === "S" && retry < 1 ? "low" : "high";
      return {
        model: DEEPSEEK_FLASH_MODEL,
        reasoningEffort: effort,
        thinkingEnabled: true,
        fallbackRole: "worker",
      };
    }
    case "spec_expansion":
      // Retries never raise effort: a repair is usually a small fix.
      return {
        model: DEEPSEEK_FLASH_MODEL,
        reasoningEffort: "high",
        thinkingEnabled: true,
        fallbackRole: "discoveryStrongerReviewer",
      };
    case "ci_repair":
      return {
        model: DEEPSEEK_FLASH_MODEL,
        reasoningEffort: "high",
        thinkingEnabled: true,
        fallbackRole: "worker",
      };
    case "discovery_review":
    case "research": {
      const effort: ReasoningEffort = retry >= 1 ? "low" : "off";
      return {
        model: DEEPSEEK_FLASH_MODEL,
        reasoningEffort: effort,
        thinkingEnabled: effort !== "off",
        fallbackRole: "discoveryPrimary",
      };
    }
    case "chat":
      return {
        model: DEEPSEEK_FLASH_MODEL,
        reasoningEffort: "low",
        thinkingEnabled: true,
        fallbackRole: "discoveryPrimary",
      };
    case "patch_repair":
      return {
        model: DEEPSEEK_FLASH_MODEL,
        reasoningEffort: "low",
        thinkingEnabled: true,
        fallbackRole: "planner",
      };
    case "discovery_clarify":
    case "format_repair": {
      const effort: ReasoningEffort = retry >= 1 ? "low" : "off";
      return {
        model: DEEPSEEK_FLASH_MODEL,
        reasoningEffort: effort,
        thinkingEnabled: effort !== "off",
        fallbackRole: "discoveryPrimary",
      };
    }
  }
}

/**
 * Resolves the DeepSeek V4.1-Flash / V4-Pro model ID and explicit `reasoning_effort` tier
 * from task difficulty, criticality, retry count, and runtime budget/governor pressure.
 */
export function resolveDeepSeekTaskPolicy(profile: TaskProfile): ResolvedTaskModelPolicy {
  const base = baseDeepSeekPolicy(profile);
  const underBudgetPressure = profile.pressureLevel === "ORANGE" || profile.pressureLevel === "RED";
  const protectedTask =
    profile.criticality === "critical" ||
    profile.kind === "architecture" ||
    profile.kind === "planning" ||
    profile.kind === "final_audit";

  if (underBudgetPressure && !protectedTask) {
    const stepped = stepDownEffort(base.reasoningEffort);
    return {
      ...base,
      reasoningEffort: stepped,
      thinkingEnabled: stepped !== "off",
    };
  }
  return base;
}

/** Maps a discovery prompt identifier to its routing profile. */
export function taskProfileForDiscoveryPrompt(promptId: string, retryAttempt = 0): TaskProfile {
  const normalized = promptId.toLowerCase();
  if (normalized.includes("critic")) {
    return { kind: "discovery_critic", criticality: "high", retryAttempt };
  }
  if (normalized.includes("clarify")) {
    return { kind: "discovery_clarify", retryAttempt };
  }
  if (normalized.includes("format") || normalized.includes("repair")) {
    return { kind: "format_repair", retryAttempt };
  }
  if (normalized.includes("contradiction")) {
    return { kind: "spec_expansion", retryAttempt };
  }
  return { kind: "discovery_review", retryAttempt };
}

/** Maps a task complexity band ("S" | "M" | "L") and attempt number into a coding worker profile. */
export function taskProfileForWorkerBand(
  band: string | undefined,
  attemptNumber = 1,
  criticality: TaskCriticality = "normal",
): TaskProfile {
  const normalizedBand: TaskBand = band === "S" || band === "L" ? band : "M";
  return {
    kind: "worker_code",
    band: normalizedBand,
    criticality,
    retryAttempt: Math.max(0, attemptNumber - 1),
  };
}

/**
 * Mainland China public-holiday dates (the 放假 days, not the 调休 makeup workdays), as UTC calendar dates.
 * 2026: 国务院办公厅关于2026年部分节假日安排的通知, 国办发明电〔2025〕7号 (2025-11-04).
 * https://www.gov.cn/zhengce/content/202511/content_7047090.htm
 * 2027: 国务院办公厅关于2027年部分节假日安排的通知, 国办发明电〔2026〕10号 (2026-11-05).
 * https://www.gov.cn/zhengce/content/202611/content_7085101.htm
 * Both years were read from those State Council notices.
 */
const CHINA_PUBLIC_HOLIDAYS_UTC: ReadonlySet<string> = expandHolidayRanges([
  ["2026-01-01", "2026-01-03"],
  ["2026-02-15", "2026-02-23"],
  ["2026-04-04", "2026-04-06"],
  ["2026-05-01", "2026-05-05"],
  ["2026-06-19", "2026-06-21"],
  ["2026-09-25", "2026-09-27"],
  ["2026-10-01", "2026-10-07"],
  ["2027-01-01", "2027-01-03"],
  ["2027-02-05", "2027-02-13"],
  ["2027-04-03", "2027-04-05"],
  ["2027-05-01", "2027-05-05"],
  ["2027-06-09", "2027-06-09"],
  ["2027-09-15", "2027-09-15"],
  ["2027-10-01", "2027-10-07"],
]);

function expandHolidayRanges(ranges: readonly (readonly [string, string])[]): ReadonlySet<string> {
  const dates = new Set<string>();
  for (const [start, end] of ranges) {
    const cursor = new Date(`${start}T00:00:00Z`);
    const last = new Date(`${end}T00:00:00Z`);
    while (cursor.getTime() <= last.getTime()) {
      const year = cursor.getUTCFullYear();
      const month = String(cursor.getUTCMonth() + 1).padStart(2, "0");
      const day = String(cursor.getUTCDate()).padStart(2, "0");
      dates.add(`${year}-${month}-${day}`);
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
  }
  return dates;
}

/**
 * DeepSeek-V4.1-Flash (`deepseek-flash`) off-peak schedule (50% pricing):
 * Peak (100%) is Mon-Fri 01:00-04:00 UTC and 06:00-10:00 UTC only.
 * All other hours, all weekends (Sat/Sun UTC), and the dated Chinese public holidays above are off-peak (50%).
 */
export function isDeepSeekOffPeakUtc(timestampMs: number): boolean {
  const date = new Date(timestampMs);
  const day = date.getUTCDay();
  if (day === 0 || day === 6) return true;
  const holiday = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
  if (CHINA_PUBLIC_HOLIDAYS_UTC.has(holiday)) return true;
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes();
  const inPeakWindow1 = minutes >= 1 * 60 && minutes < 4 * 60;
  const inPeakWindow2 = minutes >= 6 * 60 && minutes < 10 * 60;
  return !(inPeakWindow1 || inPeakWindow2);
}
