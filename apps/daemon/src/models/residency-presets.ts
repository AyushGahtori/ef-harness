/**
 * V2 P3.3 — Data-Residency / Zero-China-Endpoint Routing Presets.
 *
 * Allows EU / compliance-sensitive users to enforce a zero-China-endpoint boundary
 * (blocking direct PRC-hosted API hosts while keeping EU/US/local Ollama endpoints available)
 * with Pareto-optimal fallback model defaults per role.
 */

export type DataResidencyPreset = "standard" | "eu_zero_china";

export interface EndpointResidencyCheckInput {
  readonly provider: string;
  readonly model?: string;
  readonly baseUrl?: string;
  readonly preset: DataResidencyPreset;
}

export interface EndpointResidencyVerdict {
  readonly allowed: boolean;
  readonly reason: string | null;
}

const CHINA_PROVIDER_IDS = new Set([
  "deepseek",
  "qwen",
  "dashscope",
  "kimi",
  "moonshot",
  "glm",
  "zhipu",
  "zai",
  "minimax",
]);

const CHINA_HOST_PATTERNS: readonly RegExp[] = [
  /(?:^|\.)deepseek\.com$/i,
  /(?:^|\.)aliyuncs\.com$/i,
  /(?:^|\.)moonshot\.cn$/i,
  /(?:^|\.)moonshot\.ai$/i,
  /(?:^|\.)bigmodel\.cn$/i,
  /(?:^|\.)z\.ai$/i,
  /(?:^|\.)minimax\.chat$/i,
  /(?:^|\.)minimaxi\.com$/i,
];

const CHINA_MODEL_PREFIXES = ["deepseek/", "qwen/", "moonshotai/", "z-ai/", "minimax/"];

export function isEndpointAllowedForResidency(
  input: EndpointResidencyCheckInput,
): EndpointResidencyVerdict {
  if (input.preset === "standard") {
    return { allowed: true, reason: null };
  }

  const provider = input.provider.trim().toLowerCase();
  if (CHINA_PROVIDER_IDS.has(provider)) {
    return {
      allowed: false,
      reason: `Provider "${provider}" is blocked under the eu_zero_china residency preset.`,
    };
  }

  if (input.baseUrl) {
    try {
      const host = new URL(input.baseUrl).hostname.toLowerCase();
      if (CHINA_HOST_PATTERNS.some((re) => re.test(host))) {
        return {
          allowed: false,
          reason: `Endpoint host "${host}" is blocked under the eu_zero_china residency preset.`,
        };
      }
    } catch {
      // Unparseable custom URL is validated elsewhere by the connection layer.
    }
  }

  const model = (input.model ?? "").trim().toLowerCase();
  if (CHINA_MODEL_PREFIXES.some((prefix) => model.startsWith(prefix))) {
    return {
      allowed: false,
      reason: `Model "${input.model}" routes to a blocked model family under the eu_zero_china residency preset.`,
    };
  }

  return { allowed: true, reason: null };
}

export interface ResidencyRoleDefaults {
  readonly triageAndClarify: string;
  readonly architectAndArbiter: string;
  readonly workerDefault: string;
  readonly highCraftUiAudit: string;
  readonly euEndpointHint: string;
}

export function recommendedModelsForResidency(preset: DataResidencyPreset): ResidencyRoleDefaults {
  if (preset === "eu_zero_china") {
    return {
      triageAndClarify: "gpt-6-luna",
      architectAndArbiter: "claude-sonnet-5.6",
      workerDefault: "gpt-6-luna",
      highCraftUiAudit: "gpt-6.3-astra",
      euEndpointHint: "api.eu.mistral.ai / OpenAI / Anthropic / Gemini / Local Ollama",
    };
  }
  return {
    triageAndClarify: "deepseek-flash",
    architectAndArbiter: "deepseek-flash",
    workerDefault: "deepseek-flash",
    highCraftUiAudit: "deepseek-flash",
    euEndpointHint: "Global direct BYOK or OpenRouter",
  };
}
