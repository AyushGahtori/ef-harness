import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { featureJourneyTestPath, renderFeatureJourneyScript } from "../../src/feature-plan/journey-script.js";
import { materialize } from "../../src/feature-plan/materialize.js";
import { openSession } from "./fixture.js";
import {
  FEATURE_INTEGRATION_SLOT,
  FEATURE_PLANNER_SCHEMA,
  type FeaturePlanDocument,
  type PlannedCheck,
  type PlannedTask,
} from "../../src/feature-plan/types.js";

function check(id: string): PlannedCheck {
  return {
    id,
    kind: "unit",
    requirementIds: ["R1"],
    visibility: "visible",
    entryPoint: "src/greeter.ts#greet",
    example: {
      input: "Ada",
      expected: "Hello, Ada",
      assertion: "expect(greet('Ada')).toBe('Hello, Ada')",
    },
  };
}

function task(id: string, checks: readonly PlannedCheck[], integration: boolean): PlannedTask {
  return {
    id,
    goal: id,
    writeScope: ["src/greeter.ts"],
    files: ["src/greeter.ts"],
    touches: [],
    requirementIds: ["R1"],
    dependsOn: [],
    level: "Mid",
    behaviors: ["returns a greeting"],
    taskType: integration ? "feature_integration" : "leaf",
    integrationSlot: integration ? FEATURE_INTEGRATION_SLOT : null,
    contractIds: [],
    entityIds: [],
    checks,
  };
}

function plan(integrationChecks: readonly PlannedCheck[], journey: PlannedCheck): FeaturePlanDocument {
  return {
    schema: FEATURE_PLANNER_SCHEMA,
    featureId: "F-Greet",
    tasks: [task("T-leaf", [check("check-leaf")], false)],
    integration: task("T-integration", integrationChecks, true),
    journeyCheck: journey,
  };
}

function materializePlan(document: FeaturePlanDocument) {
  return materialize({
    featureId: "F-Greet",
    featureTitle: "Greet",
    requirements: [],
    contracts: [],
    entities: [],
    plan: document,
    sealed: [],
    includeTaskIds: null,
    includeRequirementIds: null,
  });
}

describe("materialize journey tagging", () => {
  it("replaces the integration copy of the journey check with one tagged node and no duplicate ids", () => {
    const journey = check("journey-greet");
    const sources = materializePlan(plan([journey], journey));
    const checks = sources.filter((source) => source.kind === "check");
    const ids = checks.map((source) => source.id);
    const tagged = checks.filter((source) => source.fields.gate === "feature_journey");
    expect(new Set(ids).size).toBe(ids.length);
    expect(tagged).toHaveLength(1);
    expect(tagged[0]?.id).toBe(journey.id);
    expect(tagged[0]?.fields.script_path).toBe(featureJourneyTestPath("F-Greet"));
    expect(tagged[0]?.fields.entry_point).toBe("src/greeter.ts");
    expect(tagged[0]?.fields.export).toBe("greet");
  });

  it("appends a tagged journey node when the integration task does not already list it", () => {
    const journey = check("journey-greet");
    const sources = materializePlan(plan([check("check-wire")], journey));
    const checks = sources.filter((source) => source.kind === "check");
    const tagged = checks.filter((source) => source.fields.gate === "feature_journey");
    expect(checks.map((source) => source.id)).toEqual(["check-leaf", "check-wire", journey.id]);
    expect(tagged).toHaveLength(1);
    expect(tagged[0]?.id).toBe(journey.id);
    expect(tagged[0]?.fields.script_path).toBe(featureJourneyTestPath("F-Greet"));
  });

  it("executes the journey export and fails when the module disagrees", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ef-journey-script-"));
    const scriptPath = path.join(root, ...featureJourneyTestPath("F-Greet").split("/"));
    try {
      mkdirSync(path.join(root, "src"), { recursive: true });
      writeFileSync(
        path.join(root, "src", "greeter.ts"),
        "export function greet(name: string): string { return `Hello, ${name}`; }\n",
      );
      mkdirSync(path.dirname(scriptPath), { recursive: true });
      writeFileSync(scriptPath, renderFeatureJourneyScript("F-Greet", check("journey-greet")));
      expect(execFileSync(process.execPath, ["--experimental-strip-types", scriptPath], { cwd: root, encoding: "utf8" })).toBe("");
      writeFileSync(
        path.join(root, "src", "greeter.ts"),
        "export function greet(name: string): string { return `Bye, ${name}`; }\n",
      );
      expect(() =>
        execFileSync(process.execPath, ["--experimental-strip-types", scriptPath], { cwd: root, encoding: "utf8" }),
      ).toThrow(/journey failed/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("writes that script into the feature worktree when the plan is sealed", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "ef-journey-plan-"));
    try {
      const { session, input } = openSession();
      await session.planAndSeal({ ...input, worktree: root });
      const written = readFileSync(path.join(root, "features", "F-orders", "journey.test.mjs"), "utf8");
      expect(written).toContain("role=main[name=Feature]");
      expect(() =>
        execFileSync(process.execPath, ["--experimental-strip-types", path.join(root, "features", "F-orders", "journey.test.mjs")], {
          cwd: root,
          encoding: "utf8",
        }),
      ).toThrow(/was not executed/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
