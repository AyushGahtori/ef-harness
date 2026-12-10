// covers: AREA-UI — the honest usage view pages 10000 receipts through a virtualized window (release: timing budget, not a fast test)
import { describe, expect, it } from "vitest";
import { HonestUsageAnalyticsView, renderAnalyticsHtml, TelemetryReceiptStore, type UsageReceipt } from "../../src/connections/index.js";

function receipt(overrides: Partial<UsageReceipt> & Pick<UsageReceipt, "timestamp" | "currency">): UsageReceipt {
  return {
    project: "Harbor",
    feature: "billing",
    taskId: `task-${overrides.timestamp}`,
    role: "senior",
    connection: "openai",
    model: "gpt-test",
    phase: "coding",
    inputTokens: 10,
    cachedTokens: 1,
    outputTokens: 4,
    reasoningTokens: 2,
    costMicroUsd: 0,
    windowDeltaPpm: 0,
    premiumRequests: 0,
    tokPerSec: 0,
    gpuMs: 0,
    pricingSource: "estimated",
    priceTableVersion: "7",
    provider: "openai",
    kModel: "",
    windowKind: "5h",
    allowanceUsedPpm: 0,
    resetAt: 0,
    ...overrides,
  };
}

describe("HonestUsageAnalyticsView paging", () => {
  it("pages 10000 receipts with a virtualized window in under 50 ms", () => {
    const store = new TelemetryReceiptStore();
    const rows: UsageReceipt[] = [];
    for (let index = 0; index < 10_000; index += 1) {
      rows.push(
        receipt({
          timestamp: index + 1,
          currency: "micro_usd",
          taskId: `bulk-${index}`,
          project: index % 2 === 0 ? "Harbor" : "Pier",
          inputTokens: 8,
          cachedTokens: 0,
          outputTokens: 2,
          reasoningTokens: 0,
          costMicroUsd: 10,
        }),
      );
    }
    store.insert(rows);
    const view = new HonestUsageAnalyticsView(store, { nowMs: 20_000, pageSize: 80, viewportRows: 40 });
    const started = performance.now();
    const model = view.load();
    const html = renderAnalyticsHtml(model);
    const elapsed = performance.now() - started;
    expect(model.receipts.total).toBe(10_000);
    expect(model.receipts.rendered).toHaveLength(40);
    expect(html).toContain('data-rendered-rows="40"');
    expect(html.match(/data-task="/g)?.length).toBe(40);
    expect(elapsed).toBeLessThan(50);
    view.setSearch("Pier");
    const filtered = view.load();
    expect(filtered.receipts.total).toBe(5_000);
    expect(filtered.receipts.rendered.every((row) => row.project === "Pier")).toBe(true);
    store.close();
  });
});
