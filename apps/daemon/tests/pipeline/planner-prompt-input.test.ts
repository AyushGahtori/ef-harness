// covers: AREA-DAEMON-FEAT — the feature planner is sent each contract and behaviour once
import { describe, expect, it } from "vitest";
import { plannerPromptInput } from "../../src/pipeline/planner-prompt-input.js";

describe("the feature planner input", () => {
  const statuses = [{ code: 201, when: "order created" }];
  const input = {
    contracts: [{ id: "contract:create-order", route: "/api/orders", requestType: "{ size: string }", responseType: "{ order: Row }", schemaText: "creates", statuses }],
    requirements: [
      { id: "LEAFGROUP-001", ears: "When saved, keep it.", oracleSketch: "Verify the 26 grouped behaviors: Verify When saved, keep it. succeeds." },
      { id: "R-2", ears: "Show it.", oracleSketch: "Open the list and read the order." },
    ],
    architectureContext: {
      featureRoot: "src/orders",
      contracts: [{ id: "contract:create-order", route: "/api/orders", responseType: "{ order: Row }", schemaText: "creates" }],
      ownedEndpoints: [{ contractId: "contract:create-order", method: "POST", route: "/api/orders", responseType: "{ order: Row }", statuses }],
    },
  };

  it("keeps every fact and says it once", () => {
    const text = JSON.stringify(plannerPromptInput(input));
    for (const fact of ["{ order: Row }", "order created", "creates", "When saved, keep it."]) {
      expect(text.split(fact).length - 1, fact).toBe(1);
    }
    expect(text).toContain("{ size: string }");
    expect(text).toContain("Open the list and read the order.");
    expect(input.requirements[0]!.oracleSketch).toContain("grouped");
  });

  it("leaves a contract list it cannot match", () => {
    const other = { contracts: [], architectureContext: { contracts: [{ id: "contract:x" }] } };
    expect(plannerPromptInput(other)).toEqual(other);
  });
});
