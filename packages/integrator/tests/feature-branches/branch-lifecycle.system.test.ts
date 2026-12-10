// covers: AREA-VERIFY — prunes a landed ref only after it is reachable and no leaf slot is running
import { afterEach, describe, expect, it } from "vitest";
import { PruneRefusedError } from "../../src/feature-branches/index.js";
import { catFileType, isAncestor, tryRevParse } from "../../src/feature-branches/git.js";
import { landFeature, type Harness } from "./fixture.js";
import { copiedHarness } from "./system-harness.js";

const open: Harness[] = [];

afterEach(() => {
  for (const harness of open.splice(0)) harness.close();
});

describe("parallel feature branch lifecycle", () => {
  it("prunes a landed ref only after it is reachable and no leaf slot is running", async () => {
    const harness = copiedHarness();
    open.push(harness);
    const { repo, manager } = harness;
    await manager.openFeature({ featureId: "F-A", featureSlug: "F-A", waveId: "wave-3" });
    const sha = manager.commitFeatureFiles("F-A", { "src/menu/tags.ts": "export const tags = true;\n" }, "tags");
    expect(() => manager.pruneLanded("F-A")).toThrow(PruneRefusedError);
    const landed = landFeature(repo, manager.read("F-A").ref, manager.integrationRef);
    expect(isAncestor(repo, sha, landed)).toBe(true);
    manager.beginTurn("F-A", "leaf-1");
    manager.markMergeQueueLanded("F-A", landed);
    expect(manager.read("F-A").status).toBe("landed");
    expect(manager.read("F-A").landedByTask).toBe(111);
    expect(() => manager.pruneLanded("F-A")).toThrow(/Leaf worktree/);
    manager.releaseLeaf("F-A", "leaf-1");
    manager.pruneLanded("F-A");
    expect(manager.read("F-A").status).toBe("pruned");
    expect(tryRevParse(repo, "refs/heads/harness/f/F-A")).toBeNull();
    expect(manager.pool.forFeature("F-A")).toEqual([]);
    expect(catFileType(repo, sha)).toBe("commit");
  });
});
