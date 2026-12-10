// covers: AREA-VERIFY — two independent tasks should run in one wave
import { afterEach, describe, expect, it } from "vitest";
import { isAncestor, revParse } from "../../src/feature-branches/git.js";
import type { Harness } from "./fixture.js";
import { copiedHarness } from "./system-harness.js";

const open: Harness[] = [];

afterEach(() => {
  for (const harness of open.splice(0)) harness.close();
});

describe("three simultaneous feature branches", () => {
  it("two independent tasks should run in one wave", async () => {
    const harness = copiedHarness();
    open.push(harness);
    const waveId = "wave-3";
    await harness.manager.openFeature({ featureId: "F-TaskA", featureSlug: "F-TaskA", waveId });
    await harness.manager.openFeature({ featureId: "F-TaskB", featureSlug: "F-TaskB", waveId });
    expect(harness.manager.listActive()).toHaveLength(2);
    expect(harness.manager.read("F-TaskA").waveId).toBe(waveId);
    expect(harness.manager.read("F-TaskB").waveId).toBe(waveId);

    const integration = revParse(harness.repo, harness.manager.integrationRef);
    const shaA = harness.manager.commitFeatureFiles(
      "F-TaskA",
      { "src/menu/menu.ts": "export const menu = 1;\n" },
      "task a",
    );
    const shaB = harness.manager.commitFeatureFiles(
      "F-TaskB",
      { "src/orders/order.ts": "export const order = 1;\n" },
      "task b",
    );
    expect(shaA).not.toBe(shaB);
    expect(isAncestor(harness.repo, integration, shaA)).toBe(true);
    expect(isAncestor(harness.repo, integration, shaB)).toBe(true);

    const worktreeA = harness.manager.read("F-TaskA").worktreePath ?? "";
    const worktreeB = harness.manager.read("F-TaskB").worktreePath ?? "";
    expect(worktreeA).not.toBe(worktreeB);
    expect(revParse(harness.repo, harness.manager.integrationRef)).toBe(integration);

    harness.manager.beginTurn("F-TaskA", "leaf-a");
    harness.manager.beginTurn("F-TaskB", "leaf-b");
    expect(harness.manager.runningTurnCount("F-TaskA")).toBe(1);
    expect(harness.manager.runningTurnCount("F-TaskB")).toBe(1);
  });
});