// covers: AREA-PIPELINE — derived HTTP contract stubs must not collide with owning feature's http_route in `names`
import { describe, expect, it } from "vitest";
import { bindKnowledgeGraph, closeOpenProjectStateDbs, openProjectStateDb } from "@ef-harness/db";
import type { SystemArchGraphNode } from "@ef-harness/planner";
import { tempDir } from "@ef-harness/test-kit";
import { withDerivedContracts } from "../../src/pipeline/architecture-contracts.js";
import { planningContractFromNode } from "../../src/pipeline/pipeline-planning-inputs.js";

describe("withDerivedContracts persistence", () => {
  it("persists derived contract nodes alongside owning feature http_route without UNIQUE(names.kind, names.value) collision", () => {
    const dir = tempDir("derived-contracts");
    const stateDb = openProjectStateDb({
      rootDir: dir,
      projectId: "proj-derived-contracts",
    });
    try {
      const feature: SystemArchGraphNode = {
        id: "F-LocalStoragePersistence",
        kind: "feature",
        version: 1,
        title: "Local Storage Persistence",
        text: "Stores tasks locally",
        status: "active",
        feature: "F-LocalStoragePersistence",
        basis: "explicit",
        fields: {
          owner: "F-LocalStoragePersistence",
          names: [
            { kind: "http_route", value: "/local/storage/journal" },
            { kind: "http_route", value: "POST /local/storage/snapshot" },
          ],
        },
      };

      const completed = withDerivedContracts([feature]);
      expect(completed.added).toHaveLength(2);
      expect(completed.added.map((c) => c.id)).toEqual([
        "contract:F-LocalStoragePersistence:GET-local-storage-journal",
        "contract:F-LocalStoragePersistence:POST-local-storage-snapshot",
      ]);

      const kg = bindKnowledgeGraph(stateDb);
      expect(() =>
        kg.commitChangeSet({
          origin: "planner",
          author: "system-architect@1",
          summary: "derived contracts persistence regression",
          createdAt: Date.now(),
          nodes: completed.nodes.map((node) => ({
            op: "create" as const,
            id: node.id,
            kind: node.kind,
            title: node.title,
            text: node.text,
            status: "active" as const,
            fields: { ...node.fields, basis: node.basis },
          })),
          edges: [],
        }),
      ).not.toThrow();

      // The feature node still owns both http_route logical names in the `names` table.
      const rows = stateDb.writer.all(
        "SELECT kind, value, owner_node FROM names ORDER BY value",
      ) as Array<{ kind: string; value: string; owner_node: string }>;
      expect(rows).toEqual([
        { kind: "http_route", value: "/local/storage/journal", owner_node: "F-LocalStoragePersistence" },
        { kind: "http_route", value: "POST /local/storage/snapshot", owner_node: "F-LocalStoragePersistence" },
      ]);

      // Planning still resolves the exact route path and HTTP method from the derived contract node.
      const getContractNode = completed.nodes.find(
        (n) => n.id === "contract:F-LocalStoragePersistence:GET-local-storage-journal",
      );
      const postContractNode = completed.nodes.find(
        (n) => n.id === "contract:F-LocalStoragePersistence:POST-local-storage-snapshot",
      );
      expect(getContractNode).toBeDefined();
      expect(postContractNode).toBeDefined();

      const featureIds = new Set(["F-LocalStoragePersistence"]);
      const getSpec = planningContractFromNode(
        getContractNode!,
        featureIds,
        "F-LocalStoragePersistence",
        [{ id: "F-LocalStoragePersistence", slug: "local-storage" }],
        ["src/features"],
      );
      expect(getSpec.route).toBe("/local/storage/journal");
      expect(getSpec.method).toBe("GET");

      const postSpec = planningContractFromNode(
        postContractNode!,
        featureIds,
        "F-LocalStoragePersistence",
        [{ id: "F-LocalStoragePersistence", slug: "local-storage" }],
        ["src/features"],
      );
      expect(postSpec.route).toBe("/local/storage/snapshot");
      expect(postSpec.method).toBe("POST");
    } finally {
      stateDb.close();
      closeOpenProjectStateDbs();
    }
  });
});
