// covers: AREA-PLAN — after a change made the product plan again, the rules of the earlier design are gone
import { describe, expect, it } from "vitest";
import { bindKnowledgeGraph } from "@ef-harness/db";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";
import { kitchenInput, kitchenJson } from "../../../../packages/planner/tests/system-arch/kitchen-fixture.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("arch-new-plan");

describe("a new design for a changed product plan", () => {
  it("drops the earlier design's rules and keeps a rule that is not from a design", async () => {
    const { stateDb } = stateDbPool.open();
    bindKnowledgeGraph(stateDb).commitChangeSet({
      origin: "chat",
      author: "user",
      summary: "the owner's own rule",
      nodes: [{ op: "create", id: "rule:owner-said", kind: "rule", title: "Owner rule", text: "Bread is never sold frozen.", status: "active", fields: { basis: "explicit" } }],
    });
    const earlier = JSON.parse(kitchenJson()) as { rules: { id: string; text: string }[] };
    earlier.rules = [{ ...earlier.rules[0]!, id: "rule:earlier-design", text: "Only email is stored about a person." }];
    const sent: string[] = [];
    let draft = JSON.stringify(earlier);
    const stage = new ArchitectureStage({
      stateDb,
      canvasSession: undefined as never,
      model: {
        complete: (request: unknown) => {
          sent.push(JSON.stringify(request));
          return draft;
        },
      },
      now: () => 1_700_000_000_000,
    });
    const input = kitchenInput();
    const run = (revisionId: string, product?: readonly string[]) =>
      stage.run({ decisions: input.decisions, requirements: input.requirements, researchFacts: input.researchFacts, projectKind: "web_saas", revisionId, ...(product ? { product } : {}) });
    const rules = (): string[] =>
      (stateDb.writer.all("SELECT id FROM nodes WHERE kind = 'rule' AND status = 'active' ORDER BY id") as readonly { id: unknown }[]).map((row) => String(row.id));

    expect((await run("arch-1")).status).toBe("accepted");
    expect(rules()).toContain("rule:earlier-design");

    draft = kitchenJson();
    sent.length = 0;
    expect((await run("arch-2", ["problem: orders need a phone number"])).status).toBe("accepted");
    expect(sent[0]).not.toContain("Only email is stored");
    // Requirements are printed whole, one line each, without shared headers.
    expect(sent[0]).not.toContain("items starting");
    for (const requirement of input.requirements) expect(sent[0]).toContain(requirement.title);
    expect(rules()).not.toContain("rule:earlier-design");
    expect(rules()).toContain("rule:owner-said");
  });
});
