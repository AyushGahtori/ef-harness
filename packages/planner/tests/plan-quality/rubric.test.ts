// covers: AREA-PLAN — parses gold tasks into sections, header fields and write scope
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RUBRIC_CRITERIA, comparableLines, parseTaskMarkdown, scorePlan, scoreTask } from "../../src/plan-quality/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const gold = fs.readFileSync(path.join(here, "../fixtures/gold/tasks-003-005.md"), "utf8");

/** The shape today's renderer produces for a feature task: generic lines, no contract header, no handoff. */
export function genericTask(number: number, title: string, extra: { steps?: string[]; edge?: string[] } = {}): string {
  const n = String(number).padStart(3, "0");
  return [
    `## Task ${n} ${title}`,
    "",
    `- Task ID & Wave: Task ${n} / wave 2 (F-Deck-T${n})`,
    "- Level: L1",
    "- Depends On: none",
    `- Git Branch: task/${n}-t`,
    "- Owned Write Scope: src/**",
    "",
    "#### Scope And Implementation Requirements",
    "",
    ...(extra.steps ?? ["Implement the feature."]).map((step) => `- [ ] ${step}`),
    "",
    "#### Edge Cases And Failure Modes",
    "",
    ...(extra.edge ?? ["Reject invalid input before any write."]).map((item) => `- ${item}`),
    "",
    "#### Bug Prevention And Invariants",
    "",
    "- Keep write scope disjoint and do not merge this branch.",
    "",
    "#### Multi-Agent Harmony And Branch Isolation",
    "",
    "- Commit only on the task branch.",
    "",
    "#### Verification, Testing And Acceptance Criteria",
    "",
    "- check-1 (unit) `x.ts` run input: a expected: b `ok`",
  ].join("\n");
}

describe("plan-quality rubric", () => {
  it("parses gold tasks into sections, header fields and write scope", () => {
    const tasks = parseTaskMarkdown(gold);
    expect(tasks.map((task) => task.number)).toEqual([3, 4, 5]);
    const first = tasks[0]!;
    expect(first.title).toMatch(/Windows Sandbox/);
    expect(first.steps.length).toBeGreaterThanOrEqual(8);
    expect(first.edgeCases.length).toBe(7);
    expect(first.invariants.length).toBe(6);
    expect(first.writeScope).toEqual(["spikes/windows-sandbox/**", ".agent-handoffs/task-003.md"]);
    expect(first.dependsOn).toEqual([1]);
    expect(tasks[1]!.dependsOn).toEqual([1]);
    expect(first.fields["depends on"]).toBe("`Task 001`");
  });

  it("parses the rendered layout (## Task NNN, plain field lines)", () => {
    const [task] = parseTaskMarkdown(genericTask(20, "Swipe endpoint"));
    expect(task?.number).toBe(20);
    expect(task?.writeScope).toEqual(["src/**"]);
    expect(task?.steps).toEqual(["Implement the feature."]);
  });

  it("scores every gold task at least 9 of 10", () => {
    const plan = scorePlan(gold);
    expect(plan.tasks).toHaveLength(3);
    for (const task of plan.tasks) {
      expect(task.failures, `Task ${task.number}`).toEqual([]);
      expect(task.score).toBeGreaterThanOrEqual(9);
    }
    expect(plan.mean).toBeGreaterThanOrEqual(9);
    expect(plan.min).toBeGreaterThanOrEqual(9);
  });

  it("scores a generic rendered task at most 3 and names the failures", () => {
    const [task] = parseTaskMarkdown(genericTask(20, "Swipe endpoint"));
    const score = scoreTask(task!, {});
    expect(score.score).toBeLessThanOrEqual(3);
    expect(score.failures.join("\n")).toMatch(/scope:/);
    expect(score.failures.join("\n")).toMatch(/specificity: generic phrase/);
    expect(Object.keys(score.passed)).toEqual([...RUBRIC_CRITERIA]);
  });

  it("flags lines shared across many tasks and overlapping scopes in one wave", () => {
    const md = Array.from({ length: 6 }, (_, index) => genericTask(index + 1, `Task ${String(index)}`)).join("\n\n");
    const plan = scorePlan(md);
    const failures = plan.tasks[0]!.failures.join("\n");
    expect(failures).toMatch(/shared with more than 3 other tasks|generic phrase/);
    expect(failures).toMatch(/paths: .*(too broad|overlaps)/);
  });

  it("does not count the link to the task list as text the tasks share, but counts any other repeated line", () => {
    const compared = (line: string): string => comparableLines(parseTaskMarkdown(`${genericTask(1, "Swipe")}\n\n${line}`)[0]!).join("\n");
    expect(compared("Index: [IMPLEMENTATION_TASKS.md](../IMPLEMENTATION_TASKS.md).")).not.toContain("index:");
    expect(compared("Index: every task of this plan follows the same steps.")).toContain("index: every task");
  });

  describe("single criteria", () => {
    const base = parseTaskMarkdown(gold)[0]!;

    it("dependencies: rejects a non-lower task and an unresolved marker", () => {
      expect(scoreTask({ ...base, dependsOn: [3] }).passed.dependencies).toBe(false);
      expect(scoreTask({ ...base, dependsOn: [9] }).passed.dependencies).toBe(false);
      expect(scoreTask({ ...base, unresolvedDependencies: true }).passed.dependencies).toBe(false);
      expect(scoreTask({ ...base, dependsOn: [1] }).passed.dependencies).toBe(true);
    });

    it("dependencies: a consumed contract needs its producer among the dependencies (transitively)", () => {
      const task = { ...base, number: 10, dependsOn: [4], fields: { ...base.fields, "shared contracts consumed / produced": "Consumes C-Swipe; produces nothing final" } };
      const context = { contracts: [{ id: "C-Swipe", producerTask: 2 }] };
      expect(scoreTask(task, context).passed.dependencies).toBe(false);
      expect(scoreTask(task, { ...context, dependenciesOf: new Map([[4, [2]]]) }).passed.dependencies).toBe(true);
    });

    it("interfaces: needs the header, known contract names and a named consumer", () => {
      expect(scoreTask({ ...base, fields: {} }).passed.interfaces).toBe(false);
      const unknown = { ...base, fields: { ...base.fields, "shared contracts consumed / produced": "Consumes `C-Ghost`; produces final output" } };
      expect(scoreTask(unknown, { contracts: [{ id: "C-Real" }] }).passed.interfaces).toBe(false);
      expect(scoreTask(unknown, { contracts: [{ id: "C-Ghost" }] }).passed.interfaces).toBe(true);
      const orphan = { ...base, fields: { ...base.fields, "shared contracts consumed / produced": "Produces a store" } };
      expect(scoreTask(orphan).passed.interfaces).toBe(false);
    });

    it("paths: must sit under the feature root", () => {
      const task = { ...base, writeScope: ["src/other/**"] };
      expect(scoreTask(task, { featureRootOf: () => "src/deck" }).passed.paths).toBe(false);
      expect(scoreTask({ ...base, writeScope: ["src/deck/a/**", ".agent-handoffs/task-003.md"] }, { featureRootOf: () => "src/deck" }).passed.paths).toBe(true);
    });

    it("consistency: counts contradictions for this task only", () => {
      const issue = { type: "route_not_in_contracts" as const, taskNumber: 3, detail: "x" };
      expect(scoreTask(base, { contradictions: [issue] }).passed.consistency).toBe(false);
      expect(scoreTask(base, { contradictions: [{ ...issue, taskNumber: 9 }] }).passed.consistency).toBe(true);
    });

    it("specificity: every blocklisted phrase fails", () => {
      for (const phrase of ["Reject invalid input before any write", "Keep write scope disjoint", "apply the settled rule", "confirmation status"]) {
        const task = { ...base, raw: `${base.raw}\n- ${phrase}` };
        expect(scoreTask(task).passed.specificity, phrase).toBe(false);
      }
    });

    it("verification: needs a visible check, a command and an acceptance line", () => {
      expect(scoreTask({ ...base, verification: ["Run `pnpm test`.", "- **Acceptance:** done"] }).passed.verification).toBe(false);
      expect(scoreTask({ ...base, verification: ["expect(res.status).toBe(201)", "**Acceptance:** done"] }).passed.verification).toBe(false);
      expect(scoreTask({ ...base, verification: ["expect(res.status).toBe(201) via `pnpm test`", "**Acceptance:** done"] }).passed.verification).toBe(true);
    });
  });

  // The calibration against the real SwipeMatch plan lives in swipematch-calibration.test.ts.
});
