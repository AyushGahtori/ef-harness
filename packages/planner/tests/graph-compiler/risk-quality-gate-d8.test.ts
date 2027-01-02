// covers: G7 (risk mitigations and quality targets name a task or test that exists) and G8 (operations complete) (D8)
import { describe, expect, it } from "vitest";
import { checkPlanCompleteness, type GateTask } from "../../src/graph-compiler/plan-completeness-gate.js";

function task(id: string, number: number, checkIds: readonly string[] = []): GateTask {
  return {
    id,
    number,
    title: `Task ${number}`,
    featureId: "F-Core",
    writeScope: ["src/core/x.ts"],
    contractIds: [],
    dependsOn: [],
    exports: [],
    consumedExports: [],
    checks: checkIds.map((checkId) => ({ id: checkId, entryPoint: "src/core/x.ts#run", expected: "ok" })),
  };
}

const tasks = [task("P0.1", 1), task("P0.7", 12, ["chk-health"])];
const base = { contracts: [], routes: [], tasks };

const g7 = (input: Parameters<typeof checkPlanCompleteness>[0]) => checkPlanCompleteness(input).filter((item) => item.rule === "G7");

describe("G7: risk mitigations name a task or test that exists (D8)", () => {
  it("passes a mitigation that names a task number, a task id or a check id", () => {
    expect(g7({ ...base, risks: [{ id: "R1", mitigation: "Covered by task 12." }] })).toEqual([]);
    expect(g7({ ...base, risks: [{ id: "R2", mitigation: "Covered by P0.7 and its health check." }] })).toEqual([]);
    expect(g7({ ...base, risks: [{ id: "R3", mitigation: "Caught by chk-health on every deploy." }] })).toEqual([]);
  });

  it("passes a risk whose address a tested task builds, and one the plan says it accepts", () => {
    const covers = ["contract:visit-book"];
    const build = (checks: readonly string[]) => ({ ...base, tasks: [{ ...task("visit-book", 20, checks), contractIds: covers }] });
    const risk = { id: "R7", mitigation: "The database refuses a second visit.", covers };
    expect(g7({ ...build(["chk-taken"]), risks: [risk] })).toEqual([]);
    expect(g7({ ...build([]), risks: [risk] })).toHaveLength(1);
    expect(g7({ ...build(["chk-taken"]), risks: [{ ...risk, covers: ["contract:other"] }] })).toHaveLength(1);
    expect(g7({ ...base, risks: [{ id: "R8", mitigation: "Accepted: the clinic runs on its own network." }, { id: "R9", mitigation: "The owner keeps the computer on." }] })).toEqual([]);
  });

  it("fails a mitigation that names nothing, with the cited feature as owner", () => {
    const failures = g7({ ...base, risks: [{ id: "R4", mitigation: "Watch it closely.", ownerFeature: "F-Checkout" }] });
    expect(failures.map((item) => [item.rule, item.featureId, item.subject])).toEqual([["G7", "F-Checkout", "R4"]]);
    expect(failures[0]?.message).toContain("no mitigation that names a task or test that exists");
  });

  it("fails a risk with no mitigation, owned by phase0 when it cites no feature", () => {
    const failures = g7({ ...base, risks: [{ id: "R5" }] });
    expect(failures.map((item) => [item.featureId, item.subject])).toEqual([["phase0", "R5"]]);
  });

  it("does not match a task number or id inside a longer one", () => {
    expect(g7({ ...base, risks: [{ id: "R6", mitigation: "Covered by task 120 and P0.10." }] })).toHaveLength(1);
  });

  it("fails a quality target no task or test proves, owned by phase0", () => {
    const failures = g7({ ...base, qualityTargets: [{ name: "p95 latency", provedBy: "load test in CI" }] });
    expect(failures.map((item) => [item.featureId, item.subject])).toEqual([["phase0", "p95 latency"]]);
    expect(g7({ ...base, qualityTargets: [{ name: "p95 latency", provedBy: "task 1 load test" }] })).toEqual([]);
  });

  it("runs only when risks or quality targets are passed", () => {
    expect(g7(base)).toEqual([]);
  });
});

describe("G8: operations complete when the operations data exists (D8)", () => {
  const complete = { environments: ["staging", "production"], deploy: "Deploy on tag", logging: "Structured logs", backup: "Daily snapshot", rollback: "Redeploy the last tag" };

  it("passes complete operations and says nothing when operations are not given", () => {
    expect(checkPlanCompleteness({ ...base, operations: complete }).filter((item) => item.rule === "G8")).toEqual([]);
    expect(checkPlanCompleteness(base).filter((item) => item.rule === "G8")).toEqual([]);
  });

  it("fails operations with an empty field, naming the missing fields", () => {
    const failures = checkPlanCompleteness({ ...base, operations: { ...complete, deploy: " ", environments: [] } }).filter((item) => item.rule === "G8");
    expect(failures.map((item) => item.featureId)).toEqual(["phase0"]);
    expect(failures[0]?.message).toContain("missing environments, deploy");
  });
});
