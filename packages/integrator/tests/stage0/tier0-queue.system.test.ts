// covers: AREA-VERIFY — lands sidecar-only features with zero model calls and synthesizes barrel and dependencies (core: fast enough for the system budget)
import { afterAll, describe, expect, it } from "vitest";
import path from "node:path";
import { cleanupRoots, addFeature, featureTree, request, sidecar, withQueue, show } from "./tier0-queue-support.js";
afterAll(() => {
  cleanupRoots();
});

describe("Tier-0 pre-step in ProjectMergeQueue", () => {
  it("leaves the plain merge path untouched when stage 0 is disabled", async () => {
    await withQueue({ enabled: false }, async ({ repo, queue }) => {
      addFeature(repo, "F-Off", featureTree("F-Off", {
        "packages/app/src/off.ts": "export const off = 1;\n",
        ".harness/exports/T-F-Off.json": sidecar("T-F-Off", "./off.js", "off"),
      }));
      queue.enqueue(request("F-Off"));
      const report = await queue.drain();
      expect(report.landed.map((item) => item.featureId)).toEqual(["F-Off"]);
      expect(report.tier0Receipts).toEqual([]);
      expect(show(repo, "harness/integration:packages/app/src/index.ts")).toBe('export { core } from "./core.js";\n');
    });
  });
});
