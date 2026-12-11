// covers: AREA-BROWN — clusterAppAreas: clusters files deterministically into app_area clusters with health, anomalies, and compon
import { describe, expect, it } from "vitest";
import { xray } from "../../src/index.js";

describe("clusterAppAreas", () => {
  it("clusters files deterministically into app_area clusters with health, anomalies, and component links", () => {
    const snapshot = xray.clusterAppAreas({
      commitSha: "abc1234",
      generatedAtMs: 1_700_000_000_000,
      files: [
        { path: "src/auth/login.ts", symbolCount: 4, pageRank: 0.9 },
        { path: "src/auth/login.test.ts", symbolCount: 2, pageRank: 0.2, isTest: true },
        { path: "src/billing/checkout.ts", symbolCount: 3, pageRank: 0.8 },
        { path: "src/billing/webhook.ts", symbolCount: 0, pageRank: 0.4 },
        { path: "packages/shared/index.ts", symbolCount: 5, pageRank: 0.7 },
      ],
      debt: [
        {
          fingerprint: "fp-1",
          path: "src/billing/checkout.ts",
          ruleId: "empty-catch-block",
          line: 42,
          status: "open",
        },
      ],
      components: [
        { id: "comp-auth", title: "auth", path: "src/auth/login.ts" },
        { id: "comp-billing", title: "billing", path: "src/billing" },
      ],
    });

    expect(snapshot.schema).toBe("brownfield-xray@1");
    expect(snapshot.summary.totalAreas).toBe(3);

    const auth = snapshot.areas.find((a) => a.name === "auth");
    expect(auth).toBeDefined();
    expect(auth?.health).toBe("healthy");
    expect(auth?.suggestedDisposition).toBe("keep_verified");
    expect(auth?.componentNodeIds).toEqual(["comp-auth"]);
    expect(auth?.anomalies).toEqual([]);

    const billing = snapshot.areas.find((a) => a.name === "billing");
    expect(billing).toBeDefined();
    expect(billing?.health).toBe("degraded");
    expect(billing?.suggestedDisposition).toBe("partial_complete");
    expect(billing?.componentNodeIds).toEqual(["comp-billing"]);
    expect(billing?.anomalies.map((a) => a.kind)).toEqual([
      "baseline_debt",
      "no_tests",
      "stub_or_empty",
    ]);
  });

  it("marks an area broken when high-severity debt or broken test occurs", () => {
    const snapshot = xray.clusterAppAreas({
      commitSha: "def5678",
      files: [
        { path: "src/payments/charge.ts", symbolCount: 2, pageRank: 0.5 },
        { path: "src/payments/charge.test.ts", symbolCount: 1, isTest: true },
      ],
      testHealth: {
        status: "broken",
        failingPaths: ["src/payments/charge.test.ts"],
      },
    });

    expect(snapshot.areas[0]?.health).toBe("broken");
    expect(snapshot.areas[0]?.anomalies.some((a) => a.kind === "broken_test")).toBe(true);
  });
});
