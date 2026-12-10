// covers: AREA-VERIFY — skips all stages for CLI projects
import { describe, expect, it } from "vitest";

import { ApprovedScreenshotRegressionRunner } from "../../src/ui-checks/approved-screenshot-regression-runner.js";
import { InMemoryCasStore } from "../../src/ui-checks/cas-store.js";
import { UiConsistencyPipeline } from "../../src/ui-checks/ui-consistency-pipeline.js";
import {
  COMPLIANT_FILES,
  COMPLIANT_ROUTE_AUDITS,
  COMPLIANT_RHYTHM,
  compliantScreenshot,
} from "./fixtures.js";

describe("cli skip and screenshot flake tolerance", () => {
  it("skips all stages for CLI projects", async () => {
    const pipeline = new UiConsistencyPipeline();
    const result = await pipeline.run({
      projectKind: "cli",
      files: [{ path: "src/cli.ts", contents: "export function main() {}\n" }],
    });
    expect(result.status).toBe("not_applicable_no_ui");
    expect(result.stages.every((stage) => stage.status === "not_applicable_no_ui")).toBe(true);
    expect(result.totalDurationMs).toBeGreaterThanOrEqual(0);
  });

  it("respects taste budget skip after deterministic pass", async () => {
    const pipeline = new UiConsistencyPipeline();
    const result = await pipeline.run({
      projectKind: "ui",
      darkModeEnabled: true,
      files: COMPLIANT_FILES,
      routeAudits: COMPLIANT_ROUTE_AUDITS,
      rhythmMetrics: COMPLIANT_RHYTHM,
      tasteReviewBudgetOk: false,
    });
    expect(result.status).toBe("passed");
    expect(result.tasteReview?.status).toBe("skipped_no_budget");
  });

  it("exposes Windows sub-pixel tolerance constants", () => {
    const cas = new InMemoryCasStore();
    const runner = new ApprovedScreenshotRegressionRunner(cas);
    const nearly = compliantScreenshot();
    const variant = compliantScreenshot();
    const offset = 4;
    variant.pixels[offset] = variant.pixels[offset]! + 1;
    const compared = runner.runOne({
      route: "/orders",
      viewportId: "desktop",
      theme: "light",
      actual: variant,
      approvedBaseline: nearly,
    });
    expect(compared.findings).toEqual([]);
  });
});