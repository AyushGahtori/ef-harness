// covers: EF_BACKEND_PLAN N3, N4 — the model sees short names; invented names are dropped and nothing is lost
import { afterEach, describe, expect, it } from "vitest";
import {
  FakeModelAdapter,
  SystemArchitectureSynthesizer,
  advertisedRequirementIds,
  openArchitectureStore,
  type ArchitectureStore,
} from "../../src/system-arch/index.js";
import type { SynthesisInput } from "../../src/system-arch/types.js";
import { kitchenInput, kitchenJson } from "./kitchen-fixture.js";

const LONG = (id: string) => `spec:WI-PROJECT:actors.roles.${id}`;

function longInput(): SynthesisInput {
  const input = kitchenInput();
  return { ...input, requirements: input.requirements.map((item) => ({ ...item, id: LONG(item.id) })) };
}

/** The kitchen draft, citing the short names the prompt advertised, with some left out and one invented. */
function aliasedDraft(leaveOut: number): string {
  const input = kitchenInput();
  const shortOf = new Map(input.requirements.map((item, index) => [item.id, `R${String(index + 1)}`]));
  const draft = JSON.parse(kitchenJson()) as { feature_map: { requirements: string[] }[] };
  let left = leaveOut;
  for (const feature of draft.feature_map) {
    feature.requirements = feature.requirements.map((id) => shortOf.get(id) ?? id);
    while (left > 0 && feature.requirements.length > 0) {
      feature.requirements.pop();
      left -= 1;
    }
  }
  draft.feature_map[0]!.requirements.push("REQ-1", "req:list-tasks");
  return JSON.stringify(draft);
}

describe("requirement short names", () => {
  let store: ArchitectureStore | undefined;
  afterEach(() => {
    store?.close();
    store = undefined;
  });

  it("places every requirement, loses none and lists the ones EF placed", async () => {
    store = openArchitectureStore();
    const noop = JSON.stringify({ patch: [] });
    const model = new FakeModelAdapter([aliasedDraft(3), noop, noop, "no placements"]);
    const synthesizer = new SystemArchitectureSynthesizer({ model, store, now: () => 1_700_000_000_000 });
    const input = longInput();

    const result = await synthesizer.synthesize(input);

    expect(result.violations).toEqual([]);
    expect(result.accepted).toBe(true);
    expect(advertisedRequirementIds(model.calls[0]!.prompt)).toContain("R1");
    expect(model.calls[0]!.prompt).not.toContain("spec:WI-PROJECT");
    expect(result.droppedRequirementRefs).toEqual(["REQ-1", "req:list-tasks"]);
    expect(result.placedByEf?.length).toBe(3);
    expect(model.calls.at(-1)?.kind).toBe("placement");
    const saved = JSON.parse(result.lastDraftRaw ?? "{}") as { feature_map: { requirements: string[] }[] };
    const cited = new Set(saved.feature_map.flatMap((feature) => feature.requirements));
    expect(input.requirements.filter((item) => !cited.has(item.id))).toEqual([]);
  });

  it("fixes one shape mistake and one content mistake in a single pass", async () => {
    store = openArchitectureStore();
    const broken = JSON.parse(aliasedDraft(1)) as Record<string, unknown>;
    delete broken.error_envelope;
    const fixed = JSON.parse(aliasedDraft(0)) as Record<string, unknown>;
    const reply = JSON.stringify({ error_envelope: fixed.error_envelope, feature_map: fixed.feature_map });
    const model = new FakeModelAdapter([JSON.stringify(broken), reply]);
    const synthesizer = new SystemArchitectureSynthesizer({ model, store, now: () => 1_700_000_000_000 });

    const result = await synthesizer.synthesize(longInput());

    expect(model.calls[1]?.instruction).toContain("orphan_requirements");
    expect(model.calls[1]?.instruction).toContain("error_envelope");
    expect(result.accepted).toBe(true);
    expect(result.repairPasses).toBe(1);
  });
});
