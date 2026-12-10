// covers: AREA-CONN — deepseek billing converts usage into cost
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TelemetryDb } from "@ef-harness/db/auxiliary-dbs/telemetry-db.js";
import * as apiKeys from "@ef-harness/providers/api-keys/index.js";
import type { UsageReceiptInput } from "@ef-harness/shared-contracts";
import { usageFromChat } from "../../../../packages/worker-loop/src/protocols/openai-compatible-chat.js";
import { insertUsageReceipts, loadUsageLedger } from "../../src/connections/usage-and-keys.js";
import { estimateRecordedCostMicroUsd, GATEWAY_PRICE_TABLE_VERSION, isDeepSeekPeak, repriceStaleDeepSeekReceipts } from "../../src/models/model-gateway.js";
import { isDeepSeekOffPeakUtc } from "../../src/models/task-model-policy.js";
import { tempDir } from "@ef-harness/test-kit/temp.js";

const closers: Array<() => void> = [];
const dirs: string[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("DeepSeek billing", () => {
  it("reads prompt_cache_hit_tokens when prompt token details are absent", () => {
    const usage = usageFromChat({ prompt_tokens: 100, completion_tokens: 40, prompt_cache_hit_tokens: 25, reasoning_tokens: 10 }, null);
    expect(usage.cacheReadInputTokens).toBe(25);
  });

  it("bills deepseek-flash off-peak without charging reasoning or cache twice", () => {
    const estimator = new apiKeys.VersionedPriceTableEstimator();
    estimator.applyPolicyUpdate({
      priceTableVersion: "test",
      mode: "upsert",
      models: [
        {
          modelId: "deepseek-flash",
          provider: "deepseek",
          inputMicroUsdPer1M: 300_000n,
          outputMicroUsdPer1M: 1_200_000n,
          cachedInputReadMicroUsdPer1M: 6_000n,
          cacheWriteMicroUsdPer1M: 300_000n,
          reasoningTokenMicroUsdPer1M: 1_200_000n,
        },
      ],
    });
    const cost = estimateRecordedCostMicroUsd(
      estimator,
      "deepseek",
      "deepseek-flash",
      {
        inputTokens: 153675,
        cacheReadInputTokens: 62336,
        outputTokens: 471406,
        reasoningTokens: 329249,
        cacheCreationInputTokens: 0,
      },
      Date.parse("2026-12-04T11:00:00Z"),
    );
    expect(cost).toBeGreaterThan(290_000);
    expect(cost).toBeLessThan(300_000);
    expect(cost).not.toBe(955_200);
  });

  it("treats weekday peak hours as peak and weekends plus the gaps as off-peak", () => {
    expect(isDeepSeekOffPeakUtc(Date.parse("2026-12-07T02:00:00Z"))).toBe(false);
    expect(isDeepSeekOffPeakUtc(Date.parse("2026-12-07T03:59:00Z"))).toBe(false);
    expect(isDeepSeekOffPeakUtc(Date.parse("2026-12-07T07:00:00Z"))).toBe(false);
    expect(isDeepSeekOffPeakUtc(Date.parse("2026-12-07T09:59:00Z"))).toBe(false);
    expect(isDeepSeekOffPeakUtc(Date.parse("2026-12-07T00:30:00Z"))).toBe(true);
    expect(isDeepSeekOffPeakUtc(Date.parse("2026-12-07T04:30:00Z"))).toBe(true);
    expect(isDeepSeekOffPeakUtc(Date.parse("2026-12-07T10:30:00Z"))).toBe(true);
    expect(isDeepSeekOffPeakUtc(Date.parse("2026-12-07T17:00:00Z"))).toBe(true);
    expect(isDeepSeekOffPeakUtc(Date.parse("2026-12-05T02:00:00Z"))).toBe(true);
    expect(isDeepSeekOffPeakUtc(Date.parse("2026-12-06T08:00:00Z"))).toBe(true);
  });

  it("isDeepSeekPeak is exact at the window boundaries (Monday 2026-12-07 UTC) and false on a Saturday", () => {
    const at = (time: string) => isDeepSeekPeak(new Date(`2026-12-07T${time}:00Z`));
    expect(at("00:59")).toBe(false);
    expect(at("01:00")).toBe(true);
    expect(at("03:59")).toBe(true);
    expect(at("04:00")).toBe(false);
    expect(at("05:59")).toBe(false);
    expect(at("06:00")).toBe(true);
    expect(at("09:59")).toBe(true);
    expect(at("10:00")).toBe(false);
    expect(isDeepSeekPeak(new Date("2026-12-05T02:00:00Z"))).toBe(false);
  });

  it("charges exactly half off-peak for both published models and the peak rate in the windows", () => {
    const estimator = new apiKeys.VersionedPriceTableEstimator();
    estimator.applyPolicyUpdate({
      priceTableVersion: "test",
      mode: "upsert",
      models: [
        { modelId: "deepseek-flash", provider: "deepseek", inputMicroUsdPer1M: 300_000n, outputMicroUsdPer1M: 1_200_000n, cachedInputReadMicroUsdPer1M: 6_000n, cacheWriteMicroUsdPer1M: 300_000n, reasoningTokenMicroUsdPer1M: 1_200_000n },
        { modelId: "deepseek-v4-pro", provider: "deepseek", inputMicroUsdPer1M: 1_320_000n, outputMicroUsdPer1M: 3_960_000n, cachedInputReadMicroUsdPer1M: 44_000n, cacheWriteMicroUsdPer1M: 1_320_000n, reasoningTokenMicroUsdPer1M: 3_960_000n },
      ],
    });
    const usage = { inputTokens: 1_000_000, cacheReadInputTokens: 0, outputTokens: 1_000_000, reasoningTokens: 0, cacheCreationInputTokens: 0 };
    const peak = Date.parse("2026-12-07T02:00:00Z");
    const offPeak = Date.parse("2026-12-07T04:00:00Z");
    // Published per 1M tokens: flash 0.30 + 1.20 peak, 0.15 + 0.60 off-peak; pro 1.32 + 3.96 peak, 0.66 + 1.98 off-peak.
    expect(estimateRecordedCostMicroUsd(estimator, "deepseek", "deepseek-flash", usage, peak)).toBe(1_500_000);
    expect(estimateRecordedCostMicroUsd(estimator, "deepseek", "deepseek-flash", usage, offPeak)).toBe(750_000);
    expect(estimateRecordedCostMicroUsd(estimator, "deepseek", "deepseek-v4-pro", usage, peak)).toBe(5_280_000);
    expect(estimateRecordedCostMicroUsd(estimator, "deepseek", "deepseek-v4-pro", usage, offPeak)).toBe(2_640_000);
    const cacheHit = { ...usage, inputTokens: 1_000_000, cacheReadInputTokens: 1_000_000, outputTokens: 0 };
    expect(estimateRecordedCostMicroUsd(estimator, "deepseek", "deepseek-flash", cacheHit, offPeak)).toBe(3_000);
    expect(estimateRecordedCostMicroUsd(estimator, "deepseek", "deepseek-v4-pro", cacheHit, offPeak)).toBe(22_000);
    // Other providers are never discounted.
    expect(estimateRecordedCostMicroUsd(estimator, "openai", "deepseek-flash", usage, offPeak)).toBe(1_500_000);
  });

  it("rewrites a stale estimated deepseek receipt once", () => {
    const dir = tempDir("ef-reprice");
    dirs.push(dir);
    const telemetry = TelemetryDb.open({ filePath: path.join(dir, "telemetry.db"), now: () => Date.parse("2026-12-04T12:00:00Z") });
    closers.push(() => telemetry.close());
    const row: UsageReceiptInput = {
      timestamp: Date.parse("2026-12-04T11:00:00Z"),
      project: "proj-live",
      feature: "F-Deck",
      taskId: "task-deck",
      role: "planner",
      connection: "deepseek",
      model: "deepseek-flash",
      phase: "paperwork",
      currency: "micro_usd",
      inputTokens: 153675,
      cachedTokens: 62336,
      outputTokens: 471406,
      reasoningTokens: 329249,
      costMicroUsd: 955_200,
      windowDeltaPpm: 0,
      premiumRequests: 0,
      tokPerSec: 0,
      gpuMs: 0,
      pricingSource: "estimated",
      priceTableVersion: "2026.11-gateway",
      provider: "deepseek",
      kModel: "deepseek-flash",
      windowKind: "5h",
      allowanceUsedPpm: 0,
      resetAt: 0,
    };
    insertUsageReceipts(telemetry, [row]);
    expect(repriceStaleDeepSeekReceipts(telemetry)).toBe(1);
    expect(repriceStaleDeepSeekReceipts(telemetry)).toBe(0);
    const ledger = loadUsageLedger(telemetry);
    const spent = ledger.apiAggregates().find((row) => row.axis === "project")?.microUsd ?? 0;
    expect(spent).toBeGreaterThan(290_000);
    expect(spent).toBeLessThan(300_000);
    const stored = telemetry.readPage({ limit: 10 })[0];
    const data = stored?.data as { receipt?: { priceTableVersion?: string; inputTokens?: number } };
    expect(data.receipt?.priceTableVersion).toBe(GATEWAY_PRICE_TABLE_VERSION);
    expect(data.receipt?.inputTokens).toBe(153675);
  });
});
