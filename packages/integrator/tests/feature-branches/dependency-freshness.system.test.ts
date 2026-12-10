// covers: AREA-VERIFY — waits for the leaf boundary when a lockfile lands and never rewrites the running SHA
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DependencyIntentAggregator,
  LocalSupplyChainGate,
  PNPM_LOCKFILE_ONLY_ARGS,
  SmartBranchFreshnessSync,
} from "../../src/feature-branches/index.js";
import type { DependencyIntent } from "../../src/feature-branches/index.js";
import { isAncestor, porcelain, revParse } from "../../src/feature-branches/git.js";
import { writeSyntheticLockfile, type Harness } from "./fixture.js";
import { copiedHarness } from "./system-harness.js";

const open: Harness[] = [];

afterEach(() => {
  for (const harness of open.splice(0)) harness.close();
});

function intent(featureId: string, packageName: string, versionRange: string): DependencyIntent {
  return {
    featureId,
    packageName,
    versionRange,
    devOnly: false,
    rationale: `${featureId} needs ${packageName} for typed feature boundaries`,
  };
}

describe("dependency intent aggregation", () => {
  it("waits for the leaf boundary when a lockfile lands and never rewrites the running SHA", async () => {
    const harness = copiedHarness();
    open.push(harness);
    await harness.manager.openFeature({ featureId: "F-B", featureSlug: "F-B", waveId: "wave-3" });
    const own = harness.manager.commitFeatureFiles("F-B", { "src/orders/order.ts": "export const order = 1;\n" }, "orders");
    harness.manager.beginTurn("F-B", "leaf-1");
    const freshness = new SmartBranchFreshnessSync(harness.manager);
    let installs = 0;
    const aggregator = new DependencyIntentAggregator({
      repo: harness.repo,
      state: harness.state,
      worktreeRoot: path.join(harness.root, "wt"),
      branches: harness.manager,
      freshness,
      supplyChain: new LocalSupplyChainGate(),
      installer: {
        install(cwd: string) {
          installs += 1;
          writeSyntheticLockfile(cwd);
        },
      },
    });
    const result = await aggregator.aggregate([intent("F-Menu", "zod", "^3.23.0")]);
    expect(result.status).toBe("applied");
    expect(result.lockfileCommand).toEqual([...PNPM_LOCKFILE_ONLY_ARGS]);
    expect(installs).toBe(1);
    expect(result.propagated).toEqual([{ featureId: "F-B", action: "deferred" }]);
    expect(harness.manager.read("F-B").headSha).toBe(own);
    expect(harness.manager.read("F-B").status).toBe("sync_scheduled");
    expect(porcelain(harness.manager.read("F-B").worktreePath ?? "").trim()).toBe("");
    harness.manager.endTurn("F-B", "leaf-1");
    const applied = await freshness.applyDue("F-B");
    expect(applied.action).toBe("synced");
    if (applied.action !== "synced") return;
    expect(applied.outcome.method).toBe("merge");
    expect(applied.outcome.pinnedBaseCommitSha).toBe(harness.manager.read("F-B").pinnedBaseCommitSha);
    expect(isAncestor(harness.repo, own, applied.outcome.newHead)).toBe(true);
    expect(revParse(harness.manager.read("F-B").worktreePath ?? harness.repo, "HEAD")).toBe(applied.outcome.newHead);
    aggregator.close();
  });
});
