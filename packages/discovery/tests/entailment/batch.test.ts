// covers: AREA-INTAKE — batched entailment checks: sends five checks as one model call and maps verdicts back to the right decisions
import { describe, expect, it } from "vitest";
import {
  FakeModelAdapter,
  InMemoryKnowledgeGraph,
  LocalExactQuoteEvidenceVerifier,
  MapInferenceCatalog,
  MemoryEntailmentMetrics,
  SemanticEntailmentGate,
  type EntailmentBatchEntry,
  type EntailmentBatchResponse,
} from "../../src/entailment/index.js";
import { MapTurns, claim, crossFamilyRoster, decisionFields, excerpt, seed, turn } from "./fixture.js";

const source = turn("T1", "Staff use a link on a phone");
const criteria = ["c.one", "c.two", "c.three", "c.four", "c.five"] as const;
const rules = new Map(criteria.map((name) => [name, [`infer.${name}`]] as const));

function setup(batch?: (entries: readonly EntailmentBatchEntry[]) => EntailmentBatchResponse) {
  const graph = new InMemoryKnowledgeGraph();
  seed(
    graph,
    "E1",
    decisionFields({
      criterion: "access.device",
      status: "settled",
      basis: "explicit",
      value: "phone_link",
      evidence: [excerpt(source, source.text, { support: "explicit_value" })],
    }),
  );
  const adapter = new FakeModelAdapter(
    (request) =>
      request.payload.criterion === "c.three"
        ? { ok: true, body: { verdict: "leaves_open", reason: `single ${request.payload.criterion}` } }
        : { ok: true, body: { verdict: "establishes", reason: `single ${request.payload.criterion}` } },
    batch,
  );
  const gate = new SemanticEntailmentGate({
    graph,
    catalog: new MapInferenceCatalog(rules),
    quotes: new LocalExactQuoteEvidenceVerifier(),
    turns: new MapTurns([source]),
    models: crossFamilyRoster,
    adapter,
    metrics: new MemoryEntailmentMetrics(),
  });
  const claims = criteria.map((name, index) =>
    claim({
      decisionId: `D-${String(index + 1)}`,
      criterion: name,
      rule: `infer.${name}`,
      premises: ["E1"],
      excerpts: [excerpt(source, source.text)],
    }),
  );
  return { graph, adapter, gate, claims };
}

const verdictFor = (id: string): { verdict: string; reason: string } =>
  id === "D-3" ? { verdict: "leaves_open", reason: "batch open" } : { verdict: "establishes", reason: "batch ok" };

describe("batched entailment checks", () => {
  it("sends five checks as one model call and maps verdicts back to the right decisions", async () => {
    const { adapter, gate, claims, graph } = setup((entries) => ({
      ok: true,
      // Answer out of order: the id, not the position, decides the mapping.
      results: [...entries].reverse().map((entry) => ({ id: entry.id, body: verdictFor(entry.id) })),
    }));
    const { results } = await gate.checkAll(claims);
    expect(adapter.batches).toHaveLength(1);
    expect(adapter.batches[0]!.map((entry) => entry.id)).toEqual(["D-1", "D-2", "D-3", "D-4", "D-5"]);
    expect(adapter.requests).toHaveLength(0);
    expect(results.map((r) => [r.decisionId, r.outcome, r.verdict])).toEqual([
      ["D-1", "settled", "establishes"],
      ["D-2", "settled", "establishes"],
      ["D-3", "pending_verification", "leaves_open"],
      ["D-4", "settled", "establishes"],
      ["D-5", "settled", "establishes"],
    ]);
    expect(results.every((r) => r.modelInvoked)).toBe(true);
    expect(graph.getNode("D-3")).not.toBeNull();
  });

  it("makes exactly one extra single call for an id the batch leaves out", async () => {
    const { adapter, gate, claims } = setup((entries) => ({
      ok: true,
      results: entries.filter((entry) => entry.id !== "D-4").map((entry) => ({ id: entry.id, body: verdictFor(entry.id) })),
    }));
    const { results } = await gate.checkAll(claims);
    expect(adapter.batches).toHaveLength(1);
    expect(adapter.requests.map((request) => request.payload.criterion)).toEqual(["c.four"]);
    expect(results.find((r) => r.decisionId === "D-4")).toMatchObject({ outcome: "settled", reason: "single c.four" });
    expect(results.find((r) => r.decisionId === "D-1")).toMatchObject({ reason: "batch ok" });
  });

  it("falls back to single calls when the whole batch fails", async () => {
    const { adapter, gate, claims } = setup(() => ({ ok: false, failure: "unavailable", statusCode: 503 }));
    const { results } = await gate.checkAll(claims);
    expect(adapter.requests).toHaveLength(5);
    expect(results.map((r) => r.outcome)).toEqual(["settled", "settled", "pending_verification", "settled", "settled"]);
  });

  it("keeps the single-call path for a batch of one and for adapters without completeBatch", async () => {
    const one = setup(() => {
      throw new Error("must not batch one check");
    });
    const first = await one.gate.checkAll(one.claims.slice(0, 1));
    expect(one.adapter.batches).toHaveLength(0);
    expect(one.adapter.requests).toHaveLength(1);
    expect(first.results[0]?.outcome).toBe("settled");

    const plain = setup();
    const all = await plain.gate.checkAll(plain.claims);
    expect(plain.adapter.requests).toHaveLength(5);
    expect(all.results).toHaveLength(5);
  });

  it("does not batch a claim derived from another claim of the same batch before its premise settles", async () => {
    const { adapter, gate, claims } = setup((entries) => ({
      ok: true,
      results: entries.map((entry) => ({ id: entry.id, body: verdictFor(entry.id) })),
    }));
    const dependent = claim({
      decisionId: "D-6",
      criterion: "c.one",
      rule: "infer.c.one",
      premises: ["D-1"],
      excerpts: [excerpt(source, source.text)],
    });
    const { results } = await gate.checkAll([...claims.slice(0, 2), dependent]);
    // D-1 and D-2 go as one batch; D-6 flushes first, then runs alone on the single-call path.
    expect(adapter.batches.map((batch) => batch.map((entry) => entry.id))).toEqual([["D-1", "D-2"]]);
    expect(adapter.requests.map((request) => request.payload.criterion)).toEqual(["c.one"]);
    expect(results.map((r) => r.outcome)).toEqual(["settled", "settled", "settled"]);
  });
});
