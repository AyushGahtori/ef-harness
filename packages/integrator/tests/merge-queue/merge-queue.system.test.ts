// covers: AREA-VERIFY — drains in priority order with no-ff trailers, a 7-condition DONE commit, and a preview reload
import { afterEach, describe, expect, it } from "vitest";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { INTEGRATION_REF } from "../../src/merge-queue/constants.js";
import { revParse, runGit } from "../../src/merge-queue/git.js";
import { cleanupRoots, addFeature, featureTree, passingSnapshot, request, withQueue, merges, ancestor } from "./support.js";

afterEach(() => {
  cleanupRoots();
});

describe("project merge queue", () => {
  it(
    "drains in priority order with no-ff trailers, a 7-condition DONE commit, and a preview reload",
    async () => {
      await withQueue(
        undefined,
        undefined,
        async ({ root, repo, queue }) => {
          const before = queue.integrationSha();
          addFeature(repo, "F-Low", featureTree("F-Low"));
          addFeature(repo, "F-High", featureTree("F-High"));
          queue.enqueue({ ...request("F-Low"), priority: 1 });
          queue.enqueue({ ...request("F-High", passingSnapshot("F-High")), priority: 9 });
          const report = await queue.drain();
          expect(report.blocked).toBeNull();
          expect(report.evicted).toEqual([]);
          expect(report.landed.map((item) => item.featureId)).toEqual(["F-High", "F-Low"]);
          for (const landed of report.landed) {
            expect(landed.done).toBe(true);
            expect(landed.failedConditions).toEqual([]);
            expect(landed.parents).toHaveLength(2);
            expect(landed.trailers.feature).toBe(landed.featureId);
            expect(landed.trailers.tasks).toEqual([`T-${landed.featureId}`]);
            expect(landed.trailers.checksPassed).toMatch(/^[a-f0-9]{64}$/);
          }
          const history = merges(repo);
          expect(history.map((item) => item.feature)).toEqual(["F-High", "F-Low"]);
          expect(history.every((item) => item.parents.length === 2)).toBe(true);
          expect(ancestor(repo, before, queue.integrationSha())).toBe(true);
          expect(ancestor(repo, revParse(repo, "refs/heads/harness/f/F-High"), queue.integrationSha())).toBe(true);
          expect(queue.runtimeState("F-High")).toBe("DONE");
          expect(queue.runtimeState("F-Low")).toBe("DONE");
          const preview = queue.events().filter((event) => event.kind === "preview-reload");
          expect(preview.length).toBeGreaterThan(0);
          expect(preview.at(-1)?.payload).toContain("\"restartPreview\":true");
          expect(queue.events().some((event) => event.kind === "FeatureCompleted")).toBe(true);
          const fastForwardable = runGit(repo, [
            "merge-base",
            "--is-ancestor",
            before,
            "refs/heads/harness/f/F-High",
          ]);
          expect(fastForwardable.status).toBe(0);
          expect(revParse(path.join(root, "preview"), "HEAD")).toBe(queue.integrationSha());
        },
        true,
      );
    },
  );

});
