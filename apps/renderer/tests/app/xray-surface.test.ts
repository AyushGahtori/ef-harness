import { describe, expect, it } from "vitest";
import { parseEmbedParams } from "../../src/app/embed.js";
import { renderXrayCard, renderXrayTabSurface, type XraySnapshotView } from "../../src/app/xray-surface.js";
import { CENTER_TABS, isCenterTabId } from "../../src/shell/types.js";

const SAMPLE_XRAY: XraySnapshotView = {
  schema: "brownfield-xray@1",
  generatedAtMs: 1_700_000_000_000,
  commitSha: "abc123456789",
  areas: [
    {
      id: "brownfield:app-area:auth",
      name: "auth",
      slug: "auth",
      fileCount: 4,
      symbolCount: 12,
      keyFiles: ["src/auth/login.ts"],
      componentNodeIds: ["comp-auth"],
      health: "healthy",
      anomalies: [],
      disposition: "keep_verified",
      suggestedDisposition: "keep_verified",
    },
    {
      id: "brownfield:app-area:billing",
      name: "billing",
      slug: "billing",
      fileCount: 3,
      symbolCount: 5,
      keyFiles: ["src/billing/checkout.ts"],
      componentNodeIds: [],
      health: "broken",
      anomalies: [
        {
          id: "a1",
          kind: "broken_test",
          severity: "high",
          message: "Checkout test failed",
        },
      ],
      disposition: "undecided",
      suggestedDisposition: "partial_complete",
    },
  ],
  summary: {
    totalAreas: 2,
    healthy: 1,
    degraded: 0,
    broken: 1,
    unknown: 0,
    totalAnomalies: 1,
  },
};

describe("xray renderer surface and embed mode", () => {
  it("registers xray in CENTER_TABS and accepts ?embed=1&tab=xray", () => {
    expect(isCenterTabId("xray")).toBe(true);
    expect(CENTER_TABS.some((t) => t.id === "xray")).toBe(true);
    const embed = parseEmbedParams("?embed=1&tab=xray&project=proj-1&theme=dark");
    expect(embed).toEqual({
      tab: "xray",
      projectId: "proj-1",
      theme: "dark",
    });
  });

  it("renders X-Ray card and full X-Ray table safely", () => {
    const emptyCard = renderXrayCard(null);
    expect(emptyCard).toContain('data-xray-empty="true"');

    const html = renderXrayTabSurface(SAMPLE_XRAY);
    expect(html).toContain('data-xray-areas="2"');
    expect(html).toContain("brownfield:app-area:auth");
    expect(html).toContain("keep_verified");
    expect(html).toContain("Checkout test failed");
  });
});
