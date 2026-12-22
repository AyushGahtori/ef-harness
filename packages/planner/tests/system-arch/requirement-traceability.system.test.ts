// covers: AREA-PLAN — passes a requirement that a feature implements
import { afterEach, describe, expect, it } from "vitest";
import {
  DeterministicArchConsistencyGate,
  FakeModelAdapter,
  SystemArchitectureSynthesizer,
  advertisedRequirementIds,
  buildSynthesisInput,
  openArchitectureStore,
  type ArchitectureStore,
  type EdgeDraft,
  type NodeDraft,
  type SynthesisInput,
} from "../../src/system-arch/index.js";
import { kitchenInput, kitchenJson } from "./kitchen-fixture.js";

type Scope = "in_scope" | "deferred" | "out_of_scope";

function feature(id: string) {
  return {
    id,
    kind: "feature",
    title: id,
    text: id,
    fields: { feature: id, basis: "derived" as const, arch_role: "feature" },
  };
}

function requirement(id: string, scope?: Scope) {
  return {
    id,
    kind: "spec_item",
    title: id,
    text: id,
    fields: { feature: "phase0-foundation", basis: "explicit" as const, ...(scope ? { scope } : {}) },
  };
}

/** Commits features, requirements and edges to a fresh store, then runs the real consistency gate. */
async function gateOver(
  nodes: NodeDraft[],
  edges: EdgeDraft[],
): Promise<{ codes: string[]; orphans: readonly string[] }> {
  const store = openArchitectureStore();
  try {
    store.commitChangeSet({ author: "test", summary: "traceability", nodes, edges });
    const report = await new DeterministicArchConsistencyGate().run(store);
    const orphan = report.violations.find((item) => item.code === "orphan_requirements");
    return { codes: report.violations.map((item) => item.code), orphans: orphan?.ids ?? [] };
  } finally {
    store.close();
  }
}

describe("requirement traceability in the consistency gate", () => {
  it("passes a requirement that a feature implements", async () => {
    const result = await gateOver(
      [feature("F-Core"), requirement("REQ-01")],
      [{ src: "F-Core", type: "implements", dst: "REQ-01" }],
    );
    expect(result.codes).not.toContain("orphan_requirements");
  });

  it("passes a requirement shared by two features without counting it twice", async () => {
    const result = await gateOver(
      [feature("F-Orders"), feature("F-Billing"), requirement("REQ-14")],
      [
        { src: "F-Orders", type: "implements", dst: "REQ-14" },
        { src: "F-Billing", type: "implements", dst: "REQ-14" },
      ],
    );
    expect(result.codes).not.toContain("orphan_requirements");
  });

  it("refuses a genuinely orphaned requirement and names it", async () => {
    const result = await gateOver(
      [feature("F-Core"), requirement("REQ-01"), requirement("REQ-02")],
      [{ src: "F-Core", type: "implements", dst: "REQ-01" }],
    );
    expect(result.codes).toContain("orphan_requirements");
    expect(result.orphans).toEqual(["REQ-02"]);
  });

  it("refuses every requirement when the plan has no feature at all", async () => {
    const result = await gateOver([requirement("REQ-01"), requirement("REQ-02")], []);
    expect(result.orphans).toEqual(["REQ-01", "REQ-02"]);
  });

  it("does not count a deferred or out-of-scope requirement as orphaned", async () => {
    const result = await gateOver(
      [feature("F-Core"), requirement("REQ-01", "deferred"), requirement("REQ-02", "out_of_scope")],
      [{ src: "F-Core", type: "implements", dst: "REQ-01" }],
    );
    expect(result.codes).not.toContain("orphan_requirements");
  });

  it("still refuses an in-scope requirement next to a deferred one", async () => {
    const result = await gateOver(
      [feature("F-Core"), requirement("REQ-01", "deferred"), requirement("REQ-02", "in_scope")],
      [],
    );
    expect(result.orphans).toEqual(["REQ-02"]);
  });
});

describe("advertisedRequirementIds (the architect prompt contract)", () => {
  function bigInput(): SynthesisInput {
    // Long, partly shared-lead requirements so the prompt has grouped lines, loose lines and an omitted line.
    const padding = "word ".repeat(120).trim();
    const requirements = Array.from({ length: 80 }, (_, index) => {
      const id = `SI-${String(index + 1).padStart(3, "0")}`;
      const grouped = index % 2 === 0;
      const text = grouped
        ? `When a staff member opens the order board and step ${index} runs, the system shall show row ${index} ${padding}`
        : `Distinct requirement ${index} about ${index} lists ${padding}`;
      // Title equal to the text, as a stated requirement usually reads, so no `title — text` prefix is printed.
      return { id, kind: "spec_item" as const, title: text, text, basis: "explicit" as const };
    });
    return { ...kitchenInput(), requirements };
  }

  it("recovers every requirement id the renderer writes, including the omitted ones", () => {
    const input = bigInput();
    const prompt = buildSynthesisInput(input);
    expect(prompt).toMatch(/^omitted \(\d+,/m);
    expect(prompt).toMatch(/^spec_item — \d+ items starting/m);
    const advertised = advertisedRequirementIds(prompt);
    expect(new Set(advertised)).toEqual(new Set(input.requirements.map((item) => item.id)));
    expect(advertised).toHaveLength(input.requirements.length);
  });

  it("returns nothing when the prompt has no requirements section", () => {
    expect(advertisedRequirementIds("contract: system-architect@1\nresearch:\n- (none)")).toEqual([]);
  });

  it("returns nothing for an empty requirement list", () => {
    const prompt = buildSynthesisInput({ ...kitchenInput(), requirements: [] });
    expect(advertisedRequirementIds(prompt)).toEqual([]);
  });
});

describe("requirement references in the architect's skeleton", () => {
  let store: ArchitectureStore | undefined;

  afterEach(() => {
    store?.close();
    store = undefined;
  });

  // Changed for EF_BACKEND_PLAN N3: an invented requirement name is removed and noted, with no repair call.
  it("removes a feature's citation of an unsupplied requirement and notes it", async () => {
    store = openArchitectureStore();
    const draft = JSON.parse(kitchenJson()) as { feature_map: { requirements: string[] }[] };
    draft.feature_map[0]?.requirements.push("REQ-99");
    const model = new FakeModelAdapter([JSON.stringify(draft)]);
    const result = await new SystemArchitectureSynthesizer({ model, store, now: () => 1_700_000_000_000 }).synthesize(
      kitchenInput(),
    );

    expect(result.accepted).toBe(true);
    expect(result.repairPasses).toBe(0);
    expect(result.droppedRequirementRefs).toEqual(["REQ-99"]);
    expect(result.lastDraftRaw).not.toContain("REQ-99");
  });

  it("accepts a deferred requirement that no feature cites", async () => {
    store = openArchitectureStore();
    const input = kitchenInput();
    const requirements = input.requirements.map((item) =>
      item.id === "REQ-14" ? { ...item, scope: "deferred" as const } : item,
    );
    const model = new FakeModelAdapter([kitchenJson({ omitRequirements: ["REQ-14"] })]);
    const result = await new SystemArchitectureSynthesizer({ model, store, now: () => 1_700_000_000_000 }).synthesize({
      ...input,
      requirements,
    });

    expect(result.accepted).toBe(true);
    expect(result.repairPasses).toBe(0);
  });
});
