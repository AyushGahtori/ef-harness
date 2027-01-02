// covers: AREA-PLAN — plan completeness gate (WP8) and real task dependencies (WP9), pure helpers
import { describe, expect, it } from "vitest";
import { checkPlanCompleteness, findContradictions, type CompletenessFailure, type FeaturePlanDocument, type PlannedTask } from "@ef-harness/planner";
import {
  addRealDependencies,
  completenessInputFor,
  completenessOutcomeOf,
  completenessWarningText,
  frameworkFromStack,
  incompleteMessage,
  plainMissingList,
  plannedTasksForContradictions,
  softRepairsOf,
  parseReviewBlockers,
  REVIEW_CHECKS,
  reviewPromptFor,
  reviewRepairsOf,
  routesForContradictions,
  splitCompleteness,
} from "../../src/pipeline/planning-plan-gate.js";

/** A planned task with only the fields the gate and dependency wiring read. */
function task(id: string, over: { exports?: string[]; consumes?: { feature: string; export: string }[]; dependsOn?: string[]; contractIds?: string[]; writeScope?: string[] } = {}): PlannedTask {
  return {
    id,
    goal: `Build ${id}`,
    writeScope: over.writeScope ?? [`src/${id}.ts`],
    files: [],
    touches: [],
    requirementIds: [`REQ-${id}`],
    dependsOn: over.dependsOn ?? [],
    level: "leaf",
    behaviors: [],
    taskType: "leaf",
    integrationSlot: null,
    contractIds: over.contractIds ?? [],
    entityIds: [],
    exports: over.exports ?? [],
    consumes: over.consumes ?? [],
    checks: [],
  } as unknown as PlannedTask;
}

function plan(featureId: string, tasks: PlannedTask[]): FeaturePlanDocument {
  const integration = task(`${featureId}-integration`, { dependsOn: tasks.map((t) => t.id) });
  return { schema: "feature-planner@1", featureId, tasks, integration, journeyCheck: {} } as unknown as FeaturePlanDocument;
}

describe("real dependencies (WP9)", () => {
  it("gives every consumer a dependency on the task that owns the export it consumes", () => {
    // Feature A owns eight exports, one per task. Feature B has eight consumers, one per export, and no edges yet.
    const producers = Array.from({ length: 8 }, (_, i) => task(`a${i + 1}`, { exports: [`export${i + 1}`] }));
    const consumers = Array.from({ length: 8 }, (_, i) =>
      task(`b${i + 1}`, { consumes: [{ feature: "F-A", export: `export${i + 1}` }] }),
    );
    const plans = [plan("F-A", producers), plan("F-B", consumers)];

    const before = checkPlanCompleteness(completenessInputFor({ plans, contracts: [], routes: [] }));
    expect(before.filter((failure) => failure.rule === "G4")).toHaveLength(8);

    const wired = addRealDependencies(plans);
    expect(wired.added).toHaveLength(8);
    expect(wired.cycles).toHaveLength(0);
    expect(wired.unowned).toHaveLength(0);
    const consumerB3 = wired.plans[1]?.tasks.find((t) => t.id === "b3");
    expect(consumerB3?.dependsOn).toEqual(["a3"]);

    const after = checkPlanCompleteness(completenessInputFor({ plans: wired.plans, contracts: [], routes: [] }));
    expect(after.filter((failure) => failure.rule === "G4")).toHaveLength(0);
  });

  it("skips the edge that would close a cycle and reports both tasks", () => {
    const a1 = task("a1", { exports: ["x"], consumes: [{ feature: "F-B", export: "y" }] });
    const b1 = task("b1", { exports: ["y"], consumes: [{ feature: "F-A", export: "x" }] });
    const wired = addRealDependencies([plan("F-A", [a1]), plan("F-B", [b1])]);

    // a1 -> b1 is added first (a1 consumes y). b1 -> a1 would close the loop, so it is skipped and reported.
    expect(wired.added).toEqual([{ taskId: "a1", dependsOn: "b1", exportName: "y" }]);
    expect(wired.cycles).toEqual([{ taskId: "b1", dependsOn: "a1", exportName: "x" }]);
    const outB1 = wired.plans[1]?.tasks.find((t) => t.id === "b1");
    expect(outB1?.dependsOn).toEqual([]);
  });

  it("reports a consumed export that no task owns, and adds no edge for it", () => {
    const c1 = task("c1", { consumes: [{ feature: "F-A", export: "missing" }] });
    const wired = addRealDependencies([plan("F-A", [task("a1", { exports: ["present"] })]), plan("F-B", [c1])]);
    expect(wired.unowned).toEqual([{ taskId: "c1", featureId: "F-B", exportName: "missing" }]);
    expect(wired.added).toHaveLength(0);
  });
});

describe("completeness gate (WP8)", () => {
  it("fails a contract whose producer feature has no task listing it, and names the feature to re-plan", () => {
    const plans = [plan("F-Onboarding", [task("onboard-1", { contractIds: [] })])];
    const failures = checkPlanCompleteness(
      completenessInputFor({ plans, contracts: [{ id: "contract:onboarding-profile", featureId: "F-Onboarding" }], routes: [] }),
    );
    const split = splitCompleteness(failures);
    expect(split.blocking.map((failure) => failure.rule)).toEqual(["G1"]);
    const outcome = completenessOutcomeOf(split.blocking);
    expect(outcome.featureIds).toEqual(["F-Onboarding"]);
    expect(outcome.notesByFeature["F-Onboarding"]?.[0]).toContain("contract:onboarding-profile");
    expect(outcome.missing).toBe("the onboarding profile contract");
  });

  it("passes once a task of the producer feature lists the contract", () => {
    const plans = [plan("F-Onboarding", [task("onboard-1", { contractIds: ["contract:onboarding-profile"] })])];
    const failures = checkPlanCompleteness(
      completenessInputFor({ plans, contracts: [{ id: "contract:onboarding-profile", featureId: "F-Onboarding" }], routes: [] }),
    );
    expect(splitCompleteness(failures).blocking).toHaveLength(0);
  });

  it("treats a G5-only result as warnings, never blocking", () => {
    const warning: CompletenessFailure = {
      rule: "G5",
      featureId: "F-A",
      subject: "check-1",
      message: "F-A G5: check check-1 expects a prose sentence.",
    };
    const split = splitCompleteness([warning]);
    expect(split.blocking).toHaveLength(0);
    expect(split.warnings).toEqual([warning]);
  });

  it("G3 ignores the planner-internal LEAFGROUP task id, and fires when a title or write scope carries it", () => {
    const idOnly = plan("F-Matches", [{ ...task("task-F-Matches-LEAFGROUP-001"), goal: "Build the match inbox", writeScope: ["src/matches/inbox.ts"] }]);
    const idOnlyFailures = checkPlanCompleteness(completenessInputFor({ plans: [idOnly], contracts: [], routes: [] }));
    expect(idOnlyFailures.filter((failure) => failure.rule === "G3")).toHaveLength(0);

    const titled = {
      ...plan("F-Matches", [task("t-1")]),
      tasks: [{ ...task("t-1"), goal: "Build LEAFGROUP-002 stand-in" }],
    } as unknown as FeaturePlanDocument;
    const titledFailures = checkPlanCompleteness(completenessInputFor({ plans: [titled], contracts: [], routes: [] }));
    const g3 = titledFailures.filter((failure) => failure.rule === "G3");
    expect(g3).toHaveLength(1);
    expect(splitCompleteness(g3).blocking).toHaveLength(1);
  });

  it("G6 is blocking and repairable by its feature; G7 is a warning and never sends a phase0 owner to a re-plan", () => {
    const plans = [plan("F-Orders", [task("orders-1")])];
    const failures = checkPlanCompleteness(
      completenessInputFor({
        plans,
        contracts: [],
        routes: [],
        capabilities: [{ id: "cap:refunds", featureId: "F-Orders", keywords: ["refund"] }],
        risks: [{ id: "R-1", mitigation: undefined, ownerFeature: undefined }],
      }),
    );
    const split = splitCompleteness(failures);
    expect(split.blocking.map((failure) => failure.rule).sort()).toEqual(["G6"]);
    expect(split.warnings.map((failure) => failure.rule)).toEqual(["G7"]);
    const outcome = completenessOutcomeOf(split.blocking);
    expect(outcome.featureIds).toEqual(["F-Orders"]);
    expect(outcome.missing).toContain("the refunds capability");
    expect(outcome.missing).not.toMatch(/R-1|cap:/);
  });

  it("treats phase0 G6 and G8 failures as non-blocking warnings so no project hits an unrepairable brick wall", () => {
    const plans = [plan("F-Todo", [task("todo-1")])];
    const failures = checkPlanCompleteness(
      completenessInputFor({
        plans,
        contracts: [],
        routes: [],
        capabilities: [{ id: "cap:account-deletion", featureId: "phase0-foundation", keywords: ["account deletion"] }],
        operations: { environments: ["local"], deploy: "static", logging: "console", backup: "", rollback: "" },
      }),
    );
    const split = splitCompleteness(failures);
    expect(split.blocking).toEqual([]);
    expect(split.warnings.map((failure) => failure.rule).sort()).toEqual(["G6", "G8"]);
  });

  it("reports two features that both own the same route, and nothing for a route owned once", () => {
    const withRoute = (id: string, entryPoint: string): PlannedTask =>
      ({ ...task(id), checks: [{ id: `chk-${id}`, entryPoint, example: { input: "x", expected: "201", assertion: "ok" } }] }) as unknown as PlannedTask;
    const owners = [plan("F-Onboarding", [withRoute("a-1", "POST /api/waitlist")]), plan("F-Waitlist", [withRoute("b-1", "POST /api/waitlist")])];
    const mapped = plannedTasksForContradictions(owners);
    const issues = findContradictions(mapped.tasks, { contracts: [{ id: "contract:waitlist-create", route: "POST /api/waitlist" }], featureOfTask: mapped.featureOf });
    expect(issues.map((issue) => issue.type)).toContain("duplicate_route_owner");

    const tested = { ...withRoute("a-2", "POST /api/waitlist"), writeScope: ["tests/onboarding/a-2.test.ts"] };
    const callsIt = plannedTasksForContradictions([plan("F-Onboarding", [withRoute("a-1", "POST /api/waitlist"), tested])]);
    expect(findContradictions(callsIt.tasks, { contracts: [{ id: "contract:waitlist-create", route: "POST /api/waitlist" }], featureOfTask: callsIt.featureOf })).toHaveLength(0);

    const single = plannedTasksForContradictions([plan("F-Onboarding", [withRoute("a-1", "POST /api/waitlist")])]);
    expect(findContradictions(single.tasks, { contracts: [{ id: "contract:waitlist-create", route: "POST /api/waitlist" }], featureOfTask: single.featureOf })).toHaveLength(0);
  });

  it("knows a contract's route by its method and its path, and a page by its path", () => {
    const check = (id: string, entryPoint: string) =>
      ({ ...task(id), checks: [{ id: `chk-${id}`, entryPoint, example: { input: "x", expected: "200", assertion: "ok" } }] }) as unknown as PlannedTask;
    const contracts = [
      { id: "contract:sign-in", method: "post", route: "/api/session" },
      { id: "contract:pet-update", method: "PATCH", route: "/api/pets/:id" },
      { id: "contract:stock-consume", route: "" },
      { id: "contract:older", route: "/api/older" },
    ];
    const known = routesForContradictions(contracts, [{ featureId: "F-Visits", kind: "page_route", value: "/visits/[id]" }]);
    const issuesOf = (...entryPoints: string[]) => {
      const mapped = plannedTasksForContradictions([plan("F-Visits", entryPoints.map((entry, index) => check(`v-${String(index)}`, entry)))]);
      return findContradictions(mapped.tasks, { ...known, featureOfTask: mapped.featureOf }).map((issue) => issue.detail);
    };
    expect(issuesOf("POST /api/session", "PATCH /api/pets/missing-pet", "GET /visits/v1", "DELETE /api/older")).toEqual([]);
    // The right path with the wrong method is still a contradiction.
    expect(issuesOf("DELETE /api/session", "GET /api/nowhere")).toEqual(["DELETE /api/session is not a route of any contract", "GET /api/nowhere is not a route of any contract"]);
  });

  it("treats an unknown bare entry point as a soft repair trigger, and a prose G5 as a warning", () => {
    const unknown: CompletenessFailure = {
      rule: "G5",
      featureId: "F-Onboarding",
      subject: "chk-1",
      message: 'F-Onboarding G5: check chk-1 entry point "submitWaitlist" is not a module file, METHOD /path, /path, or an exported name.',
    };
    const prose: CompletenessFailure = { rule: "G5", featureId: "F-Onboarding", subject: "chk-2", message: "F-Onboarding G5: check chk-2 is a module check but expects a prose sentence." };
    const split = splitCompleteness([unknown, prose]);
    expect(split.blocking).toHaveLength(0);
    expect(split.soft).toEqual([unknown]);
    expect(split.warnings).toEqual([prose]);

    const outcome = completenessOutcomeOf(split.blocking, softRepairsOf(split.soft));
    expect(outcome.featureIds).toEqual(["F-Onboarding"]);
    expect(outcome.notesByFeature["F-Onboarding"]?.[0]).toContain("must be a route (METHOD /path)");
    expect(outcome.blocking).toHaveLength(0);
  });

  it("writes the missing list in plain words, with no ids", () => {
    const blocking: CompletenessFailure[] = [
      { rule: "G1", featureId: "F-Onboarding", subject: "contract:onboarding-profile", message: "F-Onboarding G1: contract contract:onboarding-profile is produced by no task." },
      { rule: "G2", featureId: "F-Onboarding", subject: "/onboarding", message: "F-Onboarding G2: page_route /onboarding has no task writing src/app/onboarding/page.tsx." },
      { rule: "G2", featureId: "F-Waitlist", subject: "POST /api/waitlist", message: "F-Waitlist G2: http_route POST /api/waitlist has no task writing src/app/api/waitlist/route.ts." },
    ];
    const missing = plainMissingList(blocking);
    expect(missing).toBe("the onboarding profile contract, the /onboarding page and POST /api/waitlist endpoint");
    expect(missing).not.toMatch(/F-|contract:|LEAFGROUP/);
    expect(incompleteMessage(missing)).toBe(
      "Missing: the onboarding profile contract, the /onboarding page and POST /api/waitlist endpoint. Press Retry to plan those features again.",
    );
  });

  it("words the warning lines plainly and reads Next.js from the stack names", () => {
    expect(completenessWarningText("G4", 8)).toBe("8 tasks use work another task has not been ordered after yet");
    expect(completenessWarningText("G5", 1)).toBe("1 check needs a closer look at the entry point or expected result");
    expect(frameworkFromStack(["TypeScript", "Next.js"])).toBe("Next.js");
    expect(frameworkFromStack(["Express"])).toBeUndefined();
  });
});

describe("second-model review (WP17) pure parts", () => {
  it("keeps only blockers that fit the shape, and maps each to the feature whose task writes the file", () => {
    const blockers = parseReviewBlockers({
      blockers: [
        { check: "Complete", file: "src/onboarding/page.tsx", line: 12, problem: "no empty state", fix: "add one" },
        { check: "Buildable", file: "src/elsewhere/x.ts", line: "4", problem: "outside any feature", fix: "" },
        { check: 7, file: "src/x.ts", problem: "bad check type" },
        "not an object",
      ],
    });
    expect(blockers.map((b) => b.check)).toEqual(["Complete", "Buildable"]);
    expect(blockers[1]?.line).toBe(4);
    expect(parseReviewBlockers({ blockers: "nope" })).toEqual([]);

    const plans = [plan("F-Onboarding", [{ ...task("ob-1"), writeScope: ["src/onboarding/**"] }])];
    const mapped = reviewRepairsOf(blockers, plans);
    expect(mapped.repairs).toHaveLength(1);
    expect(mapped.repairs[0]?.featureId).toBe("F-Onboarding");
    expect(mapped.repairs[0]?.hint).toContain("Fix it: add one");
    expect(mapped.leftovers.map((b) => b.check)).toEqual(["Buildable"]);
  });

  it("gives the review prompt the brief, the tasks and the ten checks by name", () => {
    const prompt = reviewPromptFor({ plans: [plan("F-A", [task("a-1")])], brief: "A waitlist app", requirementTitles: ["Join the waitlist"] });
    expect(prompt.system).toContain('"blockers"');
    expect(prompt.user).toContain("A waitlist app");
    expect(prompt.user).toContain("Join the waitlist");
    expect(prompt.user).toContain("Task a-1 (feature F-A)");
    for (const name of ["Clear idea", "Real tests", "Readable"]) expect(prompt.user).toContain(name);
    expect(REVIEW_CHECKS).toHaveLength(10);
  });
});
