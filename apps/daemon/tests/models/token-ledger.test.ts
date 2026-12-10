// covers: AREA-CONN — token ledger totals usage per model
import { describe, expect, it } from "vitest";
import { ModelGateway } from "../../src/models/model-gateway.js";
import { TokenLedger, cacheHitRatio } from "../../src/models/token-ledger.js";

const receipt = (over: Partial<Parameters<TokenLedger["record"]>[0]> = {}) => ({
  stage: "planning",
  feature: "F-A",
  inputTokens: 1000,
  cacheHitTokens: 800,
  outputTokens: 100,
  reasoningTokens: 40,
  costMicroUsd: 500,
  ...over,
});

describe("TokenLedger", () => {
  it("aggregates by stage and by feature and computes the hit ratio", () => {
    const ledger = new TokenLedger();
    ledger.record(receipt());
    ledger.record(receipt({ feature: "F-B", cacheHitTokens: 200 }));
    ledger.record(receipt({ stage: "architecture", feature: null, inputTokens: 400, cacheHitTokens: 0 }));

    const rows = ledger.byStage();
    expect(rows.map((r) => r.stage)).toEqual(["planning", "architecture"]);
    expect(rows[0]).toMatchObject({
      calls: 2,
      inputTokens: 2000,
      cacheHitTokens: 1000,
      cacheMissTokens: 1000,
      outputTokens: 200,
      reasoningTokens: 80,
      costMicroUsd: 1000,
      cacheHitRatio: 0.5,
    });
    expect(rows[1]).toMatchObject({ calls: 1, cacheHitRatio: 0 });
    const features = ledger.byFeature("planning");
    expect(features.map((r) => [r.feature, r.cacheHitRatio])).toEqual([
      ["F-A", 0.8],
      ["F-B", 0.2],
    ]);
    expect(ledger.byFeature("architecture")).toEqual([]);
    expect(ledger.total()).toMatchObject({ calls: 3, inputTokens: 2400, cacheHitTokens: 1000 });
  });

  it("does not divide by zero and clamps a hit count above the input", () => {
    expect(cacheHitRatio(0, 0)).toBe(0);
    const ledger = new TokenLedger();
    ledger.record(receipt({ inputTokens: 0, cacheHitTokens: 0 }));
    expect(ledger.stage("planning")?.cacheHitRatio).toBe(0);
    ledger.record(receipt({ stage: "x", inputTokens: 100, cacheHitTokens: 500 }));
    expect(ledger.stage("x")).toMatchObject({ cacheHitTokens: 100, cacheMissTokens: 0, cacheHitRatio: 1 });
    expect(ledger.stage("missing")).toBeUndefined();
    ledger.reset();
    expect(ledger.byStage()).toEqual([]);
  });

  it("the gateway logs model.stage_tokens once per stage end", () => {
    const logs: Array<{ msg: string; fields: Record<string, unknown> }> = [];
    const gateway = new ModelGateway({ onLog: (_level, msg, fields) => logs.push({ msg, fields }) });
    gateway.tokenLedger.record(receipt({ stage: "architecture" }));
    const row = gateway.endStage("architecture");
    expect(row?.cacheHitRatio).toBe(0.8);
    expect(gateway.endStage("never_ran")).toBeUndefined();
    const stageLogs = logs.filter((entry) => entry.msg === "model.stage_tokens");
    expect(stageLogs).toHaveLength(1);
    expect(stageLogs[0]?.fields).toMatchObject({ stage: "architecture", cacheHitRatio: 0.8, calls: 1 });
  });
});
