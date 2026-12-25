// covers: AREA-PLAN — gives every task non-empty scope, edge case, invariant, handoff and verification sections
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RULE_CATALOG } from "../../src/slicer/rules.js";
import { parseTaskMarkdown, readTaskFiles, scorePlan } from "../../src/plan-quality/index.js";
import { renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import {
  AUTHOR_BLOCKLIST,
  TASK_DETAIL_SCHEMA,
  deterministicTaskDetail,
  buildTaskContextPacket,
  parseTaskDetail,
  validateTaskDetail,
  type AuthorWorld,
  type TaskDetail,
} from "../../src/task-author/index.js";
import { assembleGoldPlan } from "../../src/views-export/gold-plans/assemble.js";
import { swipeFixture } from "./fixture.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function render(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-task-author-"));
  dirs.push(dir);
  renderGoldPlanPack(dir, swipeFixture());
  return readTaskFiles(dir);
}

describe("Q05 task author (deterministic)", () => {
  const md = render();
  const tasks = parseTaskMarkdown(md);

  /** The setup tasks EF writes itself say what the starter holds, and nothing is made up to fill them. */
  const planned = tasks.filter((task) => !task.lines.some((line) => /wave 0 \(P0\./.test(line)));

  it("says of a setup task what the starter holds, with no made-up answers or ids", () => {
    const setup = tasks.filter((task) => !planned.includes(task));
    expect(setup.length).toBeGreaterThan(0);
    const body = setup.flatMap((task) => task.lines).join("\n");
    expect(body).toContain("EF writes this task from its starter");
    expect(body).toContain("This does not show that any feature works.");
    expect(body).not.toMatch(/Answer 40\d|does not exist|idempotency key|Implement /);
  });

  it("gives every task non-empty scope, edge case, invariant, handoff and verification sections", () => {
    expect(tasks.length).toBeGreaterThan(10);
    for (const task of planned) {
      expect(task.steps.length, `Task ${String(task.number)} steps`).toBeGreaterThanOrEqual(5);
      expect(task.edgeCases.length, `Task ${String(task.number)} edge cases`).toBeGreaterThanOrEqual(4);
      expect(task.invariants.length, `Task ${String(task.number)} invariants`).toBeGreaterThanOrEqual(3);
      expect(task.harmony.some((line) => /^handoff/i.test(line)), `Task ${String(task.number)} handoff`).toBe(true);
      expect(task.verification.length).toBeGreaterThan(0);
    }
  });

  it("scores a rubric mean of at least 6 and a minimum of at least 5 offline", () => {
    const plan = assembleGoldPlan(swipeFixture());
    const producerTask = new Map<string, number>();
    for (const task of plan.tasks) {
      for (const contract of plan.contracts) {
        if (contract.producer === task.featureId && (task.contractIds ?? []).includes(contract.id) && !producerTask.has(contract.id)) {
          producerTask.set(contract.id, task.number ?? 0);
        }
      }
    }
    const score = scorePlan(md, {
      contracts: plan.contracts.map((contract) => ({ id: contract.id, ...(producerTask.has(contract.id) ? { producerTask: producerTask.get(contract.id) as number } : {}) })),
      entities: plan.entities.map((entity) => entity.table),
      ruleIds: [...RULE_CATALOG.map((rule) => rule.id), "rule:tenant", "ADR-1", "D-0001", "arch:conventions", "arch:topology", ...plan.contracts.map((c) => c.id), ...plan.entities.map((e) => e.id), ...plan.tasks.flatMap((t) => t.requirementIds ?? [])],
    });
    expect(score.mean).toBeGreaterThanOrEqual(6);
    expect(score.min).toBeGreaterThanOrEqual(5);
  });

  it("shares fewer than 10% of its body lines across tasks", () => {
    const counts = new Map<string, number>();
    let total = 0;
    for (const task of tasks) {
      for (const line of new Set(task.lines.filter((l) => !l.startsWith("#") && !l.startsWith("Index:") && l.length >= 24))) {
        counts.set(line, (counts.get(line) ?? 0) + 1);
        total += 1;
      }
    }
    const shared = [...counts.values()].filter((count) => count > 1).reduce((sum, count) => sum + count, 0);
    expect(shared / total).toBeLessThan(0.1);
  });

  it("derives a valid task-detail@1 marked derived, with a detail the validator accepts", () => {
    const plan = assembleGoldPlan(swipeFixture());
    for (const task of plan.tasks.filter((item) => item.type !== "phase0")) {
      expect(task.detail?.basis).toBe("derived");
      expect(task.detail?.schema).toBe(TASK_DETAIL_SCHEMA);
      expect(parseTaskDetail(task.detail).errors).toEqual([]);
    }
  });
});

describe("Q05 validator", () => {
  function world(): AuthorWorld {
    const plan = assembleGoldPlan(swipeFixture());
    return {
      tasks: plan.tasks.map((task) => ({
        id: task.id,
        title: task.title,
        featureId: task.featureId,
        level: task.level,
        type: task.type ?? "leaf",
        goal: task.goal,
        writeScope: task.writeScope,
        files: task.files ?? [],
        dependsOn: task.dependsOn,
        checks: [],
        behaviors: task.behaviors ?? [],
        contractIds: task.contractIds ?? [],
        entityIds: task.entityIds ?? [],
        requirementIds: task.requirementIds ?? [],
        touches: task.touches ?? [],
        exports: task.exports ?? [],
        seedSteps: [],
        expectedOutputs: [],
      })),
      contracts: [],
      entities: [],
      rules: [],
      adrs: [{ id: "ADR-1", title: "t", choice: "c" }],
      decisions: [],
      flows: [],
      conventions: [],
      errorEnvelope: "",
      stack: [],
      featureRootOf: (featureId) => `src/features/${featureId.slice(2).toLowerCase()}`,
    };
  }

  function detailFor(taskId: string): { detail: TaskDetail; context: ReturnType<typeof contextFor> } {
    const w = world();
    return { detail: deterministicTaskDetail(buildTaskContextPacket(w, taskId)), context: contextFor(w, taskId) };
  }
  function contextFor(w: AuthorWorld, taskId: string) {
    const task = w.tasks.find((item) => item.id === taskId)!;
    return {
      writeScope: [...task.writeScope, ...task.files],
      sourceIds: new Set(["ADR-1", "arch:topology", "arch:conventions", ...task.requirementIds, ...RULE_CATALOG.map((r) => r.id)]),
      downstreamTaskIds: new Set(w.tasks.filter((other) => other.dependsOn.includes(taskId)).map((other) => other.id)),
    };
  }

  const TASK = "F-Deck-leaf-0";

  it("shows the author no internal group id, even when a saved behavior names one", () => {
    const base = world();
    const worded: AuthorWorld = {
      ...base,
      tasks: base.tasks.map((task) => (task.id === TASK ? { ...task, behaviors: ["Encode the 21 decisions for LEAFGROUP-001"] } : task)),
    };
    const packet = buildTaskContextPacket(worded, TASK);
    expect(JSON.stringify(packet)).not.toContain("LEAFGROUP");
    expect(packet.task.task.behaviors).toEqual(["Encode the 21 decisions for the feature rules"]);
  });

  it("shows every task how the finished app is checked, so a message is worded once", () => {
    const input = swipeFixture();
    const steps = [{ do: "goto", path: "/" }, { do: "expectText", text: "Enter a task title" }];
    const check = { id: "web-journey", kind: "check", status: "active", title: "Journey", text: "", fields: { kind: "ui", gate: "feature_journey", feature: "F-Deck", journey_steps: steps } };
    const plan = assembleGoldPlan({ ...input, nodes: [...input.nodes, check] });
    expect(buildTaskContextPacket(plan.world, TASK).shared.final_checks).toEqual([{ feature: "F-Deck", steps }]);
    expect(buildTaskContextPacket(assembleGoldPlan(input).world, TASK).shared).not.toHaveProperty("final_checks");
  });

  it("leaves the rows that say what does not apply out of the author's rules", () => {
    const input = swipeFixture();
    const rule = (id: string, text: string) => ({ id, kind: "rule", status: "active", title: id, text, fields: { system_rule: true } });
    const rules = assembleGoldPlan({
      ...input,
      nodes: [...input.nodes, rule("rule:kept", "Every write is logged"), rule("rule:na", "ALL http|private|404 => not_applicable")],
    }).world.rules.map((item) => item.id);
    expect(rules).toContain("rule:kept");
    expect(rules).not.toContain("rule:na");
  });

  it("lets an invariant cite a spec row whose id says not_applicable, and still refuses the word in prose", () => {
    const { detail, context } = detailFor(TASK);
    const id = "rule:M06:terminal-primary:not_applicable-1";
    const citing: TaskDetail = { ...detail, invariants: [{ name: "Terminal rows", rule: "A finished item stays finished", source_id: id }] };
    expect(validateTaskDetail(citing, { ...context, sourceIds: new Set([...context.sourceIds, id]) })).toEqual([]);
    const worded: TaskDetail = { ...detail, acceptance: "The 401 row is not_applicable" };
    expect(validateTaskDetail(worded, context)).toEqual([expect.stringContaining("not_applicable")]);
  });

  it("accepts the derived detail", () => {
    const { detail, context } = detailFor(TASK);
    expect(validateTaskDetail(detail, context)).toEqual([]);
  });

  it("rejects a step file outside the write scope, an unknown source id and a handoff to a non-consumer", () => {
    const { detail, context } = detailFor(TASK);
    const bad: TaskDetail = {
      ...detail,
      scope_steps: [{ ...detail.scope_steps[0]!, file: "src/elsewhere/x.ts" }, ...detail.scope_steps.slice(1)],
      invariants: [{ ...detail.invariants[0]!, source_id: "R-404" }, ...detail.invariants.slice(1)],
      handoff_to: [{ task: "F-Checkout-leaf-1", what: "gets nothing" }],
    };
    const problems = validateTaskDetail(bad, context);
    expect(problems.some((p) => p.includes("outside the write scope"))).toBe(true);
    expect(problems.some((p) => p.includes("R-404"))).toBe(true);
    expect(problems.some((p) => p.includes("F-Checkout-leaf-1"))).toBe(true);
  });

  it.each(AUTHOR_BLOCKLIST.map((phrase) => [phrase]))("rejects the blocklisted phrase %s", (phrase) => {
    const { detail, context } = detailFor(TASK);
    const bad: TaskDetail = { ...detail, edge_cases: [{ case: `Anything ${phrase}`, handling: "something long enough to read as a sentence here" }, ...detail.edge_cases.slice(1)] };
    expect(validateTaskDetail(bad, context).some((p) => p.includes(phrase))).toBe(true);
  });

  it("parses strictly: range, unknown keys and missing strings are errors", () => {
    const { detail } = detailFor(TASK);
    expect(parseTaskDetail({ ...detail, scope_steps: detail.scope_steps.slice(0, 2) }).errors.join(" ")).toMatch(/scope_steps has 2 items/);
    expect(parseTaskDetail({ ...detail, extra: 1 }).errors.join(" ")).toMatch(/unknown key extra/);
    expect(parseTaskDetail({ ...detail, acceptance: "" }).errors.join(" ")).toMatch(/acceptance/);
    expect(parseTaskDetail(null).detail).toBeNull();
  });
});
