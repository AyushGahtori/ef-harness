// covers: AREA-PLAN — loads the real plan: 72 tasks, unique ascending numbers, 18 contracts
﻿import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  RUBRIC_CRITERIA,
  findContradictions,
  parseTaskMarkdown,
  scorePlan,
  type ArchitectureFacts,
  type ParsedTask,
} from "../../src/plan-quality/index.js";

/**
 * Q01 calibration: the rubric and the contradiction checker run against a real plan the harness
 * produced for SwipeMatch (`tests/fixtures/swipematch`: the dev checkpoint `WI-PROJECT.json` and the
 * exported `.ef-harness/plans/`). That plan predates the gold-standard work, so it is the "before"
 * baseline: the rubric must score it far below the gold tasks, and the checker must find the
 * real contradictions a reviewer finds by hand (invented routes, a reset that deletes append-only
 * swipe history). The fixture is frozen, so the numbers below are exact.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureDir = path.join(here, "../fixtures/swipematch");
const plansDir = path.join(fixtureDir, ".ef-harness/plans");
const gold = fs.readFileSync(path.join(here, "../fixtures/gold/tasks-003-005.md"), "utf8");
const tasksMd = fs.readFileSync(path.join(plansDir, "IMPLEMENTATION_TASKS.md"), "utf8");

interface ArchNode {
  readonly id: string;
  readonly kind: string;
  readonly text?: string;
  readonly fields?: {
    readonly names?: readonly { readonly kind: string; readonly value: string }[];
  };
}

/** The accepted architecture's contracts and feature HTTP routes, as the checker reads them. */
function loadArchitecture(): ArchitectureFacts {
  const checkpoint = JSON.parse(
    fs.readFileSync(path.join(fixtureDir, "WI-PROJECT.json"), "utf8"),
  ) as {
    readonly stages: {
      readonly architecture: { readonly accepted: { readonly nodes: readonly ArchNode[] } };
    };
  };
  const nodes = checkpoint.stages.architecture.accepted.nodes;
  const contracts = nodes
    .filter((node) => node.kind === "contract")
    .map((node) => ({ id: node.id, route: node.text ?? "", ts: node.text ?? "" }));
  const featureRoutes = nodes
    .filter((node) => node.kind === "feature")
    .flatMap((node) => node.fields?.names ?? [])
    .filter((name) => name.kind === "http_route")
    .map((name) => ({ id: name.value, route: name.value }));
  // arch:conventions: "Swipe history is append-only; deck resets increment profiles.deck_epoch instead of deleting rows."
  return { contracts: [...contracts, ...featureRoutes], appendOnly: ["Swipe"] };
}

function taskTitled(tasks: readonly ParsedTask[], pattern: RegExp): ParsedTask {
  const found = tasks.find((task) => pattern.test(task.title));
  if (found === undefined) throw new Error(`no task titled ${String(pattern)}`);
  return found;
}

describe("Q01 SwipeMatch calibration", () => {
  const architecture = loadArchitecture();
  const tasks = parseTaskMarkdown(tasksMd);
  const contradictions = findContradictions(tasks, architecture);
  const plan = scorePlan(tasksMd, { contradictions });

  it("loads the real plan: 72 tasks, unique ascending numbers, 18 contracts", () => {
    expect(tasks).toHaveLength(72);
    const numbers = tasks.map((task) => task.number);
    expect(new Set(numbers).size).toBe(numbers.length);
    expect([...numbers].sort((a, b) => a - b)).toEqual(numbers);
    expect(
      architecture.contracts?.filter((contract) => contract.id.startsWith("contract:")),
    ).toHaveLength(18);
    for (const task of tasks)
      expect(task.writeScope.length, `Task ${String(task.number)}`).toBeGreaterThan(0);
  });

  it("scores the pre-gold plan far below the gold tasks", () => {
    expect(plan.tasks).toHaveLength(72);
    expect(plan.min).toBe(2);
    expect(plan.mean).toBeGreaterThanOrEqual(2);
    expect(plan.mean).toBeLessThan(3);
    const max = Math.max(...plan.tasks.map((task) => task.score));
    expect(max).toBeLessThanOrEqual(3);

    const goldPlan = scorePlan(gold);
    expect(goldPlan.min).toBeGreaterThanOrEqual(9);
    // The gap the rubric must keep: worst gold task beats best SwipeMatch task by 6 points or more.
    expect(goldPlan.min - max).toBeGreaterThanOrEqual(6);
  });

  it("names the same weaknesses a reviewer names, on every task", () => {
    const failing = (criterion: (typeof RUBRIC_CRITERIA)[number]) =>
      plan.tasks.filter((task) => !task.passed[criterion]).length;
    // Generic boilerplate, no contract header, no handoff, no runnable acceptance check.
    for (const criterion of [
      "scope",
      "edge_cases",
      "invariants",
      "interfaces",
      "verification",
      "specificity",
      "handoff",
    ] as const) {
      expect(failing(criterion), criterion).toBe(72);
    }
    // Dependencies are well formed in this plan; the rubric must not fail them.
    expect(failing("dependencies")).toBe(0);
    expect(failing("consistency")).toBe(29);
    for (const task of plan.tasks)
      expect(task.failures.length, `Task ${String(task.number)}`).toBeGreaterThan(0);
  });

  it("finds the invented routes: tasks name contract ids instead of the architecture's routes", () => {
    const routeIssues = contradictions.filter((issue) => issue.type === "route_not_in_contracts");
    expect(routeIssues).toHaveLength(39);
    const details = routeIssues.map((issue) => issue.detail);
    // Architecture: POST /api/deck/reset and GET /api/deck. Plan: /api/deck-reset and /api/deck-cards.
    expect(details).toContain("POST /api/deck-reset is not a route of any contract");
    expect(details).toContain("GET /api/deck-cards is not a route of any contract");
    expect(details).toContain("POST /api/swipe-submit is not a route of any contract");
    expect(details).toContain("POST /api/magic-link is not a route of any contract");
  });

  it("finds the deck reset that clears append-only swipe history, and only that one", () => {
    const appendOnly = contradictions.filter((issue) => issue.type === "delete_on_append_only");
    const reset = taskTitled(tasks, /^Wire manual deck reset/);
    expect(appendOnly).toEqual([
      expect.objectContaining({ taskNumber: reset.number, type: "delete_on_append_only" }),
    ]);
    expect(appendOnly[0]?.detail).toMatch(/append-only Swipe/);
  });

  it("reports no other contradiction type on this plan", () => {
    const types = new Set(contradictions.map((issue) => issue.type));
    expect([...types].sort()).toEqual(["delete_on_append_only", "route_not_in_contracts"]);
  });

  it("accepts the architecture's own routes (no false positive once a task is corrected)", () => {
    const reset = taskTitled(tasks, /^Wire manual deck reset/);
    const correctedMd = reset.raw
      .replaceAll("/api/deck-reset", "/api/deck/reset")
      .replace(/clears? (?:the shopper's )?swipe(?:s| history)/gi, "increments the deck epoch");
    const fixed = parseTaskMarkdown(correctedMd);
    expect(fixed).toHaveLength(1);
    const issues = findContradictions(fixed, architecture);
    expect(issues.map((issue) => issue.detail)).not.toContain(
      "POST /api/deck-reset is not a route of any contract",
    );
    expect(issues.filter((issue) => issue.detail.startsWith("POST /api/deck/reset"))).toEqual([]);
    expect(issues.filter((issue) => issue.type === "delete_on_append_only")).toEqual([]);
  });
});
