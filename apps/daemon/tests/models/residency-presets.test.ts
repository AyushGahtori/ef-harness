import { describe, expect, it } from "vitest";
import {
  isEndpointAllowedForResidency,
  recommendedModelsForResidency,
} from "../../src/models/residency-presets.js";

describe("V2 P3.3 data-residency presets", () => {
  it("allows all providers under standard preset", () => {
    expect(
      isEndpointAllowedForResidency({
        provider: "deepseek",
        baseUrl: "https://api.deepseek.com",
        model: "deepseek-flash",
        preset: "standard",
      }),
    ).toEqual({ allowed: true, reason: null });
  });

  it("blocks China-hosted providers, endpoints, and OpenRouter model prefixes under eu_zero_china", () => {
    expect(
      isEndpointAllowedForResidency({
        provider: "deepseek",
        baseUrl: "https://api.deepseek.com",
        preset: "eu_zero_china",
      }).allowed,
    ).toBe(false);

    expect(
      isEndpointAllowedForResidency({
        provider: "custom",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        preset: "eu_zero_china",
      }).allowed,
    ).toBe(false);

    expect(
      isEndpointAllowedForResidency({
        provider: "openrouter",
        baseUrl: "https://openrouter.ai/api/v1",
        model: "deepseek/deepseek-v4.1-flash-1214",
        preset: "eu_zero_china",
      }).allowed,
    ).toBe(false);
  });

  it("allows EU/US/local endpoints under eu_zero_china and returns non-China defaults", () => {
    expect(
      isEndpointAllowedForResidency({
        provider: "openai",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-6-luna",
        preset: "eu_zero_china",
      }).allowed,
    ).toBe(true);

    expect(
      isEndpointAllowedForResidency({
        provider: "custom",
        baseUrl: "https://api.eu.mistral.ai/v1",
        model: "mistral-large-latest",
        preset: "eu_zero_china",
      }).allowed,
    ).toBe(true);

    expect(
      isEndpointAllowedForResidency({
        provider: "ollama",
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "qwen3-local",
        preset: "eu_zero_china",
      }).allowed,
    ).toBe(true);

    const defaults = recommendedModelsForResidency("eu_zero_china");
    expect(defaults.workerDefault).not.toContain("deepseek");
    expect(defaults.architectAndArbiter).toBe("claude-sonnet-5.6");
  });
});
