// covers: AREA-PLAN — degraded outline is used when the model fails
import { describe, expect, it } from "vitest";
import { extractDomainOutline } from "../../src/pipeline/spec-expansion-stage.js";

const decisions = [
  { nodeId: "d1", criterionId: "product.purpose", title: "Purpose", text: "A booking app", value: "A booking app", status: "settled", rawBasis: "explicit" },
] as never;

describe("P02: a failing domain-outline model is reported, not swallowed", () => {
  it("calls onDegraded with domain_outline and the error, and still returns null", async () => {
    const degraded: Array<{ part: string; error: unknown }> = [];
    const gateway = {
      adapterForRole: () => ({
        completeJson: () => Promise.reject(Object.assign(new Error("provider down"), { code: "E_DOWN" })),
      }),
    } as never;
    const outline = await extractDomainOutline({
      title: "App",
      decisions,
      developerTurnsText: "",
      modelGateway: gateway,
      onDegraded: (part, error) => degraded.push({ part, error }),
    });
    expect(outline).toBeNull();
    expect(degraded).toHaveLength(1);
    expect(degraded[0]!.part).toBe("domain_outline");
    expect((degraded[0]!.error as Error).message).toBe("provider down");
  });

  it("marks an unusable answer as degraded too, and reports nothing when there is no gateway", async () => {
    const degraded: string[] = [];
    const gateway = { adapterForRole: () => ({ completeJson: async () => ({ parsed: { nonsense: true } }) }) } as never;
    await extractDomainOutline({ title: "App", decisions, developerTurnsText: "", modelGateway: gateway, onDegraded: (part) => degraded.push(part) });
    expect(degraded).toEqual(["domain_outline"]);
    const none: string[] = [];
    await extractDomainOutline({ title: "App", decisions, developerTurnsText: "", modelGateway: undefined, onDegraded: (part) => none.push(part) });
    expect(none).toEqual([]);
  });
});
