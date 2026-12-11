// covers: AREA-CONN — task model policy chooses the model per task
import { describe, expect, it } from "vitest";
import {
  DEEPSEEK_FLASH_MODEL,
  OUTPUT_CEILINGS,
  TASK_KINDS,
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
    // 2026-05-01 is a Friday inside the 01:00-04:00 UTC peak window, and a State Council holiday.
    expect(isDeepSeekOffPeakUtc(Date.UTC(2026, 4, 1, 2, 0))).toBe(true);
    // 2026-05-06 is a Wednesday in that same peak window, and not a holiday.
    expect(isDeepSeekOffPeakUtc(Date.UTC(2026, 4, 6, 2, 0))).toBe(false);
  });

  it("never raises effort on retry and routes patch repairs at low effort", () => {
    for (const kind of ["spec_expansion", "ci_repair"] as const) {
      const first = resolveDeepSeekTaskPolicy({ kind });
      const retried = resolveDeepSeekTaskPolicy({ kind, retryAttempt: 3 });
      expect(first.reasoningEffort).toBe("high");
      expect(retried.reasoningEffort).toBe("high");
    }
    expect(resolveDeepSeekTaskPolicy({ kind: "patch_repair" })).toMatchObject({
      model: DEEPSEEK_FLASH_MODEL,
      reasoningEffort: "low",
      thinkingEnabled: true,
    });
  });

  it("has a positive output ceiling for every task kind", () => {
    for (const kind of TASK_KINDS) {
      expect(OUTPUT_CEILINGS[kind]).toBeGreaterThan(0);
    }
    expect(OUTPUT_CEILINGS.architecture).toBe(96_000);
    expect(OUTPUT_CEILINGS.patch_repair).toBe(16_000);
    expect(OUTPUT_CEILINGS.chat).toBe(8_000);
  });
});
