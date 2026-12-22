// covers: AREA-PLAN — before Start build, a plan that will not fit under the spend cap says so
import { describe, expect, it } from "vitest";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { buildCostForecast } from "../../src/pipeline/pipeline-orchestrator-execute.js";

describe("the estimate next to the cap", () => {
  it("a $17 build under the $10 cap will not fit; raising the cap clears it", () => {
    const gateway = createModelGateway({ projectId: "proj-cost" });

    const before = buildCostForecast(gateway, 113);
    expect(before).toMatchObject({ estimatedBuildCostUsd: 16.95, spentSoFarUsd: 0, projectCapUsd: 10, willExceedCap: true, recommendedCapUsd: 25 });

    // What `budget.setCap` does with the recommended amount.
    gateway.setBudgetCapMicroUsd(before.recommendedCapUsd * 1_000_000);
    expect(buildCostForecast(gateway, 113)).toMatchObject({ projectCapUsd: 25, willExceedCap: false, recommendedCapUsd: 25 });
  });

  it("a small build fits and asks for nothing", () => {
    const gateway = createModelGateway({ projectId: "proj-small" });
    expect(buildCostForecast(gateway, 12)).toMatchObject({ estimatedBuildCostUsd: 1.8, willExceedCap: false, recommendedCapUsd: 10 });
  });
});
