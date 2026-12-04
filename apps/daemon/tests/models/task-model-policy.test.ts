import { describe, expect, it } from "vitest";
import {
  DEEPSEEK_FLASH_MODEL,
  isDeepSeekOffPeakUtc,
  resolveDeepSeekTaskPolicy,
  taskProfileForDiscoveryPrompt,
  taskProfileForWorkerBand,
} from "../../src/models/task-model-policy.js";

describe("task-model-policy", () => {
  it("routes critical architecture, planning, critic, and audit tasks to deepseek-flash with explicit effort", () => {
    expect(resolveDeepSeekTaskPolicy({ kind: "architecture" })).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "max",
      thinkingEnabled: true,
    });
    expect(resolveDeepSeekTaskPolicy({ kind: "planning" })).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "max",
      thinkingEnabled: true,
    });
    expect(resolveDeepSeekTaskPolicy({ kind: "discovery_critic" })).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "max",
      thinkingEnabled: true,
    });
    expect(resolveDeepSeekTaskPolicy({ kind: "final_audit" })).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "high",
      thinkingEnabled: true,
    });
    expect(resolveDeepSeekTaskPolicy({ kind: "final_audit", criticality: "critical" })).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "max",
      thinkingEnabled: true,
    });
  });

  it("escalates coding workers across S/M/L bands and retry attempts on deepseek-flash", () => {
    expect(resolveDeepSeekTaskPolicy(taskProfileForWorkerBand("S", 1))).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "low",
    });
    expect(resolveDeepSeekTaskPolicy(taskProfileForWorkerBand("S", 2))).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "high",
    });
    expect(resolveDeepSeekTaskPolicy(taskProfileForWorkerBand("M", 1))).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "high",
    });
    expect(resolveDeepSeekTaskPolicy(taskProfileForWorkerBand("M", 2))).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "high",
    });
    expect(resolveDeepSeekTaskPolicy(taskProfileForWorkerBand("M", 3))).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "high",
    });
    expect(resolveDeepSeekTaskPolicy(taskProfileForWorkerBand("L", 1))).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "high",
    });
    expect(resolveDeepSeekTaskPolicy(taskProfileForWorkerBand("L", 2))).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "high",
    });
    expect(resolveDeepSeekTaskPolicy(taskProfileForWorkerBand("L", 3))).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "high",
    });
  });

  it("maps discovery, research, clarify, and format-repair prompts and respects budget pressure", () => {
    expect(resolveDeepSeekTaskPolicy(taskProfileForDiscoveryPrompt("clarify@1"))).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "off",
      thinkingEnabled: false,
    });
    expect(resolveDeepSeekTaskPolicy(taskProfileForDiscoveryPrompt("opening-review@1"))).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "off",
      thinkingEnabled: false,
    });
    expect(resolveDeepSeekTaskPolicy(taskProfileForDiscoveryPrompt("opening-review@1", 1))).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "low",
      thinkingEnabled: true,
    });
    expect(resolveDeepSeekTaskPolicy({ kind: "research" })).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "off",
      thinkingEnabled: false,
    });
    expect(resolveDeepSeekTaskPolicy({ kind: "research", retryAttempt: 1 })).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "low",
      thinkingEnabled: true,
    });
    expect(resolveDeepSeekTaskPolicy({ kind: "worker_code", band: "M", pressureLevel: "ORANGE" })).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "low",
      thinkingEnabled: true,
    });
    expect(resolveDeepSeekTaskPolicy({ kind: "architecture", pressureLevel: "RED" })).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "max",
      thinkingEnabled: true,
    });
  });

  it("detects the DeepSeek-V4.1-Flash weekday peak windows", () => {
    expect(isDeepSeekOffPeakUtc(Date.UTC(2026, 11, 2, 2, 0))).toBe(false);
    expect(isDeepSeekOffPeakUtc(Date.UTC(2026, 11, 2, 7, 0))).toBe(false);
    expect(isDeepSeekOffPeakUtc(Date.UTC(2026, 11, 2, 0, 15))).toBe(true);
    expect(isDeepSeekOffPeakUtc(Date.UTC(2026, 11, 2, 4, 30))).toBe(true);
    expect(isDeepSeekOffPeakUtc(Date.UTC(2026, 11, 2, 12, 0))).toBe(true);
    expect(isDeepSeekOffPeakUtc(Date.UTC(2026, 11, 2, 16, 30))).toBe(true);
    expect(isDeepSeekOffPeakUtc(Date.UTC(2026, 11, 5, 2, 0))).toBe(true);
  });
});
