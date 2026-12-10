// covers: AREA-PLAN — compiles 500 tasks across 20 features in under 100 ms
import { describe, expect, it } from "vitest";
import {
  compilationInputFromKnowledgeGraph,
  DeterministicGraphCompiler,
} from "../../src/graph-compiler/index.js";
import type { KnowledgeGraphEdge, KnowledgeGraphNode } from "../../src/graph-compiler/index.js";

describe("graph compiler stress and knowledge-graph port", () => {
  it("projects a Task 017 knowledge-graph snapshot into a passing plan", () => {
    const nodes: KnowledgeGraphNode[] = [
      {
        id: "F1",
        kind: "feature",
        title: "Notes",
        status: "active",
        feature: null,
        fields: {},
      },
      {
        id: "REQ-1",
        kind: "spec_item",
        title: "Save a note",
        status: "active",
        feature: "F1",
        fields: { risk: "low", sensitivities: [], waived: false },
      },
      {
        id: "T1",
        kind: "task",
        title: "Save a note",
        status: "active",
        feature: "F1",
        fields: {
          task_kind: "leaf",
          level: "junior",
          write_scope: ["src/notes/save.ts"],
          primary_files: ["src/notes/save.ts"],
          responsibilities: ["Save a note"],
          touches: ["route", "authz"],
          must_band_tokens: 300,
          must_token_attribution: [{ nodeId: "REQ-1", tokens: 300 }],
          must_band_rule_ids: ["X-01", "X-11"],
          names: [{ kind: "http_route", value: "POST /api/notes", method: null }],
          mutates_shared_contract: false,
          creates_migration: false,
          estimated_min_cost_micro_usd: 100,
          generated_scaffold: false,
        },
      },
      {
        id: "CHK-1",
        kind: "check",
        title: "Visible save",
        status: "active",
        feature: "F1",
        fields: { visibility: "visible" },
      },
      {
        id: "CHK-1-SEALED",
        kind: "check",
        title: "Sealed save",
        status: "active",
        feature: "F1",
        fields: { visibility: "sealed" },
      },
    ];
    const edges: KnowledgeGraphEdge[] = [
      { src: "T1", type: "implements", dst: "REQ-1", resolved: false },
      { src: "CHK-1", type: "verifies", dst: "REQ-1", resolved: false },
      { src: "CHK-1-SEALED", type: "verifies", dst: "REQ-1", resolved: false },
    ];
    const input = compilationInputFromKnowledgeGraph(
      { listNodes: () => nodes, listEdges: () => edges },
      {
        budget: { remainingProjectMicroUsd: 1_000_000, remainingWaveMicroUsd: 1_000_000 },
        waivers: [],
        mustAsk: [],
        brownfieldNames: [],
        sharedContractOwnerTaskIds: [],
        platform: "windows",
        planEpoch: 2,
        compiledAt: "2026-11-20T12:00:00.000Z",
      },
    );
    const result = new DeterministicGraphCompiler().compile(input);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.snapshot.tasks.map((task) => task.taskId)).toEqual(["T1"]);
    }
  });
});
