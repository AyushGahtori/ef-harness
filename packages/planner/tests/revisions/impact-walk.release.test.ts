// covers: AREA-PLAN — executes the canonical impact_walk statement from schema/queries.sql
import { describe, expect, it } from "vitest";

import { ReverseImpactWalker } from "../../src/revisions/index.js";
import { insertEdge, insertNode, openDb } from "./fixture.js";

describe("impact walk timing (release)", () => {
  it("completes a 500-node reverse walk in under 15 ms", () => {
    const db = openDb();
    insertNode(db, { id: "N0", kind: "decision", title: "Root", text: "root" });
    for (let index = 1; index < 500; index += 1) {
      const id = `N${index}`;
      insertNode(db, { id, kind: "task", title: id, text: id });
      insertEdge(db, { src: id, type: "depends_on", dst: "N0" });
    }
    const walker = new ReverseImpactWalker(db);
    walker.walkCombined(["N0"]);
    const started = performance.now();
    const impact = walker.walkCombined(["N0"]);
    const elapsed = performance.now() - started;
    expect(impact.nodes).toHaveLength(500);
    expect(impact.elapsedMs).toBeLessThan(15);
    expect(elapsed).toBeLessThan(15);
    expect(impact.cycleSafeQueries).toBe(1);
    expect(walker.executeCanonical("N0").nodes).toHaveLength(500);
    db.close();
  });
});
