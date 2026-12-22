// covers: AREA-PLAN — planner prompt is stable across runs
import { describe, expect, it } from "vitest";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";

interface CapturedTurn {
  readonly systemPrompt?: string;
  readonly zone2?: string;
  readonly messages: readonly { readonly role: string; readonly text: string }[];
}

describe("feature planner prompt stability", () => {
  it("keeps the system prompt byte-identical between the first call and the repair call", async () => {
    const turns: CapturedTurn[] = [];
    const adapter = {
      async completeTurn(input: CapturedTurn) {
        turns.push(input);
        // Not a valid feature plan: forces the validation failure and the repair call.
        return { parsed: { schema: "feature-planner@1", tasks: [] }, model: "fake", finishReason: "stop" };
      },
    };
    const stage = Object.create(PlanningStage.prototype) as Record<string, unknown>;
    stage.modelGateway = { adapterForRole: () => adapter };
    stage.stateDb = { projectId: "proj-test" };
    stage.now = () => 1_000_000;
    stage.deterministicFallbackCount = 0;
    stage.gateRepairNotes = {};

    const guarded = (
      stage as unknown as {
        guardFeatureModel(inner: null): { complete(request: unknown): Promise<unknown> };
      }
    ).guardFeatureModel(null);
    const input = { featureId: "F-Deck", feature: { id: "F-Deck" } };
    await guarded.complete({ role: "feature-planner@1", input, repair: null }).catch(() => undefined);

    expect(turns.length).toBeGreaterThanOrEqual(2);
    const [first, repair] = [turns[0]!, turns[1]!];
    expect(repair.systemPrompt).toBe(first.systemPrompt);
    expect(repair.zone2).toBe(first.zone2);
    expect(first.systemPrompt).not.toMatch(/running for \d+ minutes|reminder \d+|failed validation/);
    expect(first.messages).toHaveLength(1);
    expect(repair.messages[0]).toEqual(first.messages[0]);
    expect(repair.messages).toHaveLength(2);
    expect(repair.messages[1]!.text).toContain("failed validation");
  });
});
