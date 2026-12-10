// covers: AREA-PLAN — architecture stage defers out-of-scope features
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bindKnowledgeGraph } from "@ef-harness/db";
import { DeterministicArchConsistencyGate, openArchitectureStore } from "@ef-harness/planner";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("arch-deferred");

const closers: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const close of closers.splice(0)) {
    await close();
  }
});

describe("ArchitectureStage requirement scope from state.db", () => {
  it("passes a deferred requirement through with its scope and raises no orphan_requirements error", async () => {
    const { stateDb } = stateDbPool.open();

    bindKnowledgeGraph(stateDb).commitChangeSet({
      origin: "chat",
      author: "harness",
      summary: "deferred requirement",
      nodes: [
        {
          op: "create",
          id: "SI-DEFERRED-1",
          kind: "spec_item",
          title: "Later analytics dashboard",
          text: "The system shall offer an analytics dashboard in a later release.",
          status: "active",
          fields: { basis: "explicit", scope: "deferred" },
        },
      ],
    });

    const stage = new ArchitectureStage({
      stateDb,
      canvasSession: undefined as never,
      model: { complete: async () => "" } as never,
      now: () => 1_700_000_000_000,
    });
    const mapped = (
      stage as unknown as { readRequirementsFromStateDb(): ReadonlyArray<{ id: string; scope?: string }> }
    ).readRequirementsFromStateDb();
    const deferred = mapped.find((req) => req.id === "SI-DEFERRED-1");
    expect(deferred?.scope).toBe("deferred");

    // Feed the mapped requirement to the consistency gate with no implementing feature or system rule.
    const store = openArchitectureStore();
    closers.unshift(() => store.close());
    store.commitChangeSet({
      author: "tester",
      summary: "deferred requirement without a feature",
      nodes: [
        {
          id: "SI-DEFERRED-1",
          kind: "spec_item",
          title: deferred?.id ?? "SI-DEFERRED-1",
          text: "The system shall offer an analytics dashboard in a later release.",
          fields: { basis: "explicit", scope: "deferred" },
        },
      ],
    });
    const report = await new DeterministicArchConsistencyGate().run(store);
    expect(report.blocking.map((v) => v.code)).not.toContain("orphan_requirements");
  });
});
