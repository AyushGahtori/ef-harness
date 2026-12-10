// covers: AREA-VERIFY — lands sidecar-only features with zero model calls and synthesizes barrel and dependencies (release: moved out of the system budget)
import { afterAll, describe, expect, it } from "vitest";
import path from "node:path";
import { TIER0_RECEIPT_KIND } from "../../src/merge-queue/constants.js";
import { cleanupRoots, addFeature, featureTree, request, sidecar, withQueue, show } from "./tier0-queue-support.js";
afterAll(() => {
  cleanupRoots();
});

describe("Tier-0 pre-step in ProjectMergeQueue", () => {
  it("lands sidecar-only features with zero model calls and synthesizes barrel and dependencies", async () => {
    await withQueue(undefined, async ({ repo, queue, calls }) => {
      addFeature(repo, "F-Billing", featureTree("F-Billing", {
        "packages/app/src/billing.ts": "export const bill = 1;\n",
        ".harness/exports/T-F-Billing.json": sidecar("T-F-Billing", "./billing.js", "bill", ["stripe", "^17.5.0"]),
      }));
      addFeature(repo, "F-Mail", featureTree("F-Mail", {
        "packages/app/src/mail.ts": "export const mail = 1;\n",
        ".harness/exports/T-F-Mail.json": sidecar("T-F-Mail", "./mail.js", "mail", ["nodemailer", "^6.9.0"]),
      }));
      queue.enqueue(request("F-Billing"));
      queue.enqueue(request("F-Mail"));
      const report = await queue.drain();
      expect(report.evicted).toEqual([]);
      expect(report.landed.map((item) => item.featureId).sort()).toEqual(["F-Billing", "F-Mail"]);
      expect(calls()).toBe(0);
      const barrel = show(repo, "harness/integration:packages/app/src/index.ts");
      expect(barrel).toContain('export { core } from "./core.js";');
      expect(barrel).toContain('export { bill } from "./billing.js";');
      expect(barrel).toContain('export { mail } from "./mail.js";');
      const manifest = JSON.parse(show(repo, "harness/integration:packages/app/package.json")) as { dependencies: Record<string, string> };
      expect(manifest.dependencies).toEqual({ nodemailer: "^6.9.0", stripe: "^17.5.0", zod: "^3.0.0" });
      const receipts = report.tier0Receipts ?? [];
      expect(receipts.map((receipt) => receipt.mode)).toEqual(["tier0_auto", "tier0_auto"]);
      expect(receipts.every((receipt) => receipt.integratorModelCalls === 0)).toBe(true);
      expect(receipts.flatMap((receipt) => receipt.synthesizedPaths)).toContain("packages/app/src/index.ts");
      expect(queue.events().filter((event) => event.kind === TIER0_RECEIPT_KIND)).toHaveLength(2);
    });
  });

  it("repairs a package.json conflict between two branches without the model", async () => {
    await withQueue(undefined, async ({ repo, queue, calls }) => {
      const withDep = (name: string, range: string): string =>
        `${JSON.stringify({ name: "@acme/app", version: "1.0.0", dependencies: { zod: "^3.0.0", [name]: range } }, null, 2)}\n`;
      addFeature(repo, "F-A", featureTree("F-A", { "packages/app/package.json": withDep("chalk", "^5.3.0") }));
      addFeature(repo, "F-B", featureTree("F-B", { "packages/app/package.json": withDep("stripe", "^17.5.0") }));
      queue.enqueue(request("F-A"));
      queue.enqueue(request("F-B"));
      const report = await queue.drain();
      expect(report.evicted).toEqual([]);
      expect(report.landed.map((item) => item.featureId)).toEqual(["F-A", "F-B"]);
      expect(calls()).toBe(0);
      const manifest = JSON.parse(show(repo, "harness/integration:packages/app/package.json")) as { dependencies: Record<string, string> };
      expect(manifest.dependencies).toEqual({ chalk: "^5.3.0", stripe: "^17.5.0", zod: "^3.0.0" });
      const second = report.tier0Receipts?.find((receipt) => receipt.featureId === "F-B");
      expect(second).toMatchObject({
        mode: "tier0_auto",
        repairedConflictPaths: ["packages/app/package.json"],
        unresolvedConflictPaths: [],
      });
    });
  });

  it("records radar hits by default and evicts on them when asked", async () => {
    const tree = featureTree("F-View", { "apps/renderer/src/view.tsx": 'import { readFileSync } from "node:fs";\nexport const v = readFileSync;\n' });
    await withQueue(undefined, async ({ repo, queue }) => {
      addFeature(repo, "F-View", tree);
      queue.enqueue(request("F-View"));
      const report = await queue.drain();
      expect(report.landed.map((item) => item.featureId)).toEqual(["F-View"]);
      expect(report.tier0Receipts?.[0]).toMatchObject({
        mode: "tier0_with_findings",
        rejectionReasons: ["radar_hits_nonzero"],
        radarHits: [{ ruleId: "R4_NODE_BUILTIN_IN_BROWSER_RENDERER", path: "apps/renderer/src/view.tsx", line: 1, severity: "CRITICAL" }],
      });
    });
    await withQueue({ radarPolicy: "evict" }, async ({ repo, queue }) => {
      addFeature(repo, "F-View", tree);
      const before = queue.integrationSha();
      queue.enqueue(request("F-View"));
      const report = await queue.drain();
      expect(report.landed).toEqual([]);
      expect(report.evicted[0]).toMatchObject({ featureId: "F-View", kind: "gate" });
      expect(report.evicted[0]?.trace).toContain("R4_NODE_BUILTIN_IN_BROWSER_RENDERER apps/renderer/src/view.tsx:1");
      expect(queue.integrationSha()).toBe(before);
    });
  });

  it("refuses a branch whose sidecar collides with a landed export", async () => {
    await withQueue(undefined, async ({ repo, queue, calls }) => {
      addFeature(repo, "F-One", featureTree("F-One", {
        "packages/app/src/one.ts": "export const shared = 1;\n",
        ".harness/exports/T-F-One.json": sidecar("T-F-One", "./one.js", "shared"),
      }));
      addFeature(repo, "F-Two", featureTree("F-Two", {
        "packages/app/src/two.ts": "export const shared = 2;\n",
        ".harness/exports/T-F-Two.json": sidecar("T-F-Two", "./two.js", "shared"),
      }));
      queue.enqueue(request("F-One"));
      queue.enqueue(request("F-Two"));
      const report = await queue.drain();
      expect(report.landed.map((item) => item.featureId)).toEqual(["F-One"]);
      expect(report.evicted.map((item) => item.featureId)).toEqual(["F-Two"]);
      expect(report.evicted[0]?.trace).toContain("sidecar_synthesis_conflict");
      expect(report.evicted[0]?.trace).toContain("shared is exported from both ./one.js and ./two.js");
      expect(calls()).toBe(0);
    });
  });
});
