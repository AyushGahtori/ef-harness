// covers: AREA-UNDO — a feature that was undone before is known as removed
import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FeatureUndoEngine } from "@ef-harness/integrator";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import { removedAlready } from "../../src/rpc/undo-rpc.js";

describe("undo pressed again", () => {
  it("knows the feature is already gone", () => {
    const repo = tempDir("ef-undo-twice");
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const port = { repo, stateFile: path.join(tempDir("ef-undo-state"), "state.db") };
    const engine = new FeatureUndoEngine(port);
    engine.graph.registerFeature({ featureId: "F-1", title: "One", lifecycle: "DONE", branch: "harness/f/F-1", mergeSha: "abc", landed: true });
    expect(removedAlready(port, "F-1")).toBe(false);
    engine.graph.markUndone("F-1");
    engine.close();
    expect(removedAlready(port, "F-1")).toBe(true);
  });
});
