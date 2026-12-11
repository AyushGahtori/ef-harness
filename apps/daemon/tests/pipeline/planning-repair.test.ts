// covers: AREA-PLAN — route adapters, dependency edges, and the in-place repair loop
import { describe, expect, it } from "vitest";
import {
  checkPlanCompleteness,
  nextRouteFile,
  type CompletenessFailure,
  type FeaturePlanDocument,
  type PlannedTask,
} from "@ef-harness/planner";
import { routeMatches } from "../../../../packages/planner/src/feature-plan/scope.ts";
import { findContradictions } from "@ef-harness/planner";
import { derivedHttpContracts } from "../../src/pipeline/architecture-contracts.js";
import { cachedFeatureStillMatches } from "../../src/pipeline/planning-stage-support.js";
import { requiredRouteFilesFor } from "../../src/pipeline/planning-stage-support.js";
import type { DevCompletedFeature } from "../../src/resume/checkpoint-store.js";
import { addRealDependencies, completenessInputFor } from "../../src/pipeline/planning-plan-gate.js";
import {
  applyFeatureRepairPatch,
  applyRouteAdapters,
  changedTaskIds,
  classifyFailure,
  gapsFromCompleteness,
  repairPlanning,
  routeAdapterTask,
  type RepairGap,
  type RepairHooks,
  type RepairSpend,
} from "../../src/pipeline/planning-repair.js";

function task(id: string, over: Partial<PlannedTask> = {}): PlannedTask {
  return {
    id,
    goal: `Build ${id}`,
    writeScope: [`src/${id}.ts`],
    files: [`src/${id}.ts`],
    touches: ["route"],
    requirementIds: [`REQ-${id}`],
    dependsOn: [],
    level: "Junior",
    behaviors: [`${id} works`],
    taskType: "leaf",
    integrationSlot: null,
    contractIds: [],
    entityIds: [],
    exports: [],
    consumes: [],
    checks: [
      {
        id: `${id}-check`,
        kind: "unit",
        requirementIds: [`REQ-${id}`],
        visibility: "visible",
        entryPoint: "src/index.ts",
        example: { input: "call", expected: "ok", assertion: "ok" },
      },
    ],
    ...over,
  };
}

function plan(featureId: string, tasks: PlannedTask[], integration?: PlannedTask): FeaturePlanDocument {
  return {
    schema: "feature-planner@1",
    featureId,
    tasks,
    integration:
      integration ??
      task(`${featureId}-integration`, {
        taskType: "feature_integration",
        integrationSlot: "096",
        dependsOn: tasks.map((item) => item.id),
      }),
    journeyCheck: {
      id: `${featureId}-journey`,
      kind: "unit",
      requirementIds: [],
      visibility: "visible",
      entryPoint: "src/index.ts",
      example: { input: "journey", expected: "ok", assertion: "ok" },
    },
  };
}

function completed(featurePlan: FeaturePlanDocument): DevCompletedFeature {
  return { completedAt: 1, featurePlan, sealReceipt: {} as DevCompletedFeature["sealReceipt"], workerBriefs: [] };
}

function hooks(over: Partial<RepairHooks> = {}): RepairHooks & { events: { name: string; payload: Record<string, unknown> }[] } {
  const events: { name: string; payload: Record<string, unknown> }[] = [];
  return {
    events,
    recheck: async () => ({ blocking: [], all: [] }),
    patchTask: async () => ({ authorCalls: 0 }),
    patchFeature: async () => ({ plannerCalls: 0, authorCalls: 0 }),
    spend: (): RepairSpend => ({ known: true, firstPassMicroUsd: 100, repairMicroUsd: 0 }),
    emit: (name, payload) => {
      events.push({ name, payload });
    },
    ...over,
  };
}

describe("route file adapter", () => {
  it("adds a task whose write scope satisfies G2 for a Next.js page", () => {
    const route = { featureId: "F-Auth", kind: "page_route" as const, value: "/login" };
    const file = nextRouteFile(route);
    const base = plan("F-Auth", [task("auth-handler", { exports: ["LoginPage"] })]);
    const adapter = routeAdapterTask({ featureId: "F-Auth", route, file, plan: base });
    expect(adapter.id).toBe("F-Auth-route-login");
    expect(adapter.level).toBe("Junior");
    expect(adapter.files).toEqual([file]);
    expect(adapter.writeScope).toEqual([file]);
    expect(adapter.dependsOn).toEqual(["auth-handler"]);
    expect(adapter.checks[0]?.entryPoint).toBe("GET /login");
    const wired = plan("F-Auth", [...base.tasks, adapter]);
    const failures = checkPlanCompleteness(
      completenessInputFor({ plans: [wired], contracts: [], routes: [route], framework: "Next.js" }),
    );
    expect(failures.filter((failure) => failure.rule === "G2")).toEqual([]);
  });

  it("fills Next.js route files from the feature names", () => {
    const files = requiredRouteFilesFor(
      { id: "F-Auth", names: [{ kind: "page_route", value: "/login" }] },
      { stack: [{ name: "Next.js" }], conventions: [], errorEnvelope: undefined, adrs: [] },
    );
    expect(files).toEqual([
      { kind: "page_route", route: "/login", file: nextRouteFile({ featureId: "F-Auth", kind: "page_route", value: "/login" }) },
    ]);
  });

  it("asks for no route files when the stack is not Next.js", () => {
    const files = requiredRouteFilesFor(
      { id: "F-Auth", names: [{ kind: "page_route", value: "/login" }] },
      { stack: [{ name: "Express" }], conventions: [], errorEnvelope: undefined, adrs: [] },
    );
    expect(files).toEqual([]);
    const express = applyRouteAdapters(
      [plan("F-Auth", [task("auth-handler")])],
      [{ featureId: "F-Auth", kind: "page_route", value: "/login" }],
      "Express",
    );
    expect(express.added).toEqual([]);
  });
});

describe("derived http contracts", () => {
  it("adds a stub for an http route and does not duplicate or contract a page", () => {
    const features = [
      {
        id: "F-Auth",
        names: [
          { kind: "http_route", value: "/api/login", method: "POST" },
          { kind: "page_route", value: "/login", method: null },
        ],
      },
    ];
    const existing = [{ id: "contract:health", route: "GET /api/health", method: "GET" }];
    const added = derivedHttpContracts({ features, existing, matches: routeMatches });
    expect(added).toEqual([
      {
        id: "contract:F-Auth:POST-api-login",
        featureId: "F-Auth",
        route: "POST /api/login",
        method: "POST",
        path: "/api/login",
        requestType: "unknown",
        responseType: "unknown",
        consumers: [],
        origin: "derived",
      },
    ]);
    const again = derivedHttpContracts({ features, existing: [...existing, added[0]!], matches: routeMatches });
    expect(again).toEqual([]);
    const issues = findContradictions(
      [
        {
          number: 1,
          title: "login",
          fields: {},
          steps: ["Implement POST /api/login"],
          edgeCases: [],
          invariants: [],
          harmony: [],
          verification: [],
          dependsOn: [],
          unresolvedDependencies: false,
          writeScope: [],
          lines: [],
          raw: "",
        },
      ],
      { contracts: [{ id: added[0]!.id, route: added[0]!.route }] },
    );
    expect(issues.filter((issue) => issue.type === "route_not_in_contracts")).toEqual([]);
  });
});

describe("real dependency edges", () => {
  it("links Checkout's checkout-orchestration to the Matches integration task that exports getMatch", () => {
    const matches = plan(
      "Matches",
      [task("matches-list")],
      task("matches-integration", { taskType: "feature_integration", integrationSlot: "096", exports: ["getMatch"], dependsOn: ["matches-list"] }),
    );
    const checkout = plan("Checkout", [
      task("checkout-orchestration", { consumes: [{ feature: "Matches", export: "getMatch" }] }),
    ]);
    const wired = addRealDependencies([matches, checkout]);
    expect(wired.added).toEqual([{ taskId: "checkout-orchestration", dependsOn: "matches-integration", exportName: "getMatch" }]);
    expect(wired.cycles).toEqual([]);
    expect(wired.plans[1]?.tasks.find((item) => item.id === "checkout-orchestration")?.dependsOn).toContain("matches-integration");
  });

  it("does not add an edge that would cycle, and keeps the warning", () => {
    const checkout = plan("Checkout", [
      task("checkout-orchestration", { exports: ["pay"], consumes: [{ feature: "Matches", export: "getMatch" }] }),
    ]);
    const matches = plan("Matches", [
      task("matches-integration", { exports: ["getMatch"], consumes: [{ feature: "Checkout", export: "pay" }] }),
    ]);
    const wired = addRealDependencies([checkout, matches]);
    expect(wired.cycles).toEqual([{ taskId: "matches-integration", dependsOn: "checkout-orchestration", exportName: "pay" }]);
    const blocked = wired.plans[1]?.tasks.find((item) => item.id === "matches-integration");
    expect(blocked?.dependsOn ?? []).not.toContain("checkout-orchestration");
  });
});

describe("repair loop", () => {
  function g2Gaps(count: number): RepairGap[] {
    return Array.from({ length: count }, (_, index) => {
      const path = `/page-${String(index)}`;
      const file = nextRouteFile({ featureId: "F-Pages", kind: "page_route", value: path });
      const failure: CompletenessFailure = {
        rule: "G2",
        featureId: "F-Pages",
        subject: path,
        message: `F-Pages G2: page_route ${path} has no task writing ${file}.`,
      };
      return classifyFailure(failure);
    });
  }

  it("closes three G2 gaps with route adapters and no feature-planner call", async () => {
    const routes = [0, 1, 2].map((index) => ({ featureId: "F-Pages", kind: "page_route" as const, value: `/page-${String(index)}` }));
    const featurePlan = plan("F-Pages", [task("pages-shell", { exports: ["PageShell"] })]);
    const completedFeatures = { "F-Pages": completed(featurePlan) };
    const authorIds: string[] = [];
    let plannerCalls = 0;
    const repairHooks = hooks({
      recheck: async () => {
        const plans = [completedFeatures["F-Pages"]!.featurePlan];
        const failures = checkPlanCompleteness(completenessInputFor({ plans, contracts: [], routes, framework: "Next.js" }));
        const gaps = gapsFromCompleteness(failures, [], plans);
        for (const item of plans[0]!.tasks) {
          if (item.id.includes("-route-") && !authorIds.includes(item.id)) authorIds.push(item.id);
        }
        return { blocking: gaps.filter((gap) => gap.blocking), all: gaps };
      },
      patchFeature: async () => {
        plannerCalls += 1;
        return { plannerCalls: 1, authorCalls: 0 };
      },
      patchTask: async () => {
        throw new Error("task author should not run for a route-file gap");
      },
    });
    const outcome = await repairPlanning({
      completedFeatures,
      initialGaps: g2Gaps(3),
      routes,
      framework: "Next.js",
      contracts: [],
      hooks: repairHooks,
    });
    expect(outcome.stop).toBe("clear");
    expect(plannerCalls).toBe(0);
    expect(authorIds).toEqual(["F-Pages-route-page-0", "F-Pages-route-page-1", "F-Pages-route-page-2"]);
    expect(repairHooks.events.some((event) => event.name === "planning.repair.route_adapter_added")).toBe(true);
  });

  it("sends a G1 gap to exactly one feature patch", async () => {
    const featurePlan = plan(
      "F-Onboarding",
      Array.from({ length: 4 }, (_, index) => task(`leaf-${String(index)}`)),
    );
    const completedFeatures = { "F-Onboarding": completed(featurePlan) };
    let plannerCalls = 0;
    let authorCalls = 0;
    const failure: CompletenessFailure = {
      rule: "G1",
      featureId: "F-Onboarding",
      subject: "contract:onboarding-profile",
      message: "F-Onboarding G1: contract contract:onboarding-profile is produced by no task.",
    };
    const outcome = await repairPlanning({
      completedFeatures,
      initialGaps: [classifyFailure(failure, [featurePlan])],
      routes: [],
      framework: "Express",
      contracts: [],
      hooks: hooks({
        patchFeature: async () => {
          plannerCalls += 1;
          authorCalls += 2;
          return { plannerCalls: 1, authorCalls: 2 };
        },
        recheck: async () => ({ blocking: [], all: [] }),
      }),
    });
    expect(plannerCalls).toBe(1);
    expect(authorCalls).toBeLessThanOrEqual(featurePlan.tasks.length + 1);
    expect(outcome.stop).toBe("clear");
    expect(completedFeatures["F-Onboarding"]).toBeDefined();
  });

  it("re-authors one task of a six-task feature", async () => {
    const tasks = Array.from({ length: 6 }, (_, index) => task(`leaf-${String(index)}`));
    const featurePlan = plan("F-Deck", tasks);
    const completedFeatures = { "F-Deck": completed(featurePlan) };
    const called: string[] = [];
    const failure: CompletenessFailure = {
      rule: "G5",
      featureId: "F-Deck",
      subject: "leaf-2-check",
      message: 'F-Deck G5: check leaf-2-check entry point "mystery" is not a module file, METHOD /path, /path, or an exported name.',
    };
    await repairPlanning({
      completedFeatures,
      // A G5 alone is a warning and starts no repair. Next to a blocking gap the loop runs, and G5 is fixed one task at a time.
      initialGaps: [
        classifyFailure(failure, [featurePlan]),
        classifyFailure({ rule: "G6", featureId: "F-Deck", subject: "cap:deck", message: "F-Deck G6: capability cap:deck has no task." }),
      ],
      routes: [],
      framework: "Express",
      contracts: [],
      hooks: hooks({
        patchFeature: async () => ({ plannerCalls: 0, authorCalls: 0 }),
        patchTask: async (_featureId, taskId) => {
          called.push(taskId);
          const current = completedFeatures["F-Deck"]!.featurePlan;
          const nextTasks = current.tasks.map((item) => (item.id === taskId ? { ...item, goal: "patched" } : item));
          completedFeatures["F-Deck"] = { ...completedFeatures["F-Deck"]!, featurePlan: { ...current, tasks: nextTasks } };
          return { authorCalls: 1 };
        },
        recheck: async () => ({ blocking: [], all: [] }),
      }),
    });
    expect(called).toEqual(["leaf-2"]);
    expect(changedTaskIds(featurePlan, completedFeatures["F-Deck"]!.featurePlan)).toEqual(["leaf-2"]);
  });

  it("stops after two passes that do not shrink, and does not start a third", async () => {
    const failure: CompletenessFailure = {
      rule: "G1",
      featureId: "F-Auth",
      subject: "contract:session",
      message: "F-Auth G1: contract contract:session is produced by no task.",
    };
    const gap = classifyFailure(failure);
    const repairHooks = hooks({
      recheck: async () => ({ blocking: [gap], all: [gap] }),
      patchFeature: async () => ({ plannerCalls: 1, authorCalls: 0 }),
    });
    const completedFeatures = { "F-Auth": completed(plan("F-Auth", [task("auth-session")])) };
    const outcome = await repairPlanning({
      completedFeatures,
      initialGaps: [gap],
      routes: [],
      framework: "Express",
      contracts: [],
      hooks: repairHooks,
    });
    expect(outcome.passes).toEqual([1, 2]);
    expect(outcome.stop).toBe("no_progress");
    expect(repairHooks.events.some((event) => event.name === "planning.repair.no_progress")).toBe(true);
    expect(outcome.passes).not.toContain(3);
  });

  it("stops when repair spend exceeds half of the first pass", async () => {
    let repairMicroUsd = 0;
    const failure: CompletenessFailure = {
      rule: "G6",
      featureId: "F-Pay",
      subject: "cap:refunds",
      message: "F-Pay G6: capability cap:refunds has no task (looked for refund).",
    };
    const gap = classifyFailure(failure);
    const repairHooks = hooks({
      spend: () => ({ known: true, firstPassMicroUsd: 1_000_000, repairMicroUsd }),
      recheck: async () => {
        repairMicroUsd = 800_000;
        return { blocking: [gap], all: [gap] };
      },
    });
    const outcome = await repairPlanning({
      completedFeatures: { "F-Pay": completed(plan("F-Pay", [task("pay")])) },
      initialGaps: [gap],
      routes: [],
      framework: "Express",
      contracts: [],
      hooks: repairHooks,
    });
    expect(outcome.stop).toBe("spend_cap");
    expect(outcome.passes).toEqual([1]);
  });

  it("does not treat unknown spend as zero", async () => {
    const failure: CompletenessFailure = {
      rule: "G1",
      featureId: "F-Pay",
      subject: "contract:pay",
      message: "F-Pay G1: contract contract:pay is produced by no task.",
    };
    const gap = classifyFailure(failure);
    const repairHooks = hooks({
      spend: () => ({ known: false, firstPassMicroUsd: null, repairMicroUsd: null }),
      recheck: async () => ({ blocking: [gap], all: [gap] }),
    });
    const outcome = await repairPlanning({
      completedFeatures: { "F-Pay": completed(plan("F-Pay", [task("pay")])) },
      initialGaps: [gap],
      routes: [],
      framework: "Express",
      contracts: [],
      hooks: repairHooks,
    });
    expect(outcome.stop).toBe("no_progress");
    expect(outcome.spendUnknown).toBe(true);
    expect(repairHooks.events.some((event) => event.name === "planning.repair.spend_unknown")).toBe(true);
  });

  it("keeps checkpoints so a later retry still matches", async () => {
    const featurePlan = plan("F-Auth", [task("auth-session")]);
    const completedFeatures = { "F-Auth": completed(featurePlan) };
    const failure: CompletenessFailure = {
      rule: "G1",
      featureId: "F-Auth",
      subject: "contract:session",
      message: "F-Auth G1: contract contract:session is produced by no task.",
    };
    const gap = classifyFailure(failure);
    const same = hooks({ recheck: async () => ({ blocking: [gap], all: [gap] }) });
    await repairPlanning({
      completedFeatures,
      initialGaps: [gap],
      routes: [],
      framework: "Express",
      contracts: [],
      hooks: same,
    });
    expect(completedFeatures["F-Auth"]).toBeDefined();
    expect(cachedFeatureStillMatches(completedFeatures["F-Auth"]!)).toBe(true);
    await repairPlanning({
      completedFeatures,
      initialGaps: [gap],
      routes: [],
      framework: "Express",
      contracts: [],
      hooks: hooks({ recheck: async () => ({ blocking: [], all: [] }) }),
    });
    expect(completedFeatures["F-Auth"]?.featurePlan.featureId).toBe("F-Auth");
  });

  it("rejects an R2 patch that removes a task the gaps did not name", () => {
    const featurePlan = plan("F-Auth", [task("keep-me"), task("also-keep")]);
    const failure: CompletenessFailure = {
      rule: "G1",
      featureId: "F-Auth",
      subject: "contract:session",
      message: "F-Auth G1: contract contract:session is produced by no task.",
    };
    const result = applyFeatureRepairPatch(featurePlan, { removeTaskIds: ["keep-me"], reasons: ["tidy"] }, [classifyFailure(failure)]);
    expect(typeof result).toBe("string");
    expect(result).toContain("refused to remove");
    expect(featurePlan.tasks.map((item) => item.id)).toEqual(["keep-me", "also-keep"]);
  });

  describe("validated patch", () => {
    const g1 = classifyFailure({ rule: "G1", featureId: "F-Auth", subject: "contract:session", message: "F-Auth G1: contract contract:session is produced by no task." });
    const base = () => plan("F-Auth", [task("keep-me")]);
    const newTask = {
      id: "login-form",
      goal: "Render the login form",
      files: ["src/features/auth/login-form.tsx"],
      writeScope: ["src/features/auth/login-form.tsx"],
      touches: ["route"],
      requirementIds: [],
      dependsOn: [],
      level: "Junior",
      behaviors: ["renders"],
      exports: ["LoginForm"],
      checks: [],
    };

    it("rejects a whole-plan reply and a JSON patch", () => {
      expect(applyFeatureRepairPatch(base(), { schema: "feature-planner@1", tasks: [] }, [g1])).toContain("not a whole plan");
      expect(applyFeatureRepairPatch(base(), { patch: [] }, [g1])).toContain("not a whole plan");
    });

    it("rejects an added task that is malformed or overlaps another task's files", () => {
      expect(applyFeatureRepairPatch(base(), { addTasks: [{ id: "x", goal: "g" }] }, [g1])).toContain("lists no files");
      const overlap = { ...newTask, files: ["src/keep-me.ts"], writeScope: ["src/keep-me.ts"] };
      expect(typeof applyFeatureRepairPatch(base(), { addTasks: [overlap] }, [g1])).toBe("string");
    });

    it("adds a valid task, wires it into the integration slot, and leaves other tasks untouched", () => {
      const before = base();
      const result = applyFeatureRepairPatch(before, { addTasks: [newTask], reasons: ["add form"] }, [g1]);
      if (typeof result === "string") throw new Error(result);
      expect(result.changedIds).toEqual(["login-form"]);
      expect(result.plan.tasks[0]).toBe(before.tasks[0]);
      expect(result.plan.integration.dependsOn).toContain("login-form");
    });
  });

  it("does not send the same feature patch twice when nothing changed", async () => {
    const gap = classifyFailure({ rule: "G6", featureId: "F-Pay", subject: "cap:refunds", message: "F-Pay G6: capability cap:refunds has no task." });
    let calls = 0;
    const outcome = await repairPlanning({
      completedFeatures: { "F-Pay": completed(plan("F-Pay", [task("pay")])) },
      initialGaps: [gap],
      routes: [],
      framework: "Express",
      contracts: [],
      hooks: hooks({
        patchFeature: async () => {
          calls += 1;
          return { plannerCalls: 1, authorCalls: 0 };
        },
        recheck: async () => ({ blocking: [gap], all: [gap] }),
      }),
    });
    expect(calls).toBe(1);
    expect(outcome.stop).toBe("no_progress");
  });
});
