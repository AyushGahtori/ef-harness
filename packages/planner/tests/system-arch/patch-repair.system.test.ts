// covers: AREA-PLAN — applies a one-pass patch to the first draft and sends a patch request, not a pasted draft
import { afterEach, describe, expect, it } from "vitest";
import {
  FakeModelAdapter,
  SystemArchitectureSynthesizer,
  openArchitectureStore,
  type ArchitectureStore,
} from "../../src/system-arch/index.js";
import { kitchenInput, kitchenJson, kitchenSkeleton } from "./kitchen-fixture.js";

const ORPHANS = ["REQ-14", "REQ-19", "REQ-22"] as const;
const FIX_PATCH = JSON.stringify({
  patch: [
    { op: "add", path: "/feature_map/1/requirements/-", value: "REQ-22" },
    { op: "add", path: "/feature_map/2/requirements/-", value: "REQ-19" },
    { op: "add", path: "/feature_map/3/requirements/-", value: "REQ-14" },
  ],
});

describe("architect repair by patch", () => {
  let store: ArchitectureStore | undefined;
  afterEach(() => {
    store?.close();
    store = undefined;
  });

  function run(script: string[], logs: Array<{ msg: string; fields: Record<string, unknown> }> = []) {
    store = openArchitectureStore();
    const model = new FakeModelAdapter(script);
    const synthesizer = new SystemArchitectureSynthesizer({
      model,
      store,
      now: () => 1_700_000_000_000,
      onLog: (_level, msg, fields) => logs.push({ msg, fields }),
    });
    return { model, result: synthesizer.synthesize(kitchenInput()), logs };
  }

  it("applies a one-pass patch to the first draft and sends a patch request, not a pasted draft", async () => {
    const draft = kitchenJson({ omitRequirements: ORPHANS });
    const { model, result } = run([draft, FIX_PATCH]);
    const outcome = await result;

    expect(outcome.accepted).toBe(true);
    expect(outcome.repairPasses).toBe(1);
    expect(model.calls).toHaveLength(2);
    // The final draft is the first draft with the patch applied.
    expect(JSON.parse(outcome.lastDraftRaw ?? "{}")).toEqual(JSON.parse(kitchenJson()));
    const [first, repair] = model.calls;
    expect(first?.kind).toBe("synthesis");
    expect(first?.instruction).toBeUndefined();
    expect(repair?.kind).toBe("repair");
    // Same stable bytes both times; the repair adds only a short instruction.
    expect(repair?.synthesisInput).toBe(first?.synthesisInput);
    expect(repair?.prompt.startsWith(first?.prompt ?? "?")).toBe(true);
    expect(repair?.instruction).toContain("RFC 6902");
    expect(repair?.instruction).toContain("orphan_requirements");
    // No draft is pasted and nothing is truncated at 40,000 characters.
    expect(repair?.prompt).not.toContain(draft);
    expect(repair?.prompt).not.toContain("adr:postgres");
    expect(repair?.prompt.length).toBeLessThan((first?.prompt.length ?? 0) + 4_000);
  });

  it("retries a patch that cannot be applied, then falls back to one full regeneration", async () => {
    const logs: Array<{ msg: string; fields: Record<string, unknown> }> = [];
    const bad = JSON.stringify({ patch: [{ op: "replace", path: "/feature_map/9/requirements", value: [] }] });
    const draft = kitchenJson({ omitRequirements: ORPHANS });
    const { model, result } = run([draft, bad, bad, kitchenJson()], logs);
    const outcome = await result;

    expect(outcome.accepted).toBe(true);
    expect(outcome.repairPasses).toBe(1);
    expect(model.calls.map((call) => call.kind)).toEqual(["synthesis", "repair", "repair", "regenerate"]);
    expect(model.calls[2]?.instruction).toContain("could not be used");
    expect(model.calls[3]?.instruction).toContain("complete corrected architecture");
    expect(logs.filter((entry) => entry.msg === "architecture.repair.full_regeneration")).toHaveLength(1);
    expect(logs[0]?.fields.reason).toEqual(expect.stringContaining("/feature_map/9"));
  });

  it("regenerates directly when the previous output was not a JSON object", async () => {
    const logs: Array<{ msg: string; fields: Record<string, unknown> }> = [];
    const { model, result } = run(["not json at all", kitchenJson()], logs);
    const outcome = await result;
    expect(outcome.accepted).toBe(true);
    expect(model.calls.map((call) => call.kind)).toEqual(["synthesis", "regenerate"]);
    expect(logs[0]?.fields.reason).toMatch(/not a JSON object/);
  });

  it("still accepts a model that answers a repair with a full draft", async () => {
    const { model, result } = run([kitchenJson({ omitRequirements: ORPHANS }), kitchenJson()]);
    const outcome = await result;
    expect(outcome.accepted).toBe(true);
    expect(model.calls.map((call) => call.kind)).toEqual(["synthesis", "repair"]);
  });

  // Changed for EF_BACKEND_PLAN N3/N4: a repair that stops helping ends after two passes, and requirements
  // still left without a feature are then placed by EF instead of failing the run.
  it("stops after two passes that change nothing, then places the left-over requirements", async () => {
    const broken = kitchenJson({ omitRequirements: ORPHANS });
    const noop = JSON.stringify({ patch: [] });
    const { model, result } = run([broken, noop, noop]);
    const outcome = await result;
    expect(outcome.accepted).toBe(true);
    expect(outcome.repairPasses).toBe(2);
    // The draft, two patches, and one placement call (which here gets no answer and falls back to shared words).
    expect(model.calls.filter((call) => call.kind === "repair")).toHaveLength(2);
    expect(outcome.placedByEf?.map((item) => item.requirement).sort()).toEqual([...ORPHANS].sort());
    expect(kitchenSkeleton().feature_map).toHaveLength(4);
  });
});
