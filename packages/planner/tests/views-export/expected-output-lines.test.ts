// covers: file-exists lines drop once a task has a real check
import { describe, expect, it } from "vitest";
import type { AssembledPlan } from "../../src/views-export/gold-plans/assemble.js";
import { renderImplementationTasks } from "../../src/views-export/gold-plans/render-implementation-tasks-md.js";
import type { GoldTask } from "../../src/views-export/gold-plans/types.js";

function plan(task: GoldTask): AssembledPlan {
  return {
    entities: [],
    contracts: [],
    adrs: [],
    env: [],
    risks: [],
    flows: [],
    stack: [],
    topology: [],
    diagrams: [],
    decisions: [],
    features: [],
    tasks: [{ ...task, number: 1, deps: [] }],
    conventions: [],
    errorEnvelope: "",
    unresolved: [],
    sources: new Map(),
    world: {
      tasks: [],
      contracts: [],
      entities: [],
      rules: [],
      adrs: [],
      decisions: [],
      flows: [],
      conventions: [],
      errorEnvelope: "",
      stack: [],
      featureRootOf: () => "src/features/auth",
    },
    narrative: [],
    architect: { qualityTargets: [], screens: [], openQuestions: [] },
  };
}

const base: GoldTask = {
  id: "login-leaf",
  title: "Login page",
  featureId: "F-Auth",
  level: "Mid",
  writeScope: ["src/app/login/page.tsx"],
  dependsOn: [],
  goal: "Render login",
  checks: [],
  wave: 1,
  files: ["src/app/login/page.tsx"],
  expectedOutputs: ["package.json"],
};

describe("expected output lines", () => {
  it("keeps a file-exists line when the task has no real check", () => {
    const body = renderImplementationTasks(plan(base)).files[0]?.body ?? "";
    expect(body).toContain("Expected output exists: `package.json`");
  });

  it("drops the file-exists line when the task has a real check", () => {
    const body = renderImplementationTasks(
      plan({
        ...base,
        checks: [
          {
            id: "chk-login",
            kind: "ui",
            entryPoint: "/login",
            exportName: "",
            input: "open /login",
            expected: "200",
            assertion: "expect(page.getByRole('button')).toBeVisible()",
          },
        ],
      }),
    ).files[0]?.body ?? "";
    expect(body).not.toContain("Expected output exists");
    expect(body).toContain("chk-login");
    expect(body).toContain("expected: 200");
  });
});
