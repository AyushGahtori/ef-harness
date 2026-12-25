import { describe, expect, it } from "vitest";
import { preflightBuild } from "../../src/execution/build-preflight.js";
import { nodeProblem } from "../../src/execution/required-tools.js";
import { tempDir } from "@ef-harness/test-kit";

const ok = { toolCheck: () => null, freeMemoryBytes: () => Number.POSITIVE_INFINITY, freeDiskBytes: () => null };

describe("an older Node on the person's computer", () => {
  it("is named before a build, with the version needed and where to get it", async () => {
    const said = await nodeProblem({ own: "22.13.1", onPath: async () => null });
    expect(said).toContain("22.13.1");
    expect(said).toContain("22.15");
    expect(said).toContain("https://nodejs.org");
    expect(await nodeProblem({ own: "24.16.0", onPath: async () => "v20.11.0" })).toContain("20.11.0");
  });

  it("is nothing to say for a new enough Node, or when none is on the PATH", async () => {
    expect(await nodeProblem({ own: "22.15.0", onPath: async () => "v24.1.0" })).toBeNull();
    expect(await nodeProblem({ own: "24.16.0", onPath: async () => null })).toBeNull();
    expect(await nodeProblem()).toBeNull();
  });

  it("stops the build in the checks, before anything changes", async () => {
    await expect(preflightBuild(tempDir("old-node"), { ...ok, nodeCheck: async () => "Node is too old." })).rejects.toThrow("Node is too old.");
  });
});
