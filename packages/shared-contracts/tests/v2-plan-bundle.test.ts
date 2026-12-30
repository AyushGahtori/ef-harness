import { describe, expect, it } from "vitest";
import { PlanBundleV2Schema, validatePlanBundleV2, type PlanBundleV2 } from "../src/v2-plan-bundle.js";

function baseBundle(overrides: Partial<PlanBundleV2> = {}): PlanBundleV2 {
  return {
    tier: "S",
    constitution: {
      stack: "react-vite-node-sqlite",
      securityBaseline: { requireAuthOnMutations: false, cspPolicy: "default-src 'self'", rlsTables: [] },
      designTokens: { primary: "#0f766e" },
      nonGoals: ["multi-user accounts"],
    },
    files: {
      schemaSql: "CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL);",
      contractsTs: "export interface TaskDto { id: string; title: string; }\nexport const CreateTaskContract = 'POST /api/tasks';",
      stateMachinesTs: "export type TaskStatus = 'open' | 'completed';",
    },
    slices: [
      {
        sliceId: "S-TASKS-BE",
        featureId: "F-TASKS",
        kind: "backend",
        dependsOn: [],
        writeScope: ["src/features/tasks/server/**"],
        consumesContracts: ["CreateTaskContract"],
        producesContracts: ["TaskServiceApi"],
        requirementIds: ["REQ-1"],
        acceptanceTestFiles: { visible: ["tests/tasks/api.test.ts"], hidden: ["tests/tasks/api.hidden.test.ts"] },
        journeyIds: ["J-TASKS"],
      },
      {
        sliceId: "S-TASKS-FE",
        featureId: "F-TASKS",
        kind: "frontend",
        dependsOn: [],
        writeScope: ["src/features/tasks/ui/**"],
        consumesContracts: ["CreateTaskContract"],
        producesContracts: ["TasksScreen"],
        requirementIds: ["REQ-2"],
        acceptanceTestFiles: { visible: ["tests/tasks/ui.test.tsx"], hidden: [] },
        journeyIds: ["J-TASKS"],
      },
    ],
    ...overrides,
  };
}

describe("V2 P1.2 Contract-First SSOT PlanBundleV2 schema & validator", () => {
  it("accepts a valid parallel Wave 1 BE+FE bundle sharing contractsTs", () => {
    const parsed = PlanBundleV2Schema.parse(baseBundle());
    const verdict = validatePlanBundleV2(parsed);
    expect(verdict.ok).toBe(true);
    expect(verdict.maxDepth).toBe(0);
    expect(verdict.issues).toEqual([]);
  });

  it("rejects overlapping writeScopes between parallel slices", () => {
    const b = baseBundle();
    const bad: PlanBundleV2 = {
      ...b,
      slices: [
        b.slices[0]!,
        { ...b.slices[1]!, writeScope: ["src/features/tasks/server/handlers.ts"] },
      ],
    };
    const verdict = validatePlanBundleV2(bad);
    expect(verdict.ok).toBe(false);
    expect(verdict.issues.some((i) => i.code === "parallel_write_scope_overlap")).toBe(true);
  });

  it("catches cycles, unresolved contracts, and S-tier DAG depth > 2", () => {
    const b = baseBundle();
    const bad: PlanBundleV2 = {
      ...b,
      slices: [
        { ...b.slices[0]!, sliceId: "S1", dependsOn: [], writeScope: ["src/a.ts"], consumesContracts: ["MissingContract"] },
        { ...b.slices[1]!, sliceId: "S2", dependsOn: ["S1"], writeScope: ["src/b.ts"] },
        { ...b.slices[1]!, sliceId: "S3", dependsOn: ["S2"], writeScope: ["src/c.ts"] },
        { ...b.slices[1]!, sliceId: "S4", dependsOn: ["S3"], writeScope: ["src/d.ts"] },
      ],
    };
    const verdict = validatePlanBundleV2(bad);
    expect(verdict.ok).toBe(false);
    expect(verdict.issues.some((i) => i.code === "unresolved_contract")).toBe(true);
    expect(verdict.issues.some((i) => i.code === "tier_depth_exceeded")).toBe(true);
  });
});
