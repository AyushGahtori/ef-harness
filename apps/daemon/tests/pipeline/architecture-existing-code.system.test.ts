// E7: the architect sees an "Existing code" research fact when the owner asked for a folder read, and nothing when unset.
import { describe, expect, it } from "vitest";
import { bindKnowledgeGraph } from "@ef-harness/db";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("arch-existing-code");
const SUMMARY = "stack react; 12 files; summary only, nothing recorded";

/** One settled decision and one requirement, so the architect is called at all (the preflight needs both). */
function seed(stateDb: ReturnType<typeof stateDbPool.open>["stateDb"]): void {
  const graph = bindKnowledgeGraph(stateDb);
  graph.commitChangeSet({
    origin: "chat",
    author: "harness",
    summary: "settled decision",
    nodes: [
      {
        op: "create" as const,
        id: "D-product-purpose",
        kind: "decision" as const,
        title: "product.purpose",
        text: "A shop for used books",
        status: "active" as const,
        fields: { basis: "explicit", criterion: "product.purpose", status: "settled" },
      },
    ],
  });
  graph.commitChangeSet({
    origin: "chat",
    author: "harness",
    summary: "requirement",
    nodes: [
      {
        op: "create" as const,
        id: "SI-1",
        kind: "spec_item" as const,
        title: "Requirement 1",
        text: "Sellers list a book",
        status: "active" as const,
        fields: { basis: "explicit" },
      },
    ],
  });
}

async function requestsFor(stateDb: ReturnType<typeof stateDbPool.open>["stateDb"]): Promise<string> {
  const requests: string[] = [];
  const stage = new ArchitectureStage({
    stateDb,
    canvasSession: undefined as never,
    model: {
      complete: async (request: unknown) => {
        requests.push(JSON.stringify(request));
        return "";
      },
    } as never,
    now: () => 1_700_000_000_000,
  });
  await stage.run({});
  return requests.join("\n");
}

describe("architecture context: existing code (E7)", () => {
  it("includes the Existing code section when a folder summary is set", async () => {
    const { stateDb } = stateDbPool.open();
    seed(stateDb);
    stateDb.setMeta("discovery_existing_code_summary", SUMMARY);
    const sent = await requestsFor(stateDb);
    expect(sent).toContain("Existing code");
    expect(sent).toContain(SUMMARY);
  });

  it("sends nothing about existing code when no summary is set", async () => {
    const { stateDb } = stateDbPool.open();
    seed(stateDb);
    const sent = await requestsFor(stateDb);
    expect(sent).not.toContain("Existing code");
    expect(sent).not.toContain("existing-code");
  });
});
