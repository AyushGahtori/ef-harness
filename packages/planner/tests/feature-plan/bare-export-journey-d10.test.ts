// covers: a bare entry point that a task exports runs as that task's module export; an unknown bare name is still flagged (D10)
import { describe, expect, it } from "vitest";
import { classifyJourneyEntry, exportModules, renderFeatureJourneyScript, resolveBareExport } from "../../src/feature-plan/journey-script.js";
import { checkPlanCompleteness, type GateTask } from "../../src/graph-compiler/plan-completeness-gate.js";

const sessionTask = { files: [], writeScope: ["src/session/context.ts"], exports: ["sessionContext"] };
const modules = exportModules([sessionTask]);

function gateTask(checkEntry: string): GateTask {
  return {
    id: "F-Auth-T001",
    title: "Session context",
    featureId: "F-Auth",
    writeScope: ["src/session/context.ts"],
    contractIds: [],
    dependsOn: [],
    exports: ["sessionContext"],
    consumedExports: [],
    checks: [{ id: "chk-session", entryPoint: checkEntry, expected: "ok" }],
  };
}

describe("bare export entry points (D10)", () => {
  it("resolves a bare name that a task exports to that task's module file and export name", () => {
    expect(resolveBareExport({ entryPoint: "sessionContext" }, modules)).toEqual({
      entryPoint: "src/session/context.ts",
      exportName: "sessionContext",
    });
  });

  it("leaves an unknown bare name unchanged", () => {
    expect(resolveBareExport({ entryPoint: "mysteryFn" }, modules)).toEqual({ entryPoint: "mysteryFn", exportName: "" });
  });

  it("generates a module journey that imports the exporting task's file", () => {
    const resolved = resolveBareExport({ entryPoint: "sessionContext" }, modules);
    const check = { id: "j", kind: "unit", requirementIds: [], visibility: "visible" as const, entryPoint: resolved.entryPoint, exportName: resolved.exportName, example: { input: "", expected: "ok", assertion: "" } };
    expect(classifyJourneyEntry(check.entryPoint, check.exportName).kind).toBe("module");
    const script = renderFeatureJourneyScript("F-Auth", check);
    expect(script).toContain('"file":"src/session/context.ts"');
    expect(script).toContain('"exportName":"sessionContext"');
    expect(script).not.toContain("entry point is not supported: sessionContext");
  });

  it("the gate passes a resolved export and still flags an unknown bare name", () => {
    const resolved = resolveBareExport({ entryPoint: "sessionContext" }, modules);
    const ok = checkPlanCompleteness({ contracts: [], routes: [], tasks: [gateTask(resolved.entryPoint)] }).filter((item) => item.rule === "G5");
    expect(ok).toEqual([]);
    const bad = checkPlanCompleteness({ contracts: [], routes: [], tasks: [gateTask("mysteryFn")] }).filter((item) => item.rule === "G5");
    expect(bad.map((item) => item.subject)).toEqual(["chk-session"]);
  });
});
