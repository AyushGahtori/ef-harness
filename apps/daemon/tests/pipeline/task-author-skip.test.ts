// covers: AREA-COST — a templated feature or a failed key read does not start task authoring
import { describe, expect, it } from "vitest";
import { startAuthorTaskDetails } from "../../src/pipeline/planning-feature-model.js";

describe("task author start", () => {
  it("does not call author when a feature is templated", async () => {
    let authorCalls = 0;
    const decision = await startAuthorTaskDetails({
      templated: true,
      readKey: async () => "ok",
      author: async () => {
        authorCalls += 1;
      },
    });
    expect(decision.started).toBe(false);
    expect(authorCalls).toBe(0);
  });

  it("reads the key twice and does not call author when both reads fail", async () => {
    let reads = 0;
    let authorCalls = 0;
    const decision = await startAuthorTaskDetails({
      templated: false,
      readKey: async () => {
        reads += 1;
        throw new Error("vault");
      },
      author: async () => {
        authorCalls += 1;
      },
    });
    expect(reads).toBe(2);
    expect(decision.keyAttempts).toBe(2);
    expect(decision.started).toBe(false);
    expect(authorCalls).toBe(0);
  });

  it("calls author when the key read succeeds and nothing is templated", async () => {
    let authorCalls = 0;
    const decision = await startAuthorTaskDetails({
      templated: false,
      readKey: async () => "ok",
      author: async () => {
        authorCalls += 1;
      },
    });
    expect(decision.started).toBe(true);
    expect(authorCalls).toBe(1);
    expect(decision.keyAttempts).toBe(1);
  });
});
