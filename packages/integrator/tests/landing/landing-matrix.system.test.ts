// covers: AREA-VERIFY — Path A: clean fast-forward merge lands harness/integration onto main
import { describe, expect, it } from "vitest";
import { SafeLandingPreFlightAnalyzer, ZeroStashLandingExecutor } from "../../src/landing/index.js";
import {
  advanceHarness,
  ensureHarnessIntegration,
  initRepo,
  makeSandbox,
  removeSandbox,
  stashListEmpty,
} from "./helpers.js";

Object.assign(process.env, {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_COUNT: "4",
  GIT_CONFIG_KEY_0: "gc.auto",
  GIT_CONFIG_VALUE_0: "0",
  GIT_CONFIG_KEY_1: "maintenance.auto",
  GIT_CONFIG_VALUE_1: "false",
  GIT_CONFIG_KEY_2: "core.fsync",
  GIT_CONFIG_VALUE_2: "none",
  GIT_CONFIG_KEY_3: "core.fscache",
  GIT_CONFIG_VALUE_3: "true",
});

describe("landing matrix (system core)", () => {
  it("Path A: clean fast-forward merge lands harness/integration onto main", async () => {
    const sandbox = makeSandbox();
    const repo = initRepo(sandbox);
    try {
      ensureHarnessIntegration(repo, sandbox);
      const harnessSha = advanceHarness(repo, sandbox, "src/api/orders.ts", "export const x = 1;\n");
      const analyzer = new SafeLandingPreFlightAnalyzer();
      const report = await analyzer.analyze({ repoPath: repo, targetBranch: "main" });
      expect(report.path).toBe("A");
      expect(report.workingTreeClean).toBe(true);
      const executor = new ZeroStashLandingExecutor();
      const result = await executor.execute({ repoPath: repo, targetBranch: "main", featureSlug: "kitchen-orders" });
      expect(result.ok).toBe(true);
      expect(result.landedSha).toBe(harnessSha);
      expect(stashListEmpty(repo, sandbox)).toBe(true);
      expect(executor.verifyZeroForbiddenGitInvocations()).toBe(true);
    } finally {
      removeSandbox(sandbox.root);
    }
  });
});
